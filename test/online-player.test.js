'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { identity } = require('../public/anymine/catalog-items');
const { findTitle, resolveEpisodes, safePage, latestEpisode, catalogRequest } = require('../desktop/online-player');

const alta = 'altadefinizione';
const euro = 'eurostreaming';
const origins = { [alta]: 'https://altadefinizionex.press', [euro]: 'https://evrstrmng.lat' };
const filmPath = '/azione/18-il-porto-streaming.html';
const altaPath = '/serie-tv/32-il-porto-streaming.html';
const euroPath = '/il-porto-3/';
const tv = { type: 'tv', title: 'Il porto', year: 2020, detailPaths: { [alta]: altaPath, [euro]: euroPath } };
const film = { ...tv, type: 'film', detailPaths: { [alta]: filmPath, [euro]: euroPath } };
const filmPage = '<iframe title="Il porto - Player" src="https://v.vidxgo.co/1234567"></iframe>';
const altaPage = '<iframe title="Il porto - Player" src="https://v.vidxgo.co/1234567/1/1?se=0"></iframe>' +
  '<span data-episode="1-2">Episodio 2</span><span data-episode="1-1">Episodio 1</span>';
const euroPage = '<div>2x01 Le vele – <a href="https://uprot.net/msf/ABC2">MaxStream</a><br>' +
  '1x01 La partenza – <a href="https://uprot.net/msf/ABC1">MaxStream</a></div>';

// I due trasporti sono locali e distinti. Si registrano anche le richieste
// fallite perché una fonte non disponibile viene ignorata dal lettore.
function fixture() {
  const checks = [], queries = [], requests = [];
  const pages = { [alta]: altaPage, [euro]: euroPage };
  const state = Object.fromEntries(Object.entries(origins).map(([source, origin]) => [source, { ok: true, origin }]));
  const transport = via => async (url, options) => {
    requests.push({ via, url, options });
    const text = pages[via];
    return typeof text === 'function' ? text() : { status: 200, text };
  };
  const candidates = { [alta]: [], [euro]: [] };
  const sources = {
    domains: { state, async check(source) { checks.push(source); return state[source]; } },
    fetchText: transport(alta),
    async browse(query) { queries.push(query); return { items: candidates[query.source] }; },
  };
  return { checks, queries, requests, pages, state, candidates, sources,
    resolve: item => resolveEpisodes(item, sources, transport(euro)),
    latest: item => latestEpisode(item, sources, transport(euro)) };
}

test('findTitle distingue formato e anno, normalizza spazi e punteggiatura e scarta le ambiguità', () => {
  const item = { type: 'tv', title: 'L’alba — Parte I', year: 2022 };
  const match = { type: 'tv', title: " L'ALBA  - parte i ", year: 2022, detailPath: '/alba/' };
  const noYear = { ...match, year: undefined, detailPath: '/alba-2/' };
  const remake = { ...match, year: 2024, detailPath: '/remake/' };
  assert.equal(findTitle(item, [remake, noYear, match]), match.detailPath);
  assert.equal(findTitle(item, [noYear]), noYear.detailPath);
  assert.equal(findTitle(item, [remake, { ...match, type: 'film' }]), undefined);
  assert.equal(findTitle(item, [match, { ...match, detailPath: '/altro/' }]), undefined);
  assert.equal(findTitle({ ...item, year: undefined }, [match, remake]), undefined);
  assert.equal(findTitle(item, [{ ...match, title: 'L’alba — Parte II' }]), undefined);
});

test('per un film interroga soltanto AltaDefinizione anche se la scheda contiene entrambi i percorsi', async () => {
  const f = fixture();
  f.pages[alta] = filmPage;
  const target = origins[alta] + filmPath;
  assert.deepEqual(await f.resolve(film), [{
    season: 1, episode: 1, title: 'Il porto', targets: { [alta]: { target, origin: origins[alta] } },
  }]);
  assert.deepEqual(f.checks, [alta]);
  assert.deepEqual(f.queries, []);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].url, target);
  assert.equal(f.requests[0].via, alta);
  f.state[alta].ok = false;
  assert.deepEqual(await f.resolve(film), []);
  assert.deepEqual(f.checks, [alta, alta]);
  assert.equal(f.requests.length, 1);
});

