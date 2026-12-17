'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const items = require('../public/anymine/catalog-items');
const read = name => fs.readFileSync(path.join(__dirname, '../public', name + '.js'), 'utf8');
const film = { type: 'film', title: 'Ritorno', source: 'altadefinizione' };
const series = { type: 'tv', title: 'Ritorno', source: 'eurostreaming' };
const order = [{ season: 1, episode: 1 }, { season: 1, episode: 2 }, { season: 2, episode: 1 }];
const today = new Date(2026, 8, 24, 12).getTime();

function fixture({ desktop = true } = {}) {
  const elements = new Map(), storage = new Map(), posts = [], opened = [], notices = [];
  function element(tag) {
    const classes = new Set(), children = [], selectors = new Map();
    return {
      dataset: {}, children, addEventListener() {}, remove() {}, click() {},
      classList: { contains: cls => classes.has(cls), toggle(cls, on) { if (on) classes.add(cls); else classes.delete(cls); } },
      setAttribute(key, value) { this[key] = value; },
      append(...nodes) { children.push(...nodes); },
      prepend(...nodes) { children.unshift(...nodes); },
      replaceChildren(...nodes) { children.splice(0, children.length, ...nodes); },
      querySelector(selector) {
        if (!selectors.has(selector)) selectors.set(selector, element());
        return selectors.get(selector);
      },
      lastElementChild: tag === 'section' ? element() : null,
    };
  }
  function select(key) {
    if (!elements.has(key)) elements.set(key, element());
    return elements.get(key);
  }
  const document = { documentElement: { classList: { contains: cls => cls === 'anymine' } },
    createElement: element, querySelector: select, querySelectorAll: () => [], addEventListener() {}, dispatchEvent() {}, body: element() };
  let blob;
  const context = vm.createContext({
    document, CustomEvent: class {}, navigator: { platform: 'MacIntel' }, confirm: () => true,
    localStorage: { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) },
    setInterval() {}, setTimeout() {}, clearTimeout() {}, Blob, Date: class extends Date { static now() { return today; } },
    URL: { createObjectURL(value) { blob = value; return 'blob:backup'; } },
    async fetch(url, options = {}) {
      assert.equal(url, '/api/backup');
      if (options.method === 'POST') {
        posts.push(JSON.parse(options.body));
        return { ok: true, json: () => ({ progress: 0, watchlist: 0 }) };
      }
      return { ok: true, json: () => ({ kind: 'anymine-backup', version: 1, progress: {}, watchlist: [], hidden: {} }) };
    },
  });
  context.window = context;
  const run = script => vm.runInContext(script, context);
  run(read('app'));
  run(read('app-library'));
  const state = run('state');
  state.view = 'history';
  const view = run('historyView');
  context.refreshProgressViews = context.renderHistory;
  context.toast = (text, undo) => notices.push({ text, undo });
  context.loadWatchlist = context.loadProgress = context.loadHidden = async () => {};
  if (desktop) {
    context.anyCatalogItems = items;
    run(read('anymine/progress'));
    run(read('anymine/catalog'));
    context.anyCatalog.open = (...args) => opened.push(args);
  }
  const seed = () => {
    state.progress['unity:1:1'] = {
      series: { title: 'Il porto', slug: 'il-porto', total: 1 }, completed: true, position: 600, duration: 600, updatedAt: today - 3000,
    };
    if (!desktop) return;
    const history = context.anyProgress;
    history.importData([
      { item: series, order, records: [
        { ...order[0], position: 60, duration: 60, completed: true, updatedAt: today - 86400000 },
        { ...order[1], position: 60, duration: 60, completed: true, updatedAt: today - 4000 },
        { ...order[2], position: 30, duration: 60, completed: false, updatedAt: today - 2000 },
      ] },
      { item: film, records: [{ completed: true, position: 750, duration: 750, updatedAt: today - 1000 }] },
    ]);
  };
  return { context, state, seed, view, select, opened, notices, posts, progress: context.anyProgress,
    rows: () => select('#history-list').children.flatMap(section => section.lastElementChild.children),
    backup: async () => JSON.parse(await blob.text()) };
}

test('cronologia mista per giorno e titolo, filtri, conteggi e apertura della puntata corretta', () => {
  const f = fixture();
  f.seed();
  f.context.renderHistory();
  assert.equal(f.select('#history-list').children.length, 2);
  assert.deepEqual(f.rows().map(row => row.dataset.type), ['film', 'tv', undefined, 'tv']);
  assert.match(f.rows()[1].innerHTML, /S1 E2, S2 E1/);
  assert.match(f.rows()[1].innerHTML, /2 di 3 episodi visti/);
  assert.match(f.rows()[0].innerHTML, /Visto/);
  f.rows()[1].children[0].onclick();
  assert.equal(f.opened[0][0].type, 'tv');
  assert.deepEqual({ ...f.opened[0][1] }, order[2]);
  const stats = () => f.select('#history-stats').innerHTML;
  assert.match(stats(), /<strong>25 min<\/strong>.*<strong>4<\/strong>.*<strong>1<\/strong>/);
  f.view.filter = 'done';
  f.context.renderHistory();
  assert.deepEqual(f.rows().map(row => row.dataset.type), ['film', undefined]);
  f.view.filter = 'ongoing';
  f.context.renderHistory();
  assert.deepEqual(f.rows().map(row => row.dataset.type), ['tv', 'tv']);
  f.progress.mark(series, [order[2]], true, order);
  f.context.renderHistory();
  assert.equal(f.rows().length, 0);
  assert.match(stats(), /<strong>2<\/strong>/);
  f.view.query = 'RITORNO';
  f.view.filter = 'all';
  f.context.renderHistory();
  assert.equal(f.rows().length, 3);
});

