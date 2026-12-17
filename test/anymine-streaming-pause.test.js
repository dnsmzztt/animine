'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const model = require('../public/anymine/catalog-items');
const script = name => fs.readFileSync(path.join(__dirname, '../public', name + '.js'), 'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));

// Carica entrambi gli script come nella finestra desktop. Nessuna rete o attesa reale.
async function fixture({ type = 'tv', enabled = true, late = false, offline = false, requested } = {}) {
  const posts = [], selections = [], timers = new Set(), nodes = {};
  const select = key => nodes[key] ??= element();
  function element() {
    return {
      isConnected: true, classList: { toggle() {} }, setAttribute() {}, querySelector: select,
      showModal() { this.open = true; }, close() { this.open = false; }, getBoundingClientRect: () => ({}),
      append(...args) { for (const arg of args) if (arg.id) nodes['#' + arg.id] = arg; },
      replaceChildren() {}, add() {}, prepend() {}, focus() {},
    };
  }
  let listen, resolveCaps;
  const caps = new Promise(resolve => { resolveCaps = () => resolve({ downloads: { enabled } }); });
  const sources = type === 'film' ? ['altadefinizione'] : ['altadefinizione', 'eurostreaming'];
  const context = vm.createContext({
    state: { player: null }, navigator: { onLine: !offline }, $: select, $$: () => [], icon: () => '',
    addEventListener() {}, document: { documentElement: element(), createElement: element, body: element(), dispatchEvent() {},
      addEventListener() {}, removeEventListener() {} },
    Option: class {}, ResizeObserver: class { observe() {} }, CustomEvent: class {},
    setInterval(fn, ms) { assert.equal(ms, 60000); timers.add(fn); return fn; },
    clearInterval(fn) { timers.delete(fn); }, clearTimeout() {},
    api: route => route === '/api/capabilities' ? caps : Promise.resolve({ items: [] }),
    postJson(route, body) {
      assert.equal(route, '/api/downloads/streaming');
      posts.push(body.active);
      return Promise.resolve();
    },
    anyCatalogItems: model, anyDomains: { preferredSource: () => 'eurostreaming' },
    anyProgress: { get() {}, latest() {}, resumeFor() {} },
    anyViewer: {
      listen(fn) { listen = fn; }, async stop() {},
      async details() { return { id: 1, episodes: [{ season: 1, episode: 1, title: 'Episodio 1', sources }] }; },
      async play(selection) { selections.push(selection); return true; },
    },
  });
  context.window = context;
  vm.runInContext(script('app-downloads'), context);
  if (!late) resolveCaps();
  await settle();
  if (type !== 'anime') {
    vm.runInContext(script('anymine/online'), context);
    await context.anyOnline.prepare({ open: true, querySelector: select, addEventListener() {} },
      { title: 'Titolo', type, source: sources[0] }, requested);
  }
  return {
    context, posts, timers, selections, resolveCaps,
    click: id => select('#' + id).onclick(), tick: () => timers.forEach(fn => fn()),
    emit: (kind, selection = selections.at(-1)) => listen({ ...selection, kind }),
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
  f.click('am-exit');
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
  assert.deepEqual(f.selections.map(s => s.source), ['eurostreaming', 'altadefinizione']);
  f.emit('failed', f.selections[0]);
  assert.equal(f.timers.size, 1);
  assert.deepEqual(f.posts, [true]);
  f.tick();
  f.emit('failed');
  assert.equal(f.timers.size, 0);
  assert.deepEqual(f.posts, [true, true, false]);
  f.click('am-again');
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
  f.click('am-exit');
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
    f.click('am-exit');
    assert.deepEqual(f.posts, enabled ? [true, true, false] : []);
    assert.equal(f.timers.size, 0);
  }
});

test('senza AnyMine il cambio episodio mantiene la pausa e la riproduzione locale la termina', async () => {
  const f = await fixture({ type: 'anime' });
  const { state, startStreamingPause, stopStreamingPause } = f.context;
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
