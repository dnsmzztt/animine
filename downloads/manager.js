'use strict';

// Coda dei download degli episodi. Non usa moduli di Node: rete, file e decifratura arrivano
// come adattatori, così il desktop usa Node e le future app mobili i plugin nativi.

const hls = require('./hls');

const GB = 1024 ** 3;
const DEFAULT_LIMIT = 10 * GB;
const ROOT = 'AnyMine-downloads';
const MIN_FREE = 300 * 1024 ** 2;
const FILE_NAME = /^(index\.m3u8|s\d{5}\.ts|key\d+\.bin|init\.mp4|video\.mp4)$/;

const slug = value => String(value).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

// Nome leggibile più un'impronta breve: chiavi lunghe o episodi come 1.5 e 1-5 restano distinti.
function itemId(animeKey, number) {
  const raw = animeKey + '\u0000' + number;
  let hash = 5381;
  for (let i = 0; i < raw.length; i++) hash = ((hash * 33) ^ raw.charCodeAt(i)) >>> 0;
  return slug(animeKey).slice(0, 80) + '-ep' + slug(number).slice(0, 16) + '-' + hash.toString(36);
}

function abortError(signal) {
  return signal.reason instanceof Error ? signal.reason : new Error('Download interrotto');
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(abortError(signal));
    const timer = setTimeout(done, ms);
    function done() {
      signal?.removeEventListener('abort', stop);
      resolve();
    }
    function stop() {
      clearTimeout(timer);
      reject(abortError(signal));
    }
    signal?.addEventListener('abort', stop, { once: true });
  });
}

