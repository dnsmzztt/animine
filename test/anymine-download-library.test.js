'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const test = require('node:test');
const model = require('../public/anymine/catalog-items');
const { itemId } = require('../downloads/manager');

const film = { type: 'film', title: 'Stesso titolo', year: 2011, source: 'streamingcommunity' };
const tv = { ...film, type: 'tv', source: 'eurostreaming' };
const anime = { id: 'anime', source: 'unity', animeKey: 'unity:42', series: { title: film.title },
  episode: { number: 1.5 }, status: 'done', kind: 'hls', available: true, bytes: 42, progress: 1 };
function download(series, season = 1, episode = 1, extra = {}) {
  const number = `${season}.${episode}`;
  const animeKey = 'catalog:' + model.identity(series);
  return { ...anime, id: itemId(animeKey, number), animeKey, source: 'catalog', series,
    kind: series.type === 'film' ? 'mp4' : 'hls', episode: { number, season, episode, title: 'Una "puntata"' }, ...extra };
}

// Usiamo il codice reale della libreria e dei progressi con un DOM e un servizio download in memoria.
function fixture({ desktop = true, loading = false } = {}) {
  const posts = [], events = [], catalog = [], episodes = [], badges = [], handlers = {};
  function element() {
    const children = new Map();
    return {
      classList: { toggle() {}, contains: name => desktop && name === 'anymine' },
      dataset: {}, style: {}, innerHTML: '', children: [], options: [{ value: '10' }],
      setAttribute() {}, append(...args) { this.children.push(...args); }, replaceChildren(...args) { this.children = args; },
      addEventListener(name, fn) { this['on' + name] = fn; },
      querySelector(key) {
        if (key.startsWith('.dl-') && !this.innerHTML.includes(key.slice(1))) return null;
        if (!children.has(key)) children.set(key, element());
        return children.get(key);
      },
      querySelectorAll: () => [],
    };
  }
  const document = {
    ...element(), documentElement: element(), createElement: element, readyState: loading ? 'loading' : 'complete',
    addEventListener(name, fn) { handlers[name] = fn; },
    dispatchEvent(event) { events.push(event.type); },
  };
  const state = { view: 'detail', detail: { source: 'unity' }, progress: {} };
  const data = items => ({ items, limitBytes: 10 * 1024 ** 3, folder: '/offline', folderAvailable: true });
  const context = vm.createContext({
    document, navigator: { onLine: false }, state, $: key => document.querySelector(key),
    $$: key => key === '.ep-item[data-dl-key]' ? badges : [],
    esc: value => String(value).replaceAll('"', '&quot;'), icon: () => '', cardPoster: value => value || '',
    toast() {}, setTimeout() {}, clearTimeout() {}, addEventListener() {},
    CustomEvent: class { constructor(type) { this.type = type; } },
    localStorage: { getItem() { return null; }, setItem() {} },
    api: async route => route === '/api/capabilities' ? { downloads: { enabled: loading } } : data([]),
    postJson: async (route, body) => { posts.push({ route, ...body }); return data([]); },
    playEpisode: ep => episodes.push(ep.number),
    anyOnline: { openDownloaded: item => catalog.push(item) },
    showMenu(el, anchor, actions) { context.actions = actions; },
  });
  context.window = context;
  const run = name => vm.runInContext(fs.readFileSync(path.join(__dirname, '../public', name + '.js'), 'utf8'), context);
  if (desktop && !loading) context.anyCatalogItems = model;
  if (context.anyCatalogItems) run('anymine/progress');
  run('app-downloads');
  return { ui: context, posts, events, catalog, episodes, badges, handlers, state, apply: (...items) => context.applyDownloads(data(items)) };
}