test('per una serie unisce le due fonti a parità di stagione e puntata e ordina gli episodi', async () => {
  const f = fixture();
  const altaTarget = { target: origins[alta] + altaPath, origin: origins[alta] };
  const euroTarget = n => ({ target: 'https://uprot.net/msf/ABC' + n, origin: origins[euro] });
  assert.deepEqual(await f.resolve(tv), [
    { season: 1, episode: 1, title: 'La partenza', targets: { [euro]: euroTarget(1), [alta]: altaTarget } },
    { season: 1, episode: 2, title: 'Episodio 2', targets: { [alta]: altaTarget } },
    { season: 2, episode: 1, title: 'Le vele', targets: { [euro]: euroTarget(2) } },
  ]);
  assert.deepEqual(f.queries, []);
  assert.equal(f.requests.length, 2);
  for (const { via, url, options } of f.requests) {
    assert.equal(url, origins[via] + tv.detailPaths[via]);
    assert.equal(options.source, via);
    assert.equal(options.method, 'GET');
    assert.equal(options.maxRedirects, 0);
    assert.ok(options.timeout > 0 && options.timeout <= 10000);
    assert.ok(options.maxBytes > 0 && options.maxBytes <= 2 * 1024 * 1024);
  }
});

test('cerca solo la scheda mancante o non valida e controlla di nuovo il percorso trovato', async () => {
  const f = fixture();
  f.candidates[euro] = [{ ...tv, detailPath: euroPath }];
  const item = { ...tv, detailPaths: { [alta]: altaPath, [euro]: 'https://example.org/' } };
  assert.equal((await f.resolve(item)).length, 3);
  assert.deepEqual(f.queries, [{ source: euro, q: tv.title, type: 'all' }]);
  assert.ok(f.requests.some(({ url }) => url === origins[euro] + euroPath));
  assert.ok(f.requests.every(({ url }) => !url.includes('example.org')));

  const bad = fixture();
  bad.candidates[euro] = [{ ...tv, detailPath: '/wp-admin/' }];
  bad.candidates[alta] = [{ ...tv, detailPath: altaPath + '?next=other' }];
  assert.deepEqual(await bad.resolve({ ...tv, detailPaths: {} }), []);
  assert.equal(bad.queries.length, 2);
  assert.deepEqual(bad.requests, []);
});

test('un errore di una fonte lascia disponibili gli episodi dell’altra, senza seguire redirect', async () => {
  const f = fixture();
  f.pages[alta] = () => { throw new Error('offline'); };
  const rows = await f.resolve(tv);
  assert.deepEqual(rows.map(row => Object.keys(row.targets)), [[euro], [euro]]);
  f.pages[alta] = altaPage;
  f.pages[euro] = () => ({ status: 302, headers: { location: 'https://example.org/' }, text: euroPage });
  assert.deepEqual((await f.resolve(tv)).map(row => Object.keys(row.targets)), [[alta], [alta]]);
  assert.equal(f.requests.length, 4);
});

test('non pubblica righe ricevute dopo un cambio di dominio o da una fonte non verificata', async () => {
  const f = fixture();
  f.state[alta].origin = 'https://example.org';
  f.pages[euro] = () => {
    f.state[euro].origin = 'https://www.evrstrmng.lat';
    return { status: 200, text: euroPage };
  };
  assert.deepEqual(await f.resolve(tv), []);
  assert.deepEqual(f.requests.map(row => row.via), [euro]);
});

test('scarta gli input inutilizzabili prima di interrogare i cataloghi', async () => {
  const f = fixture();
  for (const item of [null, {}, { ...tv, type: 'anime' }, { ...tv, title: ' ' }, { ...tv, title: 'a'.repeat(161) }]) {
    assert.deepEqual(await f.resolve(item), []);
  }
  assert.deepEqual(f.checks, []);
  assert.deepEqual(f.queries, []);
  assert.deepEqual(f.requests, []);
});

test('safePage vincola AltaDefinizione alla stessa origine e alla stessa scheda', () => {
  const target = origins[alta] + altaPath;
  assert.ok(safePage(target, alta, target));
  assert.ok(safePage(target + '#episodi', alta, target));
  for (const href of [origins[alta] + filmPath, 'https://example.org' + altaPath,
    'https://v.vidxgo.co/1234567/1/1', target.replace('https:', 'http:'),
    target.replace('https://', 'https://utente@'), origins[alta] + ':8443' + altaPath, 'invalid']) {
    assert.equal(safePage(href, alta, target), false);
  }
  assert.equal(safePage(target, 'unknown', target), false);
});

