'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createBrowse } = require('../preview-browse');
const { defaults } = require('../source-domains');
const { parse } = require('../catalog-parser');

const community = 'streamingcommunity';
const euro = 'eurostreaming';
const oldEuro = 'https://eurostream.beauty';
const domains = { check: async source => ({ ok: true, origin: source === euro ? oldEuro : defaults[source] }) };
const response = data => ({ status: 200, text: typeof data === 'string' ? data : JSON.stringify(data) });
function markup(component, props) {
  const page = JSON.stringify({ component, props }).replaceAll('&', '&amp;').replaceAll('"', '&quot;');
  return response('<div id="app" data-page="' + page + '"></div>');
}
const archive = (titles, totalCount = titles.length) => markup('Titles/Browse', { titles, totalCount });
const sample = { name: 'Inception', type: 'movie', id: 2353, slug: 'inception', score: '8.8',
  last_air_date: '2010-07-16', images: [{ type: 'poster', filename: 'abc.webp' }], secret: 'private' };
const series = { id: 10426, slug: 'la-gabbia', name: 'La gabbia', type: 'tv', seasons_count: 2 };

test('la ricerca di StreamingCommunity usa l’archivio pubblico e dà priorità alle corrispondenze esatte', async () => {
  const calls = [];
  const browse = createBrowse({ domains, parse, read: async (url, opts) => {
    calls.push({ url: new URL(url), opts });
    return archive([{ id: 1, name: 'Un altro Inception', type: 'movie', slug: 'altro', url: 'https://other.example' },
      sample], 62);
  } });
  const result = await browse({ source: community, q: 'Inception', type: 'film', page: 2 });
  assert.equal(result.ok, true);
  assert.equal(result.total, 62);
  assert.equal(result.origin, defaults[community]);
  assert.equal(result.hasMore, false);
  assert.deepEqual(result.items[0], {
    type: 'film', title: 'Inception', year: 2010, rating: 8.8, detailPath: '/it/titles/2353-inception',
    poster: 'https://cdn.' + new URL(defaults[community]).hostname + '/images/abc.webp',
  });
  assert.equal(result.items[1].url, undefined);
  const { url, opts } = calls[0];
  assert.equal(url.origin, defaults[community]);
  assert.equal(url.pathname, '/it/archive');
  assert.equal(url.search, '?lang=it&page=2&type=movie&search=Inception');
  assert.equal(opts.maxRedirects, 0);
  assert.ok(opts.timeout <= 10000 && opts.maxBytes <= 2 * 1024 * 1024);
  assert.equal(opts.body, undefined);
  await browse({ source: community, q: 'a &type=movie#1' });
  assert.equal(calls[1].url.searchParams.get('search'), 'a &type=movie#1');
  assert.equal(calls[1].url.searchParams.has('type'), false);
});

test('pagine da 60 titoli, nessuna duplicazione fra le pagine e nessun caricamento doppio', async () => {
  const calls = [];
  const browse = createBrowse({ domains, parse, read: async url => {
    calls.push(url.slice(defaults[community].length));
    return url.includes('page=2') ? archive([series], 61) :
      archive(Array.from({ length: 60 }, (_, i) => ({ ...sample, id: i + 1 })), 61);
  } });
  const [first, same, last] = await Promise.all([1, 1, 2].map(page => browse({ source: community, page })));
  assert.equal(first.hasMore, true);
  assert.equal(first.items.length, 60);
  assert.deepEqual(same, first);
  assert.equal(last.hasMore, false);
  assert.deepEqual(last.items.map(i => i.detailPath), ['/it/titles/10426-la-gabbia']);
  assert.deepEqual(calls, ['/it/archive', '/it/archive?lang=it&page=2']);
});