test('la libreria separa film, serie, remake e anime e ordina S1 E10 dopo S1 E2', () => {
  const { ui, state, apply } = fixture();
  const movie = download(film);
  const two = download(tv, 1, 2);
  const ten = download(tv, 1, 10);
  const next = download(tv, 2, 1);
  const remake = download({ ...tv, year: 2020 });
  state.view = 'downloads';
  apply(movie, next, ten, two, anime, remake);
  assert.equal(ui.$('#downloads-count').textContent, '1 film · 5 episodi');
  const groups = ui.$('#downloads-list').children;
  assert.equal(groups.length, 4);
  const rows = group => group.querySelector('.dl-rows').children;
  assert.deepEqual(rows(groups[1]).map(row => row.dataset.dlId), [two.id, ten.id, next.id]);
  assert.match(rows(groups[1])[1].innerHTML, /S1 E10/);
  assert.match(rows(groups[1])[1].innerHTML, /stagione 1, episodio 10/);
  assert.match(rows(groups[1])[1].innerHTML, /Una &quot;puntata&quot;/);
  assert.match(rows(groups[0])[0].innerHTML, />Film</);
  assert.doesNotMatch(rows(groups[0])[0].innerHTML, /episodio|1\.1/i);
  assert.doesNotMatch(groups[0].innerHTML, /dl-series-remove/);
  assert.match(rows(groups[2])[0].innerHTML, /Episodio <strong>1\.5/);
  assert.equal(ui.catalogDownloadFor(film), movie);
  assert.equal(ui.catalogDownloadFor({ ...tv, source: 'streamingcommunity' }, 1, 10), ten);
  assert.equal(ui.catalogDownloadFor(tv, 1, 1), null);
  assert.deepEqual(Array.from(ui.catalogDownloadsFor(tv)), [two, ten, next]);
  apply();
  assert.match(ui.$('#downloads-empty').textContent, /film.*episodio/);
});

test('la riproduzione locale del catalogo non modifica la scheda anime e verifica ancora il disco al clic', () => {
  const { ui, state, apply, catalog, episodes } = fixture();
  const initial = state.detail;
  const movie = download(film), ep = download(tv);
  const offline = { ...ep, available: false };
  const failed = download(tv, 1, 2, { status: 'error' });
  apply(movie, ep, anime, failed);
  const play = ui.downloadRow(ep).querySelector('.dl-play');
  ui.downloadRow(movie).querySelector('.dl-play').onclick();
  play.onclick();
  apply(offline, anime, failed);
  play.onclick();
  assert.equal(ui.downloadRow(offline).querySelector('.dl-play'), null);
  assert.deepEqual(Array.from(ui.catalogDownloadsFor(tv)), []);
  assert.deepEqual(catalog, [movie, ep]);
  assert.equal(state.detail, initial);
  ui.playDownloaded(anime);
  assert.deepEqual(episodes, [1.5]);
  assert.equal(state.detail.source, 'unity');
  assert.equal(state.detail.episodes.length, 1);
});

test('badge ed evento seguono coda, avanzamento, errore e rimozione senza duplicare i poll', async () => {
  const { ui, events, apply, badges, posts } = fixture();
  const row = download(tv, 2, 10, { status: 'queued', kind: null, progress: 0 });
  const slot = {};
  badges.push({ dataset: { dlKey: row.animeKey + ':2.10' }, querySelector: () => slot });
  apply(row);
  apply({ ...row });
  assert.match(slot.innerHTML, /In coda/);
  apply({ ...row, status: 'downloading', progress: 0.41 });
  assert.match(slot.innerHTML, /41%/);
  const failed = { ...row, status: 'error' };
  apply(failed);
  assert.match(slot.innerHTML, /non riuscito/);
  await ui.downloadRow(failed).querySelector('.dl-retry').onclick();
  assert.equal(slot.innerHTML, '');
  assert.deepEqual(events, Array(4).fill('anymine:downloads-changed'));
  assert.deepEqual(posts[0], { route: '/api/downloads/retry', id: row.id });
  apply(row);
  await ui.downloadRow(row).querySelector('.dl-remove').onclick();
  assert.equal(posts[1].route, '/api/downloads/remove');
  assert.deepEqual(Array.from(posts[1].ids), [row.id]);
});

