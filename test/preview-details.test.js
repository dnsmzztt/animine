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
