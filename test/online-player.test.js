'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { findTitle, resolveEpisodes, safePage } = require('../desktop/online-player');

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
  return { checks, queries, requests, pages, state, candidates,
    resolve: item => resolveEpisodes(item, sources, transport(euro)) };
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
  for (const href of [target, 'https://maxstream.video/video', 'https://www.maxstream.video/video']) {
    assert.ok(safePage(href, euro, target));
  }
  for (const href of [target + '2', target + '?a=1', target.replace('/msf/', '/msd/'),
    'http://maxstream.video/video', 'https://maxstream.video.example.org/video',
    'https://maxstream.video@other.example/video', 'https://a:b@maxstream.video/video',
    'https://example.maxstream.video/video', 'https://maxstream.video:8443/video', 'file:///video', 'about:blank']) {
    assert.equal(safePage(href, euro, target), false);
  }
});
