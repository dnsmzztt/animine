'use strict';

const { validDetail, parseTitle } = require('../preview-details');
const { providerOrigin } = require('../source-domains');
const { normalize, identity } = require('../public/anymine/catalog-items');
const { focusEmbed, controlVideo, sizeVideo } = require('./media-surface');
const alta = 'altadefinizione';
const euro = 'eurostreaming';

function findTitle(item, candidates) {
  const matches = candidates.filter(other => other.type === item.type &&
    normalize(other.title) === normalize(item.title) && (!item.year || !other.year || item.year === other.year));
  const exact = matches.filter(other => item.year && item.year === other.year);
  return (exact.length === 1 ? exact[0] : matches.length === 1 ? matches[0] : undefined)?.detailPath;
}

// Il renderer sceglie titolo, episodio e fonte. I percorsi di navigazione sono
// ricavati dalle schede verificate, mai dagli argomenti del comando di riproduzione.
async function resolveTitle(item, sources, read) {
  if (!['film', 'tv'].includes(item?.type) || typeof item.title !== 'string' ||
      !item.title.trim() || item.title.length > 160) return { episodes: [], metadata: {} };
  const providers = item.type === 'film' ? [alta] :
    [euro, alta].filter(source => !item.source || item.source === source);
  const details = {};
  const lists = await Promise.all(providers.map(async source => {
    try {
      const current = await sources.domains.check(source);
      if (!current.ok) return [];
      const origin = providerOrigin(source, current.origin);
      let path = item.detailPaths?.[source];
      if (!validDetail(source, path, item.type)) {
        const batch = await sources.browse({ source, q: item.title, type: 'all' });
        path = findTitle(item, batch.items);
      }
      if (!validDetail(source, path, item.type)) return [];
      const request = source === alta ? sources.fetchText : read;
      const response = await request(origin + path, { source, method: 'GET', maxRedirects: 0, timeout: 8500, maxBytes: 2 * 1024 * 1024 });
      if (response.status !== 200 || sources.domains.state[source]?.origin !== origin) return [];
      const detail = parseTitle(source, response.text, origin, path, item.type);
      details[source] = detail;
      return detail.episodes.map(row => ({ ...row, source, origin }));
    } catch { return []; }
  }));
  const rows = new Map();
  for (const { season, episode, title, source, target, origin } of lists.flat()) {
    const key = season + ':' + episode;
    if (!rows.has(key)) rows.set(key, { season, episode, title, targets: {} });
    const row = rows.get(key);
    if (!row.title || /^Episodio \d+$/.test(row.title)) row.title = title;
    row.targets[source] = { target, origin };
  }
  return {
    episodes: [...rows.values()].sort((a, b) => a.season - b.season || a.episode - b.episode),
    metadata: { ...details[euro]?.metadata, ...details[alta]?.metadata }, embed: details[alta]?.embed,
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
    return source === alta && providerOrigin(alta, url.origin) === url.origin && url.origin + url.pathname === target;
  } catch { return false; }
}

