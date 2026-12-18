'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseTitle, parseDetails, validDetail } = require('../preview-details');

const euro = 'https://evrstrmng.lat';
const post = '/la-costa-36/';
const watch = 'https://uprot.net/msf/';
const link = (key, text = 'MaxStream') => '<a href="' + watch + key + '">' + text + '</a>';
const canonical = href => '<link href="' + href + '" rel="canonical">';
const parseEuro = (html, type = 'tv') => parseDetails('eurostreaming', html, euro, post, type);
const sc = 'streamingcommunity';
const community = 'https://streamingcommunityz.eat';
const film = '/it/titles/99-il-viaggio';
const series = '/it/titles/123-la-costa';
const movie = { id: 99, slug: 'il-viaggio', name: 'Il viaggio', type: 'movie', public: 1, scws_id: 120,
  release_date: '2022-03-05', score: '8.1', runtime: 90, plot: 'Un viaggio in mare.', original_name: 'The Journey',
  genres: [{ name: 'Avventura' }], main_actors: [{ name: 'Anna Alba' }], main_directors: [{ name: 'Luca Terra' }] };
const seasons = [1, 2].map(number => ({ id: number + 10, number, title_id: 123, episodes_count: 2 }));
const tv = { id: 123, slug: 'la-costa', name: 'La costa', type: 'tv', public: 1, seasons };
const loaded = { ...seasons[0], episodes: [
  { id: 20, number: 2, name: 'Acqua & vento', scws_id: 800, season_id: 11 },
  { id: 12, number: 1, scws_id: 600, season_id: 11 },
] };
function card(title, loadedSeason, url) {
  const data = JSON.stringify({ component: 'Titles/Title', url, props: { title, loadedSeason } });
  return '<div id="app" data-page="' + data.replaceAll('&', '&amp;').replaceAll('"', '&quot;') + '"></div>';
}

test('StreamingCommunity accetta solo percorsi italiani di titolo o di una stagione valida', () => {
  assert.ok(validDetail(sc, film, 'film'));
  assert.ok(validDetail(sc, series, 'tv'));
  assert.ok(validDetail(sc, series + '/season-2', 'tv'));
  assert.ok(!validDetail(sc, film + '/season-2', 'film'));
  for (const path of [null, {}, '/it/titles/0-bora', '//it/titles/1-bora', '/it/titles/1-bora/season-0',
    '/it/titles/1-bora/season-01', '/it/titles/1-a%2fb', '/it/watch/1', series + '#x', series + '?x', community + film]) {
    assert.equal(validDetail(sc, path, 'tv'), false);
  }
  assert.ok(validDetail('eurostreaming', post, 'tv'));
  assert.ok(validDetail('eurostreaming', '/un-film/', 'film'));
  for (const path of [null, {}, '/', '//example.org/', post + '?s=1', post + '#play', euro + post, '/wp-admin/',
    '/login/', '/category/', '/page/2/', '/film/titolo/', '/a%2fb/', '/a\\b/', '/un-film']) {
    assert.equal(validDetail('eurostreaming', path, 'tv'), false);
  }
  assert.equal(validDetail('eurostreaming', post, 'anime'), false);
  assert.equal(validDetail('other', post, 'tv'), false);
});