test('le fonti di Film e Serie TV cambiano a caldo senza togliere i file locali o riavviare gli errori', async () => {
  const { ui, state, apply, handlers, posts, catalog } = fixture();
  const enabled = { film: [film.source], tv: [film.source, tv.source] };
  ui.anyDomains = { enabledSources: type => enabled[type] };
  const change = () => handlers['anymine:playback-preference']();
  const movie = download({ ...film, poster: 'https://cdn.streamingcommunityz.ing/images/film.webp' });
  const series = { ...tv, source: film.source, sources: [tv.source, film.source] };
  const episode = download(series);
  const failed = download(series, 1, 2, { status: 'error' });
  const other = download(tv, 1, 3, { status: 'error' });
  const brokenMovie = download({ ...film, title: 'Altro film' }, 1, 1, { status: 'error' });
  state.view = 'downloads';
  apply(movie, episode, failed, other, brokenMovie, anime);
  const group = index => ui.$('#downloads-list').children[index];
  const row = (index, n = 0) => group(index).querySelector('.dl-rows').children[n];
  assert.match(group(0).innerHTML, /StreamingCommunity/);
  const retryMovie = row(2).querySelector('.dl-retry');
  enabled.film = [];
  change();
  assert.match(group(0).innerHTML, /File locale/);
  assert.doesNotMatch(group(0).innerHTML, /streamingcommunity/i);
  assert.match(row(2).innerHTML, /Fonte disattivata/);
  assert.equal(row(2).querySelector('.dl-retry'), null);
  assert.ok(row(2).querySelector('.dl-remove'));
  const retryEpisode = row(1, 1).querySelector('.dl-retry');
  assert.ok(retryEpisode);
  await retryMovie.onclick();
  enabled.tv = [tv.source];
  change();
  assert.equal(row(1, 1).querySelector('.dl-retry'), null);
  assert.ok(row(1, 2).querySelector('.dl-retry'));
  assert.ok(row(3).querySelector('.dl-play'));
  await retryEpisode.onclick();
  await ui.retryDownload(failed.id);
  assert.deepEqual(posts, []);
  row(0).querySelector('.dl-play').onclick();
  row(1).querySelector('.dl-play').onclick();
  assert.deepEqual(catalog, [movie, episode]);
  assert.equal(ui.catalogDownloadFor(series), episode);
  assert.deepEqual(Array.from(ui.catalogDownloadsFor(series)), [episode]);
  enabled.film = [film.source];
  change();
  assert.match(group(0).innerHTML, /StreamingCommunity/);
  assert.equal(row(1, 1).querySelector('.dl-retry'), null);
  await row(2).querySelector('.dl-retry').onclick();
  assert.deepEqual(posts, [{ route: '/api/downloads/retry', id: brokenMovie.id }]);
});

test('Già visti rimuove soltanto i record completi, leggendo i progressi dal rispettivo archivio', async () => {
  const { ui, state, apply, posts } = fixture();
  const movie = download(film), seen = download(tv, 2, 1), fresh = download(tv, 1, 1);
  const failed = download(tv, 2, 2, { status: 'error' });
  apply(movie, seen, fresh, anime, failed);
  state.progress['unity:42:1.5'] = { completed: true };
  state.progress[fresh.animeKey + ':1.1'] = { completed: true };
  ui.anyProgress.mark(film, [movie.episode], true);
  ui.anyProgress.mark(tv, [seen.episode, failed.episode], true);
  const groups = ui.cleanupGroups();
  assert.deepEqual(Array.from(groups.watched), [movie, seen, anime]);
  assert.deepEqual(Array.from(groups.partial), [failed]);
  ui.openCleanupMenu({});
  assert.match(ui.actions[0][1], /Già visti · 1 film · 2 episodi/);
  await ui.actions[0][2]();
  assert.deepEqual(Array.from(posts[0].ids), [movie.id, seen.id, anime.id]);
  assert.ok(ui.anyProgress.get(tv, 2, 1).completed);
});

test('i metadati non coerenti non finiscono nella libreria né sovrascrivono un anime', () => {
  const { ui, apply } = fixture();
  const ep = download(tv);
  apply(anime, { ...ep, animeKey: anime.animeKey }, { ...ep, source: 'unity' },
    { ...ep, kind: 'html' }, download(film, 2, 1), download({ ...film, source: 'eurostreaming' }),
    { ...ep, episode: { ...ep.episode, number: '1.10' } }, { ...ep, id: '../altro' }, null);
  assert.deepEqual(Array.from(ui.cleanupGroups().items), [anime]);
  assert.equal(ui.catalogDownloadFor(tv), null);
  assert.equal(ui.downloadFor(anime.animeKey, anime.episode.number), anime);
});

