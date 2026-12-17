'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseDetails, validDetail } = require('../preview-details');

const alta = 'https://altadefinizionex.press';
const euro = 'https://evrstrmng.lat';
const series = '/serie-tv/123-la-costa-streaming.html';
const film = '/avventura/999-il-viaggio-streaming.html';
const post = '/la-costa-36/';
const player = '<div class="player-embed"><iframe title="La costa - Player" src="https://v.vidxgo.co/0100011/1/1?se=0"></iframe></div>';
const watch = 'https://uprot.net/msf/';
const link = (key, text = 'MaxStream') => '<a href="' + watch + key + '">' + text + '</a>';
const canonical = href => '<link href="' + href + '" rel="canonical">';
const parseEuro = (html, type = 'tv') => parseDetails('eurostreaming', html, euro, post, type);
const parseAlta = (html, path = series, type = 'tv') => parseDetails('altadefinizione', html, alta, path, type);

function data(seasons) {
  const json = JSON.stringify({ seasons });
  return '<script>self.__next_f.push(' + JSON.stringify([1, '12:payload\n15:' + json + '\n']) + ')</script>';
}

test('accetta soltanto i percorsi relativi delle schede delle fonti previste', () => {
  assert.ok(validDetail('altadefinizione', film, 'film'));
  assert.ok(validDetail('altadefinizione', series, 'tv'));
  assert.ok(validDetail('altadefinizione', '/commedia/123-slug-streaming.html', 'tv'));
  assert.ok(validDetail('eurostreaming', post, 'tv'));
  assert.ok(validDetail('eurostreaming', '/un-film/', 'film'));
  for (const path of [null, {}, '/serie-tv/../a', '/serie-tv/1-a.html', '/film/9--streaming.html',
    '/commedia/0-film-streaming.html', film + '?watch=1', film + '#video', alta + film, series]) {
    assert.equal(validDetail('altadefinizione', path, 'film'), false);
  }
  for (const path of [null, {}, '/', '//example.org/', post + '?s=1', post + '#play', euro + post, '/wp-admin/',
    '/login/', '/category/', '/page/2/', '/film/titolo/', '/a%2fb/', '/a\\b/', '/un-film']) {
    assert.equal(validDetail('eurostreaming', path, 'tv'), false);
  }
  assert.equal(validDetail('eurostreaming', post, 'anime'), false);
  assert.equal(validDetail('other', post, 'tv'), false);
});

test('AltaDefinizione usa la scheda pubblica del film e ignora i trailer', () => {
  const trailer = '<iframe title="Il viaggio - Trailer" src="https://v.vidxgo.co/01234"></iframe>';
  const movie = '<iframe src="https://v.vidxgo.co/01234" allowfullscreen title="Il viaggio - Player"></iframe>';
  assert.deepEqual(parseAlta(canonical(alta + film) + trailer + movie, film, 'film'), [
    { season: 1, episode: 1, title: 'Il viaggio', target: alta + film },
  ]);
  for (const value of [trailer, player, movie.replace('v.vidxgo.co', 'v.vidxgo.co.example.com'),
    movie.replace('https:', 'http:'), movie.replace('01234', '01234?next=xyz'), '<script>' + movie + '</script>']) {
    assert.deepEqual(parseAlta(value, film, 'film'), []);
  }
});

test('AltaDefinizione ordina i metadati pubblici e associa gli episodi alla stessa scheda', () => {
  const stages = data([
    { number: 2, episodes: [{ number: 1, title: 'Terra e mare', plot: 'Con ] e "virgolette" nel testo' }] },
    { number: 1, episodes: [{ number: 2, title: 'Scogli &amp; onde' }, { number: 1, title: 'Alba' },
      { number: 2, title: 'Duplicato' }, { number: 0, title: 'Non valido' }, { number: '3' }] },
    { number: -1, episodes: [{ number: 4 }] }, null,
  ]);
  const banner = '/commedia/123-la-costa-streaming.html';
  const html = canonical(alta + series) + player + stages + '<span data-episode="1-1">Episodio 1</span>';
  const target = alta + banner;
  assert.deepEqual(parseAlta(html, banner), [
    { season: 1, episode: 1, title: 'Alba', target },
    { season: 1, episode: 2, title: 'Scogli & onde', target },
    { season: 2, episode: 1, title: 'Terra e mare', target },
  ]);
  assert.deepEqual(parseAlta(stages), []);
  assert.deepEqual(parseAlta(html, series.replace('123', '124')), []);
  assert.deepEqual(parseAlta(html, series.replace('costa', 'montagna')), []);
});

test('il menu visibile funziona anche se i dati serializzati sono mancanti o non validi', () => {
  const html = player + '<script>self.__next_f.push(invalid)</script>' +
    '<span data-episode="1-2">Episodio 2</span><span data-episode="1-1">Episodio 1</span>' +
    '<span data-episode="1-2">Episodio 2</span><span data-episode="0-3">Episodio 3</span>';
  assert.deepEqual(parseAlta(html), [1, 2].map(episode => ({
    season: 1, episode, title: 'Episodio ' + episode, target: alta + series,
  })));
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
  for (const origin of ['https://eurostream.beauty', 'http://evrstrmng.lat', 'https://evrstrmng.lat.example.org', alta]) {
    assert.deepEqual(parseDetails('eurostreaming', html, origin, post, 'tv'), []);
  }
  assert.deepEqual(parseDetails('eurostreaming', html, euro, post, 'other'), []);
  assert.deepEqual(parseDetails('eurostreaming', null, euro, post, 'tv'), []);
});

