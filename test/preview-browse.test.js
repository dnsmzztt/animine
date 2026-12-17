'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createBrowse } = require('../preview-browse');
const { defaults } = require('../source-domains');
const { parse } = require('../catalog-parser');

const alta = 'altadefinizione';
const euro = 'eurostreaming';
const oldEuro = 'https://eurostream.beauty';
const domains = { check: async source => ({ ok: true, origin: source === euro ? oldEuro : defaults[source] }) };
const response = data => ({ status: 200, text: typeof data === 'string' ? data : JSON.stringify(data) });
const archive = items => response({ ok: true, items, count: items.length });
const sample = { title: 'Inception', year: 2010, kind: 'movie', genres: ['Azione', 'Fantascienza'],
  rating: '8.8', durationMin: 148, plot: 'Un viaggio nel sogno.', posterUrl: 'https://img.altadefinizionex.press/t/p/w500/abc.jpg',
  backdropUrl: 'https://img.altadefinizionex.press/t/p/w1280/xyz.jpg', id: 2353, legacyId: 2353, slug: 'inception', trailerKey: 'secret' };

test('cerca nell’archivio paginato, dà priorità alle corrispondenze esatte e scarta link e campi estranei', async () => {
  const calls = [];
  const browse = createBrowse({ domains, parse, read: async (url, opts) => {
    calls.push({ url: new URL(url), opts });
    return response({ ok: true, count: 32, items: [
      { title: 'Un altro Inception', kind: 'movie', year: 2020, posterUrl: 'https://other.example/x.jpg' },
      sample,
    ] });
  } });
  const result = await browse({ source: alta, q: 'Inception', type: 'film', page: 2 });
  assert.equal(result.ok, true);
  assert.equal(result.total, 32);
  assert.equal(result.hasMore, false);
  assert.deepEqual(result.items[0], {
    type: 'film', title: 'Inception', year: 2010, description: sample.plot, genre: 'Azione / Fantascienza',
    runtime: '148 min', detailPath: '/azione/2353-inception-streaming.html', rating: 8.8, poster: sample.posterUrl, backdrop: sample.backdropUrl,
  });
  assert.equal(result.items[1].poster, undefined);
  const { url, opts } = calls[0];
  assert.equal(url.origin, defaults[alta]);
  assert.equal(url.pathname, '/api/v1/web/archive');
  assert.equal(url.search, '?offset=30&limit=30&tipo=Film&q=Inception');
  assert.equal(opts.maxRedirects, 0);
  assert.ok(opts.timeout <= 10000 && opts.maxBytes <= 2 * 1024 * 1024);
  assert.equal(opts.body, undefined);
  await browse({ source: alta, q: 'a &tipo=Film#1' });
  assert.equal(calls[1].url.searchParams.get('q'), 'a &tipo=Film#1');
  assert.equal(calls[1].url.searchParams.has('tipo'), false);
});

test('applica i filtri di genere e popolarità, mostra un solo film al cinema e non invia pagine inesistenti', async () => {
  const visited = [];
  const browse = createBrowse({ domains, parse, read: async url => {
    visited.push(url.slice(defaults[alta].length));
    if (url.endsWith('/cinema')) return response('<a href="/azione/42-film-streaming.html" data-kind="movie" data-title="Titolo" data-year="2000">Titolo</a>');
    return archive([sample]);
  } });
  const film = await browse({ source: alta, section: 'cinema', type: 'film' });
  assert.deepEqual(film.items, [{ title: 'Titolo', type: 'film', detailPath: '/azione/42-film-streaming.html', year: 2000 }]);
  assert.equal((await browse({ source: alta, section: 'cinema', page: 2 })).items.length, 0);
  assert.equal((await browse({ source: alta, section: 'views', type: 'tv' })).items.length, 0);
  await browse({ source: alta, section: 'azione', type: 'film', page: 2 });
  assert.deepEqual(visited, ['/cinema', '/api/v1/web/archive?offset=0&limit=30&tipo=Serie+TV&sort=Views&count=1',
    '/api/v1/web/archive?offset=30&limit=30&tipo=Film&genere=Azione']);
});

