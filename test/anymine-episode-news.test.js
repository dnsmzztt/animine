'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const model = require('../public/anymine/catalog-items');
const script = name => fs.readFileSync(path.join(__dirname, '../public/anymine', name + '.js'), 'utf8');
const settle = () => new Promise(resolve => setImmediate(resolve));
const tv = { source: 'eurostreaming', type: 'tv', title: 'Ritorno', year: 2022, detailPath: '/ritorno/' };
const film = { ...tv, type: 'film', source: 'streamingcommunity' };
const ep = (season, episode) => ({ season, episode });

// Richieste e timer controllati, con gli stessi progressi e le stesse chiavi dell'app.
async function fixture({ storage = new Map(), latest = ep(1, 4), favorites = [film, tv], enabledSources } = {}) {
  const handlers = new Map(), delays = new Set(), notices = [], requests = [], dots = [];
  let tick, redraws = 0;
  const state = { player: null, view: 'discover' };
  const ctx = vm.createContext({
    state, navigator: { onLine: true }, anyCatalogItems: model, anyDomains: { enabledSources },
    localStorage: { getItem: key => storage.get(key) ?? null, setItem: (key, value) => storage.set(key, value) },
    document: { addEventListener: (type, fn) => handlers.set(type, fn) },
    setInterval(fn, ms) { assert.equal(ms, 30 * 60_000); tick = fn; },
    setTimeout(fn) { delays.add(fn); return fn; }, clearTimeout(fn) { delays.delete(fn); },
    anyCatalog: { favorites: () => [...favorites], isSaved: item => favorites.includes(item) },
    anyViewer: { async latest(item) {
      requests.push(item);
      return typeof latest === 'function' ? latest(item) : latest;
    } },
    anyMine: { favorites() { redraws++; } },
    updateFavoritesDot() { dots.push(ctx.anyEpisodeNews.pending()); },
    notifyNewEpisodes(rows) { notices.push(structuredClone(rows)); },
  });
  ctx.window = ctx;
  for (const name of ['progress', 'episode-news']) vm.runInContext(script(name), ctx, { filename: name + '.js' });
  const news = ctx.anyEpisodeNews;
  news.start();
  await settle();
  return {
    ctx, state, news, progress: ctx.anyProgress, requests, notices, dots, storage,
    redraws: () => redraws,
    check(row) { latest = row; return tick(); },
    fire(name) { handlers.get('anymine:' + name)(); },
    setFavorites(items) { favorites = items; this.fire('favorites-changed'); },
    async flush() {
      const queued = [...delays];
      delays.clear();
      for (const callback of queued) await callback();
    },
  };
}

test('al primo controllo registra le puntate esistenti, esclude i film e non ripete gli avvisi al riavvio', async () => {
  const f = await fixture();
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].type, 'tv');
  assert.equal(f.news.fresh(tv), null);
  assert.equal(f.news.pending(), false);
  assert.deepEqual(f.notices, []);
  await f.check(ep(1, 5));
  assert.deepEqual(f.notices, [[{ title: tv.title, ep: 'S1 E5' }]]);
  assert.equal(f.dots.at(-1), true);
  assert.equal(f.news.fresh(film), null);
  const reopened = await fixture({ storage: f.storage, latest: ep(1, 5) });
  assert.equal(reopened.news.pending(), true);
  assert.equal(reopened.news.fresh(tv).episode, 5);
  assert.deepEqual(reopened.notices, []);
});

test('la presa visione rimuove il punto, conserva il badge e riconosce una nuova stagione', async () => {
  const f = await fixture();
  await f.check(ep(1, 5));
  f.news.acknowledge();
  assert.equal(f.dots.at(-1), false);
  assert.equal(f.news.fresh(tv).episode, 5);
  const reopened = await fixture({ storage: f.storage, latest: ep(1, 5) });
  assert.equal(reopened.news.pending(), false);
  assert.equal(reopened.news.fresh(tv).episode, 5);
  await reopened.check(ep(2, 1));
  assert.deepEqual(reopened.notices, [[{ title: tv.title, ep: 'S2 E1' }]]);
  assert.equal(reopened.news.pending(), true);
  reopened.state.view = 'watchlist';
  await reopened.check(ep(2, 2));
  assert.equal(reopened.news.pending(), false);
  assert.equal(reopened.redraws(), 1);
  assert.equal(reopened.news.fresh(tv).episode, 2);
});

