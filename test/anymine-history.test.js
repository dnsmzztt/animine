'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const items = require('../public/anymine/catalog-items');
const read = name => fs.readFileSync(path.join(__dirname, '../public', name + '.js'), 'utf8');
const film = { type: 'film', title: 'Ritorno', source: 'streamingcommunity' };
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

test('il backup precedente ripristina preferiti e cronologia senza duplicati o indirizzi del catalogo dismesso', async () => {
  const f = fixture();
  const old = { ...film, source: 'altadefinizione', detailPath: '/azione/42-ritorno-streaming.html' };
  const backup = { kind: 'anymine-backup', version: 1, progress: {}, watchlist: [], hidden: {}, catalog: {
    favorites: [old], progress: [{ item: old, records: [{ position: 216, duration: 7200, updatedAt: today }] }],
  } };
  const restore = () => f.context.importBackup(new Blob([JSON.stringify(backup)]));
  await restore();
  await restore();
  assert.equal(f.context.anyCatalog.isSaved(film), true);
  assert.equal(f.context.anyCatalog.favorites().length, 1);
  assert.equal(f.progress.history().length, 1);
  assert.equal(f.progress.get(film).position, 216);
  await f.context.exportBackup();
  const data = await f.backup();
  assert.doesNotMatch(JSON.stringify(data.catalog), /altadefinizione|-streaming\.html/);
  assert.equal(data.catalog.favorites[0].source, 'streamingcommunity');
  assert.equal(data.catalog.progress[0].item.source, 'streamingcommunity');
});

const oldPoster = 'https://cdn.streamingcommunityz.eat/images/Film_01-x.webp';
const newPoster = oldPoster.replace('.eat/', '.ing/');

function artworkFixture() {
  const f = fixture();
  const ui = f.context;
  Object.assign(ui, { URLSearchParams, AbortSignal, Image: class {
    getAttribute(name) { return this[name]; }
  } });
  ui.document.readyState = 'loading';
  vm.runInContext(read('app-downloads'), ui);
  const api = ui.api;
  f.source = (origin, ok = true) => {
    ui.api = async path => {
      if (!path.startsWith('/api/preview-')) return api(path);
      const source = new URL(path, 'http://localhost').searchParams.get('source');
      return { source, origin, ok, items: [] };
    };
  };
  return f;
}

test('la CDN corrente segue le verifiche di home e ricerca senza toccare preferiti, cronologia, download e backup', async () => {
  const f = artworkFixture();
  const ui = f.context;
  const item = Object.freeze({ ...film, poster: oldPoster });
  const catalog = ui.anyCatalog;
  catalog.toggle(item);
  f.progress.importData([{ item, records: [{ completed: false, position: 100, duration: 750, updatedAt: today }] }]);
  const download = { id: 'film', source: 'catalog', series: item, status: 'done', kind: 'mp4', available: true,
    episode: { season: 1, episode: 1, number: '1.1' } };
  function shown(expected) {
    ui.renderHistory();
    assert.ok(f.rows()[0].innerHTML.includes(expected));
    assert.ok(ui.seriesGroup([download]).innerHTML.includes(expected));
    const suggestion = catalog.card(catalog.favorites()[0], true);
    assert.equal(suggestion.children[0].children[0].src, expected);
  }
  shown(oldPoster);
  f.source('https://streamingcommunityz.ing');
  await catalog.refresh(false);
  shown(newPoster);
  await ui.exportBackup();
  const { catalog: backup } = await f.backup();
  assert.equal(backup.favorites[0].poster, oldPoster);
  assert.equal(backup.progress[0].item.poster, oldPoster);
  assert.equal(download.series.poster, oldPoster);
  f.source('https://www.streamingcommunityz.eat');
  await catalog.browse({ type: 'film', q: 'Ritorno' });
  shown(oldPoster);
});

test('aggiorna le immagini pendenti e i segnaposti delle schede già montate solo al cambio di CDN valido', async () => {
  const f = artworkFixture();
  const ui = f.context;
  const { missingImage, browse, imageUrl } = ui.anyCatalog;
  const pending = Object.assign(new ui.Image(), { src: oldPoster, hidden: true });
  const loaded = Object.assign(new ui.Image(), { src: oldPoster, complete: true, naturalWidth: 450 });
  const placeholder = { dataset: {}, replaceWith(image) { this.replacement = image; } };
  missingImage(pending, placeholder);
  const art = f.select('#am-detail-hero .series-backdrop');
  art.dataset.amBackdrop = oldPoster;
  art.style = {};
  ui.document.querySelectorAll = selector => selector.startsWith('img[') ? [pending, loaded] : [placeholder];
  const search = () => browse({ type: 'film', q: 'Ritorno' });
  f.source('https://streamingcommunityz.ing', false);
  await search();
  f.source('https://streamingcommunityz.ing.evil.test');
  await search();
  f.source('https://streamingcommunityz.ing');
  await browse({ sources: ['eurostreaming'], q: 'Ritorno' });
  assert.equal(imageUrl(oldPoster), oldPoster);
  assert.equal(placeholder.replacement, undefined);
  await search();
  assert.equal(pending.src, newPoster);
  assert.equal(pending.hidden, false);
  assert.equal(loaded.src, oldPoster);
  assert.equal(placeholder.replacement.src, newPoster);
  assert.ok(art.style.backgroundImage.includes(newPoster));
  for (const other of ['https://image.tmdb.org/images/img.webp', 'https://cdn.streamingcommunityz.eat.example/images/x.jpg',
    oldPoster + '?s=1', oldPoster + '#x', oldPoster.replace('/images/', '/posters/'), oldPoster.replace('https:', 'http:'),
    oldPoster.replace('.webp', '.svg'), oldPoster.replace('/images/', '/images/../images/'), null, undefined]) {
    assert.equal(imageUrl(other), other);
  }
  assert.ok(fixture({ desktop: false }).context.cardPoster(oldPoster).includes(oldPoster));
});

test('il cambio dominio al Play aggiorna la copertina già montata senza un nuovo caricamento del catalogo', () => {
  const ui = { anyCatalogItems: items };
  let notify;
  ui.anyViewer = { onCatalogOrigin: callback => { notify = callback; } };
  const failed = { src: oldPoster, hidden: true, getAttribute(name) { return this[name]; } };
  const document = { querySelectorAll: selector => selector.startsWith('img[') ? [failed] : [], querySelector: () => null };
  vm.runInNewContext(read('anymine/catalog'), { window: ui, document, localStorage: { getItem: () => null } });
  assert.equal(typeof notify, 'function');
  notify('https://streamingcommunityz.ing.example');
  assert.equal(failed.src, oldPoster);
  notify('https://streamingcommunityz.ing');
  assert.equal(failed.src, newPoster);
  assert.equal(failed.hidden, false);
  assert.equal(ui.anyCatalog.imageUrl(oldPoster), newPoster);
});