test('su web e Android senza catalogo restano disponibili i download anime', () => {
  const { ui, state, apply, events, episodes } = fixture({ desktop: false });
  state.progress['unity:42:1.5'] = { completed: true };
  apply(anime, download(film));
  assert.equal(ui.catalogDownloadFor(film), null);
  assert.deepEqual(Array.from(ui.cleanupGroups().watched), [anime]);
  ui.playDownloaded(anime);
  assert.deepEqual(episodes, [1.5]);
  assert.deepEqual(events, []);
});

test('il primo caricamento desktop aspetta i moduli del catalogo', async () => {
  const { ui, events, handlers } = fixture({ loading: true });
  assert.deepEqual(events, []);
  ui.anyCatalogItems = model;
  const movie = download(film);
  ui.navigator.onLine = true;
  ui.api = async route => route === '/api/capabilities' ? { downloads: { enabled: true } } : { items: [movie] };
  await handlers.DOMContentLoaded();
  assert.equal(ui.catalogDownloadFor(film), movie);
  assert.deepEqual(events, ['anymine:downloads-changed']);
});

test('i vecchi download di una serie restano disponibili dalla scheda mista senza cambiare ID sul disco', () => {
  const { ui, state, apply, catalog } = fixture();
  const euro = { ...tv, title: tv.title + ' (Serie TV)', year: undefined, detailPath: '/stesso-titolo/' };
  const community = { ...tv, source: 'streamingcommunity', detailPath: '/it/titles/18-stesso-titolo' };
  const [mixed] = model.merge([community, euro]);
  const first = download(euro);
  const second = download(mixed, 1, 2);
  const original = first.animeKey;
  state.view = 'downloads';
  apply(first, second, anime);
  assert.equal(ui.catalogDownloadFor(mixed, 1, 1), first);
  assert.equal(ui.catalogDownloadFor(euro, 1, 2), second);
  assert.equal(ui.catalogDownloadFor({ ...euro, detailPath: '/remake/' }, 1, 2), null);
  assert.deepEqual(Array.from(ui.catalogDownloadsFor(mixed)), [first, second]);
  assert.equal(ui.$('#downloads-list').children.length, 2);
  ui.playDownloaded(first);
  assert.equal(catalog[0], first);
  assert.equal(first.animeKey, original);
  ui.anyProgress.mark(mixed, [first.episode], true);
  assert.deepEqual(Array.from(ui.cleanupGroups().watched), [first]);
  apply(second, download({ ...mixed, year: 2005 }, 1, 3));
  assert.equal(ui.catalogDownloadFor(euro, 1, 2), null);
  assert.deepEqual(Array.from(ui.catalogDownloadsFor(euro)), []);
  assert.equal(ui.$('#downloads-list').children.length, 2);
});

test('i download precedenti si aprono offline con gli stessi ID, chiavi su disco e percorsi Eurostreaming', () => {
  const { ui, apply, catalog, posts } = fixture();
  const old = 'altadefinizione';
  const movie = download({ ...film, source: old, detailPath: '/azione/32-stesso-titolo-streaming.html' });
  const show = download({ ...tv, source: old, detailPath: '/serie-tv/71-stesso-titolo-streaming.html',
    sources: [old, 'eurostreaming'], detailPaths: { eurostreaming: '/stesso-titolo/' } }, 2, 4);
  apply(movie, show);
  const restored = ui.catalogDownloadFor(film);
  assert.equal(restored.id, movie.id);
  assert.equal(restored.animeKey, movie.animeKey);
  assert.equal(restored.series.source, 'streamingcommunity');
  assert.equal(restored.series.detailPath, undefined);
  assert.equal(ui.catalogDownloadFor(tv, 2, 4).series.detailPaths.eurostreaming, '/stesso-titolo/');
  ui.playDownloaded(movie);
  ui.playDownloaded(show);
  assert.deepEqual(catalog.map(row => row.id), [movie.id, show.id]);
  assert.doesNotMatch(JSON.stringify(catalog), /altadefinizione|-streaming\.html/);
  assert.equal(movie.series.source, old);
  assert.deepEqual(posts, []);
});
