'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { identity } = require('../public/anymine/catalog-items');
const { findTitle, resolveEpisodes, safePage, latestEpisode, catalogRequest } = require('../desktop/online-player');

const sc = 'streamingcommunity';
const euro = 'eurostreaming';
const origins = { [sc]: 'https://streamingcommunityz.eat', [euro]: 'https://evrstrmng.lat' };
const filmPath = '/it/titles/18-il-porto';
const communityPath = '/it/titles/32-il-porto';
const euroPath = '/il-porto-3/';
const tv = { type: 'tv', title: 'Il porto', year: 2020, detailPaths: { [sc]: communityPath, [euro]: euroPath } };
const film = { ...tv, type: 'film', detailPaths: { [sc]: filmPath, [euro]: euroPath } };
function page(movie, extra = {}, season = 1) {
  const title = { name: 'Il porto', slug: 'il-porto', public: 1, type: movie ? 'movie' : 'tv',
    id: movie ? 18 : 32, scws_id: movie ? 10 : null,
    seasons: movie ? [] : [{ id: 501, title_id: extra.id ?? 32, number: 1, episodes_count: 2 }], ...extra };
  const loadedSeason = movie ? null : { id: 500 + season, number: season, title_id: title.id, episodes: [1, 2].map(n =>
    ({ id: n + 100 * season, season_id: 500 + season, number: n, name: 'Episodio ' + n, scws_id: 20 * season + n })) };
  const data = JSON.stringify({ component: 'Titles/Title', props: { title, loadedSeason } });
  return '<div id="app" data-page="' + data.replaceAll('&', '&amp;').replaceAll('"', '&quot;') + '"></div>' +
    (movie ? '<a href="/it/watch/18">Guarda</a>' : '');
}
const filmPage = page(true);
const communityPage = page(false);
const euroPage = '<div>2x01 Le vele – <a href="https://uprot.net/msf/ABC2">MaxStream</a><br>' +
  '1x01 La partenza – <a href="https://uprot.net/msf/ABC1">MaxStream</a></div>';

