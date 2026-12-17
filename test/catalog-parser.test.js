'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { htmlCatalog, parse, posterURL } = require('../catalog-parser');

const euro = 'https://eurostream.beauty';
const alta = 'https://altadefinizionex.press';
const cdn = 'https://cdn.eurostream.beauty/unsafe/rs:fit:342/q:70/plain/tmdb/t/p/';
const images = 'https://img.altadefinizionex.press/t/p/';

test('Eurostreaming unisce raccolte e metadati della stessa m-card senza confondere locandina e sfondo', () => {
  const page = '<h2><a href="/film/azione">Azione</a></h2>' +
    '<a href="/film/alba" class="tile m-card" data-meta="2024 • 1 h 35 min">' +
    '<picture><source srcset="' + cdn + 'w500/a.jpg 160w, ' + cdn + 'w500/b.jpg 342w">' +
    '<img src="' + cdn + 'w780/c.jpg" alt="Alba Film Streaming"></picture>' +
    '<div><span>Alba</span><span><b>8,5</b></span></div></a>' +
    '<h2>Da vedere</h2><a href="/film/alba/" class="m-card" data-overview="Un&#x27;avventura."><span>Alba</span></a>' +
    '<a href="/film/alba" class="m-card"><span>Alba</span></a>';
  assert.deepEqual(parse('eurostreaming', page, euro), [{
    title: 'Alba', type: 'film', detailPath: '/film/alba', year: 2024, runtime: '1 h 35 min', rating: 8.5,
    poster: cdn + 'w500/b.jpg', backdrop: cdn + 'w780/c.jpg',
    description: "Un'avventura.", sections: ['Azione', 'Da vedere'],
  }]);
});

test('Altadefinizione conserva l’ordine della Top 10 anche con duplicati e schede già viste', () => {
  const film = '<a href="/azione/4-alba-streaming.html" data-id="4" data-title="Alba" data-kind="movie" ' +
    'data-year="2023" data-imdb="7.5" data-duration="92m" data-category="Azione / Crime" data-plot="L&#39;inizio.">' +
    '<img src="' + images + 'w300/alba.jpg"></a>';
  const tv = '<a href="/serie-tv/8-bora-streaming.html" data-id="8" data-kind="series" data-title="Bora">Bora</a>';
  const html = '<h4>In evidenza</h4>' + film + '<h4>Top 10 di oggi</h4>' + tv + tv + film;
  const [a, b] = parse('altadefinizione', html, alta);
  assert.deepEqual(a, {
    title: 'Alba', type: 'film', detailPath: '/azione/4-alba-streaming.html', year: 2023, rating: 7.5, runtime: '92 min', genre: 'Azione / Crime',
    description: "L'inizio.", poster: images + 'w300/alba.jpg', rank: 2, sections: ['In evidenza', 'Top 10 di oggi'],
  });
  assert.deepEqual(b, { title: 'Bora', type: 'tv', detailPath: '/serie-tv/8-bora-streaming.html', rank: 1, sections: ['Top 10 di oggi'] });
});

test('il tipo della scheda di una serie prevale sul link di genere del banner con lo stesso ID', () => {
  const banner = '<img src="' + images + 'w1280/bora.jpg">' +
    '<h2 class="slide-title"><a href="/commedia/8-bora-streaming.html">Bora</a></h2>';
  const card = '<a href="/serie-tv/8-bora-streaming.html" data-kind="series" data-year="2020">Bora</a>';
  for (const html of [banner + card, card + banner]) {
    assert.deepEqual(parse('altadefinizione', html, alta), [{
      title: 'Bora', type: 'tv', detailPath: '/serie-tv/8-bora-streaming.html', year: 2020, featured: true, backdrop: images + 'w1280/bora.jpg',
    }]);
  }
});

