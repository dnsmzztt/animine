'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const model = require('../public/anymine/catalog-items');
const script = name => fs.readFileSync(path.join(__dirname, '../public', name + '.js'), 'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));

// DOM minimo per gli eventi del vero player di app.js. Nessuna rete o attesa reale.
function eventTarget() {
  const handlers = {};
  return {
    addEventListener(type, fn) { (handlers[type] ??= new Set()).add(fn); },
    removeEventListener(type, fn) { handlers[type]?.delete(fn); },
    dispatchEvent(event) {
      event.target ??= this;
      this['on' + event.type]?.(event);
      for (const fn of handlers[event.type] || []) fn(event);
      if (event.bubbles) this.parentNode?.dispatchEvent(event);
    },
    fire(type, fields) {
      this.dispatchEvent({ type, target: this, preventDefault() { this.defaultPrevented = true; }, stopPropagation() {}, ...fields });
    },
  };
}

async function fixture({ type = 'tv', enabled = true, late = false, offline = false, requested, episodes,
  sourceFilter, preferred = 'eurostreaming', native = true, withLibrary = false, deferCard = false } = {}) {
  const posts = [], selections = [], timers = new Set(), nodes = {}, controls = [], saves = [];
  const files = [];
  const details = [], fullscreen = [], stops = [], sizes = [], delays = new Set();
  const select = key => {
    if (key.startsWith('dialog[open]') || key.includes(':focus-visible') || key.startsWith('.popover-menu:')) return null;
    return nodes[key] ??= element();
  };
  const selectAll = key => {
    if (key === '.view') return [select('#view-catalog'), select('#view-player')];
    if (key === '.timing-open') return [select('#p-top .timing-open'), select('#episode-panel .timing-open')];
    return [];
  };
  function element() {
    const classes = new Set();
    return {
      ...eventTarget(), style: { setProperty() {}, removeProperty() {} }, children: [], dataset: {}, isConnected: true,
      classList: {
        add(...names) { names.forEach(name => classes.add(name)); },
        remove(...names) { names.forEach(name => classes.delete(name)); },
        contains(name) { return classes.has(name); },
        toggle(name, force = !classes.has(name)) { force ? classes.add(name) : classes.delete(name); return force; },
      },
      setAttribute(key, value) { this[key] = String(value); }, removeAttribute(key) { delete this[key]; },
      querySelector: select, querySelectorAll: selectAll, closest: () => null, matches: () => false,
      contains(node) { return node === this || this.children.includes(node); },
      getBoundingClientRect: () => ({ x: 0, y: 0, left: 0, top: 0, width: 1280, height: 720, right: 1280, bottom: 720 }),
      append(...args) { this.children.push(...args); for (const arg of args) if (arg.id) nodes['#' + arg.id] = arg; },
      prepend(...args) { this.append(...args); }, replaceChildren(...args) { this.children = args; }, add() {},
      focus() { document.activeElement = this; }, click() { this.fire('click'); }, setPointerCapture() {},
      showModal() { this.open = true; }, close() { this.open = false; }, remove() { this.removed = true; },
      async requestFullscreen() { document.fullscreenElement = this; document.fire('fullscreenchange'); },
    };
  }
  const document = {
    ...eventTarget(), querySelector: select, querySelectorAll: selectAll, createElement: element,
    documentElement: element(), body: element(), scrollingElement: element(), fullscreenEnabled: true,
    async exitFullscreen() { this.fullscreenElement = null; this.fire('fullscreenchange'); },
  };
  document.documentElement.classList.add('anymine');
  document.activeElement = document.body;
  select('#p-top').offsetHeight = 60;
  select('#p-controls').getBoundingClientRect = () => ({ top: 655 });
  select('.episode-actions').getBoundingClientRect = () => ({ top: 600 });
  select('#p-seek').getBoundingClientRect = () => ({ left: 0, width: 7200 });
  select('#p-speed').selectedOptions = [{ textContent: '1×' }];
  const video = Object.assign(select('#player'), {
    parentNode: document, duration: 1234, currentTime: 0, readyState: 2, paused: true, volume: 1, muted: false, ended: false, playbackRate: 1,
    async play() { this.paused = false; }, pause() { this.paused = true; }, load() {},
  });
  let listen, resolveCaps, notifyFull;
  const caps = new Promise(resolve => { resolveCaps = () => resolve({ downloads: { enabled } }); });
  const sources = type === 'film' ? ['streamingcommunity'] : ['streamingcommunity', 'eurostreaming'];
  const storage = new Map();
  const context = vm.createContext({
    ...eventTarget(), document, navigator: { onLine: !offline, platform: 'MacIntel' }, AbortController, innerWidth: 1280, innerHeight: 720,
    KeyboardEvent: class { constructor(type, data) { this.type = type; Object.assign(this, data); }
      preventDefault() { this.defaultPrevented = true; } },
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    Option: class {}, ResizeObserver: class { observe() {} }, MutationObserver: class { observe() {} },
    CustomEvent: class { constructor(type) { this.type = type; } },
    setInterval(fn, ms) { assert.equal(ms, 60000); timers.add(fn); return fn; },
    clearInterval(fn) { timers.delete(fn); }, setTimeout(fn) { delays.add(fn); return fn; }, clearTimeout(fn) { delays.delete(fn); },
    async fetch(route, options) {
      if (route === '/api/downloads/streaming') posts.push(JSON.parse(options.body).active);
      else assert.ok(['/api/capabilities', '/api/downloads', '/api/watchlist', '/api/progress', '/api/hidden'].includes(route), route);
      const items = route === '/api/downloads' ? files : [];
      return { ok: true, json: () => route === '/api/capabilities' ? caps : { items } };
    },
    anyCatalogItems: model, anyDomains: { preferredSource: () => preferred },
    anyProgress: {
      get() {}, latest() {}, resumeFor() {}, remember() {}, summary() {}, inResume() { return false; },
      save(item, record) { saves.push(record); },
    },
    anyViewer: {
      listen(fn) { listen = fn; }, async stop(opts) { stops.push(opts); }, resize(rect) { sizes.push(rect); },
      ...(native ? { onFullscreen(fn) { notifyFull = fn; }, async fullscreen(value) { fullscreen.push(value); return value; } } : {}),
      async control(command) { controls.push(command); return true; },
      async details(item) {
        details.push(item);
        return { id: 1, episodes: episodes || [{ season: 1, episode: 1, title: 'Episodio 1', sources }] };
      },
      async play(selection) { selections.push(selection); return true; },
    },
  });
  context.window = context;
  for (const name of ['episode-timing', 'player-actions', 'app', 'app-downloads']) {
    vm.runInContext(script(name), context, { filename: name + '.js' });
  }
  const state = vm.runInContext('state', context);
  state.view = 'catalog';
  context.init();
  if (!late) resolveCaps();
  await settle();
  const item = { title: 'Titolo', type, source: sources[0] };
  let undo;
  if (withLibrary) {
    vm.runInContext(script('anymine/progress'), context, { filename: 'anymine/progress.js' });
    context.anyMine = {
      onView() {},
      editProgress(action) {
        undo = action();
        assert.equal(typeof undo, 'function');
        document.fire('anymine:progress-changed');
      },
    };
  }
  if (type !== 'anime') {
    vm.runInContext(script('anymine/online'), context, { filename: 'anymine/online.js' });
    if (!deferCard) await context.anyOnline.prepare(select('#am-card-content'), item, requested, undefined, sourceFilter);
  }
  return {
    context, state, posts, timers, selections, resolveCaps, controls, saves, video, delays, select,
    details, fullscreen, notifyFull, stops, sizes, item, files,
    undo() { undo(); document.fire('anymine:progress-changed'); },
    choose(label) {
      const options = select('#episode-menu').children;
      const button = options.find(action => action.innerHTML.endsWith('</svg>' + label));
      assert.ok(button, label);
      button.click();
    },
    key: key => document.fire('keydown', { key, target: document.activeElement }),
    click(id) {
      const button = select('#' + id);
      assert.ok(!button.hidden && !button.disabled && !button.classList.contains('hidden'), id);
      button.click();
    },
    tick: () => timers.forEach(fn => fn()),
    emit: (kind, selection = selections.at(-1), fields = {}) => listen({ ...selection, ...fields, kind }),
  };
}

test('il film mette in pausa solo all’apertura del lettore, rinnova ogni minuto e libera la coda alla chiusura', async () => {
  const f = await fixture({ type: 'film' });
  assert.deepEqual(f.posts, []);
  f.click('am-card-play');
  assert.deepEqual(f.posts, [true]);
  f.tick();
  f.tick();
  assert.deepEqual(f.posts, [true, true, true]);
  f.click('btn-player-back');
  f.emit('failed');
  f.tick();
  assert.equal(f.timers.size, 0);
  assert.deepEqual(f.posts, [true, true, true, false]);
});

test('un file locale offline usa il titolo o la puntata richiesta e non sospende i download', async () => {
  for (const type of ['film', 'tv']) {
    const requested = type === 'tv' ? { season: 2, episode: 3 } : undefined;
    const f = await fixture({ type, requested, offline: true });
    let opened;
    f.context.anyPlayer = { openCatalog(item, row) { opened = [item.type, row.season, row.episode]; } };
    f.click('am-card-local');
    assert.deepEqual(opened, type === 'tv' ? ['tv', 2, 3] : ['film', 1, 1]);
    assert.deepEqual(f.posts, []);
    assert.deepEqual(f.selections, []);
    assert.equal(f.timers.size, 0);
  }
});

test('una sola pausa per la serie durante il cambio di fonte, con ripresa su errore e nuovo tentativo', async () => {
  const f = await fixture();
  f.click('am-card-play');
  f.emit('failed');
  assert.deepEqual(f.selections.map(s => s.source), ['eurostreaming', 'streamingcommunity']);
  f.emit('failed', f.selections[0]);
  assert.equal(f.timers.size, 1);
  assert.deepEqual(f.posts, [true]);
  f.tick();
  f.emit('failed');
  assert.equal(f.timers.size, 0);
  assert.deepEqual(f.posts, [true, true, false]);
  f.click('player-retry');
  f.click('am-switch');
  f.emit('back');
  assert.deepEqual(f.posts, [true, true, false, true, false]);
  assert.equal(f.timers.size, 0);
});

test('se il lettore rifiuta l’avvio la pausa termina anche lasciando l’errore aperto', async () => {
  const f = await fixture({ type: 'film' });
  f.context.anyViewer.play = async () => false;
  f.click('am-card-play');
  await settle();
  assert.deepEqual(f.posts, [true, false]);
  f.click('btn-player-back');
  assert.deepEqual(f.posts, [true, false]);
  assert.equal(f.timers.size, 0);
});

test('rispetta la disponibilità dei download anche con la risposta iniziale in ritardo', async () => {
  for (const enabled of [false, true]) {
    const f = await fixture({ enabled, late: true });
    f.click('am-card-play');
    assert.deepEqual(f.posts, []);
    f.resolveCaps();
    await settle();
    f.tick();
    f.click('btn-player-back');
    assert.deepEqual(f.posts, enabled ? [true, true, false] : []);
    assert.equal(f.timers.size, 0);
  }
});

test('senza AnyMine il cambio episodio mantiene la pausa e la riproduzione locale la termina', async () => {
  const f = await fixture({ type: 'anime' });
  const { state, context: { startStreamingPause, stopStreamingPause } } = f;
  state.player = { local: false };
  startStreamingPause();
  stopStreamingPause(true);
  state.player = { local: false };
  startStreamingPause();
  assert.equal(f.timers.size, 1);
  f.tick();
  state.player = { local: true };
  stopStreamingPause();
  assert.deepEqual(f.posts, [true, true, true, false]);
  assert.equal(f.timers.size, 0);
});

test('i comandi Anime gestiscono la superficie isolata, inclusi seek e schermo intero', async () => {
  const f = await fixture();
  f.click('am-card-play');
  assert.equal(f.state.view, 'player');
  assert.equal(f.state.player.catalog, true);
  f.emit('loaded', undefined, { host: 'esempio.invalid' });
  assert.doesNotMatch(f.select('#queue-meta').textContent, /esempio/);
  assert.doesNotMatch(f.select('#p-ep-info').textContent, /esempio/);
  f.emit('media', undefined, { position: 87, duration: 7200, paused: false, volume: 0.6, muted: false });
  assert.equal(f.select('#p-time').textContent, '1:27 / 2:00:00');
  assert.equal(f.select('#p-play')['aria-label'], 'Pausa');
  f.key(' ');
  f.key('ArrowRight');
  f.emit('key', undefined, { key: 'MediaRewind' });
  f.click('p-mute');
  f.select('#p-volume').value = '55';
  f.select('#p-volume').fire('input');
  f.select('#p-seek').fire('pointerdown', { isPrimary: true, button: 0, pointerId: 1, clientX: 213 });
  f.select('#p-speed').value = '1.5';
  f.select('#p-speed').fire('change');
  assert.deepEqual(f.controls.map(c => c.action), ['pause', 'seek', 'seek', 'mute', 'volume', 'seek', 'speed']);
  assert.deepEqual(f.controls.map(c => c.value), [undefined, 97, 77, undefined, 0.55, 213, 1.5]);
  assert.ok(f.controls.every(c => c.id === 1 && c.attempt === f.selections[0].attempt));
  f.emit('progress', undefined, { position: 213, duration: 7200, completed: false });
  f.key('f');
  await settle();
  assert.equal(f.select('#player-frame').classList.contains('am-full'), true);
  assert.equal(f.state.player.desktopFull, true);
  f.key('Escape');
  await settle();
  assert.deepEqual(f.fullscreen, [true, false]);
  assert.equal(f.select('#player-frame').classList.contains('am-full'), false);
  assert.equal(f.state.view, 'player');
  f.key('Escape');
  assert.equal(f.state.view, 'catalog');
  assert.equal(f.saves.at(-1).position, 213);
  assert.equal(f.saves.length, 1);
});

test('la puntata successiva cambia anche stagione e ignora eventi tardivi della precedente', async () => {
  const episodes = [1, 2].map(season => ({ season, episode: 1, title: 'Episodio 1', sources: ['streamingcommunity'] }));
  const f = await fixture({ episodes });
  f.click('am-card-play');
  assert.deepEqual(f.select('#queue-grid').children.map(entry => entry.children[0].title), ['S1 E1', 'S2 E1']);
  f.emit('media', undefined, { position: 225, duration: 250, paused: false });
  assert.equal(f.select('#nav-next').hidden, false);
  f.click('nav-next');
  assert.deepEqual(f.selections.map(s => s.season), [1, 2]);
  assert.equal(f.saves.at(-1).season, 1);
  assert.equal(f.saves.at(-1).next.season, 2);
  assert.equal(f.saves.at(-1).completed, true);
  f.emit('media', undefined, { position: 225, duration: 250, paused: false });
  assert.equal(f.select('#nav-next').hidden, true);
  f.emit('failed', f.selections[0]);
  assert.equal(f.select('#player-retry').classList.contains('hidden'), true);
  f.click('btn-player-back');
  assert.deepEqual(f.posts, [true, false]);
});

test('MP4 diretto, ripresa, salvataggio, rilascio del video e dei timer', async () => {
  const f = await fixture({ type: 'film' });
  f.context.anyProgress.get = () => ({ duration: 1234, position: 140 });
  f.click('am-card-play');
  f.emit('stream', undefined, { url: 'https://test.invalid/title.mp4', format: 'mp4' });
  const video = f.video;
  video.onloadedmetadata();
  video.oncanplay();
  assert.equal(video.currentTime, 140);
  f.key('ArrowRight');
  assert.equal(video.currentTime, 150);
  video.onseeked();
  f.click('p-mute');
  assert.equal(video.muted, true);
  f.click('p-play');
  assert.equal(video.paused, true);
  f.click('btn-player-back');
  assert.equal(f.saves.at(-1).position, 150);
  assert.equal(f.delays.size, 0);
  assert.equal(video, f.select('#player'));
  assert.equal(video.src, undefined);
  assert.equal(f.select('#p-center-flash').classList.contains('hidden'), true);
  assert.equal(video.onloadedmetadata, null);
  assert.equal(video.onseeked, null);
  assert.equal(video.onerror, null);
  assert.equal(f.controls.length, 0);
});

test('un errore HLS distrugge il flusso e prova il video isolato prima di cambiare fonte', async () => {
  const f = await fixture();
  let stopped = 0, error;
  f.context.Hls = class {
    static isSupported() { return true; }
    static Events = { ERROR: 'error' };
    on(name, callback) { error = callback; }
    loadSource() {}
    attachMedia() {}
    destroy() { stopped++; }
  };
  f.click('am-card-play');
  f.emit('stream', undefined, { url: 'https://test.invalid/show.m3u8', format: 'hls' });
  error('error', { fatal: true });
  await settle();
  assert.equal(stopped, 1);
  assert.equal(f.controls[0].action, 'fallback');
  assert.equal(f.video.paused, true);
  assert.equal(f.video.src, undefined);
  assert.equal(f.video.onerror, null);
  assert.equal(f.context.playbackMedia(), f.state.player.mediaAdapter);
  assert.equal(f.selections.length, 1);
  f.emit('failed');
  assert.equal(f.selections.length, 2);
  f.click('btn-player-back');
});

function seriesEpisodes() {
  return [1, 2].map(episode => ({ season: 1, episode, title: 'Episodio ' + episode,
    sources: ['streamingcommunity', 'eurostreaming'] }));
}

test('il filtro Eurostreaming prevale sulla preferenza, anche nella coda e al nuovo tentativo', async () => {
  const f = await fixture({ episodes: seriesEpisodes(), sourceFilter: 'eurostreaming', preferred: 'streamingcommunity' });
  assert.equal(f.details[0].source, 'eurostreaming');
  f.click('am-card-play');
  assert.equal(f.select('#am-switch').hidden, true);
  f.select('#queue-grid').children[1].children[0].click();
  f.emit('failed');
  assert.equal(f.select('#player-retry').classList.contains('hidden'), false);
  assert.match(f.select('#overlay-text').textContent, /Eurostreaming/);
  f.click('player-retry');
  assert.deepEqual(f.selections.map(s => [s.source, s.episode]), [
    ['eurostreaming', 1], ['eurostreaming', 2], ['eurostreaming', 2],
  ]);
  f.click('btn-player-back');
});

test('la fonte scelta nel lettore non viene sostituita in caso di errore o cambio puntata', async () => {
  const episodes = seriesEpisodes();
  episodes[1].sources = ['eurostreaming'];
  const f = await fixture({ episodes });
  assert.equal(Object.hasOwn(f.details[0], 'source'), false);
  f.click('am-card-play');
  f.click('am-switch');
  f.emit('failed');
  assert.deepEqual(f.selections.map(s => s.source), ['eurostreaming', 'streamingcommunity']);
  f.click('player-retry');
  f.emit('media', undefined, { position: 246, duration: 250, paused: false });
  f.click('nav-next');
  assert.deepEqual(f.selections.map(s => s.source), ['eurostreaming', 'streamingcommunity', 'streamingcommunity']);
  assert.match(f.select('#overlay-text').textContent, /Episodio non disponibile su StreamingCommunity/);
  assert.equal(f.select('#am-switch').hidden, false);
  f.click('am-switch');
  assert.equal(f.selections.at(-1).source, 'eurostreaming');
  assert.equal(f.selections.at(-1).episode, 2);
  f.click('btn-player-back');
});

test('la superficie lascia liberi i comandi e conserva le dimensioni anche dopo l’uscita nativa', async () => {
  const f = await fixture();
  const doc = f.context.document;
  doc.scrollingElement.scrollTop = 218;
  f.select('#am-card-play').focus();
  f.click('am-card-play');
  f.emit('media', undefined, { position: 540, duration: 7200, paused: false });
  f.click('p-fullscreen');
  await settle();
  const visible = f.sizes.at(-1);
  assert.equal(visible.y, 60);
  assert.ok(visible.y + visible.height <= 655);
  assert.equal(visible.viewport.height, 720);
  f.select('.player-dock').classList.add('hidden-ui');
  f.context.fire('resize');
  const idle = f.sizes.at(-1);
  assert.deepEqual(idle.viewport, visible.viewport);
  assert.equal(idle.y, 0);
  assert.equal(idle.height, 720);
  f.notifyFull(false);
  assert.equal(f.state.player.desktopFull, false);
  assert.equal(f.select('#player-frame').classList.contains('am-full'), false);
  assert.equal(f.select('#p-fullscreen')['aria-pressed'], 'false');
  assert.deepEqual(f.sizes.at(-1), visible);
  f.click('btn-player-back');
  assert.equal(f.state.player, null);
  assert.equal(f.context.playbackMedia(), f.video);
  assert.equal(f.state.view, 'catalog');
  assert.equal(f.select('#view-player').classList.contains('am-catalog-player'), false);
  assert.equal(f.select('#btn-player-back')['aria-label'], 'Torna alla serie');
  assert.equal(f.select('#am-switch').hidden, true);
  assert.equal(f.select('#queue-grid').children.length, 0);
  assert.equal(doc.scrollingElement.scrollTop, 218);
  assert.equal(doc.activeElement, f.select('#am-card-play'));
  assert.equal(f.delays.size, 0);
});

test('con un errore il lettore resta in fullscreen e permette di riprovare senza uscirne', async () => {
  const f = await fixture({ type: 'film' });
  f.click('am-card-play');
  f.emit('media', undefined, { position: 10, duration: 1234, paused: false });
  f.key('f');
  await settle();
  f.emit('failed');
  assert.equal(f.stops.at(-1).keepFullscreen, true);
  assert.equal(f.state.player.desktopFull, true);
  f.click('player-retry');
  assert.equal(f.select('#player-frame').classList.contains('am-full'), true);
  assert.deepEqual(f.fullscreen, [true]);
  f.key('Escape');
  await settle();
  f.key('Escape');
  assert.deepEqual(f.fullscreen, [true, false]);
  assert.equal(f.state.player, null);
});

test('la serie usa i tempi di intro e outro e il conto alla rovescia di Anime', async () => {
  const f = await fixture({ episodes: seriesEpisodes() });
  f.click('am-card-play');
  f.context.localStorage.setItem(f.context.timingKey(f.state.player),
    JSON.stringify({ duration: 500, start: 0, end: 42, outro: { start: 450, end: 498 } }));
  const time = position => f.emit('media', undefined, { position, duration: 500, paused: false });
  time(15);
  assert.equal(f.select('#skip-intro').hidden, false);
  f.click('skip-intro');
  assert.equal(f.controls.at(-1).action, 'seek');
  assert.equal(f.controls.at(-1).value, 42);
  time(450);
  assert.equal(f.select('#next-seconds').textContent, '8 s');
  time(457);
  assert.equal(f.select('#next-seconds').textContent, '1 s');
  assert.equal(f.selections.length, 1);
  time(458);
  assert.deepEqual(f.selections.map(s => s.episode), [1, 2]);
  assert.equal(f.saves.at(-1).completed, true);
  f.click('btn-player-back');
});

test('il file locale usa lo stesso video, esce con Indietro e rilascia l’URL temporaneo', async () => {
  const f = await fixture({ type: 'film', native: false, offline: true });
  const revoked = [];
  f.context.URL = { createObjectURL: () => 'blob:prova', revokeObjectURL: url => revoked.push(url) };
  let loaded = false;
  f.context.anyOnline.openFile({ item: { title: 'Film', type: 'film' }, row: { season: 1, episode: 1 },
    file: {}, loaded() { loaded = true; } });
  assert.equal(f.video.src, 'blob:prova');
  f.video.onloadedmetadata();
  f.video.oncanplay();
  assert.equal(loaded, true);
  assert.equal(f.select('#view-player').classList.contains('am-single'), true);
  f.key('f');
  assert.equal(f.context.document.fullscreenElement, f.select('#player-frame'));
  f.context.anyMineBack();
  assert.equal(f.context.document.fullscreenElement, null);
  assert.equal(f.state.view, 'player');
  f.context.anyMineBack();
  assert.equal(f.state.view, 'catalog');
  assert.equal(f.select('#view-player').classList.contains('am-single'), false);
  assert.deepEqual(revoked, ['blob:prova']);
  assert.deepEqual(f.posts, []);
  assert.equal(f.video.src, undefined);
  assert.equal(f.delays.size, 0);
});

test('scheda Film, rimuovi da Continua mantiene la posizione e il menu consente di ripristinare o azzerare', async () => {
  const f = await fixture({ type: 'film', withLibrary: true });
  const progress = f.context.anyProgress;
  progress.save(f.item, { position: 50, duration: 180 });
  f.context.document.fire('anymine:progress-changed');
  assert.match(f.select('#am-card-progress').innerHTML, /Mancano 2:10/);
  f.click('am-card-more');
  f.choose('Rimuovi da Continua a guardare');
  assert.equal(progress.inResume(f.item), false);
  assert.equal(progress.get(f.item).position, 50);
  assert.match(f.select('#am-card-play').children.at(-1), /Riprendi da 0:50/);
  f.undo();
  assert.equal(progress.inResume(f.item), true);
  f.select('.series-hero').fire('contextmenu', { clientX: 120, clientY: 160 });
  f.choose('Segna come visto');
  assert.equal(progress.get(f.item).completed, true);
  assert.match(f.select('#am-card-progress').innerHTML, /Visto/);
  f.click('am-card-more');
  f.choose('Segna come da vedere');
  assert.equal(progress.get(f.item), null);
  f.undo();
  assert.equal(progress.get(f.item).completed, true);
  assert.equal(f.selections.length, 0);
});

test('la scheda Serie segna fino a una puntata della seconda stagione e aggiorna riepilogo, ripresa e annullamento', async () => {
  const episodes = [...seriesEpisodes(), ...seriesEpisodes().map(ep => ({ ...ep, season: 2 }))];
  const f = await fixture({ episodes, withLibrary: true });
  const progress = f.context.anyProgress;
  const [header, grid] = f.select('#am-episode-picker').children;
  const season = header.children.at(-1);
  season.value = '2';
  season.fire('change');
  grid.children[0].fire('contextmenu', { clientX: 70, clientY: 200 });
  f.choose('Segna visti fino a qui');
  assert.equal(progress.summary(f.item).done, 3);
  assert.match(f.select('#am-card-progress').innerHTML, /3 di 4 episodi/);
  assert.match(f.select('#am-card-play').children.at(-1), /S2 E2/);
  f.click('am-card-more');
  f.choose('Azzera progressi e cronologia');
  assert.equal(progress.latest(f.item), null);
  assert.equal(f.select('#am-card-progress').hidden, true);
  f.undo();
  assert.equal(progress.summary(f.item).done, 3);
  assert.equal(f.select('#am-card-progress').hidden, false);
  assert.equal(f.selections.length, 0);
});

test('la coda permette di modificare altri episodi senza sovrascrivere quello in riproduzione', async () => {
  const f = await fixture({ episodes: seriesEpisodes(), withLibrary: true });
  const progress = f.context.anyProgress;
  f.click('am-card-play');
  const queue = f.select('#queue-grid');
  assert.equal(queue.children[0].children.length, 1);
  queue.children[1].children[1].click();
  assert.equal(f.select('#episode-menu').children.some(node => node.innerHTML.includes('fino a qui')), false);
  f.choose('Segna come visto');
  assert.equal(progress.get(f.item, 1, 1), null);
  assert.equal(progress.get(f.item, 1, 2).completed, true);
  assert.equal(queue.children[1].children[0].classList.contains('watched'), true);
  assert.equal(f.selections.length, 1);
  f.undo();
  assert.equal(progress.get(f.item, 1, 2), null);
  f.click('btn-player-back');
  assert.equal(f.state.view, 'catalog');
});

function catalogFile(series, season = 1, episode = 1, next) {
  return {
    id: series.type + '-' + season + '-' + episode, source: 'catalog', series,
    animeKey: 'catalog:' + model.identity(series), kind: 'mp4', status: 'done', available: true, progress: 1,
    episode: { season, episode, number: season + '.' + episode, next },
  };
}

test('Scarica invia solo id e tentativo attivi, ignora eventi tardivi e blocca il doppio clic', async () => {
  for (const type of ['film', 'tv']) {
    const f = await fixture({ type });
    const requests = [];
    f.context.anyViewer.download = async selection => {
      requests.push({ ...selection });
      f.files.push({ ...catalogFile(f.item), status: 'queued', progress: 0 });
      return true;
    };
    const button = f.select('#am-download');
    const stream = { url: 'https://test.invalid/movie.mp4', format: 'mp4', downloadable: true };
    f.click('am-card-play');
    if (type === 'tv') {
      f.click('am-switch');
      f.emit('stream', f.selections[0], stream);
      assert.equal(button.hidden, true);
    }
    const { id, attempt } = f.selections.at(-1);
    f.emit('stream', { id: id + 1, attempt }, stream);
    assert.equal(button.hidden, true);
    f.emit('stream', undefined, stream);
    assert.equal(button.title, 'Scarica');
    f.click('am-download');
    assert.equal(button.disabled, true);
    button.click();
    await settle();
    assert.deepEqual(requests, [{ id, attempt }]);
    assert.equal(button.title, 'In coda');
    assert.equal(button.disabled, true);
    f.click('btn-player-back');
    assert.equal(button.hidden, true);
  }
});

test('Scarica resta nascosto per i flussi non abilitati o se i download sono disattivati', async () => {
  for (const enabled of [false, true]) {
    const f = await fixture({ enabled });
    f.context.anyViewer.download = () => assert.fail();
    f.click('am-card-play');
    f.emit('stream', undefined, { url: 'https://test.invalid/video.mp4', format: 'mp4', downloadable: !enabled });
    assert.equal(f.select('#am-download').hidden, true);
    f.click('btn-player-back');
  }
});

test('da Download apre il film MP4 e la puntata HLS senza cercare fonti, anche con la rete disponibile', async () => {
  for (const type of ['film', 'tv']) {
    const f = await fixture({ type, deferCard: true });
    const file = type === 'film' ? catalogFile(f.item) : { ...catalogFile(f.item, 2, 3), kind: 'hls' };
    const route = '/downloads/' + file.id + (type === 'film' ? '/video.mp4' : '/index.m3u8');
    f.files.push(file);
    await f.context.refreshDownloads();
    let returned = 0;
    f.context.anyCatalog = {
      open(item, requested) {
        assert.equal(item, f.item);
        assert.deepEqual({ ...requested }, { season: file.episode.season, episode: file.episode.episode, downloadId: file.id });
        f.context.anyOnline.prepare(f.select('#am-card-content'), item, requested);
      },
      back() { returned++; },
    };
    f.video.canPlayType = mime => mime === 'application/vnd.apple.mpegurl' ? 'probably' : '';
    f.context.playDownloaded(file);
    await settle();
    assert.equal(f.video.src, route);
    assert.equal(f.select('#btn-player-back').title, 'Torna ai download');
    assert.equal(f.select('#am-switch').hidden, true);
    assert.equal(f.select('#am-download').hidden, true);
    f.video.onloadedmetadata();
    f.video.currentTime = 240;
    f.video.onseeked();
    f.click('btn-player-back');
    assert.equal(returned, 1);
    assert.equal(f.saves.at(-1).position, 240);
    assert.equal(f.saves.at(-1).season, file.episode.season);
    assert.equal(f.saves.at(-1).episode, file.episode.episode);
    assert.equal(f.video.src, undefined);
    assert.deepEqual([f.details, f.selections, f.controls, f.posts], [[], [], [], []]);
  }
});

test('la scheda preferisce il download allo streaming per Film e Serie e riattiva la rete solo per la puntata mancante', async () => {
  for (const type of ['film', 'tv']) {
    const f = await fixture({ type, episodes: type === 'tv' ? seriesEpisodes() : undefined });
    const file = catalogFile(type === 'film' ? f.item : { ...f.item, source: 'eurostreaming' });
    f.files.push(file);
    await f.context.refreshDownloads();
    f.context.anyProgress.get = () => ({ duration: 1234, position: 190 });
    f.click('am-card-play');
    assert.equal(f.video.src, '/downloads/' + file.id + '/video.mp4');
    f.video.onloadedmetadata();
    assert.equal(f.video.currentTime, 190);
    assert.deepEqual(f.selections, []);
    assert.deepEqual(f.posts, []);
    if (type === 'tv') {
      const queue = f.select('#queue-grid');
      queue.children[1].children[0].click();
      assert.equal(f.video.src, undefined);
      assert.deepEqual(f.selections.map(s => [s.source, s.episode]), [['eurostreaming', 2]]);
      assert.deepEqual(f.posts, [true]);
      queue.children[0].children[0].click();
      assert.equal(f.video.src, '/downloads/' + file.id + '/video.mp4');
      assert.deepEqual(f.posts, [true, false]);
    }
    f.click('btn-player-back');
    assert.equal(f.state.view, 'catalog');
  }
});

test('la coda offline rispetta i buchi, conserva il vero episodio successivo e attraversa le stagioni consecutive', async () => {
  const f = await fixture({ offline: true, deferCard: true });
  const missing = { season: 1, episode: 2 };
  const first = catalogFile(f.item, 1, 1, missing);
  const third = catalogFile(f.item, 1, 3, { season: 2, episode: 1 });
  const finale = catalogFile(f.item, 2, 1);
  f.files.push(finale, third, first, { ...catalogFile(f.item, 1, 2), available: false });
  await f.context.refreshDownloads();
  await f.context.anyOnline.prepare(f.select('#am-card-content'), f.item);
  f.click('am-card-play');
  const queue = f.select('#queue-grid');
  assert.deepEqual(queue.children.map(row => row.children[0].title), ['S1 E1', 'S1 E3', 'S2 E1']);
  f.select('#auto-next').checked = true;
  f.video.currentTime = 1200;
  f.video.onloadedmetadata();
  assert.equal(f.select('#nav-next').hidden, true);
  f.video.ended = true;
  f.video.onended();
  assert.equal(f.video.src, '/downloads/' + first.id + '/video.mp4');
  assert.equal(f.saves.at(-1).completed, true);
  assert.deepEqual(f.saves.at(-1).next, missing);

  f.video.ended = false;
  queue.children[1].children[0].click();
  f.video.onloadedmetadata();
  assert.equal(f.video.src, '/downloads/' + third.id + '/video.mp4');
  assert.equal(f.select('#nav-next').hidden, false);
  f.click('nav-next');
  assert.equal(f.video.src, '/downloads/' + finale.id + '/video.mp4');
  assert.equal(f.saves.at(-1).next.season, 2);
  assert.equal(f.saves.at(-1).next.episode, 1);
  await f.video.onerror();
  assert.match(f.select('#overlay-text').textContent, /Download non disponibile/);
  f.click('player-retry');
  assert.equal(f.video.src, '/downloads/' + finale.id + '/video.mp4');
  f.click('btn-player-back');
  assert.deepEqual([f.details, f.selections, f.controls, f.posts], [[], [], [], []]);
});

test('da una scheda offline Segna come visto non scambia un elenco parziale per la serie completa', async () => {
  const f = await fixture({ offline: true, deferCard: true, withLibrary: true });
  const first = catalogFile(f.item, 1, 1, { season: 1, episode: 2 });
  const third = catalogFile(f.item, 1, 3);
  f.files.push(first, third);
  await f.context.refreshDownloads();
  await f.context.anyOnline.prepare(f.select('#am-card-content'), f.item);
  const grid = f.select('#am-episode-picker').children[1];
  grid.children[0].children[1].click();
  f.choose('Segna come visto');
  const next = f.context.anyProgress.resumeFor(f.item);
  assert.deepEqual([next?.season, next?.episode], [1, 2]);
  assert.equal(f.context.anyProgress.summary(f.item), null);
});

test('un salto manuale durante l’outro non consuma il conto alla rovescia di un video diretto o scaricato', async () => {
  for (const offline of [false, true]) {
    const f = await fixture({ episodes: seriesEpisodes(), withLibrary: true });
    if (offline) {
      f.files.push(catalogFile(f.item));
      await f.context.refreshDownloads();
    }
    f.click('am-card-play');
    f.context.localStorage.setItem(f.context.timingKey(f.state.player),
      JSON.stringify({ duration: 500, outro: { start: 450, end: 498 } }));
    if (!offline) f.emit('stream', undefined, { format: 'mp4', url: 'https://test.invalid/title.mp4' });
    const video = f.video;
    video.duration = 500;
    video.currentTime = 450;
    video.fire('loadedmetadata');
    assert.equal(f.state.player.countdown.left, 8);
    f.key('ArrowRight');
    assert.equal(video.currentTime, 460);
    // Il browser può inviare il primo timeupdate solo a ricerca già conclusa.
    video.seeking = true;
    video.fire('seeking');
    video.seeking = false;
    video.fire('timeupdate');
    video.fire('seeked');
    assert.equal(f.state.player.row.episode, 1);
    assert.equal(f.state.player.countdown.left, 8);
    assert.equal(f.context.anyProgress.get(f.item, 1, 1).completed, false);
    video.currentTime = 468;
    video.fire('timeupdate');
    assert.equal(f.state.player.row.episode, 2);
    assert.equal(f.context.anyProgress.get(f.item, 1, 1).completed, true);
    assert.equal(video.onseeking, null);
    f.click('btn-player-back');
  }
});

test('F ed Esc controllano lo schermo intero desktop anche per un download senza superficie esterna', async () => {
  const f = await fixture({ type: 'film', offline: true, deferCard: true });
  // Esegui i veri gestori IPC del lettore senza avviare Electron né connetterti a una fonte.
  const { EventEmitter } = require('node:events');
  const filename = require.resolve('../desktop/online-player');
  const localRequire = require('node:module').createRequire(filename);
  const isolated = { setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, on() {},
    webRequest: { onBeforeRequest() {} } };
  const main = { exports: {} };
  vm.runInNewContext(fs.readFileSync(filename, 'utf8'), {
    module: main, URL,
    require: name => name === 'electron' ? { session: { fromPartition: () => isolated } } : localRequire(name),
  }, { filename });
  const origin = 'http://localhost:9000';
  const handlers = new Map();
  const win = new EventEmitter();
  const owner = win.webContents = new EventEmitter();
  owner.mainFrame = { url: origin + '/' };
  owner.ipc = { handle: (name, fn) => handlers.set(name, fn), on() {} };
  owner.send = (name, value) => { if (name === 'viewer:fullscreen') f.notifyFull(value); };
  owner.isDestroyed = win.isDestroyed = () => false;
  let full = false;
  win.isFullScreen = () => full;
  win.setFullScreen = enabled => {
    full = enabled;
    win.emit(enabled ? 'enter-full-screen' : 'leave-full-screen');
  };
  main.exports.attachOnline(win, origin);
  const event = { sender: owner, senderFrame: owner.mainFrame };
  const fullscreen = handlers.get('viewer:fullscreen');
  assert.throws(() => fullscreen({ ...event, senderFrame: { url: origin } }, true), /Accesso/);
  assert.equal(fullscreen(event, 'true'), false);
  f.context.anyViewer.fullscreen = async enabled => fullscreen(event, enabled);
  f.context.anyViewer.stop = async options => handlers.get('viewer:stop')(event, options);
  f.files.push(catalogFile(f.item));
  await f.context.refreshDownloads();
  await f.context.anyOnline.prepare(f.select('#am-card-content'), f.item);
  f.click('am-card-play');
  f.video.fire('loadedmetadata');
  f.key('f');
  await settle();
  assert.equal(full, true);
  assert.equal(f.select('#player-frame').classList.contains('am-full'), true);
  assert.equal(f.context.document.fullscreenElement, undefined);
  f.key('Escape');
  await settle();
  assert.equal(full, false);
  assert.equal(f.state.view, 'player');
  assert.equal(f.select('#player-frame').classList.contains('am-full'), false);
  assert.deepEqual([f.details, f.selections], [[], []]);
  f.click('btn-player-back');
});

test('un MP4 illeggibile passa allo streaming solo con Guarda online e conserva puntata e posizione al cambio fonte', async () => {
  const f = await fixture({ episodes: seriesEpisodes(), requested: { season: 1, episode: 2 }, withLibrary: true });
  const file = catalogFile(f.item, 1, 2);
  f.files.push(file);
  await f.context.refreshDownloads();
  f.context.anyProgress.save(f.item, { season: 1, episode: 2, position: 87, duration: 1234 });
  f.click('am-card-play');
  assert.equal(f.video.src, '/downloads/' + file.id + '/video.mp4');
  await f.video.onerror();
  await settle();
  assert.match(f.select('#overlay-text').textContent, /Download non disponibile/);
  assert.equal(f.select('#player-retry').textContent, 'Guarda online');
  assert.equal(f.select('#am-switch').hidden, true);
  assert.deepEqual([f.selections, f.posts], [[], []]);

  f.click('player-retry');
  assert.deepEqual(f.posts, [true]);
  assert.equal(f.select('#player-retry').textContent, 'Riprova');
  f.emit('media', undefined, { position: 116, duration: 1234, paused: false });
  f.click('am-switch');
  assert.deepEqual(f.selections.map(s => [s.source, s.season, s.episode, s.position]), [
    ['eurostreaming', 1, 2, 87], ['streamingcommunity', 1, 2, 116],
  ]);
  f.click('btn-player-back');
  assert.deepEqual(f.posts, [true, false]);
});

test('da Download un MP4 illeggibile riprova solo il file locale anche con la rete disponibile', async () => {
  const f = await fixture({ type: 'film', deferCard: true });
  const file = catalogFile(f.item);
  f.files.push(file);
  await f.context.refreshDownloads();
  f.context.anyCatalog = {
    open: (item, requested) => f.context.anyOnline.prepare(f.select('#am-card-content'), item, requested),
    back() {},
  };
  f.context.playDownloaded(file);
  await settle();
  await f.video.onerror();
  await settle();
  assert.equal(f.select('#player-retry').textContent, 'Riprova');
  assert.equal(f.select('#am-switch').hidden, true);
  f.click('player-retry');
  assert.equal(f.video.src, '/downloads/' + file.id + '/video.mp4');
  f.click('btn-player-back');
  assert.deepEqual([f.details, f.selections, f.posts, f.controls], [[], [], [], []]);
});

test('un MP4 interrotto trasferisce al video isolato la posizione più recente della stessa puntata', async () => {
  const f = await fixture({ type: 'tv', withLibrary: true, episodes: seriesEpisodes(), requested: { season: 1, episode: 2 } });
  f.context.anyProgress.save(f.item, { season: 1, episode: 2, position: 100, duration: 5400 });
  f.click('am-card-play');
  f.emit('stream', undefined, { format: 'mp4', url: 'https://test.invalid/title.mp4' });
  const { id, attempt } = f.selections.at(-1);
  f.video.duration = 5400;
  f.video.fire('loadedmetadata');
  assert.equal(f.video.currentTime, 100);
  f.video.currentTime = 900.25;
  f.video.fire('timeupdate');
  // Un errore del decoder può azzerare il video prima del salvataggio periodico.
  f.video.currentTime = 0;
  f.video.duration = NaN;
  f.video.error = { code: 3 };
  await f.video.onerror();
  assert.equal(f.controls.length, 1);
  assert.deepEqual({ ...f.controls[0] }, { id, attempt, action: 'fallback', position: 900.25, duration: 5400 });
  assert.equal(f.context.anyProgress.get(f.item, 1, 2).position, 900.25);
  assert.equal(f.context.anyProgress.get(f.item, 1, 1), null);
  f.emit('media', undefined, { position: 900.25, duration: 5400, paused: false });
  assert.equal(f.context.playbackMedia().currentTime, 900.25);
  assert.equal(f.selections.length, 1);
  f.click('btn-player-back');
});

test('il passaggio al video isolato scarta tempi invalidi, conclusi o di una ricerca ancora in corso', async () => {
  for (const [position, duration, seeking] of [[0, 100], [-1, 100], [100, 100], [101, 100],
    [NaN, 100], [10, Infinity], [10, 59], [10, 86401], [40, 100, true]]) {
    const f = await fixture({ type: 'film' });
    f.click('am-card-play');
    f.emit('stream', undefined, { format: 'mp4', url: 'https://test.invalid/title.mp4' });
    const { id, attempt } = f.selections[0];
    Object.assign(f.video, { duration, currentTime: position, seeking: !!seeking });
    f.video.fire('loadedmetadata');
    f.video.error = { code: 3 };
    await f.video.onerror();
    assert.deepEqual({ ...f.controls[0] }, { id, attempt, action: 'fallback' });
    f.click('btn-player-back');
  }
});

test('una serie migrata riapre la puntata dalla fonte filtrata senza riutilizzare l’indirizzo dismesso', async () => {
  const f = await fixture({ withLibrary: true, deferCard: true, episodes: seriesEpisodes() });
  const previous = { type: 'tv', source: 'altadefinizione', year: 2024, title: 'La gabbia',
    detailPath: '/serie-tv/28104-la-gabbia-streaming.html' };
  f.context.anyProgress.importData([{ item: previous, records: [
    { season: 1, episode: 2, position: 161, duration: 1234, updatedAt: 100 },
  ] }]);
  const [entry] = f.context.anyProgress.resume('tv');
  await f.context.anyOnline.prepare(f.select('#am-card-content'), entry.item, undefined, undefined, 'streamingcommunity');
  assert.equal(f.details[0].source, 'streamingcommunity');
  assert.equal(f.details[0].title, previous.title);
  assert.equal(f.details[0].year, previous.year);
  assert.doesNotMatch(JSON.stringify(f.details), /altadefinizione|serie-tv|28104/);
  f.click('am-card-play');
  assert.equal(f.select('#am-switch').hidden, true);
  assert.deepEqual(f.selections.map(s => [s.source, s.season, s.episode, s.position]), [
    ['streamingcommunity', 1, 2, 161],
  ]);
  f.click('btn-player-back');
});

test('gli interruttori TV filtrano scheda, coda e riprova anche da un preferito della fonte spenta', async () => {
  for (const [allowed, disabled] of [['streamingcommunity', 'eurostreaming'], ['eurostreaming', 'streamingcommunity']]) {
    const episodes = [...seriesEpisodes(), { season: 1, episode: 3, title: 'Episodio 3', sources: [disabled] }];
    const f = await fixture({ deferCard: true, episodes, preferred: disabled });
    f.context.anyDomains.enabledSources = type => type === 'tv' ? [allowed] : [];
    const detailPaths = { [allowed]: '/attiva/', [disabled]: '/spenta/' };
    const item = { ...f.item, source: disabled, detailPaths };
    await f.context.anyOnline.prepare(f.select('#am-card-content'), item, undefined, undefined, disabled);
    assert.equal(f.details[0].source, allowed);
    assert.deepEqual([...f.details[0].enabledSources], [allowed]);
    assert.deepEqual(Object.keys(f.details[0].detailPaths), [allowed]);
    assert.equal(item.detailPaths[disabled], '/spenta/');
    f.click('am-card-play');
    assert.equal(f.select('#am-switch').hidden, true);
    assert.equal(f.select('#queue-grid').children.length, 2);
    f.select('#queue-grid').children[1].children[0].click();
    f.emit('failed');
    assert.equal(f.selections.length, 2);
    f.click('player-retry');
    assert.deepEqual(f.selections.map(s => [s.source, s.episode]), [[allowed, 1], [allowed, 2], [allowed, 2]]);
    assert.ok(f.selections.every(s => s.enabledSources.join() === allowed));
    f.click('btn-player-back');
  }
});

test('Film e Serie TV senza fonti mantengono dati e file locali, senza richiesta di streaming', async () => {
  for (const type of ['film', 'tv']) {
    const f = await fixture({ type, deferCard: true, withLibrary: true });
    f.context.anyDomains.enabledSources = requested => requested === type ? [] : ['streamingcommunity'];
    const episode = type === 'tv' ? 3 : 1;
    f.context.anyProgress.save(f.item, { season: 1, episode, position: 75, duration: 1000 });
    let selected;
    f.context.anyPlayer = { openCatalog: (item, row) => { selected = [item.type, row.season, row.episode]; } };
    await f.context.anyOnline.prepare(f.select('#am-card-content'), f.item);
    const message = f.select('#am-watch').children[0].textContent;
    assert.match(message, /Nessuna fonte attiva/);
    assert.match(message, type === 'tv' ? /serie TV/ : /film/);
    f.click('am-card-local');
    assert.deepEqual(selected, [type, 1, episode]);
    assert.equal(f.context.anyProgress.latest(f.item).position, 75);
    assert.deepEqual([f.details, f.selections, f.posts], [[], [], []]);
  }
});

test('il download resta riproducibile anche se tutte le fonti della sua sezione sono spente', async () => {
  for (const type of ['film', 'tv']) {
    const f = await fixture({ type, deferCard: true });
    f.context.anyDomains.enabledSources = () => [];
    const file = catalogFile(f.item);
    f.files.push(file);
    await f.context.refreshDownloads();
    await f.context.anyOnline.prepare(f.select('#am-card-content'), f.item);
    f.click('am-card-play');
    assert.equal(f.video.src, '/downloads/' + file.id + '/video.mp4');
    assert.equal(f.select('#am-switch').hidden, true);
    f.video.onerror();
    await settle();
    assert.notEqual(f.select('#player-retry').textContent, 'Guarda online');
    assert.deepEqual([f.details, f.selections, f.controls, f.posts], [[], [], [], []]);
    f.click('btn-player-back');
  }
});

test('il cambio di fonti in visione mantiene la posizione e non tenta la fonte rimossa', async () => {
  const f = await fixture({ deferCard: true, episodes: seriesEpisodes(), withLibrary: true });
  let active = ['streamingcommunity', 'eurostreaming'];
  f.context.anyDomains.enabledSources = type => type === 'tv' ? active : [];
  await f.context.anyOnline.prepare(f.select('#am-card-content'), f.item);
  f.click('am-card-play');
  const first = f.selections[0];
  assert.equal(first.source, 'streamingcommunity');
  f.emit('media', first, { position: 145, duration: 1800, paused: false, volume: 1 });
  active = ['eurostreaming'];
  f.context.document.fire('anymine:playback-preference');
  assert.equal(f.selections[1].source, 'eurostreaming');
  assert.equal(f.selections[1].position, 145);
  assert.equal(f.select('#am-switch').hidden, true);
  f.emit('failed', first);
  f.emit('failed');
  assert.equal(f.selections.length, 2);
  f.click('player-retry');
  assert.equal(f.selections[2].source, 'eurostreaming');
  active = [];
  f.context.document.fire('anymine:playback-preference');
  assert.match(f.select('#overlay-text').textContent, /Nessuna fonte attiva/);
  assert.equal(f.selections.length, 3);
  assert.equal(f.context.anyProgress.latest(f.item).position, 145);
  f.click('btn-player-back');
});