// I due trasporti sono locali e distinti. Si registrano anche le richieste
// fallite perché una fonte non disponibile viene ignorata dal lettore.
function fixture() {
  const checks = [], queries = [], requests = [];
  const pages = { [sc]: communityPage, [euro]: euroPage };
  const state = Object.fromEntries(Object.entries(origins).map(([source, origin]) => [source, { ok: true, origin }]));
  const transport = via => async (url, options) => {
    requests.push({ via, url, options });
    const text = pages[via];
    return typeof text === 'function' ? text(url) : { status: 200, text };
  };
  const candidates = { [sc]: [], [euro]: [] };
  const sources = {
    domains: { state, async check(source) { checks.push(source); return state[source]; } },
    fetchText: transport(sc),
    async browse(query) { queries.push(query); return { items: candidates[query.source] }; },
  };
  const read = (url, opts) => transport(opts.source)(url, opts);
  return { checks, queries, requests, pages, state, candidates, sources, read,
    resolve: item => resolveEpisodes(item, sources, read),
    latest: item => latestEpisode(item, sources, read) };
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

test('per un film interroga soltanto StreamingCommunity anche se la scheda contiene entrambi i percorsi', async () => {
  const f = fixture();
  f.pages[sc] = filmPage;
  const target = origins[sc] + '/it/watch/18';
  assert.deepEqual(await f.resolve(film), [{
    season: 1, episode: 1, title: 'Il porto', targets: { [sc]: { target, origin: origins[sc], mediaId: 10 } },
  }]);
  assert.deepEqual(f.checks, [sc]);
  assert.deepEqual(f.queries, []);
  assert.equal(f.requests.length, 1);
  assert.equal(f.requests[0].url, origins[sc] + filmPath);
  assert.equal(f.requests[0].via, sc);
  f.state[sc].ok = false;
  assert.deepEqual(await f.resolve(film), []);
  assert.deepEqual(f.checks, [sc, sc]);
  assert.equal(f.requests.length, 1);
});

test('per una serie unisce le due fonti a parità di stagione e puntata e ordina gli episodi', async () => {
  const f = fixture();
  const communityTarget = n => ({ target: origins[sc] + '/it/watch/32?e=' + (100 + n), origin: origins[sc], mediaId: n + 20 });
  const euroTarget = n => ({ target: 'https://uprot.net/msf/ABC' + n, origin: origins[euro] });
  assert.deepEqual(await f.resolve(tv), [
    { season: 1, episode: 1, title: 'La partenza', targets: { [euro]: euroTarget(1), [sc]: communityTarget(1) } },
    { season: 1, episode: 2, title: 'Episodio 2', targets: { [sc]: communityTarget(2) } },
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
  const item = { ...tv, detailPaths: { [sc]: communityPath, [euro]: 'https://example.org/' } };
  assert.equal((await f.resolve(item)).length, 3);
  assert.deepEqual(f.queries, [{ source: euro, q: tv.title, type: 'tv' }]);
  assert.ok(f.requests.some(({ url }) => url === origins[euro] + euroPath));
  assert.ok(f.requests.every(({ url }) => !url.includes('example.org')));

  const bad = fixture();
  bad.candidates[euro] = [{ ...tv, detailPath: '/wp-admin/' }];
  bad.candidates[sc] = [{ ...tv, detailPath: communityPath + '?next=other' }];
  assert.deepEqual(await bad.resolve({ ...tv, detailPaths: {} }), []);
  assert.equal(bad.queries.length, 2);
  assert.deepEqual(bad.requests, []);
});

test('un errore di una fonte lascia disponibili gli episodi dell’altra, senza seguire redirect', async () => {
  const f = fixture();
  f.pages[sc] = () => { throw new Error('offline'); };
  const rows = await f.resolve(tv);
  assert.deepEqual(rows.map(row => Object.keys(row.targets)), [[euro], [euro]]);
  f.pages[sc] = communityPage;
  f.pages[euro] = () => ({ status: 302, headers: { location: 'https://example.org/' }, text: euroPage });
  assert.deepEqual((await f.resolve(tv)).map(row => Object.keys(row.targets)), [[sc], [sc]]);
  assert.equal(f.requests.length, 4);
});

test('non pubblica righe ricevute dopo un cambio di dominio o da una fonte non verificata', async () => {
  const f = fixture();
  f.state[sc].origin = 'https://example.org';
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

test('safePage vincola StreamingCommunity alla stessa origine e alla stessa scheda', () => {
  const target = origins[sc] + '/it/watch/32?e=102';
  assert.ok(safePage(target, sc, target));
  assert.ok(!safePage(target + '#episodi', sc, target));
  for (const href of [origins[sc] + filmPath, 'https://example.org' + communityPath,
    'https://vixcloud.cc/1234567/1/1', target.replace('https:', 'http:'),
    target.replace('https://', 'https://utente@'), origins[sc] + ':8443' + communityPath, 'invalid']) {
    assert.equal(safePage(href, sc, target), false);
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
  f.pages[sc] = page(true, { release_date: '2010-01-02', plot: 'Testo & trama.', runtime: 148, score: 8.8 });
  const data = await resolveTitle(film, f.sources, f.read);
  assert.equal(data.metadata.description, 'Testo & trama.');
  assert.equal(data.metadata.year, 2010);
  assert.ok(!JSON.stringify(data.metadata).includes('/watch/'));
});

test('solo il percorso del filmato scelto può diventare la superficie del player', () => {
  const { communityRoute } = require('../desktop/online-player');
  const route = communityRoute(origins[sc] + '/it/watch/32?e=102', 22);
  const wrap = origins[sc] + '/it/iframe/32?episode_id=102';
  assert.ok(route.wrapper(wrap + '&next_episode=1'));
  for (const value of [wrap + '&episode_id=101', wrap.replace('102', '101'), wrap.replace('/32', '/33'),
    wrap + '&next_episode=https://example.com', wrap.replace('communityz.eat', 'communityz.eat.invalid')]) {
    assert.ok(!route.wrapper(value));
  }
  assert.ok(route.media('https://vixcloud.cc/embed/22?lang=it'));
  for (const url of ['https://vixcloud.cc/embed/23', 'http://vixcloud.cc/embed/22',
    'https://vixcloud.cc.example.org/embed/22', 'https://x@vixcloud.cc/embed/22',
    'https://vixcloud.cc:8443/embed/22', 'https://vixcloud.cc/embed/22/other']) assert.ok(!route.media(url));
  const movie = communityRoute(origins[sc] + '/it/watch/18', 10);
  assert.ok(movie.wrapper(origins[sc] + '/it/iframe/18'));
  assert.ok(!movie.wrapper(origins[sc] + '/it/iframe/18?episode_id=1'));
  assert.equal(communityRoute(origins[sc] + '/it/watch/18', null), null);
  assert.equal(communityRoute('https://example.com/it/watch/18', 1), null);
});

test('esclude link privati, origini esterne e comunicazioni non valide dal lettore', () => {
  const { publicStream, validControl, sanitizeMedia } = require('../desktop/online-player');
  const base = 'https://vixcloud.cc';
  assert.deepEqual(publicStream(base + '/film.m3u8', base), { url: base + '/film.m3u8', format: 'hls' });
  for (const url of [base + '/movie.mp4?token=test', 'https://other.invalid/file.mp4', 'blob:' + base + '/xyz',
    'http://127.0.0.1:18787/test.mp4', 'https://user@vixcloud.cc/a.mp4', base + '/index.html']) {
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
  for (const source of [euro, sc]) {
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

test('Eurostreaming riconosce il nuovo dominio intermedio e vincola il ritorno alla stessa puntata', () => {
  const { euroRoute } = require('../desktop/online-player');
  const start = 'https://uprot.net/msf/ABC123';
  const first = 'https://maxstream.video/abcdefgh/' + 'a'.repeat(32) + '/';
  const token = 'b'.repeat(86) + '==';
  const relay = 'https://maxf221.website/freeswatc3e/abc123def456/ghj789kjl567/' + token;
  const back = 'https://maxstream.video/videostreax/ghj789kjl567/abc123def456/' + token;
  const player = 'https://maxstream.video/abcdef12/abc123def456';
  for (const length of [32, 59]) {
    const route = euroRoute(start);
    assert.equal(route.redirect(relay), false);
    assert.equal(route.redirect(first + 'b'.repeat(33)), false);
    assert.ok(route.redirect(first + 'b'.repeat(length)));
    assert.equal(route.media(player), false);
    for (const bad of [back, relay + '?q=1', relay.slice(0, -1), relay.replace('.website', '.website.invalid'),
      relay.replace('https://', 'http://'), relay.replace('maxf221', 'maxf222')]) {
      assert.equal(route.redirect(bad), false);
    }
    assert.ok(route.redirect(relay));
    assert.ok(route.page(relay));
    assert.ok(route.media(player));
    assert.equal(route.media(player.replace('abc123def456', 'ghj789kjl567')), false);
    for (const bad of [relay, back + '#extra', back.replace('abc123', 'abc124'), back.replace('ghj789', 'ghj788'),
      back.replace(token, 'c'.repeat(86) + '=='), back.replace('maxstream.video', 'other.invalid')]) {
      assert.equal(route.redirect(bad), false);
    }
    assert.ok(route.redirect(back));
    assert.ok(route.page(back));
    assert.equal(route.page(relay), false);
    assert.equal(route.redirect(back), false);
    assert.ok(route.media(player));
  }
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
  assert.deepEqual(f.checks.sort(), [euro, sc]);
  assert.deepEqual(f.queries, []);
  assert.equal(f.requests.length, 2);

  const fallback = fixture();
  fallback.pages[euro] = () => ({ status: 503, text: '' });
  assert.deepEqual(await fallback.latest(tv), { season: 1, episode: 2 });
  fallback.state[sc].ok = false;
  assert.equal(await fallback.latest(tv), null);
});

test('latestEpisode controlla solo le schede TV valide, senza cercare fonti mancanti', async () => {
  const f = fixture();
  for (const item of [null, film, { ...tv, detailPaths: {} },
    { ...tv, detailPaths: { [euro]: '/login/', [sc]: 'https://example.invalid/serie' } }]) {
    assert.equal(await f.latest(item), null);
  }
  assert.deepEqual(f.checks, []);
  assert.deepEqual(f.requests, []);
  assert.deepEqual(await f.latest({ ...tv, detailPaths: { [sc]: communityPath, [euro]: '/login/' } }),
    { season: 1, episode: 2 });
  assert.deepEqual(f.checks, [sc]);
  assert.deepEqual(f.requests.map(({ url }) => url), [origins[sc] + communityPath]);
  assert.deepEqual(f.queries, []);
});

test('catalogRequest conserva identità e ordine di visione anche fra due stagioni', async () => {
  const card = { id: 8, item: { ...tv, poster: 'https://example.invalid/poster.jpg' },
    episodes: await fixture().resolve(tv) };
  const selected = { id: card.id, source: sc, row: card.episodes[1],
    frameUrl: 'https://vixcloud.cc/1234567/1/2?se=0',
    stream: { url: 'https://vixcloud.cc/video.m3u8', format: 'mp4', extra: 'ignorato' } };
  const request = catalogRequest(card, selected);
  assert.deepEqual(request, {
    source: 'catalog', animeKey: 'catalog:' + identity(tv),
    series: { ...card.item, source: sc, sources: [sc], detailPaths: { [sc]: communityPath } },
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
  f.pages[sc] = filmPage;
  const card = { id: 9, item: { ...film, poster: 'file:///poster.jpg' }, episodes: await f.resolve(film) };
  const request = catalogRequest(card, { id: card.id, source: sc, row: card.episodes[0],
    frameUrl: 'https://vixcloud.cc/1234567', stream: { url: 'https://vixcloud.cc/film.mp4' } });
  assert.equal(request.animeKey, 'catalog:' + identity(film));
  assert.notEqual(request.animeKey, 'catalog:' + identity(tv));
  assert.deepEqual(request.series, { ...film, source: sc, sources: [sc], detailPaths: { [sc]: filmPath } });
  assert.deepEqual(request.episode, { season: 1, episode: 1, title: 'Il porto', number: '1.1' });
});

test('catalogRequest rifiuta selezioni scadute, righe estranee, fonti assenti e stream non pubblici', async () => {
  const card = { id: 10, item: tv, episodes: await fixture().resolve(tv) };
  const selected = { id: card.id, row: card.episodes[1], source: sc,
    frameUrl: 'https://vixcloud.cc/1234567/1/2?se=0', stream: { url: 'https://vixcloud.cc/video.mp4' } };
  assert.ok(catalogRequest(card, selected));
  assert.equal(catalogRequest(null, selected), null);
  assert.equal(catalogRequest(card, null), null);
  for (const change of [{ id: 9 }, { row: { ...selected.row } }, { row: undefined }, { source: euro },
    { stream: null }, { frameUrl: 'https://maxstream.video/player' }]) {
    assert.equal(catalogRequest(card, { ...selected, ...change }), null);
  }
  for (const url of ['https://vixcloud.cc/video.mp4?token=segreto', 'https://vixcloud.cc:443/video.mp4',
    'https://vixcloud.cc/video.mp4#', 'https://maxstream.video/video.mp4', 'blob:https://vixcloud.cc/abc',
    'https://vixcloud.cc/player.html']) {
    assert.equal(catalogRequest(card, { ...selected, stream: { url, format: 'mp4' } }), null);
  }
});

test('abbina La gabbia da entrambe le fonti e usa l’anno della scheda per evitare un omonimo', async () => {
  const a = { type: 'tv', title: 'La gabbia', year: '2024', detailPath: '/it/titles/28104-la-gabbia' };
  const e = { type: 'tv', title: 'La Gabbia (Serie TV)', detailPath: '/la-gabbia-serie-tv/' };
  assert.equal(findTitle(a, [{ ...e, year: 2024 }]), e.detailPath);
  assert.equal(findTitle(a, [{ ...e, year: 1999 }]), undefined);
  assert.equal(findTitle(a, [e, { ...e, detailPath: '/altra/' }]), undefined);
  assert.equal(findTitle(a, [{ ...e, title: 'La Gabbia (UK)' }]), undefined);
  for (const [source, item] of [[sc, a], [euro, e]]) {
    const f = fixture();
    f.pages[euro] = '<div class="entry-content"><p>Serie TV del 2024.</p>' +
      '<div>1x02 La sfida – <a href="https://uprot.net/msf/ABC2">MaxStream</a></div></div>';
    f.pages[sc] = page(false, { name: a.title, slug: 'la-gabbia', id: 28104, release_date: '2024-01-01' });
    f.candidates[sc] = [{ ...a, year: 1999, detailPath: '/it/titles/28-omonimo' }, a];
    f.candidates[euro] = [e];
    const rows = await f.resolve({ ...item, detailPaths: { [source]: item.detailPath } });
    assert.deepEqual(Object.keys(rows.find(row => row.episode === 2).targets).sort(), [euro, sc]);
    assert.deepEqual(f.queries.map(q => q.q.toLowerCase()), ['la gabbia']);
    assert.ok(f.requests.some(({ url }) => url === origins[sc] + a.detailPath));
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
    assert.deepEqual(Object.keys((await f.resolve(tv))[0].targets).sort(), [euro, sc]);
    assert.deepEqual(f.requests.filter(x => x.via === euro).map(x => x.url),
      [origins[euro] + euroPath, origins[euro] + '/nuovo-indirizzo/']);
    assert.equal(f.queries.length, 1);
  }
  const f = fixture();
  f.pages[euro] = () => ({ status: 404, text: '' });
  f.candidates[euro] = [{ ...tv, detailPath: euroPath }];
  assert.deepEqual(Object.keys((await f.resolve(tv))[0].targets), [sc]);
  assert.equal(f.queries.length, 1);
  assert.equal(f.requests.filter(x => x.via === euro).length, 1);
});

test('un candidato di Eurostreaming senza anno non sostituisce una serie di un anno diverso', async () => {
  const f = fixture();
  f.pages[euro] = '<div class="entry-content"><p>Una serie del 1999.</p>' + euroPage + '</div>';
  f.candidates[euro] = [{ type: 'tv', title: tv.title + ' (Serie TV)', detailPath: euroPath }];
  const rows = await f.resolve({ ...tv, detailPaths: { [sc]: communityPath } });
  assert.deepEqual(rows.map(row => Object.keys(row.targets)), [[sc], [sc]]);
});

test('i percorsi diretti della serie restano validi con una data locale diversa e vince la trama completa', async () => {
  const { resolveTitle } = require('../desktop/online-player');
  const f = fixture();
  const description = 'Una serie del 2020 in cui i due marinai partono per una lunga avventura insieme.';
  const euroText = '<div class="entry-content"><p>' + description + '</p>' + euroPage + '</div>';
  for (const plot of ['', 'Trama breve.', 'Anteprima '.repeat(12) + '…']) {
    f.pages[sc] = page(false, { release_date: '2021-01-01', plot });
    f.pages[euro] = euroText;
    const result = await resolveTitle(tv, f.sources, f.read);
    assert.equal(result.metadata.description, description);
    assert.equal(result.metadata.year, 2021);
    assert.deepEqual(Object.keys(result.episodes[0].targets).sort(), [euro, sc]);
    assert.deepEqual(f.queries, []);
  }
});

test('il ripristino della posizione diretta richiede tempi validi dello stesso tentativo', () => {
  const { validControl } = require('../desktop/online-player');
  const cmd = { id: 1, attempt: 9, action: 'fallback' };
  assert.ok(validControl(cmd));
  assert.ok(validControl({ ...cmd, position: 102.9, duration: 5400 }));
  for (const times of [{ duration: 400 }, { position: 20 }, { position: 450, duration: 400 },
    { position: 400, duration: 400 }, { position: 100, duration: Infinity }, { position: NaN, duration: 3600 }]) {
    assert.equal(validControl({ ...cmd, ...times }), false);
  }
});

test('una serie migrata senza percorso si ritrova per titolo e anno anche nel controllo novità', async () => {
  const f = fixture();
  f.candidates[sc] = [{ ...tv, detailPath: communityPath }];
  assert.deepEqual(await f.latest({ ...tv, source: sc, detailPaths: {} }), { season: 1, episode: 2 });
  assert.deepEqual(f.queries, [{ source: sc, q: tv.title, type: 'tv' }]);
  assert.deepEqual(f.requests.map(({ url }) => url), [origins[sc] + communityPath]);
});

test('novità di un preferito migrato da due fonti anche con Eurostreaming indisponibile', async () => {
  const f = fixture();
  f.state[euro].ok = false;
  f.candidates[sc] = [{ ...tv, detailPath: communityPath }];
  assert.deepEqual(await f.latest({ ...tv, source: euro, sources: [euro, sc], detailPaths: { [euro]: euroPath } }),
    { season: 1, episode: 2 });
  assert.deepEqual(f.queries, [{ source: sc, q: tv.title, type: 'tv' }]);
  assert.deepEqual(f.requests.map(({ url }) => url), [origins[sc] + communityPath]);
});

test('carica tutte le stagioni senza duplicare la prima, per le notifiche legge solo la più recente', async () => {
  const seasons = [1, 2, 3].map(number => ({ number, id: 500 + number, title_id: 32, episodes_count: 2 }));
  const item = { ...tv, source: sc, detailPaths: { [sc]: communityPath } };
  const f = fixture();
  f.pages[sc] = url => ({ status: 200, text: page(false, { seasons }, Number(url.match(/season-(\d+)$/)?.[1]) || 1) });
  const result = await f.resolve(item);
  assert.deepEqual(result.map(e => [e.season, e.episode]), [[1, 1], [1, 2], [2, 1], [2, 2], [3, 1], [3, 2]]);
  assert.equal(result[2].targets[sc].target, origins[sc] + '/it/watch/32?e=201');
  assert.equal(result[2].targets[sc].mediaId, 41);
  assert.equal(f.requests.length, 3);
  f.requests.length = 0;
  assert.deepEqual(await f.latest(item), { season: 3, episode: 2 });
  assert.deepEqual(f.requests.map(({ url }) => url), [origins[sc] + communityPath, origins[sc] + communityPath + '/season-3']);
});

test('la stagione non disponibile o diversa da quella richiesta non sostituisce le puntate valide', async () => {
  const seasons = [1, 2, 3].map(number => ({ number, id: 500 + number, title_id: 32, episodes_count: 2 }));
  const f = fixture();
  f.pages[sc] = url => {
    if (url.endsWith('season-2')) throw new Error('timeout');
    return { status: 200, text: page(false, { seasons }) };
  };
  const result = await f.resolve({ ...tv, source: sc });
  assert.deepEqual(result.map(e => [e.season, e.episode]), [[1, 1], [1, 2]]);
  assert.equal(f.requests.length, 3);
});

test('un film migrato senza percorso non passa a un remake se la ricerca non espone l’anno', async () => {
  const f = fixture();
  f.candidates[sc] = [{ ...film, year: undefined, detailPath: filmPath }];
  f.pages[sc] = page(true, { release_date: '1997-08-03' });
  assert.deepEqual(await f.resolve({ ...film, detailPaths: {} }), []);
  assert.deepEqual(f.queries, [{ source: sc, q: film.title, type: 'film' }]);
  f.pages[sc] = page(true, { release_date: '2020-08-03' });
  assert.equal((await f.resolve({ ...film, detailPaths: {} })).length, 1);
});

const alternate = 'https://streamingcommunityz.ing';
function switching() {
  const f = fixture();
  f.changes = [];
  f.sources.domains.failover = async (source, origin, location) => {
    f.changes.push({ source, origin, location });
    return f.state[sc] = { ok: true, origin: alternate };
  };
  return f;
}

test('la scheda cambia origine verificata una sola volta per reset, timeout, 5xx o trasferimento', async () => {
  for (const failure of [Object.assign(new Error(), { code: 'ETIMEDOUT' }), new Error('net::ERR_CONNECTION_RESET'),
    { status: 503 }, { status: 303, headers: { location: alternate + '/altro?test=1' } }]) {
    const f = switching();
    f.pages[sc] = url => {
      if (url === alternate + filmPath) return { status: 200, text: filmPage };
      if (failure instanceof Error) throw failure;
      return failure;
    };
    const rows = await f.resolve(film);
    assert.deepEqual(f.requests.map(r => r.url), [origins[sc] + filmPath, alternate + filmPath]);
    assert.deepEqual(f.changes, [{ source: sc, origin: origins[sc], location: failure.status === 303 ? alternate : undefined }]);
    assert.equal(rows[0].targets[sc].target, alternate + '/it/watch/18');
  }
  const f = switching();
  f.pages[sc] = () => ({ status: 502 });
  assert.deepEqual(await f.resolve(film), []);
  assert.equal(f.changes.length, 1);
  assert.equal(f.requests.length, 2);
});

test('nessun cambio per rifiuto, annullamento, risposta non valida o redirect estraneo', async () => {
  for (const failure of [401, 403, 429, 451, 302, 200, 'ABORT_ERR', 'errore di formato']) {
    const f = switching();
    f.pages[sc] = () => {
      if (typeof failure === 'string') throw Object.assign(new Error(failure), { code: failure });
      return { status: failure, headers: { location: 'https://other.invalid/' }, text: 'Errore' };
    };
    assert.deepEqual(await f.resolve(film), []);
    assert.deepEqual(f.changes, []);
    assert.equal(f.requests.length, 1);
  }
  const f = switching();
  f.pages[euro] = () => ({ status: 503 });
  assert.deepEqual(await f.resolve({ ...tv, source: euro }), []);
  assert.deepEqual(f.changes, []);
});

test('se cambia il dominio durante ricerca o caricamento ripete solo la lettura necessaria', async () => {
  for (const duringSearch of [false, true]) {
    const f = switching();
    if (duringSearch) f.sources.browse = async () => {
      f.state[sc].origin = alternate;
      return { items: [{ ...film, detailPath: filmPath }] };
    };
    f.pages[sc] = url => {
      f.state[sc].origin = alternate;
      return { status: 200, text: url.startsWith(alternate) ? filmPage : page(true, { scws_id: 333 }) };
    };
    const rows = await f.resolve(duringSearch ? { ...film, detailPaths: {} } : film);
    assert.equal(rows[0].targets[sc].origin, alternate);
    assert.equal(rows[0].targets[sc].mediaId, 10);
    assert.equal(f.requests.length, duringSearch ? 1 : 2);
    assert.equal(f.changes.length, 0);
  }
});

test('il registro verifica la nuova home prima di ripetere la scheda originale', async () => {
  const { createDomainRegistry } = require('../source-domains');
  const data = JSON.stringify({ component: 'Home/Home', props: { sliders: [{ titles: [
    { type: 'movie', id: 18, slug: 'il-porto', name: 'Il porto' },
    { type: 'tv', id: 32, slug: 'il-porto', name: 'Il porto' },
  ] }] } });
  const home = '<title>StreamingCommunity</title><div id="app" data-page="' + data.replaceAll('"', '&quot;') + '"></div>';
  for (const valid of [true, false]) {
    const calls = [];
    const read = async url => {
      calls.push(url);
      if (url === origins[sc] + filmPath) return { status: 302, headers: { location: alternate + '/altro?test=1' } };
      if (url === alternate + filmPath) return { status: 200, text: filmPage };
      return { status: 200, text: valid || url === origins[sc] + '/' ? home : '<title>Altro</title>' };
    };
    const domains = createDomainRegistry(read, { [sc]: origins[sc] });
    const rows = await resolveEpisodes(film, { domains, browse: async () => ({ items: [] }) }, read);
    const expected = [origins[sc] + '/', origins[sc] + filmPath, alternate + '/'];
    if (valid) expected.push(alternate + filmPath);
    assert.deepEqual(calls, expected);
    assert.equal(rows.length, valid ? 1 : 0);
  }
});

test('le stagioni parallele vengono rilette insieme senza mescolare domini', async () => {
  const f = switching();
  const seasons = [1, 2, 3].map(number => ({ number, id: 500 + number, title_id: 32, episodes_count: 2 }));
  f.pages[sc] = url => {
    if (url.startsWith(origins[sc]) && url.includes('/season-')) return { status: 502 };
    return { status: 200, text: page(false, { seasons }, Number(url.match(/season-(\d+)$/)?.[1]) || 1) };
  };
  const rows = await f.resolve({ ...tv, source: sc });
  assert.equal(f.changes.length, 1);
  assert.equal(rows.length, 6);
  assert.ok(rows.every(row => row.targets[sc].origin === alternate));
});

// Esegui i gestori IPC con eventi e timer controllati, senza aprire finestre
// né contattare i domini della scheda e dei filmati.
async function playerFixture(item = { ...tv, source: sc }) {
  const { EventEmitter } = require('node:events');
  const filename = require.resolve('../desktop/online-player');
  const localRequire = require('node:module').createRequire(filename);
  const viewer = { exports: {} }, handlers = {}, views = [], events = [], timers = [];
  const f = switching();
  if (item.type === 'film') f.pages[sc] = filmPage;
  const session = { setPermissionCheckHandler() {}, setPermissionRequestHandler() {}, on() {},
    webRequest: { onBeforeRequest(fn) { f.before = fn; } } };
  class WebContentsView {
    constructor() {
      const wc = this.webContents = Object.assign(new EventEmitter(), {
        id: views.length + 1, isDestroyed: () => !!wc.closed, close() { wc.closed = true; },
        setWindowOpenHandler() {}, setAudioMuted() {}, isLoadingMainFrame: () => false,
        loadURL(url) { wc.url = url; return Promise.resolve(); },
      });
      views.push(wc);
    }
    setVisible() {}
    setBackgroundColor() {}
  }
  const electron = { session: { fromPartition: () => session }, WebContentsView, screen: { getCursorScreenPoint: () => ({}) } };
  const pending = (callback, ms) => { const task = { callback, ms }; timers.push(task); return task; };
  const clear = task => { if (task) task.cancelled = true; };
  require('node:vm').runInNewContext(require('node:fs').readFileSync(filename, 'utf8'), {
    module: viewer, URL, AbortController, queueMicrotask, setTimeout: pending, setInterval: pending, clearTimeout: clear,
    clearInterval: clear, require: name => name === 'electron' ? electron : localRequire(name),
  });
  const origin = 'http://127.0.0.1:10101';
  const owner = Object.assign(new EventEmitter(), { mainFrame: { url: origin }, isDestroyed: () => false,
    ipc: Object.assign(new EventEmitter(), { handle(key, fn) { handlers[key] = fn; } }),
    send(channel, data) { if (channel === 'viewer:state') events.push(data); } });
  const win = Object.assign(new EventEmitter(), { isDestroyed: () => false, webContents: owner });
  viewer.exports.attachOnline(win, origin, f.sources, f.read);
  const call = (action, data) => handlers['viewer:' + action]({ sender: owner, senderFrame: owner.mainFrame }, data);
  const card = await call('details', item);
  const play = (episode = 1, attempt = 1) => call('play', { id: card.id, source: sc, season: 1, episode, attempt });
  const timeout = () => timers.findLast(job => !job.cancelled && job.ms === 15000).callback();
  return Object.assign(f, { views, events, call, play, timeout });
}

const flushPlayer = () => new Promise(resolve => setImmediate(resolve));

test('al Play su un dominio già cambiato convalida la stessa scheda, puntata e identità pubblica', async () => {
  for (const invalid of [false, true]) {
    const f = await playerFixture();
    f.state[sc].origin = alternate;
    if (invalid) f.pages[sc] = communityPage.replace('&quot;id&quot;:102', '&quot;id&quot;:111');
    assert.equal(f.play(2), true);
    await flushPlayer();
    assert.equal(f.changes.length, 0);
    assert.equal(f.requests.at(-1).url, alternate + communityPath);
    assert.equal(f.views.length, invalid ? 0 : 1);
    if (invalid) assert.equal(f.events.at(-1).kind, 'failed');
    else assert.equal(f.views[0].url, alternate + '/it/watch/32?e=102');
  }
});

test('guasti della pagina o del suo iframe recuperano la selezione, mai più di una volta', async () => {
  for (const kind of ['network', 'wrapper', 'timeout', 'redirect']) {
    const f = await playerFixture();
    f.play(2, 3);
    const first = f.views[0];
    if (kind === 'network') first.emit('did-fail-load', {}, -101, 'reset', first.url, true);
    if (kind === 'wrapper') first.emit('did-frame-navigate', {}, origins[sc] + '/it/iframe/32?episode_id=102', 503, '', false);
    if (kind === 'timeout') f.timeout();
    if (kind === 'redirect') {
      let cancelled = false;
      first.emit('will-redirect', { url: alternate + '/estraneo?x=5', isMainFrame: true, preventDefault() { cancelled = true; } });
      assert.ok(cancelled);
    }
    await flushPlayer();
    assert.ok(first.closed);
    assert.equal(f.changes.length, 1);
    assert.equal(f.changes[0].location, kind === 'redirect' ? alternate : undefined);
    assert.equal(f.views[1].url, alternate + '/it/watch/32?e=102');
    assert.equal(f.events.length, 0);
    const second = f.views[1];
    second.emit('did-frame-navigate', {}, second.url, 502, '', true);
    await flushPlayer();
    assert.equal(f.changes.length, 1);
    assert.equal(f.events.length, 1);
    assert.equal(f.events[0].kind, 'failed');
    assert.equal(f.events[0].attempt, 3);
  }
});

test('non scambia un errore media, un rifiuto della fonte o uno stop per guasto del dominio', async () => {
  for (const status of [401, 403, 429, 451, 'media', 'mediaTimeout', 'abort', 'external']) {
    const f = await playerFixture(film);
    f.play();
    const wc = f.views[0];
    const media = 'https://vixcloud.cc/embed/10';
    if (status === 'media') wc.emit('did-frame-navigate', {}, media, 503, '', false);
    else if (status === 'mediaTimeout') {
      f.before({ url: media, resourceType: 'subFrame', webContentsId: wc.id }, result => assert.equal(result.cancel, false));
      f.timeout();
    } else if (status === 'abort') {
      wc.emit('did-fail-load', {}, -3, 'annullato', wc.url, true);
      f.timeout();
    } else if (status === 'external') {
      wc.emit('will-redirect', { url: 'https://other.invalid/', isMainFrame: true, preventDefault() {} });
    } else wc.emit('did-frame-navigate', {}, wc.url, status, '', true);
    await flushPlayer();
    assert.equal(f.changes.length, 0);
    assert.equal(f.views.length, 1);
    assert.equal(f.events[0].kind, 'failed');
  }
});

test('stop, cambio scheda o cambio puntata durante il recupero non riaprono il vecchio video', async () => {
  for (const action of ['stop', 'details', 'episode']) {
    const f = await playerFixture();
    f.play();
    let release;
    f.pages[sc] = () => new Promise(resolve => { release = resolve; });
    const first = f.views[0];
    first.emit('did-fail-load', {}, -101, 'reset', first.url, true);
    await flushPlayer();
    const pending = f.requests.at(-1);
    assert.equal(pending.url, alternate + communityPath);
    f.pages[sc] = communityPage;
    if (action === 'episode') f.play(2, 2);
    else await f.call(action, action === 'details' ? { ...tv, source: sc } : undefined);
    assert.ok(pending.options.signal.aborted);
    release({ status: 200, text: communityPage });
    await flushPlayer();
    assert.equal(f.events.length, 0);
    assert.equal(f.views.length, action === 'episode' ? 2 : 1);
    if (action === 'episode') assert.equal(f.views[1].url, alternate + '/it/watch/32?e=102');
  }
});

test('la lista delle fonti abilitate prevale sui percorsi salvati, anche in caso di guasto', async () => {
  for (const source of [euro, sc]) {
    const f = switching();
    const item = { ...tv, enabledSources: [source, source, 'estranea'] };
    const rows = await f.resolve(item);
    assert.ok(rows.length && rows.every(row => Object.keys(row.targets).join() === source));
    f.pages[source] = () => ({ status: 503 });
    assert.deepEqual(await f.resolve(item), []);
    assert.deepEqual(f.checks, [source, source]);
    assert.ok(f.requests.every(request => request.via === source));
    assert.deepEqual(f.queries, []);
    if (source === euro) assert.deepEqual(f.changes, []);
  }
  const both = fixture();
  const result = await both.resolve({ ...tv, enabledSources: [sc, euro] });
  assert.deepEqual(Object.keys(result[0].targets), [sc, euro]);
});

test('fonti spente, non valide o incompatibili con i film non avviano verifiche o ricerche', async () => {
  const f = switching();
  for (const enabledSources of [[], null, 'eurostreaming', ['estranea']]) {
    assert.deepEqual(await f.resolve({ ...tv, enabledSources }), []);
    assert.equal(await f.latest({ ...tv, enabledSources }), null);
    assert.deepEqual(await f.resolve({ ...film, enabledSources }), []);
  }
  assert.deepEqual(await f.resolve({ ...film, enabledSources: [euro] }), []);
  assert.deepEqual([f.checks, f.queries, f.requests, f.changes], [[], [], [], []]);
});

test('le novità recuperano il preferito sulla sola fonte attiva quando il vecchio percorso è escluso', async () => {
  for (const [source, old] of [[sc, euro], [euro, sc]]) {
    const f = fixture();
    f.candidates[source] = [{ ...tv, detailPath: tv.detailPaths[source] }];
    const latest = await f.latest({ ...tv, source: old, sources: [old], enabledSources: [source],
      detailPaths: { [old]: tv.detailPaths[old] } });
    assert.deepEqual(latest, source === sc ? { season: 1, episode: 2 } : { season: 2, episode: 1 });
    assert.deepEqual(f.checks, [source]);
    assert.deepEqual(f.queries.map(q => q.source), [source]);
    assert.deepEqual(f.requests.map(r => r.via), [source]);
  }
});

test('il desktop respinge una selezione disabilitata dopo la lettura della scheda', async () => {
  const f = await playerFixture();
  const selection = { id: 1, source: sc, season: 1, episode: 1, attempt: 1 };
  f.state[sc].origin = alternate;
  for (const enabledSources of [[], [euro]]) {
    assert.equal(f.call('play', { ...selection, enabledSources }), false);
  }
  await flushPlayer();
  assert.equal(f.requests.length, 1);
  assert.equal(f.views.length, 0);
  assert.equal(f.changes.length, 0);
});

test('spegnere la fonte TV annulla schede e novità in attesa, senza fermare il film in visione', async () => {
  for (const action of ['latest', 'details']) {
    const f = await playerFixture(film);
    if (action === 'latest') f.play();
    let rejectRead;
    f.pages[sc] = () => new Promise((_, reject) => { rejectRead = reject; });
    const pending = f.call(action, { ...tv, enabledSources: [sc] });
    await flushPlayer();
    const signal = f.requests.at(-1).options.signal;
    f.call('stop', { sourceType: 'tv', enabledSources: [sc] });
    assert.equal(signal.aborted, false);
    f.call('stop', { sourceType: 'tv', enabledSources: [euro] });
    assert.equal(signal.aborted, true);
    rejectRead(new Error('net::ERR_CONNECTION_RESET'));
    assert.equal(await pending, null);
    assert.deepEqual(f.changes, []);
    assert.deepEqual(f.queries, []);
    if (action === 'latest') {
      assert.equal(f.views[0].closed, undefined);
      f.call('stop', { sourceType: 'film', enabledSources: [] });
      assert.equal(f.views[0].closed, true);
    }
  }
});