test('Film recenti, popolarità e filtri usano le voci pubbliche distinte per film e serie', async () => {
  const visited = [];
  const browse = createBrowse({ domains, parse, read: async url => {
    visited.push(url.slice(defaults[community].length));
    if (url.endsWith('/it/movies')) return markup('Home/Movies', {
      sliders: [{ name: 'trending', titles: [series] }, { name: 'latest', titles: [sample] }],
    });
    return archive([sample, series]);
  } });
  const recent = await browse({ source: community, section: 'cinema', type: 'film' });
  assert.deepEqual(recent.items.map(i => i.title), ['Inception']);
  assert.equal(recent.hasMore, false);
  assert.equal((await browse({ source: community, section: 'cinema', page: 2 })).items.length, 0);
  assert.deepEqual((await browse({ source: community, section: 'views', type: 'tv' })).items.map(i => i.title), ['La gabbia']);
  for (const [section, type] of [['azione', 'film'], ['azione', 'tv'], ['fantascienza', 'film'], ['fantascienza', 'tv']]) {
    const result = await browse({ source: community, section, type });
    assert.deepEqual(result.items.map(item => item.type), [type]);
  }
  assert.deepEqual(visited, ['/it/movies', '/it/archive?sort=views&type=tv',
    '/it/archive?type=movie&genre%5B%5D=4', '/it/archive?type=tv&genre%5B%5D=13',
    '/it/archive?type=movie&genre%5B%5D=10', '/it/archive?type=tv&genre%5B%5D=3']);
});

test('le vetrine Film e Serie mantengono le tre righe, la posizione nella Top 10 e il titolo in evidenza', async () => {
  const calls = [];
  const browse = createBrowse({ domains, parse, read: async url => {
    const tv = url.endsWith('/it/tv-shows');
    const main = tv ? series : sample;
    const other = { ...main, id: 700, name: 'Altra uscita', slug: 'altra-uscita' };
    calls.push(url.slice(defaults[community].length));
    return markup(tv ? 'Home/Shows' : 'Home/Movies', {
      title: { ...main, plot: 'La trama in vetrina' },
      sliders: [
        { name: 'trending', label: 'I titoli del momento', titles: [main, tv ? sample : series] },
        { name: 'latest', label: 'Aggiunti di recente', titles: [other, main] },
        { name: 'top10', label: tv ? 'Top 10 serie TV oggi' : 'Top 10 film oggi', titles: [
          { ...other, top10_index: 2 }, { ...main, top10_index: 1 },
        ] },
      ],
    });
  } });
  const featured = type => browse({ source: community, section: 'featured', type });
  const [movies, latest, shows, recent] = await Promise.all([
    featured('film'), browse({ source: community, section: 'cinema' }), featured('tv'),
    browse({ source: community, section: 'novita', type: 'tv' }),
  ]);
  assert.deepEqual(calls, ['/it/movies', '/it/tv-shows']);
  for (const [result, type, top] of [[movies, 'film', 'Top 10 film oggi'], [shows, 'tv', 'Top 10 serie TV oggi']]) {
    assert.ok(result.ok && !result.hasMore);
    assert.deepEqual(result.items.map(item => [item.type, item.rank]), [[type, 1], [type, 2]]);
    assert.equal(result.items[0].featured, true);
    assert.equal(result.items[0].description, 'La trama in vetrina');
    assert.deepEqual(result.items[0].sections, ['I titoli del momento', 'Aggiunti di recente', top]);
    assert.deepEqual(result.items[1].sections, ['Aggiunti di recente', top]);
  }
  assert.deepEqual(latest.items.map(i => i.title), ['Altra uscita', 'Inception']);
  assert.deepEqual(recent.items.map(i => i.title), ['Altra uscita', series.name]);
  assert.ok(recent.items.every(i => i.type === 'tv' && !i.rank && !i.featured));
  assert.equal(recent.hasMore, false);
  assert.deepEqual(await browse({ source: community, section: 'novita' }), recent);
  for (const change of [{ type: 'film' }, { page: 2 }]) {
    assert.deepEqual((await browse({ source: community, section: 'novita', ...change })).items, []);
  }
  assert.ok(latest.items.every(i => !i.rank && !i.featured));
  assert.deepEqual(await featured('film'), movies);
  assert.equal(calls.length, 2);
});