test('il modulo del precedente Eurostreaming riutilizza le risposte e conserva solo serie TV', async () => {
  const calls = [];
  const browse = createBrowse({ domains, parse, read: async (url, opts) => {
    calls.push({ url, opts });
    return response({ data: [
      { title: 'El Camino', type: 'movie', release_date: '2019-10-11' },
      { title: 'Breaking Bad', type: 'serie', slug: 'breaking-bad', release_date: '2008-01-20', vote_average: '9.5',
        overview: 'Una serie.', poster_path: '/abc.jpg', backdrop_paths: '["/xyz.jpg"]' },
      { title: 'Prova', type: 'unknown' },
      { title: '<script>falso</script>', type: 'serie' },
    ] });
  } });
  const [mix, tv, movies] = await Promise.all(['all', 'tv', 'film'].map(type => browse({ source: euro, type, q: 'Breaking Bad' })));
  assert.equal(calls.length, 1);
  const [{ url, opts }] = calls;
  assert.equal(url, oldEuro + '/search-route');
  assert.equal(opts.method, 'POST');
  assert.deepEqual(opts.headers, { 'Content-Type': 'application/json' });
  assert.deepEqual(JSON.parse(opts.body), { host: 'eurostream.beauty', locale: 'it', searchTerm: 'Breaking Bad' });
  assert.equal(mix.items.length, 1);
  assert.equal(mix.items[0].title, 'Breaking Bad');
  assert.deepEqual(tv.items, [{ title: 'Breaking Bad', type: 'tv', detailPath: '/serie/breaking-bad', year: 2008, rating: 9.5,
    description: 'Una serie.', poster: 'https://image.tmdb.org/t/p/w500/abc.jpg', backdrop: 'https://image.tmdb.org/t/p/w780/xyz.jpg' }]);
  assert.deepEqual(movies.items, []);
});

function card(id, series = false) {
  return '<a class="m-card" data-meta="2024" href="/' + (series ? 'serie' : 'film') + '/test-' + id +
    '"><div><span>Titolo ' + id + '</span></div></a>';
}

test('sfoglia le righe Eurostreaming prima di seguire il pager previsto, senza accettare link di terzi', async () => {
  const visited = [];
  const browse = createBrowse({ domains, parse, read: async url => {
    visited.push(url);
    if (url.endsWith('/serie')) return response(Array.from({ length: 31 }, (_, i) => card(i, true)).join('') +
      '<a href="/serie/page/2" rel="next">Altri</a>');
    return response(card(32, true) + '<a href="https://unrelated.example/serie/page/3" rel="next">Altri</a>');
  } });
  const results = [];
  for (const page of [1, 2, 3, 4]) results.push(await browse({ source: euro, type: 'tv', page }));
  assert.deepEqual(results.map(r => [r.items.length, r.hasMore]), [[30, true], [1, true], [1, false], [0, false]]);
  assert.equal(results[1].items[0].title, 'Titolo 30');
  assert.equal(results[2].items[0].title, 'Titolo 32');
  assert.deepEqual(visited, [oldEuro + '/serie', oldEuro + '/serie/page/2']);
});

test('i percorsi delle sezioni seguono il tipo richiesto e non inventano categorie', async () => {
  const visited = [];
  const browse = createBrowse({ domains, parse, read: async url => {
    visited.push(url.slice(oldEuro.length));
    return response(card(1) + card(2, true) + '<a rel="next" href="/popolare/page/2?media_type=series">Avanti</a>');
  } });
  const popular = await browse({ source: euro, type: 'tv', section: 'views' });
  assert.equal(popular.items.length, 1);
  assert.equal(popular.items[0].type, 'tv');
  assert.equal(popular.hasMore, true);
  await browse({ source: euro, type: 'tv', section: 'views', page: 2 });
  await browse({ source: euro, type: 'film', section: 'commedia' });
  await browse({ source: euro, type: 'tv', section: 'commedia' });
  assert.equal((await browse({ source: euro, type: 'tv', section: 'novita' })).items[0].type, 'tv');
  assert.equal((await browse({ source: euro, type: 'film', section: 'novita' })).items.length, 0);
  assert.equal((await browse({ source: euro, type: 'all', section: 'novita' })).items.length, 1);
  assert.equal((await browse({ source: euro, type: 'all', section: 'views' })).items.length, 1);
  await browse({ source: euro, type: 'film', section: 'drammatico' });
  await browse({ source: euro, type: 'tv', section: 'drammatico' });
  assert.deepEqual(visited, ['/popolare?media_type=series', '/popolare/page/2?media_type=series',
    '/serie/commedia', '/novita', '/serie/drammatiche']);
});

test('termina le sezioni che rimandano alla home senza mai seguire il redirect', async () => {
  const calls = [];
  const browse = createBrowse({ domains, parse, read: async url => {
    calls.push(url);
    return { status: 308, headers: { location: '/' } };
  } });
  const result = await browse({ source: euro, type: 'tv', section: 'azione', page: 2 });
  assert.equal(result.ok, true);
  assert.equal(result.hasMore, false);
  assert.deepEqual(result.items, []);
  assert.deepEqual(calls, [oldEuro + '/serie/azione/page/2']);
});

