'use strict';

// Collega il gestore dei download al server Node: risoluzione degli stream, API e file locali.
// Le funzioni disponibili dipendono dalla build: il desktop sceglie la cartella con il selettore
// di sistema; la versione web scarica solo se chi gestisce il server imposta una cartella.

const fs = require('node:fs');
const { pipeline } = require('node:stream');
const path = require('node:path');
const { createDownloadManager } = require('./manager');
const { nodeHttp, nodeFiles, decryptBlock, catalogUrl } = require('./node');

const TYPES = {
  '.m3u8': 'application/vnd.apple.mpegurl',
  '.ts': 'video/mp2t',
  '.mp4': 'video/mp4',
  '.bin': 'application/octet-stream',
};

const text = (value, max) => typeof value === 'string' && value.trim() !== '' && value.length <= max;
const digits = value => (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) ||
  (typeof value === 'string' && /^\d{1,12}$/.test(value));
const episodeNumber = value => (typeof value === 'number' && Number.isFinite(value)) ||
  (typeof value === 'string' && /^[\w.-]{1,24}$/.test(value));
const language = value => value === 'ita' || value === 'jpn';

function validRequest(body) {
  const { source, animeKey, series, episode, version } = body || {};
  if (!['unity', 'saturn'].includes(source) || !text(animeKey, 300) || !animeKey.startsWith(source + ':')) return false;
  if (!series || !text(series.title, 300) || !text(series.slug, 300) ||
      (series.poster != null && !text(series.poster, 2000)) || (source === 'unity' && !digits(series.id)) ||
      (series.total != null && !(Number.isSafeInteger(series.total) && series.total > 0 && series.total <= 100000))) return false;
  if (!episode || !episodeNumber(episode.number) || (episode.id != null && !digits(episode.id)) ||
      (episode.next != null && !episodeNumber(episode.next))) return false;
  if (episode.videos != null && (!Array.isArray(episode.videos) || episode.videos.length > 4 ||
      !episode.videos.every(v => v && digits(v.id) && language(v.language)))) return false;
  if (version != null && (!digits(version.id) || !language(version.language))) return false;
  if (source === 'unity' && !digits(version?.id ?? episode.id)) return false;
  return true;
}

function clean({ source, animeKey, series, episode, version }) {
  return {
    source, animeKey,
    series: { title: series.title, slug: series.slug, id: series.id ?? null, poster: series.poster ?? null,
      preferredEdition: ['dub', 'sub'].includes(series.preferredEdition) ? series.preferredEdition : null,
      total: series.total ?? null },
    episode: { number: episode.number, id: episode.id ?? null, next: episode.next ?? null,
      videos: episode.videos?.map(v => ({ id: v.id, language: v.language })) },
    version: version ? { id: version.id, language: version.language } : null,
  };
}