test('la vetrina non coincide con l’archivio e non accetta la pagina di un altro tipo', async () => {
  const calls = [];
  const browse = createBrowse({ domains, parse, read: async url => {
    calls.push(url);
    return markup('Home/Shows', { sliders: [{ name: 'latest', label: 'Novità', titles: [sample] }] });
  } });
  const options = { source: community, section: 'featured', type: 'film' };
  for (const change of [{ type: 'all' }, { page: 2 }, { source: euro, type: 'tv' }]) {
    const result = await browse({ ...options, ...change });
    assert.ok(result.ok && !result.hasMore && !result.items.length);
  }
  assert.deepEqual(calls, []);
  assert.equal((await browse(options)).ok, false);
  assert.deepEqual(calls, [defaults[community] + '/it/movies']);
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
    { source: euro, section: '__proto__' }, { source: community, q: 'a'.repeat(121) }, { source: community, page: -1 },
    { source: community, page: 1501 }, { source: community, page: '1.2' }]) {
    await assert.rejects(browse(args), error => error.statusCode === 400);
  }
  assert.equal((await browse({ source: community })).ok, false);
  active = { ok: true, origin: 'https://127.0.0.1' };
  assert.equal((await browse({ source: community })).ok, false);
  assert.equal(visits, 0);
  active = { ok: true, origin: defaults[community] };
  for (fixture of [{ status: 302, headers: { location: 'https://other.example' } }, { status: 403 },
    response('invalid'), response({ items: [] }), response(' '.repeat(2 * 1024 * 1024 + 1))]) {
    const result = await browse({ source: community });
    assert.equal(result.ok, false);
    assert.deepEqual(result.items, []);
    assert.equal(result.hasMore, false);
  }
  assert.equal(visits, 5);
  fixture = archive([]);
  assert.equal((await browse({ source: community })).ok, true);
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

test('scarta percorsi mascherati, schede riservate, risposte non pertinenti e conteggi incoerenti', async () => {
  const responses = [
    markup('Home/Home', { titles: [sample], totalCount: 1 }),
    archive([series], -1), archive([sample], '60'), archive(Array(61).fill(sample)),
    archive([{ ...sample, public: false }]),
    archive([{ ...sample, slug: 'x%2Fy' }, { ...sample, coming_soon: true }, series]),
  ];
  const browse = createBrowse({ domains, parse, read: async () => responses.shift() });
  while (responses.length > 1) assert.equal((await browse({ source: community })).ok, false);
  const result = await browse({ source: community });
  assert.deepEqual(result.items.map(i => i.detailPath), ['/it/titles/10426-la-gabbia']);
});

const previousOrigin = 'https://streamingcommunityz.eat';
const alternateOrigin = 'https://streamingcommunityz.ing';

// Registra sia il cambio di dominio sia le richieste effettive, senza utilizzare la rete.
function poolFixture(first, second, next = { ok: true, origin: alternateOrigin }) {
  const calls = [], switches = [];
  const registry = {
    check: async source => ({ ok: true, origin: source === euro ? defaults[euro] : previousOrigin }),
    async failover(source, origin, location) {
      switches.push({ source, origin, ...(location && { location }) });
      return next;
    },
  };
  const browse = createBrowse({ domains: registry, parse, read: async (url, opts) => {
    calls.push({ url, opts });
    const data = calls.length === 1 ? first : second;
    if (data instanceof Error) throw data;
    return data;
  } });
  return { browse, calls, switches };
}

