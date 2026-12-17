'use strict';

const { validDetail, parseDetails } = require('../preview-details');
const { providerOrigin } = require('../source-domains');
const { normalize } = require('../public/anymine/catalog-items');
const alta = 'altadefinizione';
const euro = 'eurostreaming';

function findTitle(item, candidates) {
  const matches = candidates.filter(other => other.type === item.type &&
    normalize(other.title) === normalize(item.title) && (!item.year || !other.year || item.year === other.year));
  const exact = matches.filter(other => item.year && item.year === other.year);
  return (exact.length === 1 ? exact[0] : matches.length === 1 ? matches[0] : undefined)?.detailPath;
}

// Gli indirizzi di visione rimangono nel processo principale. L'interfaccia
// riceve solo i numeri, i titoli degli episodi e i nomi delle fonti disponibili.
async function resolveEpisodes(item, sources, read) {
  if (!['film', 'tv'].includes(item?.type) || typeof item.title !== 'string' ||
      !item.title.trim() || item.title.length > 160) return [];
  const providers = item.type === 'film' ? [alta] : [euro, alta];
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
      return parseDetails(source, response.text, origin, path, item.type).map(row => ({ ...row, source, origin }));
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
  return [...rows.values()].sort((a, b) => a.season - b.season || a.episode - b.episode);
}

function safePage(value, source, target) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
    if (source === euro) return url.hostname === 'maxstream.video' || url.hostname === 'www.maxstream.video' ||
      (url.href === target && /^https:\/\/uprot\.net\/msf\/[a-zA-Z0-9]+$/.test(target));
    return source === alta && providerOrigin(alta, url.origin) === url.origin && url.origin + url.pathname === target;
  } catch { return false; }
}

function positionView(win, view, rect) {
  if (!rect || ![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)) return;
  const [width, height] = win.getContentSize();
  const scale = win.webContents.getZoomFactor();
  const x = Math.max(0, Math.round(scale * rect.x));
  const y = Math.max(0, Math.round(scale * rect.y));
  const w = Math.min(width - x, Math.round(scale * rect.width));
  const h = Math.min(height - y, Math.round(scale * rect.height));
  if (w > 0 && h > 0) view.setBounds({ x, y, width: w, height: h });
}

// Seleziona i controlli pubblici della scheda, lasciando al sito il proprio lettore.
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
  root.scrollIntoView({ block: 'center' });
  return true;
}

// Osserva il normale elemento video, quando il lettore lo rende disponibile.
// Nessun dato di rete, cookie, chiave o URL del video viene letto o inoltrato.
function mediaPosition(resume, expected) {
  const video = document.querySelector('video:not([muted])') || document.querySelector('video');
  if (!video) return null;
  if (video.error) return { error: true };
  const duration = video.duration;
  if (!Number.isFinite(duration) || duration < 60 || video.readyState < 1) return null;
  if (resume > 0 && Math.abs(duration - expected) < Math.max(5, expected * 0.02) &&
      resume < duration && video.currentTime < 4 && !video.seeking) video.currentTime = resume;
  return { position: video.currentTime, duration, completed: video.ended, paused: video.paused, seeking: video.seeking };
}