test('un film richiede il link di visione dichiarato sulla scheda e mantiene i metadati senza video', () => {
  const target = community + '/it/watch/99';
  const page = card(movie, null, film);
  const anchor = '<a href="' + target + '">Guarda</a>';
  const parsed = parseTitle(sc, page + anchor, community, film, 'film');
  assert.deepEqual(parsed.episodes, [{ season: 1, episode: 1, title: 'Il viaggio', target, mediaId: 120 }]);
  assert.deepEqual(parsed.metadata, { year: 2022, rating: 8.1, runtime: '90 min', description: movie.plot,
    originalTitle: movie.original_name, genres: ['Avventura'], cast: ['Anna Alba'], directors: ['Luca Terra'] });
  for (const wrong of ['', anchor.replace('/99', '/100'), anchor.replace('.eat', '.eat.example'),
    anchor.replace('href', 'download href'), '<script>' + anchor + '</script>', anchor.replace('99', '99?x=1')]) {
    const result = parseTitle(sc, page + wrong, community, film, 'film');
    assert.deepEqual(result.episodes, []);
    assert.deepEqual(result.metadata, parsed.metadata);
  }
  for (const patch of [{ public: false }, { id: 1 }, { slug: 'altro' }, { type: 'tv' }, { scws_id: null }]) {
    assert.deepEqual(parseDetails(sc, card({ ...movie, ...patch }) + anchor, community, film, 'film'), []);
  }
  assert.deepEqual(parseDetails(sc, canonical(community + series) + page + anchor, community, film, 'film'), []);
});

test('i percorsi delle altre stagioni non duplicano la stagione caricata e gli episodi hanno ID distinti', () => {
  const path = series + '/season-2';
  const more = { ...seasons[1], episodes: [{ id: 32, number: 1, season_id: 12, scws_id: 900 }] };
  const page = card(tv, { ...loaded, episodes: [...loaded.episodes, { ...loaded.episodes[0], id: 88 },
    { number: 3, season_id: 12, id: 41, scws_id: 100 }, { number: 4, season_id: 11, id: 54, scws_id: 0 }] });
  const parsed = parseTitle(sc, page, community, series, 'tv');
  assert.deepEqual(parsed.seasonPaths, [path]);
  assert.deepEqual(parsed.episodes, [
    { season: 1, episode: 1, title: 'Episodio 1', target: community + '/it/watch/123?e=12', mediaId: 600 },
    { season: 1, episode: 2, title: 'Acqua & vento', target: community + '/it/watch/123?e=20', mediaId: 800 },
  ]);
  assert.deepEqual(parseDetails(sc, card(tv, more, path), community, path, 'tv'), [
    { season: 2, episode: 1, title: 'Episodio 1', target: community + '/it/watch/123?e=32', mediaId: 900 },
  ]);
  assert.deepEqual(parseDetails(sc, page, community, path, 'tv'), []);
  for (const invalid of [{ ...loaded, title_id: 42 }, { ...loaded, id: 12 }, { ...loaded, number: 0 }, null]) {
    assert.deepEqual(parseDetails(sc, card(tv, invalid), community, series, 'tv'), []);
  }
  assert.deepEqual(parseDetails(sc, card(tv, loaded, '/it/titles/42-altro'), community, series, 'tv'), []);
});


test('Eurostreaming conserva il primo collegamento di visione per riga e preferisce la versione italiana', () => {
  const html = canonical(euro + post) +
    '<div class="su-spoiler-title">STAGIONE 1 (SUB ITA)</div><div>1x01 Alba – ' + link('SUB') + '</div>' +
    '<div class="su-spoiler-title">PRIMA STAGIONE 1 ITA</div><div>' +
    '<strong>1&#215;02</strong> Spiagge &amp; scogli – ' + link('due', '<strong>MaxStream</strong>') + '<br />' +
    '1&times;01 Alba &ndash; <a href="https://example.org/">Altro</a> – ' + link('ITA') + ' – ' + link('secondo') + '<br>' +
    '1X01 Ripetizione – ' + link('duplicato') + '</div>' +
    '<div class="su-spoiler-title">STAGIONE 2 ITA</div>2×01 – ' + link('tre') + '<br>';
  assert.deepEqual(parseEuro(html), [
    { season: 1, episode: 1, title: 'Alba', target: watch + 'ITA' },
    { season: 1, episode: 2, title: 'Spiagge & scogli', target: watch + 'due' },
    { season: 2, episode: 1, title: 'Episodio 1', target: watch + 'tre' },
  ]);
});

