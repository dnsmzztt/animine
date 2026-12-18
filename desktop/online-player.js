'use strict';

const { validDetail, parseTitle } = require('../preview-details');
const { providerOrigin, canFailover } = require('../source-domains');
const { normalize, identity } = require('../public/anymine/catalog-items');
const { focusEmbed, controlVideo, sizeVideo, isolateSurface } = require('./media-surface');
const community = 'streamingcommunity';
const euro = 'eurostreaming';
const redirects = new Set([301, 302, 303, 307, 308]);

// L'assenza del campo identifica un client precedente. Una lista vuota è
// invece una scelta esplicita e non deve mai riattivare una fonte.
function enabledProviders(type, setting) {
  const supported = type === 'film' ? [community] : [euro, community];
  if (setting === undefined) return supported;
  if (!Array.isArray(setting)) return [];
  return [...new Set(setting)].filter(id => supported.includes(id));
}

// Una Location propone solo un dominio. Non riutilizzare percorsi, parametri
// o iframe del redirect per la navigazione della nuova sessione.
function redirectOrigin(origin, location) {
  if (typeof location !== 'string' || !location || location.length > 2048) return;
  try {
    const next = providerOrigin(community, new URL(location, origin).href, true);
    if (next !== origin) return next;
  } catch { /* Il registro non deve mai ricevere una destinazione estranea. */ }
}

async function alternativeOrigin(domains, origin, location) {
  const active = domains.state[community];
  const next = active?.origin !== origin ? active : await domains.failover?.(community, origin, location);
  const verified = domains.state[community];
  if (!next?.ok || !verified?.ok || next.origin === origin || next.origin !== verified.origin) return;
  return providerOrigin(community, next.origin);
}

function findTitle(item, candidates) {
  const { lookupTitle } = require('../public/anymine/catalog-items');
  const title = normalize(lookupTitle(item));
  const matches = candidates.filter(other => other?.type === item.type && typeof other.title === 'string' &&
    normalize(lookupTitle(other)) === title);
  const exact = matches.filter(other => item.year && String(item.year) === String(other.year));
  const compatible = exact.length ? exact : matches.filter(other => !item.year || !other.year);
  const paths = new Set(compatible.map(other => other.detailPath));
  return paths.size === 1 ? [...paths][0] : undefined;
}