test('safePage limita Eurostreaming al collegamento scelto e ai domini ammessi del lettore', () => {
  const target = 'https://uprot.net/msf/ABC1';
  assert.ok(safePage(target, euro, target));
  assert.equal(safePage('https://maxstream.video/video', euro, target), false);
  for (const href of [target + '2', target + '?a=1', target.replace('/msf/', '/msd/'),
    'http://maxstream.video/video', 'https://maxstream.video.example.org/video',
    'https://maxstream.video@other.example/video', 'https://a:b@maxstream.video/video',
    'https://example.maxstream.video/video', 'https://maxstream.video:8443/video', 'file:///video', 'about:blank']) {
    assert.equal(safePage(href, euro, target), false);
  }
});

test('la pagina unificata restituisce metadati e nessun dato di navigazione nel testo', async () => {
  const { resolveTitle } = require('../desktop/online-player');
  const f = fixture();
  f.pages[alta] = '<section id="movie-details"><img src="/poster.jpg" class="movie_entry-poster">' +
    '<span class="label imdb">8.8</span><span>148<!-- --> min</span><div class="movie_entry-plot">Testo &amp; trama.</div>' +
    '<div>Anno:</div><div>2010</div><div>Genere:</div><div><a>Azione</a>, <a>Avventura</a></div></section>' + filmPage;
  const data = await resolveTitle(film, f.sources);
  assert.deepEqual(data.metadata, { description: 'Testo & trama.', year: 2010, rating: 8.8, runtime: '148 min',
    genres: ['Azione', 'Avventura'], poster: origins[alta] + '/poster.jpg' });
  assert.equal(data.embed, 'https://v.vidxgo.co/1234567');
});

test('la superficie ammette solo il video del titolo e della puntata selezionati', () => {
  const { matchesMediaFrame: match } = require('../desktop/online-player');
  const embed = 'https://v.vidxgo.co/0903747/1/1?se=0';
  assert.ok(match('https://v.vidxgo.co/0903747/1/2?se=0', alta, embed, 1, 2, true));
  for (const address of [embed, embed.replace('0903747', '9999'), embed + '&other=1',
    'https://v.vidxgo.co.example.org/0903747/1/2', 'https://v.vidxgo.co/0903747']) {
    assert.equal(match(address, alta, embed, 1, 2, true), false);
  }
  assert.equal(match('https://v.vidxgo.co/0903747', alta, 'https://v.vidxgo.co/0903747', 1, 1, false), true);
  assert.equal(match('https://uprot.net/msf/ABC1', euro), false);
});

test('esclude link privati, origini esterne e comunicazioni non valide dal lettore', () => {
  const { publicStream, validControl, sanitizeMedia } = require('../desktop/online-player');
  const base = 'https://v.vidxgo.co';
  assert.deepEqual(publicStream(base + '/film.m3u8', base), { url: base + '/film.m3u8', format: 'hls' });
  for (const url of [base + '/movie.mp4?token=test', 'https://other.invalid/file.mp4', 'blob:' + base + '/xyz',
    'http://127.0.0.1:18787/test.mp4', 'https://user@v.vidxgo.co/a.mp4', base + '/index.html']) {
    assert.equal(publicStream(url, base), undefined);
  }
  const action = { id: 1, attempt: 9, action: 'seek', value: 120 };
  assert.ok(validControl(action));
  assert.ok(!validControl({ ...action, value: NaN }));
  assert.ok(!validControl({ ...action, action: 'volume' }));
  assert.ok(!validControl({ ...action, action: 'other' }));
  assert.equal(sanitizeMedia({ duration: 1800, position: 1900, volume: 0.9 }), null);
  const event = sanitizeMedia({ position: 45, duration: 1800, volume: 0.9, url: 'https://example.org/' });
  assert.equal(event.position, 45);
  assert.ok(!Object.hasOwn(event, 'url'));
});