// Solo il processo desktop può consegnare un file pubblico già riconosciuto
// dal lettore. Non accettare questo formato nella coda HTTP degli anime.
function catalogRequest(request, complete = false) {
  const { identity, valid, sources, restoreItem } = require('../public/anymine/catalog-items');
  const { validDetail } = require('../preview-details');
  const { source, episode, animeKey, stream } = request || {};
  // La migrazione riguarda solo i file locali già completati.
  const series = complete ? restoreItem(request?.series) : request?.series;
  const part = ep => Number.isSafeInteger(ep?.season) && ep.season > 0 && ep.season <= 9999 &&
    Number.isSafeInteger(ep.episode) && ep.episode > 0 && ep.episode <= 9999;
  const film = series?.type === 'film';
  if (source !== 'catalog' || typeof series?.source !== 'string' || typeof series.type !== 'string' ||
      !valid(series) || !text(series.title, 300) || (film && series.source !== 'streamingcommunity') ||
      (series.year != null && typeof series.year !== 'string' && !Number.isSafeInteger(series.year)) ||
      animeKey !== 'catalog:' + identity(series) || !part(episode) ||
      episode.number !== episode.season + '.' + episode.episode ||
      (film && (episode.number !== '1.1' || episode.next)) ||
      (episode.next && (!part(episode.next) || episode.next.season < episode.season ||
        (episode.next.season === episode.season && episode.next.episode <= episode.episode)))) {
    throw new Error('Titolo o episodio non valido');
  }
  const item = { type: series.type, title: series.title, source: series.source };
  if (series.year != null) item.year = series.year;
  for (const field of ['poster', 'backdrop']) {
    if (text(series[field], 2048) && /^https:\/\//i.test(series[field]) && series[field] !== stream?.url) {
      item[field] = series[field];
    }
  }
  for (const field of ['description', 'genre', 'rating', 'runtime']) {
    if (text(series[field], 4000) || Number.isFinite(series[field])) item[field] = series[field];
  }
  item.sources = [item.source];
  item.detailPaths = {};
  for (const provider of Object.keys(sources)) {
    if (film && provider !== 'streamingcommunity') continue;
    if (provider !== item.source && Array.isArray(series.sources) && series.sources.includes(provider)) item.sources.push(provider);
    const path = series.detailPaths?.[provider] || (provider === item.source && series.detailPath);
    if (validDetail(provider, path, item.type)) {
      item.detailPaths[provider] = path;
      if (provider === item.source) item.detailPath = path;
    }
  }
  const row = { number: episode.number, season: episode.season, episode: episode.episode };
  if (text(episode.title, 300)) row.title = episode.title;
  if (episode.next) row.next = { season: episode.next.season, episode: episode.next.episode };
  const clean = { source, animeKey, series: item, episode: row };
  if (!complete) {
    const url = catalogUrl(stream?.url);
    if (!(stream.format === 'mp4' && /\.mp4$/i.test(url.pathname)) &&
        !(stream.format === 'hls' && /\.m3u8$/i.test(url.pathname))) throw new Error('Formato video non valido');
    clean.stream = { url: url.href, format: stream.format };
  }
  return clean;
}