// Il renderer sceglie titolo, episodio e fonte. I percorsi di navigazione sono
// ricavati dalle schede verificate, mai dagli argomenti del comando di riproduzione.
async function resolveTitle(item, sources, read, { latestOnly = false, isCurrent: currentCard = () => true, signal } = {}) {
  if (!['film', 'tv'].includes(item?.type) || typeof item.title !== 'string' ||
      !item.title.trim() || item.title.length > 160) return { episodes: [], metadata: {} };
  const { lookupTitle } = require('../public/anymine/catalog-items');
  const isCurrent = () => !signal?.aborted && currentCard();
  const providers = enabledProviders(item.type, item.enabledSources)
    .filter(source => item.type === 'film' || !item.source || item.source === source);
  const details = {}, detailPaths = {};
  const pending = await Promise.all(providers.map(async source => {
    try {
      const current = await sources.domains.check(source);
      if (!current.ok || !isCurrent()) return [];
      let origin = providerOrigin(source, current.origin);
      let switched = false, outage, denied, location;
      const original = item.detailPaths?.[source];
      const sameDomain = () => sources.domains.state[source]?.origin === origin;
      async function request(path, timeout = 8500) {
        try {
          const response = await read(origin + path,
            { source, method: 'GET', maxRedirects: 0, timeout, maxBytes: 2 * 1024 * 1024, signal });
          if (source === community) {
            if ([401, 403, 429, 451].includes(response.status)) denied = true;
            if (canFailover(null, response.status)) outage = true;
            if (redirects.has(response.status)) location ||= redirectOrigin(origin, response.headers?.location);
          }
          return response;
        } catch (error) {
          if (source === community && canFailover(error)) outage = true;
          else denied = true;
          throw error;
        }
      }
      async function loadOnce(path, year) {
        const response = await request(path);
        if (!sameDomain()) return [];
        // Le pagine trasferite si ritrovano nel catalogo, senza seguire redirect.
        if (response.status !== 200) {
          const moved = redirects.has(response.status) && (source === community || response.status !== 303);
          return moved || [404, 410].includes(response.status) ? null : [];
        }
        const detail = parseTitle(source, response.text, origin, path, item.type);
        if (year && detail.metadata.year && String(year) !== String(detail.metadata.year)) return null;
        details[source] = detail;
        if (source === community) detailPaths[source] = path;
        const episodes = [...detail.episodes];
        if (source === community && item.type === 'tv' && detail.seasonPaths?.length) {
          // Una pagina per stagione. Non seguire link arbitrari e non trattenere
          // le puntate già trovate se una delle altre stagioni non risponde.
          const base = path.replace(/\/season-\d+$/, '');
          const remaining = [...new Set(detail.seasonPaths)]
            .filter(part => typeof part === 'string' && part.startsWith(base + '/season-') &&
              part !== path && validDetail(source, part, 'tv'))
            .map(part => ({ path: part, season: Number(part.split('-').at(-1)) }))
            .filter(part => Number.isSafeInteger(part.season) && part.season > 0)
            .sort((a, b) => b.season - a.season).slice(0, 100);
          if (latestOnly) {
            const last = episodes.reduce((n, row) => Math.max(n, row.season), 0);
            remaining.length = remaining[0]?.season > last ? 1 : 0;
          }
          const deadline = Date.now() + 6000;
          async function worker() {
            while (remaining.length && sameDomain() && isCurrent() && Date.now() < deadline) {
              if (!switched && !denied && (outage || location)) return;
              const part = remaining.shift();
              try {
                const page = await request(part.path, Math.max(1, deadline - Date.now()));
                if (page.status !== 200 || !sameDomain()) continue;
                const more = parseTitle(source, page.text, origin, part.path, 'tv');
                episodes.push(...more.episodes.filter(row => row.season === part.season));
              } catch { /* Una stagione assente non rende inutilizzabile l'intera serie. */ }
            }
          }
          await Promise.all(Array.from({ length: Math.min(3, remaining.length) }, worker));
          if (!sameDomain()) return [];
        }
        return episodes.length ? episodes.map(row => ({ ...row, source, origin })) : null;
      }
      async function load(path, year) {
        // Tutte le stagioni devono provenire dalla stessa origine. Attendi
        // i worker prima di decidere se ritentare la scheda una sola volta.
        for (;;) {
          outage = denied = false;
          location = undefined;
          const rows = sameDomain() && isCurrent() ? await loadOnce(path, year).catch(() => []) : [];
          if (!isCurrent()) return [];
          if (source === community && !switched && !denied && (outage || location || !sameDomain())) {
            const next = await alternativeOrigin(sources.domains, origin, location).catch(() => null);
            if (next && isCurrent()) {
              switched = true;
              origin = next;
              delete details[source];
              delete detailPaths[source];
              continue;
            }
          }
          if (sameDomain()) return rows;
          delete details[source];
          delete detailPaths[source];
          return [];
        }
      }
      if (validDetail(source, original, item.type)) {
        // Il percorso identificato dalla fonte prevale sull'anno di uscita locale.
        // Per una scheda trovata per nome verifichiamo invece anche l'anno.
        const rows = await load(original);
        if (rows) return rows;
      }
      return { source, original, load, sameDomain };
    } catch { return []; }
  }));
  // La scheda già nota può fornire l'anno assente nei risultati WordPress.
  // Una sola ricerca per fonte, senza rifare la richiesta allo stesso percorso.
  const year = item.year || details[community]?.metadata.year || details[euro]?.metadata.year;
  const lists = await Promise.all(pending.map(async result => {
    if (Array.isArray(result)) return result;
    const { source, original, load, sameDomain } = result;
    if (!isCurrent() || (source !== community && !sameDomain())) return [];
    try {
      const batch = await sources.browse({ source, q: lookupTitle(item), type: item.type });
      const path = findTitle({ ...item, year }, batch.items);
      if (path === original || !validDetail(source, path, item.type)) return [];
      return await load(path, year) || [];
    } catch { return []; }
  }));
  const rows = new Map();
  for (const { season, episode, title, source, target, origin, mediaId } of lists.flat()) {
    const key = season + ':' + episode;
    if (!rows.has(key)) rows.set(key, { season, episode, title, targets: {} });
    const row = rows.get(key);
    if (!row.title || /^Episodio \d+$/.test(row.title)) row.title = title;
    row.targets[source] = source === community ? { target, origin, mediaId } : { target, origin };
  }
  const metadata = {};
  for (const source of [euro, community]) {
    for (const [field, value] of Object.entries(details[source]?.metadata || {})) {
      if (value == null || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && !value.length)) continue;
      if (field === 'description' && metadata.description) {
        const truncated = text => /(?:…|\.{3})\s*$/.test(text);
        if (truncated(value) !== truncated(metadata.description) ? truncated(value) : value.length <= metadata.description.length) continue;
      }
      metadata[field] = value;
    }
  }
  return {
    episodes: [...rows.values()].sort((a, b) => a.season - b.season || a.episode - b.episode),
    metadata, detailPaths,
  };
}

async function resolveEpisodes(...args) {
  return (await resolveTitle(...args)).episodes;
}

function safePage(value, source, target) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
    if (source === euro) return (url.href === target && /^https:\/\/uprot\.net\/msf\/[a-zA-Z0-9]+$/.test(target));
    return source === community && value === target && providerOrigin(community, url.origin) === url.origin &&
      /^\/it\/watch\/[1-9]\d{0,14}(?:\?e=[1-9]\d{0,14})?$/.test(url.pathname + url.search) && !url.hash;
  } catch { return false; }
}