test('la ricerca prosegue sul dominio verificato dopo guasti di rete, HTTP 5xx o pagine senza catalogo', async () => {
  for (const failure of [
    Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }),
    new Error('net::ERR_CONNECTION_RESET'), new Error('net::ERR_NAME_NOT_RESOLVED'),
    new Error('net::ERR_CERT_DATE_INVALID'), Object.assign(new Error(), { code: 'ERR_TLS_CERT_ALTNAME_INVALID' }),
    { status: 500 }, { status: 503 }, response('<html>Manutenzione</html>'),
    markup('Home/Home', { sliders: [] }), archive([{ ...sample, slug: 'x/y' }]),
  ]) {
    const { browse, calls, switches } = poolFixture(failure, archive([sample]));
    const result = await browse({ source: community, type: 'film', q: 'Inception' });
    assert.ok(result.ok);
    assert.deepEqual(switches, [{ source: community, origin: previousOrigin }]);
    assert.deepEqual(calls.map(c => c.url), [previousOrigin, alternateOrigin].map(base =>
      base + '/it/archive?type=movie&search=Inception'));
    assert.ok(calls.every(c => c.opts.timeout > 0 && c.opts.timeout <= 5000 && c.opts.maxRedirects === 0));
    assert.equal(result.origin, alternateOrigin);
    assert.equal(result.items[0].poster, 'https://cdn.streamingcommunityz.ing/images/abc.webp');
  }
});

test('il dominio di riserva conserva pagina e filtri e gestisce anche le vetrine complete e recenti', async () => {
  const cases = [
    [{ type: 'tv', section: 'azione', page: 2 }, '/it/archive?lang=it&page=2&type=tv&genre%5B%5D=13',
      archive([series], 61), series.name],
    [{ type: 'tv', section: 'featured' }, '/it/tv-shows',
      markup('Home/Shows', { sliders: [{ name: 'latest', label: 'Novità', titles: [series] }] }), series.name],
    [{ type: 'film', section: 'cinema' }, '/it/movies',
      markup('Home/Movies', { sliders: [{ name: 'latest', label: 'Novità', titles: [sample] }] }), sample.name],
  ];
  for (const [options, path, data, title] of cases) {
    const { browse, calls, switches } = poolFixture(response('Pagina non riconosciuta'), data);
    const result = await browse({ source: community, ...options });
    assert.equal(result.items[0].title, title);
    assert.equal(switches.length, 1);
    assert.deepEqual(calls.map(c => c.url), [previousOrigin + path, alternateOrigin + path]);
  }
});

test('nessun cambio di dominio per annullamenti, rifiuti, redirect, errori locali, Eurostreaming o pagine vuote', async () => {
  for (const failure of [
    Object.assign(new Error(), { name: 'AbortError' }), Object.assign(new Error(), { code: 'ABORT_ERR' }),
    new Error('net::ERR_ABORTED'), new Error('parametri non validi'),
    ...[301, 302, 401, 403, 404, 429, 451].map(status => ({ status })),
  ]) {
    const { browse, calls, switches } = poolFixture(failure, archive([sample]));
    assert.equal((await browse({ source: community, q: 'Inception' })).ok, false);
    assert.deepEqual(switches, []);
    assert.equal(calls.length, 1);
  }
  for (const [options, data] of [
    [{ source: community, q: 'assente' }, archive([])],
    [{ source: community, type: 'tv', page: 3 }, archive([], 120)],
    [{ source: community, type: 'film', section: 'featured' },
      markup('Home/Movies', { sliders: [{ name: 'latest', titles: [] }] })],
    [{ source: euro, type: 'tv', q: 'La gabbia' }, { status: 503 }],
  ]) {
    const { browse, calls, switches } = poolFixture(data, archive([sample]));
    const result = await browse(options);
    assert.equal(result.ok, options.source === community);
    assert.deepEqual(result.items, []);
    assert.deepEqual(switches, []);
    assert.equal(calls.length, 1);
  }
});