test('una riga di archivio può essere un risultato singolo ma non basta per attivare il dominio', () => {
  const html = '<title>Altadefinizione</title><table><tr class="mlnew"><td>' +
    '<a href="/serie-tv/8-bora-streaming.html"><img src="' + images + 'w92/bora.jpg" alt="Bora"></a>' +
    '<a href="/serie-tv/8-bora-streaming.html">Bora</a><span>2020</span><span>Storico</span><span>8.2</span>' +
    '</td></tr></table>';
  assert.deepEqual(parse('altadefinizione', html, alta), [{
    title: 'Bora', type: 'tv', detailPath: '/serie-tv/8-bora-streaming.html', year: 2020, genre: 'Storico', rating: 8.2, poster: images + 'w92/bora.jpg',
  }]);
  assert.equal(htmlCatalog('altadefinizione', html, alta), null);
});

test('menu, script, commenti e link fuori dal dominio non diventano schede o raccolte', () => {
  const parts = ['nav', 'header', 'footer', 'script', 'style', 'iframe', 'template', 'noscript'].map(tag =>
    '<' + tag + '><h2>Menu</h2><a class="m-card" href="/film/' + tag + '">Falso</a></' + tag + '>');
  const html = '<title>Eurostreaming</title>' + parts.join('') +
    '<!-- <a href="/film/bozza" class="m-card">Falso</a> -->' +
    '<a href="/film/azione">Azione</a><a href="https://other.example/film/nome" class="m-card">Falso</a>' +
    '<a class="m-card" href="/serie/alba"><span>Alba &amp; Luna</span></a>';
  assert.deepEqual(parse('eurostreaming', html, euro), [{ title: 'Alba & Luna', type: 'tv', detailPath: '/serie/alba' }]);
  assert.equal(htmlCatalog('eurostreaming', html, euro), null);
});

test('accetta immagini HTTPS note e blocca host, trasformazioni o destinazioni non previste', () => {
  assert.equal(posterURL(cdn + 'w500/a.jpg', euro), cdn + 'w500/a.jpg');
  assert.equal(posterURL(images + 'w300/abc.webp', alta), images + 'w300/abc.webp');
  for (const value of ['data:image/svg+xml,test', 'https://other.example/img.jpg', 'http://image.tmdb.org/img.jpg',
    'https://user@image.tmdb.org/img.jpg', 'https://image.tmdb.org:8080/img.jpg', 'https://image.tmdb.org/img.jpg?token=x',
    'https://cdn.eurostream.beauty/img.jpg', cdn + 'w500/a.svg', cdn.replace('/tmdb/', '/other/') + 'w500/a.jpg']) {
    assert.equal(posterURL(value, euro), undefined);
  }
});

test('Eurostreaming WordPress distingue le categorie esplicite e rifiuta i percorsi esterni o ambigui', () => {
  const base = 'https://evrstrmng.lat';
  const post = (slug, classes, title) => '<li id="post-42" class="post type-post ' + classes + '">' +
    '<div class="post-thumb"><a href="' + slug + '" title="' + title + '">' +
    '<img src="/wp-content/uploads/2024/08/Serie-½.jpg"></a></div></li>';
  const list = '<title>euroStreaming</title><ul class="recent-posts">' +
    post('/alba-3/', 'category-serie-tv-archive', 'Alba (2024)') +
    post('/film/', 'category-serie-tv', 'Film') +
    post('/incerto/', 'category-homepage', 'Titolo senza categoria') +
    post('/falso/', 'category-serie-tv category-film', 'Categorie incompatibili') +
    post('/foo%2fbar/', 'category-serie-tv', 'Slash non permesso') +
    post('https://other.example/serie/', 'category-serie-tv', 'Esterno') +
    post(base + '/serie-%c2%bd/', 'category-serie-tv', 'Metà') + '</ul>';
  const result = htmlCatalog('eurostreaming', list, base);
  assert.deepEqual(result.items.map(item => [item.title, item.type, item.year, item.detailPath]), [
    ['Alba', 'tv', 2024, '/alba-3/'], ['Metà', 'tv', undefined, '/serie-%c2%bd/'],
  ]);
  assert.equal(result.items[0].poster, base + '/wp-content/uploads/2024/08/Serie-%C2%BD.jpg');
});