// I redirect di MaxStream sono validi solo in quest'ordine, a partire dal
// link pubblicato sulla scheda. L'iframe deve riferirsi alla stessa puntata.
function euroRoute(target) {
  let page = safePage(target, euro, target) ? target : null;
  let mediaId, expectedReturn;
  return {
    redirect(url) {
      if (!page || typeof url !== 'string') return false;
      if (page === target) {
        if (!/^https:\/\/maxstream\.video\/[a-zA-Z0-9]{8}\/[a-zA-Z0-9]{32}\/(?:[a-zA-Z0-9]{32}|[a-zA-Z0-9]{59})$/.test(url)) return false;
      } else if (expectedReturn) {
        if (url !== expectedReturn) return false;
        expectedReturn = null;
      } else {
        if (mediaId) return false;
        const legacy = /^https:\/\/maxthu741\.site\/freeswatc3e\/([a-zA-Z0-9]{12})\/[a-zA-Z0-9]{12}\/[a-zA-Z0-9]{32}$/.exec(url);
        const relay = /^https:\/\/maxf221\.website\/freeswatc3e\/([a-zA-Z0-9]{12})\/([a-zA-Z0-9]{12})\/([a-zA-Z0-9_-]{86}==)$/.exec(url);
        if (!legacy && !relay) return false;
        mediaId = (legacy || relay)[1];
        // Il relay può incorporare direttamente il lettore o tornare a MaxStream
        // scambiando i due identificativi e conservando il token.
        if (relay) expectedReturn = 'https://maxstream.video/videostreax/' + relay[2] + '/' + mediaId + '/' + relay[3];
      }
      page = url;
      return true;
    },
    page: url => !!page && url === page,
    media: url => !!mediaId && /^https:\/\/maxstream\.video\/[a-zA-Z0-9]{8}\/([a-zA-Z0-9]{12})$/.exec(url)?.[1] === mediaId,
  };
}

function positionView(win, view, rect) {
  if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) return;
  const [width, height] = win.getContentSize();
  const scale = win.webContents.getZoomFactor();
  const x = Math.max(0, Math.round(scale * rect.x));
  const y = Math.max(0, Math.round(scale * rect.y));
  const w = Math.min(width - x, Math.round(scale * rect.width));
  const h = Math.min(height - y, Math.round(scale * rect.height));
  if (w <= 0 || h <= 0) return;
  view.setBounds({ x, y, width: w, height: h });
  const area = rect.viewport;
  if (!area || ![area.x, area.y, area.width, area.height].every(Number.isFinite) ||
      area.width <= 0 || area.height <= 0 || area.width > 2 * width / scale || area.height > 2 * height / scale) return;
  const zoom = view.webContents.getZoomFactor();
  return { left: (Math.round(area.x * scale) - x) / zoom, top: (Math.round(area.y * scale) - y) / zoom,
    width: Math.round(area.width * scale) / zoom, height: Math.round(area.height * scale) / zoom };
}

// I due iframe pubblicati dal sito devono appartenere al titolo e alla
// puntata scelti. La sessione del lettore resta nel processo desktop.
function communityRoute(target, mediaId) {
  if (!safePage(target, community, target) || !Number.isSafeInteger(mediaId) || mediaId <= 0) return null;
  const page = new URL(target);
  const episode = page.searchParams.get('e');
  const path = page.pathname.replace('/watch/', '/iframe/');
  function wrapper(value) {
    try {
      const url = new URL(value);
      if (url.origin !== page.origin || url.pathname !== path || url.username || url.password || url.hash) return false;
      if (!episode) return !url.search;
      return url.searchParams.get('episode_id') === episode && url.searchParams.getAll('episode_id').length === 1 &&
        url.searchParams.getAll('next_episode').length <= 1 &&
        [...url.searchParams].every(([key, val]) => key === 'episode_id' || (key === 'next_episode' && /^[01]$/.test(val)));
    } catch { return false; }
  }
  function media(value) {
    try {
      const url = new URL(value);
      return url.origin === 'https://vixcloud.cc' && url.pathname === '/embed/' + mediaId &&
        !url.username && !url.password && !url.hash;
    } catch { return false; }
  }
  return { page: value => value === target, wrapper, media };
}

// Solo file pubblici esplicitamente dichiarati dal video della stessa origine.
// URL firmati, blob, richieste con cookie e lettori gestiti dalla fonte restano isolati.
function publicStream(value, frameUrl) {
  try {
    const url = require('../downloads/node').catalogUrl(value, new URL(frameUrl).origin);
    if (/\.mp4$/i.test(url.pathname)) return { url: url.href, format: 'mp4' };
    if (/\.m3u8$/i.test(url.pathname)) return { url: url.href, format: 'hls' };
  } catch { /* Il lettore integrato della fonte può ancora gestire il video. */ }
}