test('rifiuta parametri non validi, domini non verificati, redirect, errori e risposte troppo grandi', async () => {
  let visits = 0;
  let active = { ok: false };
  let fixture;
  const browse = createBrowse({ parse, domains: { check: async () => active }, read: async () => { visits++; return fixture; } });
  for (const args of [null, {}, { source: 'unity' }, { source: euro, type: 'all/' }, { source: euro, q: '\r\n' },
    { source: euro, section: '__proto__' }, { source: alta, q: 'a'.repeat(121) }, { source: alta, page: -1 },
    { source: alta, page: 1501 }, { source: alta, page: '1.2' }]) {
    await assert.rejects(browse(args), error => error.statusCode === 400);
  }
  assert.equal((await browse({ source: alta })).ok, false);
  active = { ok: true, origin: 'https://127.0.0.1' };
  assert.equal((await browse({ source: alta })).ok, false);
  assert.equal(visits, 0);
  active = { ok: true, origin: defaults[alta] };
  for (fixture of [{ status: 302, headers: { location: 'https://other.example' } }, { status: 403 },
    response('invalid'), response({ items: [] }), response(' '.repeat(2 * 1024 * 1024 + 1))]) {
    const result = await browse({ source: alta });
    assert.equal(result.ok, false);
    assert.deepEqual(result.items, []);
    assert.equal(result.hasMore, false);
  }
  assert.equal(visits, 5);
  fixture = archive([]);
  assert.equal((await browse({ source: alta })).ok, true);
});

test('l’archivio WordPress usa il form GET, la paginazione locale e solo le categorie disponibili', async () => {
  const calls = [];
  const registry = { check: async () => ({ origin: defaults[euro], ok: true }) };
  const browse = createBrowse({ domains: registry, parse, read: async (url, opts) => {
    calls.push(url.slice(defaults[euro].length));
    assert.equal(opts.method ?? 'GET', 'GET');
    assert.equal(opts.body, undefined);
    if (url.endsWith('?s=no')) return response('<ul class="recent-posts"></ul>');
    return response('<ul class="recent-posts"><li id="post-123" class="post type-post category-serie-tv-archive">' +
      '<a href="/breaking-bad-36/" title="Breaking Bad">Breaking Bad</a></li></ul>' +
      '<a class="next page-numbers" href="' + defaults[euro] + '/page/2/?s=Breaking+Bad">Avanti</a>');
  } });
  const result = await browse({ source: euro, q: 'Breaking Bad' });
  assert.equal(result.hasMore, true);
  assert.deepEqual(result.items, [{ title: 'Breaking Bad', type: 'tv', detailPath: '/breaking-bad-36/' }]);
  await browse({ source: euro, q: 'Breaking Bad', page: 2 });
  await browse({ source: euro, type: 'tv', page: 2 });
  await browse({ source: euro, type: 'tv', section: 'novita' });
  for (const section of ['views', 'horror', 'drammatico', 'cinema']) {
    assert.deepEqual((await browse({ source: euro, section })).items, []);
  }
  const none = await browse({ source: euro, q: 'no' });
  assert.ok(none.ok && !none.hasMore && !none.items.length);
  assert.deepEqual(calls, ['/?s=Breaking+Bad', '/page/2/?s=Breaking+Bad', '/category/serie-tv-archive/page/2/', '/', '/?s=no']);
});

test('la richiesta Film a Eurostreaming non esegue neppure il controllo del dominio', async () => {
  let calls = 0;
  const browse = createBrowse({ domains: { check: async () => { calls++; } }, read: async () => { calls++; }, parse });
  for (const q of ['', 'Inception']) {
    const result = await browse({ source: euro, type: 'film', q });
    assert.ok(result.ok && !result.hasMore && !result.items.length);
  }
  assert.equal(calls, 0);
});

test('la scheda della serie usa legacyId e non accetta slug con separatori mascherati', async () => {
  const browse = createBrowse({ domains, parse, read: async () => archive([
    { kind: 'series', title: 'Breaking Bad', legacyId: 24930, id: 1, slug: 'breaking-bad', genres: ['Drammatico'] },
    { kind: 'movie', title: 'Film', id: 5, slug: 'x%2Fy', genres: ['Azione'] },
  ]) });
  const result = await browse({ source: alta });
  assert.equal(result.items[0].detailPath, '/serie-tv/24930-breaking-bad-streaming.html');
  assert.equal(result.items[1].detailPath, undefined);
});