// I redirect di MaxStream sono validi solo in quest'ordine, a partire dal
// link pubblicato sulla scheda. L'iframe deve riferirsi alla stessa puntata.
function euroRoute(target) {
  let page = safePage(target, euro, target) ? target : null;
  let mediaId;
  return {
    redirect(url) {
      if (!page || typeof url !== 'string') return false;
      if (page === target) {
        if (!/^https:\/\/maxstream\.video\/[a-zA-Z0-9]{8}\/[a-zA-Z0-9]{32}\/[a-zA-Z0-9]{59}$/.test(url)) return false;
      } else {
        const match = /^https:\/\/maxthu741\.site\/freeswatc3e\/([a-zA-Z0-9]{12})\/[a-zA-Z0-9]{12}\/[a-zA-Z0-9]{32}$/.exec(url);
        if (mediaId || !match) return false;
        mediaId = match[1];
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

// Per le stagioni caricate su richiesta, lascia selezionare la puntata al menu della fonte.
function selectEpisode(season, episode, series) {
  const root = document.querySelector('.player-embed');
  if (!root) return false;
  if (series) {
    const seasons = [...root.querySelectorAll('.seasons .dropdown-item')];
    const current = seasons.find(button => button.textContent.trim().match(/\d+$/)?.[0] === String(season));
    if (current && !current.classList.contains('active')) { current.click(); return false; }
    const choice = root.querySelector('[data-episode="' + season + '-' + episode + '"]');
    if (!choice) return false;
    if (!choice.classList.contains('active')) { choice.click(); return false; }
  }

  return true;
}

// I frame di trailer, annunci e altre puntate non possono diventare la superficie video.
function matchesMediaFrame(url, source, embed, season, episode, series) {
  if (source !== alta || !embed) return false;
  const id = /^https:\/\/v\.vidxgo\.co\/(\d{1,15})(?:\/|[?]|$)/.exec(embed)?.[1];
  const match = /^https:\/\/v\.vidxgo\.co\/(\d{1,15})(?:\/(\d+)\/(\d+))?(?:\?se=[01])?$/.exec(url);
  return !!match && match[1] === id && (series
    ? Number(match[2]) === season && Number(match[3]) === episode
    : !match[2]);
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

// La richiesta di visione esplicita avvia il normale pulsante Play del
// lettore. Non azionare link, modali, verifiche o altri controlli della pagina.
function startMedia(maxStream) {
  const video = document.querySelector(maxStream ? 'video#vjsplayer_html5_api.vjs-tech' : 'video#video');
  if (maxStream && (!video || document.readyState !== 'complete')) return 'waiting';
  if (!video || !video.paused || video.readyState > 0) return false;
  const play = maxStream ? video.closest('.video-js')?.querySelector('button.vjs-big-play-button') :
    document.querySelector('button.btn-play');
  if (!play) return maxStream ? 'waiting' : false;
  if (play.disabled || !play.getClientRects().length || play.closest('a,form')) return 'waiting';
  play.click();
  return true;
}

function declaredSource() {
  const videos = document.querySelectorAll('video[data-anymine-video]');
  if (videos.length !== 1) return null;
  const video = videos[0];
  const src = video.getAttribute('src') || video.querySelector('source[src]')?.getAttribute('src');
  if (!src || /[\s\\?#]/.test(src) || /^(?:https:)?\/\/[^/]*[:@]/i.test(src) || video.mediaKeys || video.crossOrigin === 'use-credentials') return null;
  const url = new URL(src, location.href);
  if (url.origin !== location.origin || url.search || url.hash || url.password || url.username) return null;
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
  if (['toggle', 'mute', 'fallback', 'pause', 'play'].includes(command.action)) return true;
  if (command.action === 'speed') return [0.75, 1, 1.25, 1.5, 2].includes(command.value);
  return ['seek', 'volume'].includes(command.action) && Number.isFinite(command.value) &&
    command.value >= 0 && command.value <= (command.action === 'seek' ? 86400 : 1);
}

// La verifica dei preferiti non crea una scheda video né invalida quella aperta.
async function latestEpisode(item, sources, read) {
  if (item?.type !== 'tv') return null;
  const available = [euro, alta].filter(source => validDetail(source, item.detailPaths?.[source], 'tv'));
  if (!available.length) return null;
  const { episodes } = await resolveTitle({ type: 'tv', title: item.title, year: item.year,
    source: available.length === 1 ? available[0] : undefined, detailPaths: item.detailPaths }, sources, read);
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
  isolated.webRequest.onBeforeRequest(({ url }, done) => {
    // Le pagine del lettore non devono poter interrogare il server locale dell'app.
    done({ cancel: !/^(?:https:|blob:|data:|about:blank)/i.test(url) });
  });
  let revision = 0, card, active;
  const trusted = event => event.sender === owner && event.senderFrame === owner.mainFrame &&
    new URL(event.senderFrame.url).origin === origin;
  function stop() {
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
  handle('latest', item => latestEpisode(item, sources, read));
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
    const { episodes, metadata, embed } = await resolveTitle(item, sources, read);
    if (id !== revision || owner.isDestroyed()) return null;
    card = { id, episodes, embed, type: item?.type, item: { ...item, poster: metadata.poster || item?.poster } };
    return { id, metadata, episodes: episodes.map(({ season, episode, title, targets }) =>
      ({ season, episode, title, sources: Object.keys(targets) })) };
  });
  // Il fullscreen appartiene alla finestra dell'app, anche con una superficie
  // video separata. I comandi del video non spostano il fullscreen tra documenti.
  const setFullscreen = require('./player-fullscreen').createPlayerFullscreen(win, enabled => {
    if (!owner.isDestroyed()) owner.send('viewer:fullscreen', enabled);
  });
  handle('fullscreen', enabled => {
    if (typeof enabled !== 'boolean' || (enabled && !active)) return false;
    return setFullscreen(enabled);
  });
  owner.on('did-start-navigation', (_event, _url, same, main) => {
    if (main && !same) setFullscreen(false);
  });
  owner.on('render-process-gone', () => setFullscreen(false));
  handle('stop', options => {
    if (options?.keepFullscreen !== true) setFullscreen(false);
    stop();
  });
  owner.ipc.on('viewer:resize', (event, rect) => { if (trusted(event) && active) active.resize(rect); });
  win.on('close', stop);
  owner.on('did-start-navigation', (_event, _url, same, main) => { if (main && !same) stop(); });
  owner.on('render-process-gone', stop);

  handle('control', command => {
    if (!active || !validControl(command) || command.id !== active.id || command.attempt !== active.attempt) return false;
    return active.control(command.action, command.value);
  });

  handle('play', selection => {
    const { id, season, episode, source, attempt, bounds } = selection || {};
    if (!card || card.id !== id || ![alta, euro].includes(source) || !Number.isSafeInteger(attempt)) return false;
    const row = card.episodes.find(row => row.season === season && row.episode === episode);
    const destination = row?.targets[source];
    if (!destination || sources.domains.state[source]?.origin !== destination.origin) return false;
    const { target } = destination;
    if (!safePage(target, source, target)) return false;
    stop();
    const view = new WebContentsView({ webPreferences: {
      session: isolated, nodeIntegration: false, sandbox: true, contextIsolation: true, webSecurity: true,
      navigateOnDragDrop: false, webviewTag: false, devTools: false, backgroundThrottling: false,
    } });
    const wc = view.webContents;
    const current = active = { view, id, attempt, row, source, attached: false, control, resize };
    const series = card.type === 'tv';
    const embed = card.embed;
    const route = source === euro ? euroRoute(target) : null;
    const matches = url => route ? route.media(url) : matchesMediaFrame(url, source, embed, season, episode, series);
    const matchesPage = url => route ? route.page(url) : safePage(url, source, target);
    const alive = () => current === active && !owner.isDestroyed() && !wc.isDestroyed();
    const send = (kind, data = {}) => {
      if (alive()) owner.send('viewer:state', { id, attempt, kind, ...data });
    };
    const fail = () => {
      if (current !== active) return;
      send('failed');
      stop();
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
    let selected = source === euro;
    let reading = false, started = false, triedDirect = false, direct = false;
    let currentFrame, requestedFrame, lastPosition = -1, frameReadyAt = 0;
    let resume = Number.isFinite(selection.position) && selection.position > 0 ? selection.position : 0;
    const expected = Number.isFinite(selection.duration) ? selection.duration : 0;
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
        if (e.isMainFrame === false) return;
        const allowed = route && event === 'will-redirect' ? route.redirect(e.url) : matchesPage(e.url);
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
      if (['Escape', 'BrowserBack', ' ', 'f', 'F', 'm', 'M', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'MediaPlayPause'].includes(input.key)) {
        event.preventDefault();
        owner.focus();
        send('key', { key: input.key });
      }
    });
    wc.on('render-process-gone', fail);
    wc.on('did-fail-load', (_event, code, _msg, url, main) => {
      if (!direct && code !== -3 && (main || matches(url))) fail();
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
      if (status >= 400 && (main || matches(url))) fail();
    });

    function run(frame, action, value) {
      // I valori passati al frame sono soltanto operazioni note e numeri.
      const args = [action, value, resume, expected, !!route].map(v => JSON.stringify(v ?? null)).join(',');
      const code = '(() => { const result = (' + controlVideo + ')(' + args + ');' +
        'if (result) (' + sizeVideo + ')(' + JSON.stringify(viewport || null) + '); return result; })()';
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
    async function control(action, value) {
      if (action === 'fallback' && direct) {
        requestedFrame = null;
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

    async function tick() {
      if (reading || direct || !alive() || wc.isLoadingMainFrame()) return;
      reading = true;
      try {
        if (!selected) {
          const code = '(' + selectEpisode + ')(' + [season, episode, series].join(',') + ')';
          selected = await wc.executeJavaScriptInIsolatedWorld(121, [{ code }]);
          if (!selected || !alive()) return;
        }
        const frame = wc.mainFrame.framesInSubtree.find(f => matches(f.url));
        if (!frame) {
          hide();
          if (started && !current.timeout) current.timeout = setTimeout(fail, 12000);
          return;
        }
        if (frame !== currentFrame && frame !== wc.mainFrame) {
          const code = '(' + focusEmbed + ')(' + JSON.stringify(frame.url) + ')';
          if (!await wc.executeJavaScriptInIsolatedWorld(121, [{ code }])) return;
        }
        // Video.js monta il pulsante prima di collegargli il comando di avvio.
        if (route && frame !== currentFrame) frameReadyAt = Date.now() + 1800;
        currentFrame = frame;
        if (route && Date.now() < frameReadyAt) return;
        if (!started && requestedFrame !== frame) {
          const requested = await frame.executeJavaScript('(' + startMedia + ')(' + !!route + ')', true);
          if (!alive()) return;
          if (requested === 'waiting') return;
          if (requested) requestedFrame = frame;
        }
        const data = await run(frame, started || requestedFrame === frame ? 'state' : 'play');
        if (!alive() || !matches(frame.url)) return;
        if (data?.error) return fail();
        if (!sanitizeMedia(data)) {
          hide();
          if (started && !current.timeout) current.timeout = setTimeout(fail, 12000);
          return;
        }
        if (!triedDirect) {
          triedDirect = true;
          const url = await frame.executeJavaScript('(' + declaredSource + ')()');
          if (!alive()) return;
          const stream = publicStream(url, frame.url);
          if (stream) {
            direct = true;
            wc.setAudioMuted(true);
            clearTimeout(current.timeout);
            current.stream = stream;
            current.frameUrl = frame.url;
            send('stream', { ...stream, downloadable: !!downloads?.enqueueCatalog });
            return;
          }
        }
        report(data);
      } catch { /* Il frame può essere sostituito durante una scelta di stagione. */ }
      finally { reading = false; }
    }
    current.timeout = setTimeout(fail, 25000);
    current.interval = setInterval(tick, 400);
    // Il lettore incorporato richiede il contesto della fonte. La vista nasce
    // scollegata dalla finestra e muta. Solo il video validato può essere mostrato.
    wc.loadURL(target).catch(() => { if (alive() && !wc.isLoadingMainFrame()) fail(); });
    return true;
  });
}

module.exports = { attachOnline, latestEpisode, catalogRequest, resolveTitle, resolveEpisodes, findTitle, safePage, euroRoute, matchesMediaFrame,
  validControl, publicStream, sanitizeMedia, positionView };