// Dopo un clic dell'utente avvia esclusivamente il video identificato nel
// lettore verificato. Se il primo comando precede l'inizializzazione della UI,
// un secondo tentativo è consentito solo mentre il video è ancora in pausa.
function startMedia(maxStream) {
  const selector = maxStream ? 'video#vjsplayer_html5_api.vjs-tech' : 'video.jw-video';
  const videos = document.querySelectorAll(selector);
  if (videos.length !== 1) return 'waiting';
  const video = videos[0];
  if (video.error) return 'error';
  if (!video.paused || video.ended) return 'running';
  if (video.loop ||
      /(?:^|[\s_-])(?:ads?|advertisement|preroll|promo|trailer|preview)(?:$|[\s_-])/i.test(video.id + ' ' + video.className) ||
      video.closest('[data-ad-slot],[data-ad="true"],[data-promo],.ima-ad-container,.vjs-ad-playing,.jw-flag-ads,.preroll,.ad-container')) return 'waiting';
  const button = maxStream && video.closest('.video-js')?.querySelector('button.vjs-big-play-button');
  if (button && !button.disabled && button.getClientRects().length && !button.closest('a,form')) {
    button.click();
  } else {
    if (!video.currentSrc && !video.src && !video.querySelector('source[src]')) return 'waiting';
    try { video.play()?.catch(() => {}); } catch { return 'waiting'; }
  }
  return 'requested';
}