test('la X rimuove le sole puntate della giornata e Annulla ripristina anche la visibilità originale', () => {
  const f = fixture();
  f.seed();
  f.progress.hide(series);
  f.context.renderHistory();
  f.rows()[1].querySelector('.history-remove').onclick();
  assert.equal(f.progress.history().length, 2);
  assert.ok(f.progress.get(film));
  assert.ok(f.progress.get(series, 1, 1));
  assert.equal(f.progress.get(series, 1, 2), null);
  assert.equal(f.progress.get(series, 2, 1), null);
  f.notices.at(-1).undo();
  assert.equal(f.progress.history().length, 4);
  assert.equal(f.progress.resume().length, 0);
  assert.ok(f.state.progress['unity:1:1']);
});

test('la cancellazione di film e serie richiede conferma, preserva gli anime ed è annullabile', () => {
  const f = fixture();
  f.seed();
  f.context.confirm = () => false;
  f.context.clearCatalogHistory();
  assert.equal(f.progress.history().length, 4);
  f.context.confirm = () => true;
  f.context.clearCatalogHistory();
  assert.equal(f.progress.history().length, 0);
  assert.equal(f.rows().length, 1);
  assert.ok(f.state.progress['unity:1:1']);
  f.notices.at(-1).undo();
  assert.equal(f.progress.history().length, 4);
});

test('backup della libreria intera, importazione senza inviare i dati del catalogo al server e supporto dei vecchi file', async () => {
  const f = fixture();
  f.seed();
  f.progress.hide(series);
  f.context.anyCatalog.toggle(film);
  await f.context.exportBackup();
  const data = await f.backup();
  assert.equal(data.kind, 'anymine-backup');
  assert.deepEqual(data.catalog.favorites, [{ ...film, sources: [film.source], detailPaths: {} }]);
  assert.equal(data.catalog.progress.length, 2);
  const target = fixture();
  target.context.anyCatalog.toggle(series);
  const restore = input => target.context.importBackup(new Blob([JSON.stringify(input)]));
  await restore(data);
  assert.ok(!Object.hasOwn(target.posts[0], 'catalog'));
  assert.equal(target.progress.history().length, 4);
  assert.equal(target.progress.resume().length, 0);
  assert.match(target.notices.at(-1).text, /4 progressi e 1 preferito/);
  assert.ok(target.context.anyCatalog.isSaved(film));
  assert.ok(target.context.anyCatalog.isSaved(series));
  await restore(data);
  assert.match(target.notices.at(-1).text, /0 progressi e 0 preferiti/);
  await restore(target.posts[0]);
  assert.equal(target.progress.history().length, 4);
  await restore({ ...data, catalog: { progress: null } });
  assert.equal(target.posts.length, 3);
  assert.match(target.notices.at(-1).text, /non validi/);
  target.context.anyCatalog.importData = () => { throw Error('QuotaExceeded'); };
  await restore(data);
  assert.match(target.notices.at(-1).text, /parziale/);
});

test('la cronologia solo anime rimane disponibile senza gli script desktop', async () => {
  const f = fixture({ desktop: false });
  f.seed();
  f.context.renderHistory();
  assert.equal(f.rows().length, 1);
  assert.match(f.rows()[0].innerHTML, /Il porto/);
  await f.context.exportBackup();
  assert.equal(f.select('#history-stats').hidden, false);
});

test('le novità delle serie TV usano lo stesso indicatore di Preferiti e si azzerano alla lettura', () => {
  const f = fixture();
  let unread = true;
  f.context.anyMine = { hasFreshEpisodes: () => unread, acknowledgeFresh: () => { unread = false; } };
  const nav = f.select('[data-view="watchlist"]');
  f.context.updateFavoritesDot();
  assert.ok(nav.classList.contains('has-news'));
  f.context.acknowledgeNewEpisodes();
  assert.equal(unread, false);
  assert.ok(!nav.classList.contains('has-news'));
});

test('la statistica anime include anche i progressi storici senza scheda', () => {
  const f = fixture();
  f.state.progress['unity:9:1'] = { completed: true, position: 120, duration: 120, updatedAt: today };
  f.context.renderHistory();
  assert.equal(f.select('#history-stats').hidden, false);
  assert.match(f.select('#history-stats').innerHTML, /<strong>2 min<\/strong>/);
});