test('Eurostreaming legge la sinossi estesa senza riportare pulsanti, collegamenti o testo promozionale', () => {
  const { parseTitle } = require('../preview-details');
  const plot = 'Una ricercatrice parte per una spedizione e trova un messaggio inviato molti anni prima.';
  const page = '<div class="entry-content"><p>Serie TV del 2024 in streaming. ' +
    '<span style="display: none"><span>' + plot + ' <a href="/news">Continua a leggere</a>.</span></span></p></div>';
  assert.deepEqual(parseTitle('eurostreaming', page, euro, post, 'tv').metadata, { description: plot, year: 2024 });
  assert.equal(parseTitle('eurostreaming', canonical(euro + '/altro/') + page, euro, post, 'tv').metadata.description, undefined);
});

function altaMetadata(body, item = null, path = film) {
  const { parseTitle } = require('../preview-details');
  const payload = JSON.stringify({ item, suggestions: [{ plot: 'Trama di un altro titolo' }] });
  const html = '<section id="movie-details">' + body + '</section>' +
    '<script>self.__next_f.push(' + JSON.stringify([1, '12:' + payload]) + ')</script>';
  return parseTitle('altadefinizione', html, alta, path, path === film ? 'film' : 'tv').metadata;
}

test('il contenitore vuoto della trama non assorbe Anno, regia, cast o testi promozionali', () => {
  const body = '<div class="movie_entry-plot"></div><div><div>Anno:</div><div>2026</div></div>' +
    '<div>Regista:</div><div><span><a>Alba Mori</a></span></div>' +
    '<div>Cast:</div><div><span><a>Anna Blu</a></span><span>, <a>Eva Rossi</a></span></div>';
  assert.deepEqual(altaMetadata(body, { id: 999, slug: 'il-viaggio', kind: 'movie', plot: null,
    productionCountries: ['United States', 'Canada'], originalTitle: 'The Journey' }), {
    year: 2026, directors: ['Alba Mori'], cast: ['Anna Blu', 'Eva Rossi'], country: 'Stati Uniti, Canada',
    originalTitle: 'The Journey',
  });
  for (const placeholder of [' ', 'Anno:', 'Trama non disponibile', 'Stai cercando il titolo in streaming?']) {
    assert.equal(altaMetadata('<div class="movie_entry-plot">' + placeholder + '</div>').description, undefined);
  }
});

test('la sinossi completa e i dettagli JSON devono appartenere al titolo richiesto', () => {
  const seriesItem = { id: 123, kind: 'series', slug: 'la-costa', year: 2024,
    plot: 'Una lettera con la firma di "A." e una parentesi } rimette tutto in discussione.',
    originalTitle: 'La Côte', country: 'Francia', genres: ['Avventura'], creators: ['François A.', 'Eva B.'],
    cast: 'Ada Verdi (Irene), Carlo Rojo (Giulio, il padre)' };
  const page = '<div class="movie_entry-plot">Una lettera…</div>';
  assert.deepEqual(altaMetadata(page, seriesItem, series), {
    description: seriesItem.plot, year: 2024, originalTitle: 'La Côte', country: 'Francia', genres: ['Avventura'],
    creators: ['François A.', 'Eva B.'], cast: ['Ada Verdi', 'Carlo Rojo'],
  });
  for (const invalid of [{ id: 456 }, { slug: 'altra-serie' }, { kind: 'movie' }]) {
    assert.deepEqual(altaMetadata('', { ...seriesItem, ...invalid }, series), {});
  }
  assert.deepEqual(altaMetadata('', { id: 999, kind: 'movie', plot: 'https://example.test/estraneo',
    year: { toString: 3 }, country: [1], director: {}, cast: [null, 'javascript:bad'], originalTitle: '$L29' }), {});
});

test('i metadati della scheda restano leggibili quando non ci sono dati JSON', () => {
  const body = '<div class="movie_entry-plot">Il cinema &amp; la musica.</div>' +
    '<div>Titolo originale:</div><div>Films &amp; Music</div><div>Paese:</div><div>Italia</div>' +
    '<div>Regia:</div><div><a>Eva Riva</a>, <a>Enzo Verdi</a></div>';
  assert.deepEqual(altaMetadata(body), { description: 'Il cinema & la musica.', originalTitle: 'Films & Music',
    country: 'Italia', directors: ['Eva Riva', 'Enzo Verdi'] });
});

test('Eurostreaming non usa l’anno degli eventi narrati come anno di uscita', () => {
  const { parseTitle } = require('../preview-details');
  const story = 'Nel 1984 un gruppo di amici incontra la persona che cambierà le loro vite.';
  const plot = '<div class="entry-content"><p>' + story + '</p></div>';
  assert.deepEqual(parseTitle('eurostreaming', plot, euro, post, 'tv').metadata, { description: story });
  const page = '<div class="entry-content"><p>Serie TV francese del 2024 in streaming. ' +
    '<span style="display: none"><span>' + story + '</span></span></p></div>';
  assert.deepEqual(parseTitle('eurostreaming', page, euro, post, 'tv').metadata, { description: story, year: 2024 });
});