test('un filtro esplicito limita anche i controlli di dominio e le richieste di dettaglio', async () => {
  for (const source of [euro, alta]) {
    const f = fixture();
    const rows = await f.resolve({ ...tv, source });
    assert.ok(rows.length > 0);
    assert.deepEqual(f.checks, [source]);
    assert.deepEqual(f.queries, []);
    assert.deepEqual(f.requests.map(r => r.via), [source]);
    assert.ok(rows.every(row => Object.keys(row.targets).join() === source));
  }
  const f = fixture();
  f.state[euro].ok = false;
  assert.deepEqual(await f.resolve({ ...tv, source: euro }), []);
  assert.deepEqual(f.checks, [euro]);
  assert.deepEqual(f.requests, []);
});

test('la sequenza di Eurostreaming abilita solo il lettore della puntata corrente', () => {
  const { euroRoute } = require('../desktop/online-player');
  const start = 'https://uprot.net/msf/ABC123';
  const first = 'https://maxstream.video/abcdefgh/' + 'a'.repeat(32) + '/' + 'b'.repeat(59);
  const watch = 'https://maxthu741.site/freeswatc3e/abc123def456/ghj789kjl567/' + 'a'.repeat(32);
  const player = 'https://maxstream.video/abcdef12/abc123def456';
  const route = euroRoute(start);
  assert.ok(route.page(start));
  assert.equal(route.redirect(watch), false);
  assert.equal(route.media(player), false);
  for (const url of [first + '?extra', first.replace('https:', 'http:'), first.replace('.video', '.video.invalid')]) {
    assert.equal(route.redirect(url), false);
  }
  assert.ok(route.redirect(first));
  assert.equal(route.redirect(first), false);
  for (const url of [watch + '#film', watch.replace('741.site', '123.site'), watch.replace('https://', 'https://me@')]) {
    assert.equal(route.redirect(url), false);
  }
  assert.ok(route.redirect(watch));
  assert.ok(route.page(watch));
  assert.equal(route.page(first), false);
  assert.equal(route.redirect(watch), false);
  assert.ok(route.media(player));
  assert.equal(route.media(player.replace('abc123def456', 'ghj789kjl567')), false);
  assert.equal(route.media(player + '?trailer=1'), false);
  assert.equal(route.media(player.replace('maxstream.video', 'maxstream.video.invalid')), false);
  assert.equal(euroRoute(start).media(player), false);
  assert.equal(euroRoute('https://not-allowed.invalid').redirect(first), false);
});

test('spazio per i controlli e fattore di zoom non cambiano la geometria video nel fullscreen', () => {
  const { positionView } = require('../desktop/online-player');
  const win = { getContentSize: () => [2400, 1350], webContents: { getZoomFactor: () => 1.25 } };
  const view = { setBounds(rect) { this.rect = rect; }, webContents: { getZoomFactor: () => 1 } };
  const viewport = { x: 0, y: 0, width: 1920, height: 1080 };
  for (const area of [viewport, { x: 0, y: 66.5, width: 1920, height: 935.5 }]) {
    const video = positionView(win, view, { ...area, viewport });
    assert.equal(view.rect.y + video.top, 0);
    assert.equal(view.rect.x + video.left, 0);
    assert.equal(video.width, 2400);
    assert.equal(video.height, 1350);
  }
});

test('latestEpisode confronta le stagioni delle fonti salvate e restituisce solo le coordinate', async () => {
  const f = fixture();
  assert.deepEqual(await f.latest(tv), { season: 2, episode: 1 });
  assert.deepEqual(f.checks.sort(), [alta, euro]);
  assert.deepEqual(f.queries, []);
  assert.equal(f.requests.length, 2);

  const fallback = fixture();
  fallback.pages[euro] = () => ({ status: 503, text: '' });
  assert.deepEqual(await fallback.latest(tv), { season: 1, episode: 2 });
  fallback.state[alta].ok = false;
  assert.equal(await fallback.latest(tv), null);
});

test('latestEpisode controlla solo le schede TV valide, senza cercare fonti mancanti', async () => {
  const f = fixture();
  for (const item of [null, film, { ...tv, detailPaths: {} },
    { ...tv, detailPaths: { [euro]: '/login/', [alta]: 'https://example.invalid/serie' } }]) {
    assert.equal(await f.latest(item), null);
  }
  assert.deepEqual(f.checks, []);
  assert.deepEqual(f.requests, []);
  assert.deepEqual(await f.latest({ ...tv, detailPaths: { [alta]: altaPath, [euro]: '/login/' } }),
    { season: 1, episode: 2 });
  assert.deepEqual(f.checks, [alta]);
  assert.deepEqual(f.requests.map(({ url }) => url), [origins[alta] + altaPath]);
  assert.deepEqual(f.queries, []);
});