function attachOnline(win, origin, sources, read) {
  const { session, WebContentsView } = require('electron');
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
    clearInterval(old.interval);
    win.contentView.removeChildView(old.view);
    if (!old.view.webContents.isDestroyed()) old.view.webContents.close({ waitForBeforeUnload: false });
  }
  function handle(name, callback) {
    owner.ipc.handle('viewer:' + name, (event, arg) => {
      if (!trusted(event)) throw new Error('Accesso non disponibile.');
      return callback(arg);
    });
  }
  handle('details', async item => {
    const id = ++revision;
    card = null;
    stop();
    const episodes = await resolveEpisodes(item, sources, read);
    if (id !== revision || owner.isDestroyed()) return null;
    card = { id, episodes, type: item?.type };
    return { id, episodes: episodes.map(({ season, episode, title, targets }) =>
      ({ season, episode, title, sources: Object.keys(targets) })) };
  });
  handle('stop', stop);
  owner.ipc.on('viewer:resize', (event, rect) => { if (trusted(event) && active) positionView(win, active.view, rect); });
  win.on('close', stop);
  owner.on('did-start-navigation', (_event, _url, same, main) => { if (main && !same) stop(); });
  owner.on('render-process-gone', stop);

  handle('play', selection => {
    const { id, season, episode, source, attempt, bounds } = selection;
    if (!card || card.id !== id || ![alta, euro].includes(source) || !Number.isSafeInteger(attempt)) return false;
    const row = card.episodes.find(row => row.season === season && row.episode === episode);
    const destination = row?.targets[source];
    if (!destination || sources.domains.state[source]?.origin !== destination.origin) return false;
    const { target } = destination;
    if (!safePage(target, source, target)) return false;
    stop();
    const view = new WebContentsView({ webPreferences: {
      session: isolated, nodeIntegration: false, sandbox: true, contextIsolation: true, webSecurity: true,
      navigateOnDragDrop: false, webviewTag: false, devTools: false,
    } });
    const wc = view.webContents;
    const current = active = { view };
    const series = card.type === 'tv';
    const send = (kind, data = {}) => {
      if (current === active && !owner.isDestroyed()) owner.send('viewer:state', { id, attempt, kind, ...data });
    };
    const fail = () => {
      if (current !== active) return;
      send('failed');
      stop();
    };
    view.setBackgroundColor('#080a13');
    wc.setWindowOpenHandler(() => ({ action: 'deny' }));
    wc.on('will-attach-webview', event => event.preventDefault());
    for (const event of ['will-navigate', 'will-redirect']) {
      wc.on(event, e => {
        if (e.isMainFrame !== false && !safePage(e.url, source, target)) e.preventDefault();
      });
    }
    wc.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape' && !win.isFullScreen()) {
        event.preventDefault();
        send('back');
      }
    });
    wc.on('render-process-gone', fail);
    wc.on('did-fail-load', (_event, code, _msg, url, main) => {
      if (code !== -3 && (main || (selected && isMediaFrame(url)))) fail();
    });
    wc.on('did-navigate', (_event, url, status) => {
      if (status >= 400 || !safePage(url, source, target)) fail();
      else send('loaded', { host: new URL(url).hostname });
    });
    const isMediaFrame = url => {
      if (source === euro) return /^https:\/\/(?:www\.)?maxstream\.video\//.test(url);
      const match = url.match(/^https:\/\/v\.vidxgo\.co\/\d+(?:\/(\d+)\/(\d+))?(?:\?se=[01])?$/);
      return !!match && (series ? Number(match[1]) === season && Number(match[2]) === episode : !match[1]);
    };
    let selected = source === euro;
    let selecting = false, reading = false, ready = false, lastPosition = -1;
    let resume = Number.isFinite(selection.position) && selection.position > 0 ? selection.position : 0;
    const expected = Number.isFinite(selection.duration) ? selection.duration : 0;
    wc.on('did-frame-navigate', (_event, url, status, _msg, main) => {
      if (!main && status >= 400 && isMediaFrame(url)) fail();
    });
    const select = '(' + selectEpisode + ')(' + [season, episode, series].join(',') + ')';
    async function tick() {
      if (current !== active || wc.isDestroyed() || wc.isLoadingMainFrame() || reading || selecting) return;
      if (!selected) {
        selecting = true;
        try {
          selected = await wc.executeJavaScriptInIsolatedWorld(121, [{ code: select }]);
        } catch { /* Il sito potrebbe non aver ancora caricato il menu. */ }
        finally { selecting = false; }
        return;
      }
      reading = true;
      try {
        for (const frame of wc.mainFrame.framesInSubtree) {
          if (!isMediaFrame(frame.url)) continue;
          const state = await frame.executeJavaScript('(' + mediaPosition + ')(' + resume + ',' + expected + ')');
          if (current !== active || !state) continue;
          if (state.error) return fail();
          if (!Number.isFinite(state.duration) || !Number.isFinite(state.position) || state.duration < 60 ||
              state.duration > 86400 || state.position < 0 || state.position > state.duration) continue;
          resume = 0;
          if (!ready) {
            clearTimeout(current.timeout);
            ready = true;
            send('ready');
          }
          if (state.seeking || !state.position || (state.position === lastPosition && !state.completed)) break;
          if (state.completed || state.paused || lastPosition < 0 || Math.abs(state.position - lastPosition) >= 3) {
            send('progress', { position: state.position, duration: state.duration, completed: state.completed === true });
            lastPosition = state.position;
            if (state.completed) clearInterval(current.interval);
          }
          break;
        }
      } catch { /* Un cambio di episodio può sostituire il frame durante la lettura. */ }
      finally { reading = false; }
    }
    current.timeout = setTimeout(fail, 35000);
    current.interval = setInterval(tick, 900);
    win.contentView.addChildView(view);
    positionView(win, view, bounds);
    wc.loadURL(target).catch(() => { if (!wc.isDestroyed() && !wc.isLoadingMainFrame()) fail(); });
    return true;
  });
}

module.exports = { attachOnline, resolveEpisodes, findTitle, safePage };