test('Eurostreaming elimina gli spazi solo alle estremità dei link degli episodi', () => {
  const html = '1x03 – ' + link('A') + '<br>1x04 – <a href="  ' + watch + 'B ">MaxStream</a>' +
    '<br>1x05 – ' + link('C D') + '<br>1x06 – ' + link('abc?x=3 ');
  assert.deepEqual(parseEuro(html).map(({ episode, target }) => [episode, target]), [
    [3, watch + 'A'], [4, watch + 'B'],
  ]);
});

test('Eurostreaming non usa download, URL non ammessi o link nascosti', () => {
  const html = [
    link('abc', 'DL'), link('abc', 'Download MaxStream'), link('abc').replace('/msf/', '/msd/'),
    link('abc').replace('https:', 'http:'), link('abc').replace('uprot.net', 'uprot.net.example.org'),
    link('abc').replace('uprot.net', 'user@uprot.net'), link('abc?x=3'), link('abc#more'), link('a_b'),
    link('abc').replace('<a ', '<a download '), link('abc').replace('<a ', '<a hidden '),
    link('abc').replace('<a ', '<a style="display:none" '), '<script>' + link('abc') + '</script>',
    '<!--' + link('abc') + '-->', '<aside>' + link('abc') + '</aside>',
  ].map((anchor, index) => '1x' + (index + 1) + ' Puntata – ' + anchor).join('<br>');
  assert.deepEqual(parseEuro(html), []);
  assert.deepEqual(parseEuro('1x01 – ' + link('A') + '<br>' + html, 'film'), []);
  assert.deepEqual(parseEuro('Film – ' + link('Film1'), 'film'), [
    { season: 1, episode: 1, title: 'Film', target: watch + 'Film1' },
  ]);
});

test('rifiuta origine, canonical, tipo e scheda non coerenti prima di usare i link', () => {
  const html = '1x01 Alba – ' + link('prima');
  for (const value of [euro + '/altro/', euro + post + '?page=1', 'https://example.org' + post, '//example.org' + post]) {
    assert.deepEqual(parseEuro(canonical(value) + html), []);
  }
  for (const origin of ['https://eurostream.beauty', 'http://evrstrmng.lat', 'https://evrstrmng.lat.example.org', community]) {
    assert.deepEqual(parseDetails('eurostreaming', html, origin, post, 'tv'), []);
  }
  assert.deepEqual(parseDetails('eurostreaming', html, euro, post, 'other'), []);
  assert.deepEqual(parseDetails('eurostreaming', null, euro, post, 'tv'), []);
});

test('Eurostreaming legge la sinossi estesa senza riportare pulsanti, collegamenti o testo promozionale', () => {
  const plot = 'Una ricercatrice parte per una spedizione e trova un messaggio inviato molti anni prima.';
  const page = '<div class="entry-content"><p>Serie TV del 2024 in streaming. ' +
    '<span style="display: none"><span>' + plot + ' <a href="/news">Continua a leggere</a>.</span></span></p></div>';
  assert.deepEqual(parseTitle('eurostreaming', page, euro, post, 'tv').metadata, { description: plot, year: 2024 });
  assert.equal(parseTitle('eurostreaming', canonical(euro + '/altro/') + page, euro, post, 'tv').metadata.description, undefined);
});

test('Eurostreaming non usa l’anno degli eventi narrati come anno di uscita', () => {
  const story = 'Nel 1984 un gruppo di amici incontra la persona che cambierà le loro vite.';
  const plot = '<div class="entry-content"><p>' + story + '</p></div>';
  assert.deepEqual(parseTitle('eurostreaming', plot, euro, post, 'tv').metadata, { description: story });
  const page = '<div class="entry-content"><p>Serie TV francese del 2024 in streaming. ' +
    '<span style="display: none"><span>' + story + '</span></span></p></div>';
  assert.deepEqual(parseTitle('eurostreaming', page, euro, post, 'tv').metadata, { description: story, year: 2024 });
});