test('catalogRequest conserva identità e ordine di visione anche fra due stagioni', async () => {
  const card = { id: 8, item: { ...tv, poster: 'https://example.invalid/poster.jpg' },
    episodes: await fixture().resolve(tv) };
  const selected = { id: card.id, source: alta, row: card.episodes[1],
    frameUrl: 'https://v.vidxgo.co/1234567/1/2?se=0',
    stream: { url: 'https://v.vidxgo.co/video.m3u8', format: 'mp4', extra: 'ignorato' } };
  const request = catalogRequest(card, selected);
  assert.deepEqual(request, {
    source: 'catalog', animeKey: 'catalog:' + identity(tv),
    series: { ...card.item, source: alta, sources: [alta], detailPaths: { [alta]: altaPath } },
    episode: { season: 1, episode: 2, title: 'Episodio 2', number: '1.2', next: { season: 2, episode: 1 } },
    stream: { format: 'hls', url: selected.stream.url },
  });
  const last = catalogRequest(card, { id: card.id, source: euro, row: card.episodes.at(-1),
    frameUrl: 'https://maxstream.video/abcdefgh/abc123def456', stream: { url: 'https://maxstream.video/ultimo.mp4' } });
  assert.equal(last.animeKey, request.animeKey);
  assert.deepEqual(last.episode, { season: 2, episode: 1, title: 'Le vele', number: '2.1' });
  assert.deepEqual(last.series.detailPaths, { [euro]: euroPath });
  assert.equal(last.stream.format, 'mp4');
});

test('catalogRequest separa un film dalla serie omonima e non aggiunge una puntata successiva', async () => {
  const f = fixture();
  f.pages[alta] = filmPage;
  const card = { id: 9, item: { ...film, poster: 'file:///poster.jpg' }, episodes: await f.resolve(film) };
  const request = catalogRequest(card, { id: card.id, source: alta, row: card.episodes[0],
    frameUrl: 'https://v.vidxgo.co/1234567', stream: { url: 'https://v.vidxgo.co/film.mp4' } });
  assert.equal(request.animeKey, 'catalog:' + identity(film));
  assert.notEqual(request.animeKey, 'catalog:' + identity(tv));
  assert.deepEqual(request.series, { ...film, source: alta, sources: [alta], detailPaths: { [alta]: filmPath } });
  assert.deepEqual(request.episode, { season: 1, episode: 1, title: 'Il porto', number: '1.1' });
});

test('catalogRequest rifiuta selezioni scadute, righe estranee, fonti assenti e stream non pubblici', async () => {
  const card = { id: 10, item: tv, episodes: await fixture().resolve(tv) };
  const selected = { id: card.id, row: card.episodes[1], source: alta,
    frameUrl: 'https://v.vidxgo.co/1234567/1/2?se=0', stream: { url: 'https://v.vidxgo.co/video.mp4' } };
  assert.ok(catalogRequest(card, selected));
  assert.equal(catalogRequest(null, selected), null);
  assert.equal(catalogRequest(card, null), null);
  for (const change of [{ id: 9 }, { row: { ...selected.row } }, { row: undefined }, { source: euro },
    { stream: null }, { frameUrl: 'https://maxstream.video/player' }]) {
    assert.equal(catalogRequest(card, { ...selected, ...change }), null);
  }
  for (const url of ['https://v.vidxgo.co/video.mp4?token=segreto', 'https://v.vidxgo.co:443/video.mp4',
    'https://v.vidxgo.co/video.mp4#', 'https://maxstream.video/video.mp4', 'blob:https://v.vidxgo.co/abc',
    'https://v.vidxgo.co/player.html']) {
    assert.equal(catalogRequest(card, { ...selected, stream: { url, format: 'mp4' } }), null);
  }
});