test('una puntata già vista non genera avvisi e iniziare quella nuova spegne il badge', async () => {
  const f = await fixture();
  f.progress.mark(tv, [ep(1, 5)], true);
  await f.check(ep(1, 5));
  assert.deepEqual(f.notices, []);
  assert.equal(f.news.fresh(tv), null);
  await f.check(ep(1, 6));
  assert.equal(f.news.pending(), true);
  f.progress.save(tv, { ...ep(1, 6), position: 15, duration: 1200 });
  f.fire('online-closed');
  assert.equal(f.dots.at(-1), false);
  assert.equal(f.news.fresh(tv), null);
  await f.check(ep(1, 7));
  f.progress.mark(tv, [ep(1, 7)], true);
  f.fire('progress-changed');
  assert.equal(f.news.pending(), false);
  assert.equal(f.news.fresh(tv), null);
});

test('rimuovere e riaggiungere una serie riparte senza avvisi vecchi, anche con una richiesta in corso', async () => {
  const f = await fixture();
  await f.check(ep(1, 5));
  let finish;
  const pending = f.check(() => new Promise(resolve => { finish = resolve; }));
  f.setFavorites([film]);
  assert.equal(f.news.fresh(tv), null);
  assert.equal(f.news.pending(), false);
  finish(ep(1, 6));
  await pending;
  assert.equal(f.notices.length, 1);
  assert.equal(f.news.fresh(tv), null);
  f.setFavorites([film, tv]);
  await f.check(ep(1, 7));
  await f.flush();
  assert.equal(f.notices.length, 1);
  assert.equal(f.news.pending(), false);
  await f.check(ep(1, 8));
  assert.equal(f.notices.length, 2);
});

test('nessuna regressione su risposte vuote, in ritardo o non valide, offline e durante la visione', async () => {
  const f = await fixture();
  await f.check(ep(1, 5));
  for (const row of [null, ep(1, 3), ep(2, 0), ep(1, 5.5), () => { throw new Error('offline'); }]) {
    await f.check(row);
    assert.equal(f.news.fresh(tv).episode, 5);
  }
  const count = f.requests.length;
  f.ctx.navigator.onLine = false;
  await f.check(ep(1, 6));
  f.ctx.navigator.onLine = true;
  f.state.player = {};
  await f.check(ep(1, 6));
  assert.equal(f.requests.length, count);
  f.state.player = null;
  await f.check(ep(1, 5));
  assert.equal(f.notices.length, 1);
});

test('le novità TV usano solo le fonti attive e non modificano i percorsi dei preferiti', async () => {
  const item = { ...tv, sources: ['eurostreaming', 'streamingcommunity'], detailPaths: {
    eurostreaming: '/ritorno/', streamingcommunity: '/it/titles/10-ritorno',
  } };
  let active = ['streamingcommunity'];
  const f = await fixture({ favorites: [item], enabledSources: type => type === 'tv' ? active : [] });
  assert.equal(f.requests.length, 1);
  assert.deepEqual([...f.requests[0].enabledSources], active);
  assert.equal(f.requests[0].source, 'streamingcommunity');
  assert.deepEqual(Object.keys(f.requests[0].detailPaths), active);
  assert.equal(item.detailPaths.eurostreaming, '/ritorno/');
  active = [];
  f.fire('playback-preference');
  await f.flush();
  await f.check(ep(1, 5));
  assert.equal(f.requests.length, 1);
  assert.equal(f.notices.length, 0);
  active = ['eurostreaming'];
  f.fire('playback-preference');
  await f.flush();
  assert.deepEqual(Object.keys(f.requests.at(-1).detailPaths), active);
  assert.equal(f.notices.length, 1);
  assert.equal(f.news.fresh(item).episode, 5);
});

test('una verifica in ritardo non notifica puntate di una fonte spenta durante la richiesta', async () => {
  let active = ['eurostreaming'];
  const f = await fixture({ enabledSources: () => active });
  let finish;
  const pending = f.check(() => new Promise(resolve => { finish = resolve; }));
  active = [];
  f.fire('playback-preference');
  finish(ep(1, 6));
  await pending;
  await f.flush();
  assert.equal(f.requests.length, 2);
  assert.deepEqual(f.notices, []);
  assert.equal(f.news.fresh(tv), null);
  active = ['streamingcommunity'];
  f.fire('playback-preference');
  await f.check(ep(1, 5));
  assert.equal(f.news.fresh(tv).episode, 5);
});