function declaredSource(maxStream) {
  const videos = document.querySelectorAll(maxStream ? 'video#vjsplayer_html5_api.vjs-tech' : 'video.jw-video');
  if (videos.length !== 1) return null;
  const video = videos[0];
  if (video.error || video.loop ||
      /(?:^|[\s_-])(?:ads?|advertisement|preroll|promo|trailer|preview)(?:$|[\s_-])/i.test(video.id + ' ' + video.className) ||
      video.closest('[data-ad-slot],[data-ad="true"],[data-promo],.ima-ad-container,.vjs-ad-playing,.jw-flag-ads,.preroll,.ad-container') ||
      video.currentSrc?.startsWith('blob:') || (Number.isFinite(video.duration) && video.duration < 60)) return null;
  const src = video.getAttribute('src') || video.querySelector('source[src]')?.getAttribute('src');
  if (!src || /[\s\\?#]/.test(src) || /^(?:https:)?\/\/[^/]*[:@]/i.test(src) || video.mediaKeys || video.crossOrigin === 'use-credentials') return null;
  const url = new URL(src, location.href);
  if (url.protocol !== 'https:' || url.origin !== location.origin || url.search || url.hash || url.password || url.username) return null;
  if (!/\.(?:m3u8|mp4)$/i.test(url.pathname)) return null;
  video.pause();
  return url.href;
}

function sanitizeMedia(data) {
  if (!data || !Number.isFinite(data.duration) || data.duration < 60 || data.duration > 86400 ||
      !Number.isFinite(data.position) || data.position < 0 || data.position > data.duration ||
      !Number.isFinite(data.volume) || data.volume < 0 || data.volume > 1) return null;
  return { position: data.position, duration: data.duration, paused: !!data.paused,
    seeking: !!data.seeking, completed: !!data.completed, volume: data.volume, muted: !!data.muted };
}

function validControl(command) {
  if (!command || !Number.isSafeInteger(command.id) || !Number.isSafeInteger(command.attempt)) return false;
  if (command.action === 'fallback') {
    const { position, duration } = command;
    return (position === undefined && duration === undefined) ||
      (Number.isFinite(position) && Number.isFinite(duration) && duration >= 60 && duration <= 86400 &&
        position > 0 && position < duration);
  }
  if (['toggle', 'mute', 'pause', 'play'].includes(command.action)) return true;
  if (command.action === 'speed') return [0.75, 1, 1.25, 1.5, 2].includes(command.value);
  return ['seek', 'volume'].includes(command.action) && Number.isFinite(command.value) &&
    command.value >= 0 && command.value <= (command.action === 'seek' ? 86400 : 1);
}

// La verifica dei preferiti non crea una scheda video né invalida quella aperta.
async function latestEpisode(item, sources, read, signal) {
  if (item?.type !== 'tv') return null;
  const available = enabledProviders('tv', item.enabledSources).filter(source => {
    // Con le preferenze attuali si può ritrovare per nome una serie salvata
    // soltanto su una fonte che nel frattempo è stata disattivata.
    if (item.enabledSources !== undefined || validDetail(source, item.detailPaths?.[source], 'tv')) return true;
    const migrated = item.source === community || (Array.isArray(item.sources) && item.sources.includes(community));
    return source === community && migrated && !item.detailPaths?.[community];
  });
  if (!available.length) return null;
  const { episodes } = await resolveTitle({ type: 'tv', title: item.title, year: item.year,
    enabledSources: available, detailPaths: item.detailPaths }, sources, read, { latestOnly: true, signal });
  if (!episodes.length) return null;
  const { season, episode } = episodes.at(-1);
  return { season, episode };
}

// Solo una sorgente pubblica già risolta dalla sessione può entrare in coda.
// Dal renderer arrivano esclusivamente gli identificativi della selezione.
function catalogRequest(card, selected) {
  if (!card || !selected || card.id !== selected.id || !selected.stream) return null;
  const { row, source } = selected;
  const stream = publicStream(selected.stream.url, selected.frameUrl);
  const index = card.episodes.indexOf(row);
  if (index < 0 || !row.targets[source] || !stream) return null;
  const { title, type, year, poster, detailPaths } = card.item;
  const series = { source, type, title, detailPaths: {}, sources: Object.keys(row.targets) };
  if (typeof year === 'string' || Number.isFinite(year)) series.year = year;
  if (typeof poster === 'string' && /^https:\/\//.test(poster) && poster.length < 2000) series.poster = poster;
  for (const key of series.sources) {
    if (validDetail(key, detailPaths?.[key], type)) series.detailPaths[key] = detailPaths[key];
  }
  const next = card.episodes[index + 1];
  const episode = { season: row.season, episode: row.episode, title: row.title, number: row.season + '.' + row.episode };
  if (next) episode.next = { season: next.season, episode: next.episode };
  return { source: 'catalog', animeKey: 'catalog:' + identity(series), series, episode, stream };
}

function attachOnline(win, origin, sources, read, downloads) {
  const { session, WebContentsView, screen } = require('electron');
  const owner = win.webContents;
  const isolated = session.fromPartition('anymine-viewer', { cache: false });
  isolated.setPermissionCheckHandler(() => false);
  isolated.setPermissionRequestHandler((_contents, _permission, done) => done(false));
  isolated.on('will-download', event => event.preventDefault());
  let revision = 0, card, active, playback;
  isolated.webRequest.onBeforeRequest(({ url, resourceType, webContentsId }, done) => {
    const allowed = /^(?:https:|blob:|data:|about:blank)/i.test(url);
    // Ammetti solo gli iframe che corrispondono al titolo e alla puntata scelti.
    const extraFrame = resourceType === 'subFrame' && url !== 'about:blank' &&
      (!active || active.view.webContents.id !== webContentsId || !active.permitFrame?.(url));
    done({ cancel: !allowed || extraFrame });
  });
  const trusted = event => event.sender === owner && event.senderFrame === owner.mainFrame &&
    new URL(event.senderFrame.url).origin === origin;
  function stop() {
    playback?.controller.abort();
    playback = null;
    detach();
  }
  function detach() {
    if (!active) return;
    const old = active;
    active = null;
    clearTimeout(old.timeout);
    clearTimeout(old.click);
    clearInterval(old.interval);
    if (old.attached) win.contentView.removeChildView(old.view);
    if (!old.view.webContents.isDestroyed()) old.view.webContents.close({ waitForBeforeUnload: false });
  }
  function handle(name, callback) {
    owner.ipc.handle('viewer:' + name, (event, arg) => {
      if (!trusted(event)) throw new Error('Accesso non disponibile.');
      return callback(arg);
    });
  }
  // Le letture di una scheda e dei preferiti possono sopravvivere al cambio
  // delle preferenze. Annulla solo quelle che usano una fonte appena spenta.
  const pendingReads = new Set();
  async function trackedRead(item, run) {
    const type = item?.type;
    const request = { type, providers: enabledProviders(type, item?.enabledSources), controller: new AbortController() };
    pendingReads.add(request);
    try {
      const result = await run(request.controller.signal);
      return request.controller.signal.aborted ? null : result;
    } finally { pendingReads.delete(request); }
  }
  handle('latest', item => trackedRead(item, signal => latestEpisode(item, sources, read, signal)));
  handle('download', async selection => {
    if (!active || !downloads?.enqueueCatalog || selection?.id !== active.id ||
        selection?.attempt !== active.attempt) return false;
    const request = catalogRequest(card, active);
    if (!request) return false;
    await downloads.enqueueCatalog(request);
    return true;
  });
  handle('details', async item => {
    const id = ++revision;
    card = null;
    stop();
    const result = await trackedRead(item, signal => resolveTitle(item, sources, read,
      { signal, isCurrent: () => id === revision && !owner.isDestroyed() }));
    if (!result || id !== revision || owner.isDestroyed()) return null;
    const { episodes, metadata, detailPaths } = result;
    card = { id, episodes, type: item?.type, item: { ...item, poster: metadata.poster || item?.poster,
      detailPaths: { ...item?.detailPaths, ...detailPaths } } };
    return { id, metadata, episodes: episodes.map(({ season, episode, title, targets }) =>
      ({ season, episode, title, sources: Object.keys(targets) })) };
  });
  // Il fullscreen appartiene alla finestra dell'app, anche con una superficie
  // video separata. I comandi del video non spostano il fullscreen tra documenti.
  const setFullscreen = require('./player-fullscreen').createPlayerFullscreen(win, enabled => {
    if (!owner.isDestroyed()) owner.send('viewer:fullscreen', enabled);
  });
  handle('fullscreen', enabled => {
    // Anche i download usano la finestra principale, senza una vista remota attiva.
    if (typeof enabled !== 'boolean') return false;
    return setFullscreen(enabled);
  });
  owner.on('did-start-navigation', (_event, _url, same, main) => {
    if (main && !same) setFullscreen(false);
  });
  owner.on('render-process-gone', () => setFullscreen(false));
  handle('stop', options => {
    const type = options?.sourceType;
    if (['tv', 'film'].includes(type) && Array.isArray(options.enabledSources)) {
      const enabled = enabledProviders(type, options.enabledSources);
      for (const request of pendingReads) {
        if (request.type === type && request.providers.some(id => !enabled.includes(id))) request.controller.abort();
      }
      if (playback?.card.type === type && !enabled.includes(playback.selection.source)) stop();
      return;
    }
    if (options?.keepFullscreen !== true) setFullscreen(false);
    stop();
  });
  owner.ipc.on('viewer:resize', (event, rect) => {
    if (!trusted(event) || !playback) return;
    playback.bounds = rect;
    active?.resize(rect);
  });
  win.on('close', stop);
  owner.on('did-start-navigation', (_event, _url, same, main) => { if (main && !same) stop(); });
  owner.on('render-process-gone', stop);

  handle('control', command => {
    if (!active || !validControl(command) || command.id !== active.id || command.attempt !== active.attempt) return false;
    return active.control(command.action, command.value, command);
  });

  handle('play', selection => {
    const { id, season, episode, source, attempt, bounds } = selection || {};
    if (!card || card.id !== id || !Number.isSafeInteger(attempt) ||
        !enabledProviders(card.type, selection.enabledSources).includes(source)) return false;
    const row = card.episodes.find(row => row.season === season && row.episode === episode);
    const destination = row?.targets[source];
    if (!destination || !safePage(destination.target, source, destination.target)) return false;
    const changed = sources.domains.state[source]?.origin !== destination.origin;
    if (changed && source !== community) return false;
    stop();
    const job = playback = { selection, row, card, bounds, switched: false, controller: new AbortController() };
    if (!changed) return openView(job, destination);
    void recover(job);
    return true;
  });

  // La verifica può finire dopo Stop, una nuova scheda o la scelta di un'altra
  // puntata. In tal caso la vecchia operazione non deve ricreare alcuna vista.
  async function recover(job, location) {
    const { id, attempt } = job.selection;
    const current = () => job === playback && job.card === card && !owner.isDestroyed();
    if (!current() || job.switched) return;
    job.switched = true;
    detach();
    try {
      const previous = job.row.targets[community];
      const next = await alternativeOrigin(sources.domains, previous.origin, location);
      if (!current()) return;
      const { type, detailPaths } = card.item;
      const original = detailPaths[community];
      if (next && validDetail(community, original, type)) {
        const base = original.replace(/\/season-\d+$/, '');
        const bySeason = type === 'tv' && (job.row.season > 1 || original !== base);
        const path = bySeason ? base + '/season-' + job.row.season : base;
        const response = await read(next + path, { source: community, method: 'GET', maxRedirects: 0,
          timeout: 8500, maxBytes: 2 * 1024 * 1024, signal: job.controller.signal });
        if (!current()) return;
        const state = sources.domains.state[community];
        if (response.status === 200 && state?.ok && state.origin === next) {
          const detail = parseTitle(community, response.text, next, path, type);
          const match = detail.episodes.find(row => row.season === job.row.season && row.episode === job.row.episode);
          const old = new URL(previous.target);
          if (match && match.target === next + old.pathname + old.search && communityRoute(match.target, match.mediaId)) {
            const destination = { target: match.target, mediaId: match.mediaId, origin: next };
            job.row.targets[community] = destination;
            if (openView(job, destination)) return;
          }
        }
      }
    } catch { /* Il tentativo sulla fonte alternativa è unico. */ }
    if (!current()) return;
    owner.send('viewer:state', { id, attempt, kind: 'failed' });
    stop();
  }

  function openView(job, destination) {
    const { row, selection, bounds } = job;
    const { id, source, attempt } = selection;
    const { target } = destination;
    if (!safePage(target, source, target)) return false;
    const maxStream = source === euro;
    const route = maxStream ? euroRoute(target) : communityRoute(target, destination.mediaId);
    if (!route) return false;
    const view = new WebContentsView({ webPreferences: {
      session: isolated, nodeIntegration: false, sandbox: true, contextIsolation: true, webSecurity: true,
      navigateOnDragDrop: false, webviewTag: false, devTools: false, backgroundThrottling: false,
    } });
    const wc = view.webContents;
    const current = active = { view, id, attempt, row, source, attached: false, control, resize };
    const matches = route.media;
    let mediaRequested = false, aborted = false;
    current.permitFrame = url => {
      if (matches(url)) { mediaRequested = true; return true; }
      return !!route.wrapper?.(url);
    };
    const matchesPage = route.page;
    const alive = () => current === active && !owner.isDestroyed() && !wc.isDestroyed();
    const send = (kind, data = {}) => {
      if (alive()) owner.send('viewer:state', { id, attempt, kind, ...data });
    };
    const fail = () => {
      if (current !== active) return;
      send('failed');
      stop();
    };
    const retrySource = location => {
      if (!alive()) return;
      if (maxStream || job.switched || mediaRequested || aborted || started || direct) return fail();
      void recover(job, location);
    };
    const hide = () => {
      if (current.attached) {
        win.contentView.removeChildView(view);
        if (!wc.isDestroyed()) wc.setAudioMuted(true);
      }
      current.attached = false;
    };
    function show() {
      if (!alive() || current.attached) return;
      win.contentView.addChildView(view);
      current.attached = true;
      wc.setAudioMuted(false);
      owner.focus();
    }
    let reading = false, started = false, triedDirect = false, direct = false;
    let currentFrame, requests = 0, retryAt = 0, lastPosition = -1, resumeFromDirect = false;
    let resume = Number.isFinite(selection.position) && selection.position > 0 ? selection.position : 0;
    let expected = Number.isFinite(selection.duration) ? selection.duration : 0;
    view.setBackgroundColor('#000000');
    wc.setAudioMuted(true);
    let viewport;
    function resize(rect) {
      view.setVisible(rect?.hidden !== true);
      if (rect?.hidden) return;
      viewport = positionView(win, view, rect);
      if (currentFrame && matches(currentFrame.url) && !direct) {
        const code = '(' + sizeVideo + ')(' + JSON.stringify(viewport || null) + ')';
        currentFrame.executeJavaScript(code).catch(() => {});
      }
    }
    resize(bounds);
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-attach-webview', event => event.preventDefault());
    for (const event of ['will-navigate', 'will-redirect']) {
      wc.on(event, e => {
        if (!maxStream && event === 'will-redirect' && (e.isMainFrame !== false || route.wrapper(e.frame?.url))) {
          const location = redirectOrigin(destination.origin, e.url);
          if (location) {
            e.preventDefault();
            return retrySource(location);
          }
        }
        if (e.isMainFrame === false) return;
        const allowed = maxStream && event === 'will-redirect' ? route.redirect(e.url) : matchesPage(e.url);
        if (!allowed) {
          e.preventDefault();
          if (!started) queueMicrotask(fail);
        }
      });
    }
    let lastActivity = 0, cursor = screen.getCursorScreenPoint();
    wc.on('before-mouse-event', (event, mouse) => {
      // La superficie video non inoltra mai clic alla pagina della fonte.
      event.preventDefault();
      if (mouse.type === 'mouseMove' && Date.now() - lastActivity > 180) {
        // Un resize della superficie genera anche movimenti a cursore fermo.
        const point = screen.getCursorScreenPoint();
        if (point.x === cursor.x && point.y === cursor.y) return;
        cursor = point;
        lastActivity = Date.now();
        send('activity');
      }
      if (mouse.type === 'mouseDown' && mouse.button === 'left' && current.attached) {
        owner.focus();
        clearTimeout(current.click);
        if (mouse.clickCount === 2) send('key', { key: 'f' });
        else current.click = setTimeout(() => send('key', { key: ' ' }), 280);
      }
    });
    wc.on('before-input-event', (event, input) => {
      if (input.type !== 'keyDown' || input.isAutoRepeat || input.control || input.meta || input.alt) return;
      if (['Escape', 'BrowserBack', ' ', 'k', 'K', 'f', 'F', 'm', 'M', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'MediaPlayPause'].includes(input.key)) {
        event.preventDefault();
        owner.focus();
        send('key', { key: input.key });
      }
    });
    wc.on('render-process-gone', fail);
    wc.on('did-fail-load', (_event, code, message, url, main) => {
      if (direct || !alive()) return;
      const provider = main ? !url || matchesPage(url) : route.wrapper?.(url);
      if (code === -3) {
        if (provider) aborted = true;
        return;
      }
      if (!maxStream && provider && canFailover({ code, message })) return retrySource();
      if (main || matches(url) || provider) fail();
    });
    wc.on('did-start-navigation', event => {
      // Un iframe secondario che si aggiorna non deve sganciare il video in corso.
      if (!event.isSameDocument && !direct && (event.isMainFrame || (currentFrame && event.frame === currentFrame))) {
        hide();
        currentFrame = null;
      }
    });
    wc.on('did-frame-navigate', (_event, url, status, _msg, main) => {
      if (direct || !alive()) return;
      if (main && !matchesPage(url)) return fail();
      if (!main && matches(url)) mediaRequested = true;
      if (!maxStream && (main || route.wrapper(url)) && canFailover(null, status)) return retrySource();
      if (status >= 400 && (main || matches(url) || route.wrapper?.(url))) fail();
    });

    function run(frame, action, value) {
      // I valori passati al frame sono soltanto operazioni note e numeri.
      const args = [action, value, resume, expected, maxStream, resumeFromDirect].map(v => JSON.stringify(v ?? null)).join(',');
      const code = '(() => { const result = (' + controlVideo + ')(' + args + ');' +
        'if (result && !result.error) { if (!(' + isolateSurface + ')("video[data-anymine-video]")) return null;' +
        '(' + sizeVideo + ')(' + JSON.stringify(viewport || null) + '); } return result; })()';
      return frame.executeJavaScript(code, action !== 'state');
    }
    function report(data) {
      const media = sanitizeMedia(data);
      if (!media || !alive()) return false;
      clearTimeout(current.timeout);
      current.timeout = null;
      if (!started) {
        started = true;
        resume = 0;
        resumeFromDirect = false;
        clearInterval(current.interval);
        current.interval = setInterval(tick, 400);
        send('ready');
      }
      show();
      send('media', media);
      if (!media.seeking && media.position && (media.position !== lastPosition || media.completed) &&
          (media.completed || media.paused || lastPosition < 0 || Math.abs(media.position - lastPosition) >= 3)) {
        send('progress', { position: media.position, duration: media.duration, completed: media.completed });
        lastPosition = media.position;
      }
      return true;
    }
    async function control(action, value, command) {
      if (action === 'fallback' && direct) {
        if (command.position !== undefined) {
          resume = command.position;
          expected = command.duration;
          resumeFromDirect = true;
        }
        requests = retryAt = 0;
        current.stream = null;
        direct = false;
        current.timeout = setTimeout(fail, 15000);
        void tick();
        return true;
      }
      if (!started || direct || !currentFrame || !matches(currentFrame.url)) return false;
      try {
        const state = await run(currentFrame, action, value);
        return report(state);
      } catch { return false; }
    }

    // Gli iframe restano nei documenti originali. Verifica e isola ogni
    // livello, compreso quello intermedio della serie o del film.
    async function focus(frame) {
      const chain = [];
      for (let child = frame; child.parent; child = child.parent) chain.unshift(child);
      if (chain.length !== (maxStream ? 1 : 2) || chain[0].parent !== wc.mainFrame ||
          (!maxStream && !route.wrapper(chain[0].url))) return false;
      for (const child of chain) {
        const code = '(' + focusEmbed + ')(' + JSON.stringify(child.url) + ') && (' + isolateSurface + ')("iframe[data-anymine-embed]")';
        const parent = child.parent;
        if (!parent || !alive()) return false;
        const ok = parent === wc.mainFrame ? await wc.executeJavaScriptInIsolatedWorld(121, [{ code }]) :
          await parent.executeJavaScript(code);
        if (!ok) return false;
      }
      return true;
    }

    async function tick() {
      if (reading || direct || !alive() || !matchesPage(wc.mainFrame.url)) return;
      reading = true;
      try {
        const frame = wc.mainFrame.framesInSubtree.find(f => matches(f.url));
        if (!frame) {
          hide();
          if (started && !current.timeout) current.timeout = setTimeout(fail, 12000);
          return;
        }
        if (frame !== currentFrame) {
          if (!await focus(frame) || !alive() || !matches(frame.url)) return;
          currentFrame = frame;
          requests = retryAt = 0;
        }
        if (!started && requests < 2 && Date.now() >= retryAt) {
          // Un file pubblico dichiarato non deve aspettare che un secondo
          // lettore scarichi i metadati. I blob restano sempre nel documento.
          if (!triedDirect) {
            const url = await frame.executeJavaScript('(' + declaredSource + ')(' + maxStream + ')');
            if (!alive() || !matches(frame.url)) return;
            const stream = publicStream(url, frame.url);
            if (stream) {
              triedDirect = direct = true;
              wc.setAudioMuted(true);
              clearTimeout(current.timeout);
              current.stream = stream;
              current.frameUrl = new URL(frame.url).origin;
              send('stream', { ...stream, downloadable: !!downloads?.enqueueCatalog });
              return;
            }
          }
          const result = await frame.executeJavaScript('(' + startMedia + ')(' + maxStream + ')', true);
          if (!alive() || !matches(frame.url)) return;
          if (result === 'error') return fail();
          if (result === 'requested') requests++;
          retryAt = Date.now() + (result === 'requested' ? 1400 : 300);
        }
        const data = await run(frame, 'state');
        if (!alive() || !matches(frame.url)) return;
        if (data?.error) return fail();
        if (!sanitizeMedia(data)) {
          hide();
          if (started && !current.timeout) current.timeout = setTimeout(fail, 12000);
          return;
        }
        if (!started && data.paused && !data.completed && requests < 2) return;
        report(data);
      } catch { /* Il frame può essere sostituito durante una scelta di stagione. */ }
      finally { reading = false; }
    }
    // Un unico limite per pagina, eventuale secondo iframe e avvio del video.
    // Una navigazione lenta non riavvia l'attesa quando arriva il lettore.
    current.timeout = setTimeout(() => retrySource(), 15000);
    current.interval = setInterval(tick, 180);
    wc.on('did-frame-finish-load', tick);
    // Il lettore incorporato richiede il contesto della fonte. La vista nasce
    // scollegata dalla finestra e muta. Solo il video validato può essere mostrato.
    wc.loadURL(target).catch(error => {
      if (!alive() || wc.isLoadingMainFrame()) return;
      if (!maxStream && canFailover(error)) return retrySource();
      fail();
    });
    return true;
  }
}

module.exports = { attachOnline, latestEpisode, catalogRequest, resolveTitle, resolveEpisodes, findTitle, safePage, euroRoute, communityRoute, startMedia, declaredSource,
  validControl, publicStream, sanitizeMedia, positionView };