test('il secondo tentativo si ferma se la fonte fallisce ancora o il dominio è uguale, non verificato o estraneo', async () => {
  for (const next of [null, { ok: false, origin: alternateOrigin }, { ok: true, origin: previousOrigin + '/' },
    { ok: true, origin: 'https://evrstrmng.lat' }, { ok: true, origin: alternateOrigin + '/it/archive' }]) {
    const { browse, calls, switches } = poolFixture({ status: 503 }, archive([sample]), next);
    assert.equal((await browse({ source: community })).ok, false);
    assert.equal(switches.length, 1);
    assert.equal(calls.length, 1);
  }
  const { browse, calls, switches } = poolFixture({ status: 503 }, new Error('net::ERR_CONNECTION_RESET'));
  assert.equal((await browse({ source: community })).ok, false);
  assert.equal(calls.length, 2);
  assert.equal(switches.length, 1);
});

test('un redirect a un altro dominio della fonte propone la Location al registro e ricostruisce la richiesta originale', async () => {
  for (const status of [301, 302, 303, 307, 308]) {
    const location = alternateOrigin + '/it/titles/10-altro?search=sostituito';
    const { browse, calls, switches } = poolFixture({ status, headers: { location } }, archive([series], 61));
    const result = await browse({ source: community, type: 'tv', q: 'La gabbia', page: 2 });
    assert.equal(result.ok, true);
    assert.deepEqual(switches, [{ source: community, origin: previousOrigin, location }]);
    assert.deepEqual(calls.map(c => c.url), [previousOrigin, alternateOrigin].map(base =>
      base + '/it/archive?lang=it&page=2&type=tv&search=La+gabbia'));
    assert.ok(calls.every(c => c.opts.maxRedirects === 0));
  }
});

test('nessun redirect diretto a percorsi relativi, non sicuri o estranei e nessun seguito senza verifica', async () => {
  for (const location of ['/it/movies', previousOrigin + '/it/archive', 'http://streamingcommunityz.ing/',
    'https://other.example/it/archive', 'https://user@streamingcommunityz.ing/', 'https://evrstrmng.lat/']) {
    const { browse, calls, switches } = poolFixture({ status: 302, headers: { location } }, archive([series]));
    assert.equal((await browse({ source: community })).ok, false);
    assert.equal(calls.length, 1);
    assert.deepEqual(switches, []);
  }
  const redirect = { status: 302, headers: { location: alternateOrigin + '/it/movies' } };
  const { browse, calls, switches } = poolFixture(redirect, archive([series]), { ok: false, origin: alternateOrigin });
  assert.equal((await browse({ source: community })).ok, false);
  assert.equal(calls.length, 1);
  assert.equal(switches.length, 1);
});

test('un cambio verificato durante la GET scarta la risposta tardiva e aggiorna dominio e immagini', async () => {
  for (const changeAgain of [false, true]) {
    const state = { [community]: { ok: true, origin: previousOrigin } };
    const calls = [];
    let release, started;
    const pending = new Promise(resolve => { release = resolve; });
    const firstRequest = new Promise(resolve => { started = resolve; });
    const registry = { state, check: async source => ({ ...state[source] }), failover: () => assert.fail() };
    const browse = createBrowse({ domains: registry, parse, read: async url => {
      calls.push(url);
      if (calls.length === 1) {
        started();
        await pending;
        return archive([series]);
      }
      if (changeAgain) state[community].origin = previousOrigin;
      return archive([sample]);
    } });
    const result = browse({ source: community });
    await firstRequest;
    state[community].origin = alternateOrigin;
    release();
    const response = await result;
    assert.deepEqual(calls, [previousOrigin + '/it/archive', alternateOrigin + '/it/archive']);
    if (changeAgain) {
      assert.equal(response.ok, false);
      assert.deepEqual(response.items, []);
    } else {
      assert.equal(response.ok, true);
      assert.equal(response.origin, alternateOrigin);
      assert.equal(response.items[0].title, sample.name);
      assert.equal(response.items[0].poster, 'https://cdn.streamingcommunityz.ing/images/abc.webp');
    }
  }
});