function createDownloadService({ sources, dataDir, folder, build }) {
  const enabled = Boolean(folder);
  // Le app (desktop e Android) hanno un selettore nativo; la pagina web non sceglie mai la cartella.
  const chooseFolder = enabled && (build === 'desktop' || build === 'android');
  const capabilities = { build, downloads: { enabled, chooseFolder, moveFiles: chooseFolder, offline: enabled } };
  if (!enabled) return { capabilities, handle: () => false };

  async function resolve(item) {
    if (item.source === 'catalog') {
      if (build !== 'desktop') throw new Error('Titolo non disponibile');
      const { stream } = catalogRequest(item);
      return { kind: stream.format, url: stream.url };
    }
    if (item.source === 'unity') {
      const videoId = item.version?.id || item.episode.id;
      const data = await sources.unityStreamFor(item.series.id, item.series.slug, videoId);
      const server = (data.servers || []).find(s => s.playlist);
      if (!server) throw new Error('Nessun server disponibile');
      return { kind: 'hls', url: server.playlist, markers: data.segments || [] };
    }
    const data = await sources.saturnResolveStream(item.series.slug, item.episode.number);
    if (!data.playlist) throw new Error('Nessuna sorgente video disponibile');
    return { kind: /\.(mp4|m4v)$/i.test(new URL(data.playlist).pathname) ? 'mp4' : 'hls', url: data.playlist };
  }

  const manager = createDownloadManager({
    files: nodeFiles, http: nodeHttp, decryptBlock, resolve,
    catalogRequest: build === 'desktop' ? catalogRequest : null, catalogUrl,
    settingsFile: path.join(dataDir, 'downloads.json'),
    mirrorFile: path.join(dataDir, 'downloads-index.json'),
    defaultFolder: path.resolve(folder),
  });
  const ready = manager.load().catch(error => console.error('Download non disponibili:', error.message));

  function serveFile(req, res, file) {
    let stat;
    try { stat = fs.statSync(file); } catch { stat = null; }
    if (!stat?.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      return res.end('not found');
    }
    const headers = { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream',
      'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
    const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
    if (range && (range[1] || range[2])) {
      let start = range[1] ? Number(range[1]) : stat.size - Number(range[2]);
      let end = range[1] && range[2] ? Number(range[2]) : stat.size - 1;
      start = Math.max(0, start);
      end = Math.min(end, stat.size - 1);
      if (start > end) {
        res.writeHead(416, { 'Content-Range': `bytes */${stat.size}` });
        return res.end();
      }
      res.writeHead(206, { ...headers, 'Content-Length': end - start + 1, 'Content-Range': `bytes ${start}-${end}/${stat.size}` });
      // pipeline chiude il file se il player interrompe la richiesta o se il disco sparisce.
      return pipeline(fs.createReadStream(file, { start, end }), res, () => {});
    }
    res.writeHead(200, { ...headers, 'Content-Length': stat.size });
    return pipeline(fs.createReadStream(file), res, () => {});
  }

  // Restituisce true se la richiesta riguarda i download.
  async function handle(req, res, url, { sendJson, readBody, sameOrigin }) {
    const route = url.pathname;
    const file = /^\/downloads\/([a-z0-9-]{1,120})\/([\w.]{1,32})$/.exec(route);
    if (file && (req.method === 'GET' || req.method === 'HEAD')) {
      await ready;
      const target = manager.filePath(file[1], file[2]);
      if (!target) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('not found');
      } else serveFile(req, res, target);
      return true;
    }
    if (!route.startsWith('/api/downloads')) return false;
    await ready;
    if (route === '/api/downloads' && req.method === 'GET') {
      sendJson(res, 200, await manager.list());
      return true;
    }
    if (req.method !== 'POST') return false;
    if (!sameOrigin(req, url)) {
      sendJson(res, 403, { error: 'Operazione disponibile da AnyMine.' });
      return true;
    }
    const body = await readBody(req);
    try {
      if (route === '/api/downloads') {
        const episodes = body.episodes;
        if (!Array.isArray(episodes) || !episodes.length || episodes.length > 50 || !episodes.every(validRequest)) {
          sendJson(res, 400, { error: 'Episodi non validi' });
        } else {
          episodes.forEach(episode => manager.enqueue(clean(episode)));
          sendJson(res, 200, await manager.list());
        }
      } else if (route === '/api/downloads/remove') {
        const ids = Array.isArray(body.ids) ? body.ids : [];
        if (!ids.length || ids.length > 5000 || !ids.every(id => typeof id === 'string' && /^[a-z0-9-]{1,120}$/.test(id))) {
          sendJson(res, 400, { error: 'Elenco non valido' });
        } else {
          await manager.removeMany(ids);
          sendJson(res, 200, await manager.list());
        }
      } else if (route === '/api/downloads/retry') {
        if (typeof body.id !== 'string') sendJson(res, 400, { error: 'Download non valido' });
        else {
          manager.retry(body.id);
          sendJson(res, 200, await manager.list());
        }
      } else if (route === '/api/downloads/streaming') {
        manager.setStreaming(body.active === true);
        res.writeHead(204);
        res.end();
      } else if (route === '/api/downloads/settings') {
        if (body.limitBytes !== undefined) await manager.setLimit(body.limitBytes);
        if (body.folder !== undefined) {
          if (!chooseFolder) throw Object.assign(new Error('La cartella si sceglie solo dall’app'), { statusCode: 403 });
          if (typeof body.folder !== 'string' || !path.isAbsolute(body.folder)) throw new Error('Cartella non valida');
          await manager.setFolder(path.resolve(body.folder), { move: body.move === true });
        }
        sendJson(res, 200, await manager.list());
      } else return false;
    } catch (error) {
      sendJson(res, error.statusCode || 400, { error: error.message });
    }
    return true;
  }

  async function enqueueCatalog(request) {
    if (request?.source !== 'catalog') throw new Error('Titolo non valido');
    await ready;
    return manager.enqueue(request);
  }

  return { capabilities, handle, manager, ...(build === 'desktop' && { enqueueCatalog }) };
}

module.exports = { createDownloadService, validRequest };