test('abbina La gabbia da entrambe le fonti e usa l’anno della scheda per evitare un omonimo', async () => {
  const a = { type: 'tv', title: 'La gabbia', year: '2024', detailPath: '/serie-tv/28104-la-gabbia-streaming.html' };
  const e = { type: 'tv', title: 'La Gabbia (Serie TV)', detailPath: '/la-gabbia-serie-tv/' };
  assert.equal(findTitle(a, [{ ...e, year: 2024 }]), e.detailPath);
  assert.equal(findTitle(a, [{ ...e, year: 1999 }]), undefined);
  assert.equal(findTitle(a, [e, { ...e, detailPath: '/altra/' }]), undefined);
  assert.equal(findTitle(a, [{ ...e, title: 'La Gabbia (UK)' }]), undefined);
  for (const [source, item] of [[alta, a], [euro, e]]) {
    const f = fixture();
    f.pages[euro] = '<div class="entry-content"><p>Serie TV del 2024.</p>' +
      '<div>1x02 La sfida – <a href="https://uprot.net/msf/ABC2">MaxStream</a></div></div>';
    f.candidates[alta] = [{ ...a, year: 1999, detailPath: '/serie-tv/28-omonimo-streaming.html' }, a];
    f.candidates[euro] = [e];
    const rows = await f.resolve({ ...item, detailPaths: { [source]: item.detailPath } });
    assert.deepEqual(Object.keys(rows.find(row => row.episode === 2).targets).sort(), [alta, euro]);
    assert.deepEqual(f.queries.map(q => q.q.toLowerCase()), ['la gabbia']);
    assert.ok(f.requests.some(({ url }) => url === origins[alta] + a.detailPath));
    const pinned = await f.resolve({ ...item, source, detailPaths: { [source]: item.detailPath } });
    assert.deepEqual(Object.keys(pinned.find(row => row.episode === 2).targets), [source]);
    assert.equal(f.queries.length, 1);
  }
});

test('recupera un percorso scaduto una volta sola senza seguire redirect né ripetere la stessa richiesta', async () => {
  for (const status of [200, 302, 404, 410]) {
    const f = fixture();
    let attempts = 0;
    f.pages[euro] = () => ++attempts === 1 ? { status, text: '', headers: { location: 'https://example.invalid/' } }
      : { status: 200, text: euroPage };
    f.candidates[euro] = [{ ...tv, detailPath: '/nuovo-indirizzo/' }];
    assert.deepEqual(Object.keys((await f.resolve(tv))[0].targets).sort(), [alta, euro]);
    assert.deepEqual(f.requests.filter(x => x.via === euro).map(x => x.url),
      [origins[euro] + euroPath, origins[euro] + '/nuovo-indirizzo/']);
    assert.equal(f.queries.length, 1);
  }
  const f = fixture();
  f.pages[euro] = () => ({ status: 404, text: '' });
  f.candidates[euro] = [{ ...tv, detailPath: euroPath }];
  assert.deepEqual(Object.keys((await f.resolve(tv))[0].targets), [alta]);
  assert.equal(f.queries.length, 1);
  assert.equal(f.requests.filter(x => x.via === euro).length, 1);
});

test('un candidato di Eurostreaming senza anno non sostituisce una serie di un anno diverso', async () => {
  const f = fixture();
  f.pages[euro] = '<div class="entry-content"><p>Una serie del 1999.</p>' + euroPage + '</div>';
  f.candidates[euro] = [{ type: 'tv', title: tv.title + ' (Serie TV)', detailPath: euroPath }];
  const rows = await f.resolve({ ...tv, detailPaths: { [alta]: altaPath } });
  assert.deepEqual(rows.map(row => Object.keys(row.targets)), [[alta], [alta]]);
});

test('i percorsi diretti della serie restano validi con una data locale diversa e vince la trama completa', async () => {
  const { resolveTitle } = require('../desktop/online-player');
  const f = fixture();
  const description = 'Una serie del 2020 in cui i due marinai partono per una lunga avventura insieme.';
  const euroText = '<div class="entry-content"><p>' + description + '</p>' + euroPage + '</div>';
  for (const plot of ['', 'Trama breve.', 'Anteprima '.repeat(12) + '…']) {
    f.pages[alta] = '<section id="movie-details"><div>Anno:</div><div>2021</div>' +
      '<div class="movie_entry-plot">' + plot + '</div></section>' + altaPage;
    const result = await resolveTitle(tv, f.sources, async () => ({ status: 200, text: euroText }));
    assert.equal(result.metadata.description, description);
    assert.equal(result.metadata.year, 2021);
    assert.deepEqual(Object.keys(result.episodes[0].targets).sort(), [alta, euro]);
    assert.deepEqual(f.queries, []);
  }
});
