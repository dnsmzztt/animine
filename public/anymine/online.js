'use strict';

/* global $, $$, icon, Hls, state, showView, scrollContainer, fmtTime, setPlayIcon, updateVolIcon,
          bumpPlayerUI, resetPlayerUI, uiHideTimer, onTimeUpdate, onEnded, loadEpisodeTimings,
          toggleFullscreen, playerError, closePlayer, seriesBar, showMenu, closeMenus, toast,
          bindEpisodeJump, refreshDownloads, retryDownload, removeDownloads, downloadBadge, downloadState */
(() => {
  const { sources, identity } = window.anyCatalogItems;
  const viewer = window.anyViewer;
  const progress = window.anyProgress;
  const frame = $('#player-frame');
  const video = $('#player');
  const dock = $('.player-dock');
  const change = document.createElement('button');
  change.id = 'am-switch';
  change.type = 'button';
  change.className = 'action-btn';
  change.hidden = true;
  const download = document.createElement('button');
  download.id = 'am-download';
  download.type = 'button';
  download.className = 'action-btn';
  download.hidden = true;
  $('.watch-header').append(download, change);
  let session, attempt = 0, generation = 0;

  const downloaded = (item, ep) => window.catalogDownloadFor?.(item, ep.season, ep.episode);
  const onDisk = entry => !!entry && downloadState(entry) === 'done';
  function openDownloaded(entry) {
    if (entry?.source !== 'catalog' || !onDisk(entry) || !/^[a-z0-9-]+$/.test(entry.id) ||
        !['hls', 'mp4'].includes(entry.kind) || downloaded(entry.series, entry.episode)?.id !== entry.id) return;
    const { season, episode } = entry.episode;
    window.anyCatalog.open(entry.series, { season, episode, downloadId: entry.id });
  }
  function updateDownload() {
    const s = session;
    download.hidden = !s?.downloadable || !s.video || s.failed || !viewer?.download || !window.downloadsEnabled?.();
    if (download.hidden) return;
    const entry = downloaded(s.item, s.row);
    const status = entry && downloadState(entry);
    if (status === 'error' && window.downloadSourceEnabled?.(entry) === false) {
      download.hidden = true;
      return;
    }
    const label = ({ done: 'Scaricato', queued: 'In coda', downloading: 'In download',
      missing: 'Disco scollegato', error: 'Riprova download' })[status] || 'Scarica';
    download.title = label;
    download.disabled = s.enqueuing || (!!status && status !== 'error');
    download.setAttribute('aria-label', label);
    download.innerHTML = icon(status === 'done' ? 'circle-check' : 'arrow-bar-to-down') + '<span>' + label + '</span>';
  }
  download.onclick = async () => {
    const s = session;
    if (!s?.downloadable || !s.video || download.hidden || download.disabled) return;
    const entry = downloaded(s.item, s.row);
    if (entry) return downloadState(entry) === 'error' && window.downloadSourceEnabled?.(entry) !== false && retryDownload(entry.id);
    const token = s.attempt;
    s.enqueuing = true;
    updateDownload();
    try {
      if (!await viewer.download({ id: s.id, attempt: token })) throw new Error();
      await refreshDownloads();
      toast('Aggiunto ai download. La coda riparte al termine dello streaming.');
    } catch { toast('Download non disponibile per questo video.'); }
    finally { s.enqueuing = false; updateDownload(); }
  };
  document.addEventListener('anymine:downloads-changed', updateDownload);

  // Il rettangolo del video rimane fisso. La superficie separata mostra solo
  // la porzione che non è coperta dai comandi, dal titolo o dai dialoghi.
  function bounds() {
    const { x, y, width, height } = video.getBoundingClientRect();
    const viewport = { x, y, width, height };
    if (document.querySelector('dialog[open]')) return { hidden: true };
    const idle = dock.classList.contains('hidden-ui');
    const top = $('#p-top');
    const actions = $('.episode-actions');
    const active = !actions.hidden && (!idle || actions.classList.contains('persistent'));
    const bottom = active ? actions : !idle ? $('#p-controls') : null;
    const left = Math.max(0, x);
    const right = Math.min(innerWidth, x + width);
    const start = Math.max(0, y + (idle ? 0 : top.offsetHeight));
    const end = Math.min(innerHeight, y + height, bottom ? bottom.getBoundingClientRect().top - 6 : Infinity);
    if (right <= left || end <= start) return { hidden: true };
    return { x: left, y: start, width: right - left, height: end - start, viewport };
  }
  function resize() {
    if (session && !session.local && !session.offline && !session.video && !session.failed) viewer.resize(bounds());
  }
  const size = new ResizeObserver(resize);
  for (const element of [frame, dock, $('#p-top'), $('.watch-header')]) size.observe(element);
  const visibility = new MutationObserver(resize);
  for (const element of [dock, $('.episode-actions'), ...$$('dialog')]) {
    visibility.observe(element, { attributes: true, attributeFilter: ['class', 'open', 'hidden'] });
  }
  window.addEventListener('resize', resize);
  document.addEventListener('scroll', resize, true);

  function desktopState(enabled) {
    if (!session?.nativeFullscreen) return;
    session.desktopFull = enabled === true;
    frame.classList.toggle('am-full', session.desktopFull);
    const button = $('#p-fullscreen');
    const label = session.desktopFull ? 'Esci da schermo intero' : 'Schermo intero';
    button.title = label + ' (F)';
    button.setAttribute('aria-label', label);
    button.setAttribute('aria-pressed', String(session.desktopFull));
    video.focus({ preventScroll: true });
    bumpPlayerUI();
    resize();
  }
  viewer?.onFullscreen?.(desktopState);
  async function toggleFull() {
    const s = session;
    if (!s?.nativeFullscreen || s.changingFull) return;
    s.changingFull = true;
    const enabled = await viewer.fullscreen(!s.desktopFull).catch(() => false);
    if (session === s) desktopState(enabled);
    s.changingFull = false;
  }
  function back() {
    if (!session) return;
    if (session.desktopFull || document.fullscreenElement === frame) return toggleFullscreen();
    const { scroll, trigger, fromDownloads } = session;
    showView('catalog');
    if (fromDownloads) return window.anyCatalog.back();
    scrollContainer().scrollTop = scroll;
    const episode = trigger?.dataset?.catalogEpisode;
    const target = trigger?.isConnected ? trigger : episode &&
      $('#am-episode-picker .ep-cell[data-catalog-episode="' + episode + '"]');
    (target || $('#am-card-play'))?.focus({ preventScroll: true });
  }
  function close() {
    const s = session;
    if (!s) return;
    closeMenus();
    if (s.desktopFull) desktopState(false);
    if (document.fullscreenElement === frame) document.exitFullscreen().catch(() => {});
    session = state.player = null;
    clearTimeout(uiHideTimer);
    clearTimeout($('#p-center-flash')._t);
    $('#p-center-flash').classList.add('hidden');
    resetPlayerUI();
    if ($('#timing-dialog').open) $('#timing-dialog').close();
    release(s);
    viewer?.stop().catch(() => {});
    window.setOnlineStreamingPause?.(false);
    change.hidden = download.hidden = true;
    $('#player-retry').textContent = 'Riprova';
    $('#view-player').classList.remove('am-catalog-player', 'am-single', 'am-local-series');
    $('#queue-grid').replaceChildren();
    $('#btn-player-back').setAttribute('aria-label', 'Torna alla serie');
    $('#btn-player-back').title = 'Torna alla serie';
    s.update?.();
    document.dispatchEvent(new CustomEvent('anymine:online-closed'));
    if (s.local) document.dispatchEvent(new CustomEvent('anymine:player-closed'));
  }
  window.addEventListener('pagehide', close);

  // L'adattatore espone solo lo stato e i comandi usati dal player Anime.
  // Non trasferisce al renderer la pagina della fonte o i suoi dati di sessione.
  function adapter(s) {
    function send(action, value) {
      if (!s.media || session !== s || s.video) return Promise.resolve(false);
      return viewer.control({ id: s.id, attempt: s.attempt, action, value }).catch(() => false);
    }
    return {
      get duration() { return s.media?.duration ?? NaN; },
      get currentTime() { return s.media?.position || 0; },
      set currentTime(value) {
        if (!s.media || !Number.isFinite(value)) return;
        s.countdown = null;
        if (value < this.currentTime) s.rewindTarget = value;
        send('seek', Math.max(0, Math.min(this.duration, value)));
      },
      get seeking() { return !!s.media?.seeking; },
      get paused() { return s.media?.paused !== false; },
      get ended() { return !!s.media?.completed; },
      get volume() { return s.media?.volume ?? 1; },
      set volume(value) {
        if (s.media && value > 0) s.media.muted = false;
        send('volume', value);
      },
      get muted() { return !!s.media?.muted; },
      set muted(value) { if (value !== this.muted) send('mute'); },
      get playbackRate() { return Number($('#p-speed').value) || 1; },
      set playbackRate(value) { send('speed', value); },
      get buffered() { return { length: 0 }; },
      play() { return send('play'); },
      pause() { return send('pause'); },
    };
  }

  function render(s, media) {
    if (s !== session || s.failed) return;
    const previous = s.media;
    s.media = media;
    if (!s.ready) {
      s.ready = true;
      $('#player-overlay').classList.add('hidden');
      dock.inert = false;
      if (s.item.type === 'tv') {
        $$('.timing-open').forEach(button => { button.disabled = false; });
        loadEpisodeTimings(s);
      }
      const rate = Number($('#p-speed').value) || 1;
      if (s.mediaAdapter && rate !== 1) s.mediaAdapter.playbackRate = rate;
    }
    if (!previous || media.paused !== previous.paused) {
      setPlayIcon(!media.paused);
      if (media.paused) resetPlayerUI();
      else { s.completed = false; bumpPlayerUI(); }
    }
    updateVolIcon();
    onTimeUpdate();
    if (session === s && media.completed && !previous?.completed) onEnded();
  }

  function save(s, media) {
    if ((s.completed && !media?.completed) || !media || !Number.isFinite(media.duration) || media.duration <= 0 ||
        !Number.isFinite(media.position) || (!media.position && !media.completed)) return;
    const { position, duration, completed } = media;
    if (s.last?.position === position && s.last.duration === duration && s.last.completed === completed) return;
    const { season, episode } = s.row;
    if (!s.last && s.item.type === 'tv' && !s.local && !s.partialList) progress.remember(s.item, s.epList);
    progress.save(s.item, { season, episode, position, duration, completed, next: s.next });
    s.last = { position, duration, completed, at: Date.now() };
  }

  function release(s) {
    if (s.video) {
      if (!video.error && !video.seeking && s.ready) save(s, directState(video));
      s.video = null;
      clearTimeout(s.loadTimer);
      s.hls?.destroy();
      s.hls = null;
      video.onloadedmetadata = video.oncanplay = video.onplaying = video.onvolumechange =
        video.ontimeupdate = video.ondurationchange = video.onplay = video.onpause =
        video.onended = video.onseeking = video.onseeked = video.onerror = null;
      video.pause();
      video.removeAttribute('src');
      video.load();
      if (s.url) { URL.revokeObjectURL(s.url); s.url = null; }
    } else if (s.media && !s.media.seeking) save(s, s.media);
    s.media = null;
    s.ready = false;
  }

  function enabledFor(type) {
    const enabled = window.anyDomains?.enabledSources?.(type);
    if (enabled === undefined) return null;
    return Array.isArray(enabled) ? [...new Set(enabled)].filter(source => Object.hasOwn(sources, source) &&
      (type === 'tv' || source === 'streamingcommunity')) : [];
  }
  function inactive(type) {
    return type === 'film' ? 'Nessuna fonte attiva per i film.' : 'Nessuna fonte attiva per le serie TV.';
  }
  function available(row, type) {
    const enabled = enabledFor(type);
    if (enabled) return enabled.filter(source => row.sources.includes(source));
    const preferred = window.anyDomains?.preferredSource?.(type);
    return [...row.sources].sort((a, b) => Number(b === preferred) - Number(a === preferred));
  }
  function refreshOrder(s) {
    if (!s.local && !s.partialList) s.order = available(s.row, s.item.type);
  }

  document.addEventListener('anymine:playback-preference', event => {
    const s = session;
    const sourceType = event.detail?.type || s?.item.type;
    if (!['film', 'tv'].includes(sourceType)) return;
    const enabledSources = enabledFor(sourceType);
    if (!enabledSources) return;
    viewer?.stop?.({ sourceType, enabledSources, keepFullscreen: true }).catch(() => {});
    if (!s || s.local || s.item.type !== sourceType) return;
    refreshOrder(s);
    updateDownload();
    change.hidden = s.offline || !s.order.some(source => source !== s.source);
    if (s.offline || s.failed || s.order.includes(s.source)) return;
    failed();
  });

  function failed() {
    const s = session;
    if (!s || s.failed) return;
    refreshOrder(s);
    const alternative = !s.offline && !s.pinned && s.order.find(source => !s.tried.has(source));
    if (alternative) return start(alternative, true);
    s.failed = true;
    release(s);
    viewer?.stop({ keepFullscreen: true }).catch(() => {});
    window.setOnlineStreamingPause?.(false);
    download.hidden = true;
    const missing = !s.local && !s.offline && !s.order.includes(s.source);
    change.hidden = s.offline || (!s.local && !s.order.some(source => source !== s.source));
    const message = s.offline ? 'Download non disponibile. Controlla il disco o scarica nuovamente il video.' :
      s.local ? 'Impossibile riprodurre questo file. Prova con un altro video.' :
      enabledFor(s.item.type)?.length === 0 ? inactive(s.item.type) :
      missing ? 'Episodio non disponibile su ' + sources[s.source] + '.' :
      'Video non disponibile su ' + sources[s.source] + '. Riprova tra poco.';
    playerError(message);
    if (s.offline && s.order.length) $('#player-retry').textContent = 'Guarda online';
    $('#player-retry').classList.toggle('hidden', missing && !s.desktopFull);
    if (missing && !s.desktopFull && !change.hidden) change.focus();
  }

  function current(s, token) {
    return s === session && s.attempt === token && !s.failed;
  }

  function display(s, caption) {
    const { item, row } = s;
    const single = item.type === 'film' || !!s.local;
    const part = item.type === 'tv' ? 'S' + row.season + ' E' + row.episode : 'Film';
    $('#view-player').classList.toggle('am-local-series', !!s.local && item.type === 'tv');
    $('#view-player').classList.add('am-catalog-player');
    $('#view-player').classList.toggle('am-single', single);
    const backTitle = s.fromDownloads ? 'Torna ai download' : 'Torna alla scheda';
    $('#btn-player-back').setAttribute('aria-label', backTitle);
    $('#btn-player-back').title = backTitle;
    $('#queue-title').textContent = $('#p-anime-title').textContent = item.title;
    $('#p-ep-info').textContent = part + ' · ' + caption;
    $('#queue-meta').textContent = caption + ' · ' + part;
    $('#edition-status').textContent = '';
    $('#player-language').open = false;
    $('#player-language').classList.add('hidden');
    $('#overlay-text').textContent = 'Preparazione del video…';
    $('#player-overlay').classList.remove('hidden');
    $('#player-overlay .spinner').classList.remove('hidden');
    $('#player-retry').classList.add('hidden');
    $('#player-retry').textContent = 'Riprova';
    $('#p-time').textContent = '0:00 / 0:00';
    $('#p-seek-progress').style.width = $('#p-seek-buffered').style.width = '0%';
    $('#p-seek').setAttribute('aria-valuenow', '0');
    $('#p-seek').setAttribute('aria-valuetext', '0:00');
    download.hidden = true;
    change.hidden = s.offline || (!s.local && s.order.length < 2);
    const label = s.local ? 'Cambia file' : 'Cambia fonte';
    change.title = label;
    change.setAttribute('aria-label', label);
    change.innerHTML = icon('arrows-exchange') + '<span>' + label + '</span>';
    dock.inert = true;
    $('.episode-actions').hidden = true;
    $$('.timing-open').forEach(button => { button.disabled = true; });
    setPlayIcon(false);
    resetPlayerUI();
    if (state.view !== 'player') showView('player');
    if (!single) renderQueue(s, true);
    video.focus({ preventScroll: true });
  }

  function renderQueue(s, center) {
    const queue = $('#queue-grid');
    const entries = s.epList.map(ep => s.episodeRow(ep, true));
    queue.replaceChildren(...entries);
    if (center && queue.scrollHeight > queue.clientHeight) {
      const selected = entries[s.idx];
      queue.scrollTop += selected.getBoundingClientRect().top - queue.getBoundingClientRect().top
        - (queue.clientHeight - selected.offsetHeight) / 2;
    }
  }

  function mount(data) {
    const previous = session;
    if (previous) { closeMenus(); release(previous); }
    else if (state.player) closePlayer();
    const s = session = state.player = {
      ...data, catalog: true, tried: new Set(), ep: data.row, idx: data.epList.indexOf(data.row),
      animeKey: 'catalog:' + identity(data.item), segments: [], autoSkipped: new Set(),
      scroll: previous?.scroll ?? scrollContainer().scrollTop, trigger: previous?.trigger || document.activeElement,
      nativeFullscreen: !data.local && !!viewer?.fullscreen, desktopFull: previous?.desktopFull || false,
      save(completed) {
        if (!s.media || s.media.seeking) return;
        save(s, completed ? { ...s.media, completed: true, position: s.media.duration } : s.media);
      },
      retry() {
        if (s.local) return s.local.change();
        refreshOrder(s);
        if (s.offline) {
          if (!s.order.length) return s.select(s.idx);
          // Un file illeggibile non deve avviare traffico di rete senza un clic.
          s.offline = false;
          return start(s.order.includes(s.source) ? s.source : s.order[0]);
        }
        s.tried.clear();
        start(s.pinned ? s.source : s.order[0]);
      },
    };
    return s;
  }

  async function start(source, fallback) {
    const s = session;
    release(s);
    refreshOrder(s);
    const { item, id, row } = s;
    const { season, episode } = row;
    const record = progress.get(item, season, episode);
    s.downloadable = false;
    s.source = source;
    s.tried.add(source);
    s.attempt = ++attempt;
    s.failed = s.fallback = s.completed = false;
    s.mediaAdapter = adapter(s);
    const token = s.attempt;
    s.resume = record && !record.completed ? record : null;
    display(s, (fallback ? 'Cambio automatico · ' : '') + (sources[source] || inactive(item.type)));
    window.setOnlineStreamingPause?.(true);
    if (!s.order.includes(source)) return failed();
    const enabled = enabledFor(item.type);
    const ok = await viewer.play({ id, source, season, episode, attempt: token, bounds: bounds(),
      ...(enabled ? { enabledSources: enabled } : {}),
      position: s.resume?.position || 0, duration: record?.duration || 0 }).catch(() => false);
    if (!ok && current(s, token)) failed();
  }

  function openFile(local) {
    const { item, row, next, file } = local;
    const s = mount({ item, row, local, next, epList: [row], pinned: true, order: [], attempt: ++attempt });
    const saved = local.resume && progress.get(item, row.season, row.episode);
    s.resume = saved && !saved.completed ? saved : null;
    display(s, 'Video locale');
    s.url = URL.createObjectURL(file);
    stream(s, { format: 'file', url: s.url });
  }

  function directState(video) {
    return { position: video.currentTime, duration: video.duration, completed: video.ended,
      paused: video.paused, volume: video.volume, muted: video.muted };
  }

  function fallbackPoint(saved) {
    const { position, duration, completed } = saved || {};
    if (completed || !Number.isFinite(duration) || duration < 60 || duration > 86400 ||
        !Number.isFinite(position) || position <= 0 || position >= duration) return;
    return { position, duration };
  }

  function stream(s, event) {
    if (s.video || s.fallback) return;
    const token = s.attempt;
    s.video = video;
    s.mediaAdapter = null;
    s.downloadable = event.downloadable === true && !s.local && !s.offline;
    updateDownload();
    const active = () => current(s, token) && s.video === video;
    const fallback = async () => {
      if (!active()) return;
      download.hidden = true;
      if (s.offline) return failed();
      if (s.local) {
        s.local.failed();
        failed();
        return;
      }
      refreshOrder(s);
      if (!s.order.includes(s.source)) return failed();
      s.fallback = true;
      // Il decoder può aver già azzerato currentTime e duration. Conserva
      // l'ultimo aggiornamento valido, anche fra due salvataggi periodici.
      if (video.error && !video.seeking && s.ready && fallbackPoint(s.media)) save(s, s.media);
      release(s);
      const resume = !s.completed && fallbackPoint(s.last || s.resume);
      s.mediaAdapter = adapter(s);
      $('#player-overlay').classList.remove('hidden');
      resize();
      const ok = await viewer.control({ id: s.id, attempt: token, action: 'fallback', ...resume }).catch(() => false);
      if (current(s, token) && !ok && !s.media) failed();
    };
    function sync(force = false) {
      if (!active() || video.error || video.readyState < 1) return;
      render(s, directState(video));
      if (!active()) return;
      if (!video.seeking && (force || Date.now() - (s.last?.at || 0) >= 5000)) save(s, s.media);
    }
    video.onloadedmetadata = () => {
      if (!active()) return;
      s.local?.loaded();
      video.playbackRate = Number($('#p-speed').value) || 1;
      const { position, duration } = s.resume || {};
      if (position > 0 && position < video.duration && Math.abs(video.duration - duration) < (s.local ? 0.05 : Math.max(5, duration * 0.02))) {
        video.currentTime = position;
      }
      sync();
    };
    video.oncanplay = video.onplaying = () => {
      if (!active()) return;
      clearTimeout(s.loadTimer);
      sync();
    };
    video.onvolumechange = video.ontimeupdate = video.ondurationchange = video.onplay = () => sync();
    video.onseeking = () => {
      if (!active()) return;
      s.countdown = null;
      if (s.ready && video.currentTime < s.lastPlayedTime) s.rewindTarget = video.currentTime;
    };
    video.onpause = video.onended = video.onseeked = () => sync(true);
    video.onerror = fallback;
    s.loadTimer = setTimeout(fallback, s.local || s.offline ? 25000 : 8000);
    try {
      if (event.format === 'hls' && window.Hls?.isSupported()) {
        const hls = s.hls = new Hls({ maxBufferLength: 30 });
        hls.on(Hls.Events.ERROR, (_name, info) => { if (info.fatal) fallback(); });
        hls.loadSource(event.url);
        hls.attachMedia(video);
      } else if (event.format === 'file' || event.format === 'mp4' || (event.format === 'hls' && video.canPlayType('application/vnd.apple.mpegurl'))) {
        video.src = event.url;
      } else return fallback();
      video.play().catch(error => {
        if (error.name !== 'NotAllowedError' && error.name !== 'AbortError') fallback();
      });
    } catch { fallback(); }
  }

  change.onclick = () => {
    if (!session) return;
    if (session.local) return session.local.change();
    refreshOrder(session);
    const other = session.order.find(source => source !== session.source);
    if (other) {
      session.pinned = true;
      session.tried.clear();
      start(other);
    }
  };
  viewer?.listen(event => {
    const s = session;
    if (!s || s.local || s.offline || event.id !== s.id || !current(s, event.attempt)) return;
    if (event.kind === 'failed') return failed();
    if (event.kind === 'back') return back();
    if (event.kind === 'activity') return bumpPlayerUI();
    if (event.kind === 'key') {
      if (document.querySelector('dialog[open]')) return;
      video.focus({ preventScroll: true });
      bumpPlayerUI();
      video.dispatchEvent(new KeyboardEvent('keydown', { key: event.key, bubbles: true, cancelable: true }));
      return;
    }
    if (event.kind === 'stream') return stream(s, event);
    if (s.video) return;
    if (event.kind === 'media') render(s, event);
    if (event.kind === 'progress') {
      if (s.media) s.media = { ...s.media, position: event.position, duration: event.duration, completed: event.completed };
      save(s, event);
    }
  });

  async function prepare(modal, item, requested, onMetadata, sourceFilter) {
    const revision = ++generation;
    const area = modal.querySelector('#am-watch');
    const local = modal.querySelector('#am-card-local');
    const picker = modal.querySelector('#am-episode-picker');
    picker.hidden = true;
    picker.replaceChildren();
    const tv = item.type === 'tv';
    const target = requested || progress.resumeFor(item) || progress.latest(item);
    const hero = modal.querySelector('.series-hero');
    const more = document.createElement('button');
    more.type = 'button';
    more.id = 'am-card-more';
    more.className = 'action-btn';
    more.title = 'Altre azioni';
    more.setAttribute('aria-label', 'Altre azioni · ' + item.title);
    more.setAttribute('aria-haspopup', 'menu');
    more.innerHTML = icon('dots');
    modal.prepend(more);
    const summary = document.createElement('div');
    summary.id = 'am-card-progress';
    let episodes = [];
    const fromDownloads = !!requested?.downloadId;
    let partialList = false;
    function downloadActions(ep) {
      const file = downloaded(item, ep);
      if (!file) return [];
      const status = downloadState(file);
      if (status === 'queued' || status === 'downloading') {
        return [['x', 'Annulla download', () => removeDownloads([file.id], 'Download annullato'), true]];
      }
      return [
        status === 'error' && window.downloadSourceEnabled?.(file) !== false &&
          ['refresh', 'Riprova download', () => retryDownload(file.id)],
        ['trash', 'Elimina download', () => removeDownloads([file.id], 'Download eliminato'), true],
      ].filter(Boolean);
    }
    let refreshList;
    const film = [{ season: 1, episode: 1 }];
    const savedFor = ep => progress.get(item, ep.season, ep.episode);
    const edit = (action, message) => window.anyMine.editProgress(action, message);
    function mark(rows, completed) {
      const message = completed ? (rows.length === 1 ? 'Segnato come visto' : rows.length + ' episodi segnati come visti') :
        'Segnato come da vedere';
      edit(() => progress.mark(item, rows, completed, partialList ? undefined : tv ? episodes : film), message);
    }
    function titleActions() {
      const latest = progress.latest(item);
      const unwatched = tv && !partialList ? episodes.filter(ep => !savedFor(ep)?.completed) : [];
      return [
        ...(!tv ? downloadActions(film[0]) : []),
        progress.inResume(item) && ['eye-off', 'Rimuovi da Continua a guardare', () =>
          edit(() => progress.hide(item), item.title + ' rimosso da Continua a guardare')],
        !tv && !latest?.completed && ['circle-check', 'Segna come visto', () => mark(film, true)],
        !tv && latest?.completed && ['circle-dashed', 'Segna come da vedere', () => mark(film, false)],
        unwatched.length && ['checks', 'Segna tutti gli episodi come visti', () => mark(unwatched, true)],
        latest && (tv || !latest.completed) && ['trash', 'Azzera progressi e cronologia', () =>
          edit(() => progress.clear(item), 'Progressi e cronologia azzerati per ' + item.title), true],
      ].filter(Boolean);
    }
    function openActions(pointer) {
      const choices = titleActions();
      if (choices.length) showMenu($('#episode-menu'), more, choices, pointer);
    }
    more.onclick = () => openActions();
    hero.oncontextmenu = event => {
      if (more.hidden) return;
      event.preventDefault();
      openActions(event);
    };
    function renderSummary() {
      const heading = modal.querySelector('.series-heading-text');
      if (summary.parentNode !== heading) heading.append(summary);
      const latest = progress.latest(item);
      more.hidden = tv && !episodes.length && !latest;
      const stats = tv && progress.summary(item);
      summary.hidden = !latest || (tv && !stats);
      if (summary.hidden) return;
      if (tv) {
        summary.innerHTML = seriesBar(stats) + '<p class="series-count">' + icon('checks') +
          stats.done + ' di ' + stats.total + ' episodi</p>';
      } else {
        const bar = latest.completed ? '' : '<div class="episode-bar" aria-hidden="true"><div class="episode-progress" style="width:' +
          (100 * latest.position / latest.duration) + '%"></div></div>';
        const label = latest.completed ? icon('circle-check') + 'Visto' :
          icon('hourglass-low') + 'Mancano ' + fmtTime(latest.duration - latest.position);
        summary.innerHTML = bar + '<p class="series-count">' + label + '</p>';
      }
    }
    function refresh(event) {
      if (generation !== revision || !modal.isConnected) return;
      renderSummary();
      const downloading = event?.type === 'anymine:downloads-changed';
      const focus = downloading ? document.activeElement?.closest?.('.ep-item') : null;
      const key = focus?.querySelector('.ep-cell')?.dataset.catalogEpisode;
      const queue = key && $('#queue-grid').contains(focus);
      const more = key && document.activeElement.classList.contains('ep-more');
      refreshList?.(downloading);
      if (session?.item === item && tv && !session.local) renderQueue(session, false);
      if (key) {
        const root = queue ? $('#queue-grid') : picker;
        const cell = root.querySelector('[data-catalog-episode="' + key + '"]');
        (more ? cell?.nextElementSibling : cell)?.focus({ preventScroll: true });
      }
    }
    function dispose() {
      closeMenus();
      document.removeEventListener('anymine:progress-changed', refresh);
      document.removeEventListener('anymine:downloads-changed', refresh);
      document.removeEventListener('anymine:player-closed', refresh);
      document.removeEventListener('anymine:playback-preference', refresh);
      modal.removeEventListener('close', dispose);
      more.remove();
      summary.remove();
      hero.oncontextmenu = null;
    }
    modal.addEventListener('close', dispose, { once: true });
    document.addEventListener('anymine:progress-changed', refresh);
    document.addEventListener('anymine:downloads-changed', refresh);
    document.addEventListener('anymine:player-closed', refresh);
    document.addEventListener('anymine:playback-preference', refresh);
    renderSummary();
    // Anche senza rete, una scheda salvata può riaprire un file del Mac.
    function bindLocal(row, next) {
      local.hidden = !row;
      if (!row) return;
      const title = tv ? 'S' + row.season + ' E' + row.episode : item.title;
      local.title = 'Apri un file locale per ' + title;
      local.onclick = () => window.anyPlayer.openCatalog(item, row, next);
    }
    const known = tv ? target : { season: 1, episode: 1 };
    bindLocal(known && { season: known.season, episode: known.episode, title: 'Episodio ' + known.episode },
      known && progress.get(item, known.season, known.episode)?.next);
    const message = document.createElement('p');
    message.setAttribute('role', 'status');
    message.textContent = 'Controllo disponibilità…';
    area.replaceChildren(message);
    // La provenienza del preferito non è un filtro. Conserva tutti i percorsi
    // salvati, ma invia al desktop soltanto quelli utilizzabili in questa sezione.
    const enabled = enabledFor(item.type);
    const filter = Object.hasOwn(sources, sourceFilter) && (!enabled || enabled.includes(sourceFilter)) ? sourceFilter : null;
    const allowed = filter ? [filter] : enabled;
    const paths = item.detailPaths || { [item.source]: item.detailPath };
    const detailPaths = allowed ? Object.fromEntries(Object.entries(paths).filter(([id]) => allowed.includes(id))) : paths;
    const list = fromDownloads || navigator.onLine === false || allowed?.length === 0 ? null : await viewer?.details({
      type: item.type, title: item.title, year: item.year, poster: item.poster,
      ...(allowed?.length === 1 ? { source: allowed[0] } : {}), ...(enabled ? { enabledSources: allowed } : {}),
      detailPaths }).catch(() => null);
    if (generation !== revision || !area.isConnected) return;
    if (enabled && enabled.join() !== enabledFor(item.type)?.join()) return;
    if (list?.metadata) onMetadata?.(list.metadata);
    episodes = list?.episodes || [];
    if (allowed) episodes = episodes.map(row => ({ ...row, sources: allowed.filter(id => row.sources.includes(id)) }))
      .filter(row => row.sources.length);
    if (!episodes.length) {
      partialList = true;
      episodes = (window.catalogDownloadsFor?.(item) || []).map(file =>
        ({ ...file.episode, sources: [file.series.source] }));
    }
    if (!episodes.length) {
      renderSummary();
      if (allowed?.length === 0) {
        message.textContent = inactive(item.type) + ' Controlla le impostazioni in Fonti.';
        return;
      }
      message.textContent = filter ? 'Streaming non disponibile su ' + sources[filter] + '.' : 'Streaming non disponibile.';
      const retry = document.createElement('button');
      retry.className = 'btn ghost';
      retry.textContent = 'Riprova';
      retry.onclick = () => {
        dispose();
        prepare(modal, item, requested, onMetadata, filter);
      };
      area.append(retry);
      return;
    }
    if (tv && !partialList) progress.remember(item, episodes);
    const id = list?.id;
    function recommended() {
      const next = progress.resumeFor(item);
      return episodes.find(ep => ep.season === next?.season && ep.episode === next.episode)
        || episodes.find(ep => !savedFor(ep)?.completed) || episodes[0];
    }
    const explicit = requested && episodes.find(ep => ep.season === requested.season && ep.episode === requested.episode);
    let row = explicit || recommended();
    const play = document.createElement('button');
    play.id = 'am-card-play';
    play.className = 'btn primary';
    const season = document.createElement('select');
    season.className = 'am-picker';
    season.setAttribute('aria-label', 'Stagione');
    const grid = document.createElement('div');
    grid.className = 'ep-grid';
    let jump, notice;
    const count = document.createElement('span');
    count.className = 'muted';
    function nextEpisode() {
      if (partialList) return row.next;
      const next = tv && episodes[episodes.indexOf(row) + 1];
      return next ? { season: next.season, episode: next.episode } : undefined;
    }
    function update() {
      bindLocal(row, nextEpisode());
      const record = progress.get(item, row.season, row.episode);
      const resume = record && !record.completed;
      const order = available(row, item.type);
      const selected = sources[order[0]];
      const offline = onDisk(downloaded(item, row));
      message.textContent = offline ? 'Disponibile offline' : partialList ? 'Download non disponibile' : selected || inactive(item.type);
      play.disabled = (partialList || !order.length) && !offline;
      const origin = window.anyCatalog?.sourceBadges && modal.querySelector('.series-source');
      if (origin) origin.innerHTML = window.anyCatalog.sourceBadges({ ...item, sources: order });
      message.hidden = !offline && !partialList && !!origin && !!order.length;
      const text = resume ? 'Riprendi da ' + fmtTime(record.position) : record?.completed ? 'Riguarda' : 'Guarda';
      play.innerHTML = icon('player-play-filled');
      play.append(text + (tv ? ' · S' + row.season + ' E' + row.episode : ''));
      if (!tv) return;
      season.value = String(row.season);
      const rows = episodes.filter(ep => ep.season === row.season);
      if (jump) {
        jump.classList.toggle('hidden', rows.length <= 24);
        if (jump.dataset.season !== season.value) {
          jump.dataset.season = season.value;
          jump.reset();
          notice.textContent = '';
        }
      }
      count.textContent = rows.length + (rows.length === 1 ? ' puntata' : ' puntate');
      grid.replaceChildren(...rows.map(ep => episodeRow(ep)));
    }
    function episodeActions(anchor, ep, queue, pointer) {
      const saved = savedFor(ep);
      const index = episodes.indexOf(ep);
      const earlier = !queue || index < session.idx;
      const missing = !partialList && earlier && index > 0 ? episodes.slice(0, index + 1).filter(part => !savedFor(part)?.completed) : [];
      const choices = [
        ...downloadActions(ep),
        !saved?.completed && ['circle-check', 'Segna come visto', () => mark([ep], true)],
        missing.length && ['checks', 'Segna visti fino a qui', () => mark(missing, true)],
        saved && ['circle-dashed', 'Segna come da vedere', () => mark([ep], false)],
      ].filter(Boolean);
      const menu = $('#episode-menu');
      showMenu(menu, anchor, choices, pointer);
      // Se il menu finisce sopra la superficie video nativa, spostalo nella coda.
      if (queue && session.mediaAdapter && !session.local) {
        const area = video.getBoundingClientRect();
        const popup = menu.getBoundingClientRect();
        if (popup.left < area.right && popup.top < area.bottom && popup.bottom > area.top) {
          if (innerWidth - area.right >= popup.width + 8) menu.style.left = area.right + 'px';
          else menu.style.top = Math.min(area.bottom + 4, innerHeight - popup.height - 8) + 'px';
        }
      }
    }
    function episodeRow(ep, queue = false) {
      const entry = document.createElement('div');
      entry.className = 'ep-item';
      const current = queue && ep === row;
      const saved = savedFor(ep);
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'ep-cell';
      button.dataset.catalogEpisode = ep.season + '-' + ep.episode;
      button.classList.toggle('watched', !!saved?.completed);
      button.title = ep.title || 'Episodio ' + ep.episode;
      const name = document.createElement('span');
      name.className = 'episode-name';
      const number = String(ep.episode).padStart(2, '0');
      name.textContent = ep.title && !/^Episodio \d+$/i.test(ep.title) ? number + ' · ' + ep.title : 'Episodio ' + number;
      button.innerHTML = '<span class="episode-glyph" aria-hidden="true">' +
        (current ? '' : icon(saved?.completed ? 'check' : 'player-play-filled')) + '</span>';
      if (queue) {
        const part = 'S' + ep.season + ' E' + ep.episode;
        name.textContent = part + (ep.title && !/^Episodio \d+$/i.test(ep.title) ? ' · ' + ep.title : '');
        button.title = name.textContent;
      }
      button.append(name);
      const file = downloaded(item, ep);
      if (file) {
        const badge = document.createElement('span');
        badge.className = 'dl-mark';
        badge.innerHTML = downloadBadge(file.animeKey, file.episode.number);
        button.append(badge);
      }
      if (current) button.setAttribute('aria-label', name.textContent + ' · In visione');
      else if (saved?.completed) button.setAttribute('aria-label', name.textContent + ' · Visto');
      else if (saved) {
        button.classList.toggle('in-progress', true);
        button.style.setProperty('--progress', 100 * saved.position / saved.duration + '%');
        const left = document.createElement('span');
        left.className = 'episode-status';
        left.textContent = Math.ceil((saved.duration - saved.position) / 60) + ' min';
        button.append(left);
      }
      entry.append(button);
      if (current) {
        button.setAttribute('aria-current', 'true');
        button.onclick = () => video.focus({ preventScroll: true });
      } else {
        button.onclick = queue ? () => select(episodes.indexOf(ep)) : () => { row = ep; begin(); };
        const actions = document.createElement('button');
        actions.type = 'button';
        actions.className = 'ep-more';
        actions.title = 'Altre azioni';
        actions.setAttribute('aria-label', 'Altre azioni · S' + ep.season + ' E' + ep.episode);
        actions.setAttribute('aria-haspopup', 'menu');
        actions.innerHTML = icon('dots');
        actions.onclick = () => episodeActions(actions, ep, queue);
        entry.addEventListener('contextmenu', event => {
          event.preventDefault();
          episodeActions(actions, ep, queue, event);
        });
        entry.append(actions);
      }
      return entry;
    }
    if (tv) {
      const header = document.createElement('div');
      header.className = 'section-head episode-heading';
      header.innerHTML = '<h2>Episodi</h2>';
      const seasons = new Set(episodes.map(ep => ep.season));
      for (const number of seasons) season.add(new Option('Stagione ' + number, String(number)));
      season.onchange = () => {
        row = episodes.find(ep => ep.season === Number(season.value));
        update();
      };
      header.append(count, season);
      picker.className = 'section';
      if (episodes.length > 24) {
        jump = $('#episode-jump').cloneNode(true);
        jump.id = 'am-episode-jump';
        const input = jump.querySelector('input');
        input.id = 'am-episode-number';
        input.inputMode = 'numeric';
        input.value = '';
        jump.querySelector('label').htmlFor = input.id;
        notice = document.createElement('p');
        notice.className = 'muted am-jump-notice';
        notice.setAttribute('role', 'status');
        bindEpisodeJump(jump, input, notice, value => {
          const number = Number(value.trim());
          if (!Number.isSafeInteger(number) || number < 1) return null;
          return grid.querySelector('[data-catalog-episode="' + row.season + '-' + number + '"]');
        }, 'Episodio non trovato in questa stagione.');
        header.append(jump);
      }
      picker.append(header);
      if (notice) picker.append(notice);
      picker.append(grid);
      picker.hidden = false;
    }
    function select(index) {
      if (!episodes[index]) return;
      row = episodes[index];
      begin(session.source, session.pinned);
    }
    function advance() {
      if (session?.hasNext !== false) select(episodes.indexOf(row) + 1);
    }
    function begin(preferred = filter, pinned = !!filter) {
      const order = available(row, item.type);
      const file = downloaded(item, row);
      const offline = onDisk(file);
      const next = nextEpisode();
      const following = episodes[episodes.indexOf(row) + 1];
      const hasNext = !!following && (!partialList ||
        (next?.season === following.season && next.episode === following.episode));
      const s = mount({ item, id, row, epList: episodes, order: partialList ? [] : order,
        pinned: pinned || partialList, update: refresh, next, hasNext, advance, select, episodeRow,
        offline: offline || partialList, partialList, fromDownloads });
      if (!s.offline) return start(pinned || order.includes(preferred) ? preferred : order[0]);
      s.attempt = ++attempt;
      s.source = preferred;
      viewer?.stop({ keepFullscreen: true }).catch(() => {});
      window.setOnlineStreamingPause?.(false);
      const saved = savedFor(row);
      s.resume = saved && !saved.completed ? saved : null;
      display(s, 'Scaricato');
      if (!offline || !/^[a-z0-9-]+$/.test(file.id) || !['hls', 'mp4'].includes(file.kind)) return failed();
      const path = file.kind === 'hls' ? 'index.m3u8' : 'video.mp4';
      stream(s, { format: file.kind, url: '/downloads/' + file.id + '/' + path });
    }
    play.onclick = () => begin();
    area.append(play);
    if (partialList && !fromDownloads && viewer?.details && allowed?.length !== 0) {
      const reload = document.createElement('button');
      reload.className = 'btn ghost';
      reload.textContent = 'Ricarica scheda';
      reload.onclick = () => {
        dispose();
        prepare(modal, item, row, onMetadata, filter);
      };
      area.append(reload);
    }
    refreshList = (keepSelection = false) => {
      if (tv && !session && !keepSelection) row = recommended();
      update();
    };
    renderSummary();
    update();
    if (fromDownloads && downloaded(item, row)?.id === requested.downloadId) begin();
  }
  window.anyOnline = { prepare, openDownloaded, openFile, close, back, toggleFull };
})();