function createDownloadManager(options) {
  const { files, http, resolve, decryptBlock, settingsFile, mirrorFile, defaultFolder, catalogRequest, catalogUrl,
    concurrency = 3, retries = 5, baseDelay = 1000, now = Date.now } = options;
  let settings = { folder: defaultFolder, folders: [defaultFolder], limitBytes: DEFAULT_LIMIT };
  const items = new Map();
  const available = new Map();
  let active = null;
  let running = null;
  let streamingUntil = 0;
  let wake = null;
  let writes = Promise.resolve();
  let persistTimer = null;
  let moving = false;
  const removing = new Set();

  const roots = new Map();
  const folderRoot = folder => roots.get(folder) || files.join(folder, ROOT);
  const itemDir = item => files.join(folderRoot(item.folder), item.id);
  const usedBytes = () => [...items.values()].reduce((sum, item) => sum + (item.bytes || 0), 0);
  const streaming = () => now() < streamingUntil;

  function view(item) {
    const { folder, stream, ...rest } = item;
    const progress = item.status === 'done' ? 1
      : item.count ? item.done / item.count : item.total ? item.bytes / item.total : 0;
    return { ...rest, folder, available: available.get(folder) !== false, progress: Math.min(1, progress) };
  }

  function stored(item) {
    const { folder, stream, ...rest } = item;
    return rest;
  }

  // Ogni cartella ha il proprio indice, così una chiavetta resta leggibile su un altro dispositivo.
  // La copia nella cartella dati elenca anche i download di dischi scollegati.
  function persistNow() {
    clearTimeout(persistTimer);
    persistTimer = null;
    const all = [...items.values()];
    const folders = new Set(all.map(item => item.folder).concat(settings.folder));
    writes = writes.then(async () => {
      for (const folder of folders) {
        if (available.get(folder) === false) continue;
        try {
          await files.mkdir(folderRoot(folder));
          await files.writeJson(files.join(folderRoot(folder), 'index.json'),
            { version: 1, items: all.filter(item => item.folder === folder).map(stored) });
        } catch { available.set(folder, false); }
      }
      await files.writeJson(mirrorFile, { version: 1, items: all });
    }).catch(() => {});
    return writes;
  }

  function persistSoon() {
    if (!persistTimer) {
      persistTimer = setTimeout(persistNow, 2000);
      persistTimer.unref?.();
    }
  }

  // Solo l'indice privato dell'app conserva una richiesta del catalogo da
  // riprendere. Un indice portatile può elencare file già completati, mai
  // ordinare nuovi trasferimenti, neanche se il dominio è fra quelli noti.
  function restoreRow(row, folder, local) {
    if (!row || typeof row.id !== 'string' || !/^[a-z0-9-]+$/.test(row.id) || items.has(row.id)) return;
    const status = row.status === 'downloading' ? 'queued' : row.status;
    if (row.source !== 'catalog') {
      if (row.stream || String(row.animeKey).startsWith('catalog:')) return;
      items.set(row.id, { ...row, folder, status });
      return;
    }
    const done = status === 'done';
    if (!catalogRequest || (!done && (!local || !['queued', 'error'].includes(status)))) return;
    let clean;
    try { clean = catalogRequest(row, done); } catch { return; }
    if (row.id !== itemId(clean.animeKey, clean.episode.number)) return;
    const kind = done ? row.kind : clean.stream.format;
    if (!['mp4', 'hls'].includes(kind)) return;
    const item = { ...clean, id: row.id, folder, status, kind, version: null,
      error: status === 'error' ? 'Download non riuscito' : null };
    if (done) item.file = kind === 'mp4' ? 'video.mp4' : 'index.m3u8';
    for (const prop of ['createdAt', 'updatedAt', 'completedAt', 'count', 'done', 'bytes', 'total']) {
      item[prop] = Number.isSafeInteger(row[prop]) && row[prop] >= 0 ? row[prop] : 0;
    }
    items.set(item.id, item);
  }

  async function readFolder(folder) {
    const reachable = await files.exists(folder);
    available.set(folder, reachable);
    if (!reachable) return;
    if (files.prepareDownloadRoot) {
      try { roots.set(folder, await files.prepareDownloadRoot(folder, ROOT)); }
      catch { available.set(folder, false); return; }
    }
    const started = now();
    const index = await files.readJson(files.join(folderRoot(folder), 'index.json'), null);
    if (!Array.isArray(index?.items)) {
      // Indice assente: restano solo i download le cui cartelle sono ancora sul disco.
      for (const [id, item] of items) {
        if (item.source === 'catalog' && item.stream) continue;
        if (item.folder === folder && !(active && active.id === id) && !await files.exists(itemDir(item))) items.delete(id);
      }
      return;
    }
    // Un download aggiunto durante la lettura non è ancora nell'indice: resta.
    for (const [id, item] of items) {
      if (item.source === 'catalog' && item.stream) continue;
      if (item.folder === folder && !(active && active.id === id) && item.createdAt < started) items.delete(id);
    }
    for (const row of index.items) restoreRow(row, folder, false);
  }

  async function load() {
    const saved = await files.readJson(settingsFile, {});
    if (typeof saved.folder === 'string' && saved.folder) settings.folder = saved.folder;
    if (Array.isArray(saved.folders)) settings.folders = saved.folders.filter(f => typeof f === 'string' && f);
    if (Number.isSafeInteger(saved.limitBytes) && saved.limitBytes >= GB) settings.limitBytes = saved.limitBytes;
    if (!settings.folders.includes(settings.folder)) settings.folders.push(settings.folder);
    const mirror = await files.readJson(mirrorFile, { items: [] });
    for (const row of Array.isArray(mirror.items) ? mirror.items : []) {
      if (row && settings.folders.includes(row.folder)) restoreRow(row, row.folder, true);
    }
    // Solo la cartella predefinita, sul disco interno, si crea da sola: una cartella esterna mancante
    // significa disco scollegato, e crearla scriverebbe al posto del punto di montaggio.
    await files.mkdir(defaultFolder).catch(() => {});
    for (const folder of settings.folders) await readFolder(folder);
    kick();
  }

  async function refreshFolders() {
    for (const folder of settings.folders) {
      const was = available.get(folder);
      const reachable = await files.exists(folder);
      if (reachable && was === false) await readFolder(folder);
      else available.set(folder, reachable);
    }
    if ([...items.values()].some(item => item.status === 'queued')) kick();
  }

  function saveSettings() {
    writes = writes.then(() => files.writeJson(settingsFile, settings)).catch(() => {});
    return writes;
  }

  async function waitWhileStreaming(signal) {
    while (streaming()) {
      await Promise.race([sleep(Math.min(5000, streamingUntil - now()), signal),
        new Promise(done => { wake = done; })]);
    }
  }

  async function checkSpace(item, extra = 0) {
    if (usedBytes() + extra > settings.limitBytes) throw new Error('Limite di spazio dei download raggiunto');
    const free = await files.freeSpace(item.folder);
    if (free !== null && free < MIN_FREE + extra) throw new Error('Spazio libero insufficiente sul disco');
  }

  async function withRetry(task, signal) {
    let failure;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try { return await task(); } catch (error) {
        if (signal.aborted) throw abortError(signal);
        if (error.permanent) throw error;
        failure = error;
      }
      if (attempt < retries) await sleep(baseDelay * 2 ** attempt, signal);
    }
    throw failure;
  }

  function httpError(status) {
    // Un 403 o un 404 indica un indirizzo scaduto: inutile ripetere, la prossima volta si risolve di nuovo.
    return Object.assign(new Error('Il server video ha risposto ' + status),
      { permanent: status >= 400 && status < 500 && status !== 408 && status !== 429 });
  }

  async function playlist(url, signal, catalogOrigin) {
    const { text, base = url } = await withRetry(async () => {
      const r = await http.text(url, { signal, catalogOrigin });
      if (r.status !== 200) throw httpError(r.status);
      return r;
    }, signal);
    if (catalogOrigin) {
      // Convalida l'intero manifest prima di richiedere varianti, init o segmenti.
      // Il catalogo non segue playlist protette né richiede chiavi.
      for (const raw of text.split(/\r?\n/)) {
        const line = raw.trim();
        if (!line) continue;
        if (/^#EXT-X-(?:SESSION-)?KEY:/i.test(line) && line !== '#EXT-X-KEY:METHOD=NONE') {
          throw new Error('Video protetto non disponibile per il download');
        }
        if (!line.startsWith('#')) catalogUrl(line, catalogOrigin, base);
        else for (const match of line.matchAll(/\bURI=(?:"([^"]*)"|([^,]*))/gi)) {
          catalogUrl(match[1] ?? match[2], catalogOrigin, base);
        }
      }
    }
    const parsed = hls.parsePlaylist(text, base);
    if (catalogOrigin) {
      if (parsed.keys?.length) throw new Error('Video protetto non disponibile per il download');
      for (const entry of parsed.variants || parsed.segments) catalogUrl(entry.url, catalogOrigin);
      if (parsed.map) catalogUrl(parsed.map.url, catalogOrigin);
    }
    return parsed;
  }

  async function getBytes(url, signal, check, catalogOrigin) {
    return withRetry(async () => {
      const r = await http.bytes(url, { signal, catalogOrigin });
      if (r.status !== 200) throw httpError(r.status);
      if (check && !check(r.body)) throw new Error('Il server video ha inviato dati non validi');
      return r.body;
    }, signal);
  }

  async function downloadHls(item, url, dir, signal) {
    const origin = item.source === 'catalog' ? catalogUrl(url).origin : undefined;
    let parsed = await playlist(url, signal, origin);
    if (parsed.variants) {
      if (!parsed.variants.length) throw new Error('Nessuna qualità disponibile');
      url = parsed.variants[0].url;
      parsed = await playlist(url, signal, origin);
      if (parsed.variants) throw new Error('Playlist HLS non valida');
    }
    const keys = [];
    for (const key of parsed.keys) {
      const bytes = await getBytes(key.url, signal, body => body.length === 16);
      await files.writeBytes(files.join(dir, hls.keyName(key.index)), bytes);
      keys.push(bytes);
    }
    if (parsed.map) {
      const name = files.join(dir, 'init.mp4');
      if (!await files.size(name)) await files.writeBytes(name, await getBytes(parsed.map.url, signal, null, origin));
      if (origin) await files.validateCatalogMp4(name);
    }
    const { segments } = parsed;
    const missing = [];
    item.count = segments.length;
    item.done = 0;
    item.bytes = 0;
    for (let index = 0; index < segments.length; index++) {
      const size = await files.size(files.join(dir, hls.segmentName(index)));
      if (size) { item.done++; item.bytes += size; } else missing.push(index);
    }
    persistSoon();
    const local = new AbortController();
    const stop = () => local.abort(abortError(signal));
    signal.addEventListener('abort', stop, { once: true });
    let cursor = 0;
    const worker = async () => {
      while (cursor < missing.length && !local.signal.aborted) {
        const index = missing[cursor++];
        const segment = segments[index];
        await waitWhileStreaming(local.signal);
        const key = segment.key === null ? null : parsed.keys[segment.key];
        const bytes = await getBytes(segment.url, local.signal, body => hls.validSegment(body, {
          key: key && keys[segment.key], iv: key && hls.ivFor(key, segment), ts: !parsed.map, decryptBlock }), origin);
        await files.writeBytes(files.join(dir, hls.segmentName(index)), bytes);
        item.done++;
        item.bytes += bytes.length;
        item.total = Math.round(item.bytes / item.done * item.count);
        if (usedBytes() > settings.limitBytes) throw new Error('Limite di spazio dei download raggiunto');
        if (item.done % 25 === 0) await checkSpace(item);
        persistSoon();
      }
    };
    const results = await Promise.allSettled(Array.from({ length: concurrency }, () => worker().catch(error => {
      local.abort(error);
      throw error;
    })));
    signal.removeEventListener('abort', stop);
    const failed = results.find(result => result.status === 'rejected');
    if (failed) throw failed.reason;
    await files.writeText(files.join(dir, 'index.m3u8'), hls.localPlaylist(parsed));
    item.total = item.bytes;
    item.file = 'index.m3u8';
  }

  async function downloadMp4(item, url, dir, signal) {
    const part = files.join(dir, 'video.mp4.part');
    const catalogOrigin = item.source === 'catalog' ? catalogUrl(url).origin : undefined;
    await withRetry(async () => {
      const local = new AbortController();
      const stop = () => local.abort(abortError(signal));
      signal.addEventListener('abort', stop, { once: true });
      try {
        const offset = await files.size(part) || 0;
        const r = await http.download(url, part, { offset, catalogOrigin, signal: local.signal, onProgress(written, total) {
          item.bytes = written;
          if (total) item.total = total;
          if (usedBytes() > settings.limitBytes) local.abort(new Error('Limite di spazio dei download raggiunto'));
          persistSoon();
        } });
        if (r.status !== 200 && r.status !== 206) throw httpError(r.status);
        if (/text\/html/i.test(r.contentType || '')) throw new Error('Il server video ha inviato dati non validi');
        if (item.total && item.bytes < item.total) throw new Error('Download incompleto');
      } catch (error) {
        if (local.signal.aborted && !signal.aborted) throw Object.assign(abortError(local.signal), { permanent: true });
        throw error;
      } finally {
        signal.removeEventListener('abort', stop);
      }
    }, signal);
    if ((await files.size(part) || 0) < 1024 ** 2) throw new Error('Il file scaricato non è un video valido');
    if (catalogOrigin) {
      try { await files.validateCatalogMp4(part); }
      catch (error) {
        await files.remove(part);
        item.bytes = item.total = 0;
        throw error;
      }
    }
    await files.rename(part, files.join(dir, 'video.mp4'));
    item.file = 'video.mp4';
  }

  async function runJob(item) {
    const controller = new AbortController();
    let finished;
    active = { id: item.id, controller, done: new Promise(done => { finished = done; }) };
    item.status = 'downloading';
    item.error = null;
    item.updatedAt = now();
    persistNow();
    try {
      await checkSpace(item);
      const dir = itemDir(item);
      await files.mkdir(dir);
      const stream = await resolve(item, { signal: controller.signal });
      if (controller.signal.aborted) throw abortError(controller.signal);
      item.kind = stream.kind;
      if (Array.isArray(stream.markers)) item.markers = stream.markers;
      if (stream.kind === 'mp4') await downloadMp4(item, stream.url, dir, controller.signal);
      else await downloadHls(item, stream.url, dir, controller.signal);
      delete item.stream;
      item.status = 'done';
      item.completedAt = now();
    } catch (error) {
      if (items.get(item.id) === item) {
        if (controller.signal.aborted) item.status = 'queued';
        else {
          item.status = 'error';
          const safeMessage = item.source !== 'catalog' || [
            'Limite di spazio dei download raggiunto', 'Spazio libero insufficiente sul disco',
            'Video protetto non disponibile per il download',
          ].includes(error.message);
          item.error = safeMessage && error.message ? error.message : 'Download non riuscito';
        }
      }
    } finally {
      item.updatedAt = now();
      active = null;
      finished();
      await persistNow();
    }
  }

  function nextJob() {
    if (moving) return null;
    return [...items.values()]
      .filter(item => item.status === 'queued' && available.get(item.folder) !== false)
      .sort((a, b) => a.createdAt - b.createdAt)[0];
  }

  function kick() {
    if (running) return running;
    running = (async () => {
      for (let item = nextJob(); item; item = nextJob()) {
        await waitWhileStreaming();
        if (items.get(item.id) === item && item.status === 'queued') await runJob(item);
      }
    })().finally(() => { running = null; });
    return running;
  }

  async function stopActive(match) {
    if (!active || !match(items.get(active.id))) return;
    const { controller, done } = active;
    controller.abort(new Error('Download interrotto'));
    await done;
  }

  function enqueue(request) {
    if (request.source === 'catalog') {
      if (!catalogRequest) throw new Error('Titolo non disponibile');
      request = catalogRequest(request);
    }
    const id = itemId(request.animeKey, request.episode.number);
    if (removing.has(id)) throw new Error('Eliminazione in corso, riprova tra poco');
    const existing = items.get(id);
    if (existing && existing.status !== 'error') return view(existing);
    if (available.get(settings.folder) === false) throw new Error('La cartella dei download non è raggiungibile');
    const item = existing || {
      id, folder: settings.folder, animeKey: request.animeKey, source: request.source,
      series: request.series, episode: request.episode, version: request.version || null,
      kind: null, bytes: 0, total: 0, done: 0, count: 0, createdAt: now(),
    };
    if (request.source === 'catalog') {
      // Non accodare byte di un nuovo indirizzo a quelli parziali di un altro file.
      if (existing && existing.stream?.url !== request.stream.url) {
        throw new Error('Rimuovi prima il download incompleto per cambiare sorgente');
      }
      item.stream = request.stream;
    }
    Object.assign(item, { status: 'queued', error: null, updatedAt: now() });
    items.set(id, item);
    persistNow();
    kick();
    return view(item);
  }

  // Elimina più download con un solo salvataggio dell'indice: anche cento episodi spariscono subito.
  async function removeMany(ids) {
    const targets = ids.map(id => items.get(id)).filter(Boolean);
    if (!targets.length) return 0;
    for (const item of targets) {
      removing.add(item.id);
      items.delete(item.id);
    }
    try {
      if (active && targets.some(item => item.id === active.id)) {
        active.controller.abort(new Error('Download annullato'));
        await active.done;
      }
      const reachable = targets.filter(item => available.get(item.folder) !== false);
      for (let i = 0; i < reachable.length; i += 8) {
        await Promise.all(reachable.slice(i, i + 8).map(item => files.remove(itemDir(item)).catch(() => {})));
      }
    } finally {
      for (const item of targets) removing.delete(item.id);
    }
    await persistNow();
    return targets.length;
  }

  const remove = async id => (await removeMany([id])) > 0;

  function retry(id) {
    const item = items.get(id);
    if (!item || item.status !== 'error') return null;
    item.status = 'queued';
    item.error = null;
    persistNow();
    kick();
    return view(item);
  }

  function setStreaming(on, ttl = 90000) {
    streamingUntil = on ? now() + ttl : 0;
    if (!on && wake) wake();
  }

  async function setFolder(folder, { move = false } = {}) {
    if (!await files.writable(folder)) throw new Error('Non è possibile scrivere nella cartella scelta');
    const previous = settings.folder;
    if (folder === previous) return list();
    if (move && available.get(previous) === false) throw new Error('La cartella attuale non è raggiungibile: ricollega il disco per spostare i download');
    if (!settings.folders.includes(folder) || available.get(folder) === false) {
      await readFolder(folder);
      if (available.get(folder) === false) throw new Error('Non è possibile leggere i download nella cartella scelta');
    }
    // La nuova cartella entra subito nell'elenco, così un errore a metà non fa sparire nulla.
    if (!settings.folders.includes(folder)) settings.folders.push(folder);
    available.set(folder, true);
    await saveSettings();
    if (move) {
      // Durante lo spostamento la coda non parte: un download non può scrivere nella cartella vecchia.
      moving = true;
      try {
        await stopActive(item => item?.folder === previous);
        for (const item of [...items.values()].filter(row => row.folder === previous)) {
          const from = itemDir(item);
          const target = files.join(folderRoot(folder), item.id);
          if (await files.exists(from)) await files.copyDir(from, target);
          item.folder = folder;
          await persistNow();
          await files.remove(from).catch(() => {});
        }
      } finally {
        moving = false;
      }
    }
    settings.folder = folder;
    await saveSettings();
    await persistNow();
    kick();
    return list();
  }

  async function setLimit(bytes) {
    if (!Number.isSafeInteger(bytes) || bytes < GB || bytes > 4096 * GB) throw new Error('Limite non valido');
    settings.limitBytes = bytes;
    await saveSettings();
    if (bytes > usedBytes()) {
      for (const item of items.values()) {
        if (item.status === 'error' && /Limite di spazio/.test(item.error || '')) {
          item.status = 'queued';
          item.error = null;
        }
      }
      kick();
    }
    return list();
  }

  async function list() {
    await refreshFolders();
    let free = null;
    if (available.get(settings.folder) !== false) free = await files.freeSpace(settings.folder).catch(() => null);
    return {
      folder: settings.folder,
      folderAvailable: available.get(settings.folder) !== false,
      limitBytes: settings.limitBytes,
      usedBytes: usedBytes(),
      freeBytes: free,
      pausedForStreaming: streaming() && [...items.values()].some(item => item.status === 'queued' || item.status === 'downloading'),
      items: [...items.values()].sort((a, b) => a.createdAt - b.createdAt).map(view),
    };
  }

  function filePath(id, name) {
    const item = items.get(id);
    if (!item || item.status !== 'done' || available.get(item.folder) === false || !FILE_NAME.test(name)) return null;
    return files.join(itemDir(item), name);
  }

  async function idle() {
    while (running) await running;
    await writes;
  }

  return { load, list, enqueue, remove, removeMany, retry, setStreaming, setFolder, setLimit, filePath, idle };
}

module.exports = { createDownloadManager, itemId, DEFAULT_LIMIT, ROOT };
