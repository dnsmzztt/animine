'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { htmlCatalog, parse, posterURL } = require('../catalog-parser');

const euro = 'https://eurostream.beauty';
const cdn = 'https://cdn.eurostream.beauty/unsafe/rs:fit:342/q:70/plain/tmdb/t/p/';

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

const sc = 'streamingcommunity';
const community = 'https://streamingcommunityz.eat';
const images = 'https://cdn.streamingcommunityz.eat/images/';
const film = { id: 4, name: "L'alba & il mare", type: 'movie', slug: 'lalba-il-mare', last_air_date: '2023-02-01',
  runtime: 92, score: '7.5', genres: [{ name: 'Azione' }, { name: 'Crime' }],
  images: [{ type: 'poster', filename: 'poster.webp', imageable_id: 4 }, { type: 'background', filename: 'bg.webp' }] };
const tv = { id: 8, name: 'Bora', type: 'tv', slug: 'bora', last_air_date: '2026-03-04' };
function page(props, component = 'Home/Home') {
  const data = JSON.stringify({ component, props }).replaceAll('&', '&amp;').replaceAll('"', '&quot;');
  return '<title inertia>StreamingCommunity</title><div id="app" data-page="' + data + '"></div>';
}

test('StreamingCommunity conserva raccolte, evidenza e posizione in classifica al netto dei duplicati', () => {
  const html = page({ title: { id: 8, slug: 'bora', plot: 'La costa.' }, sliders: [
    { name: 'latest', label: 'Novità', titles: [film, tv] },
    { name: 'top10', label: 'Top 10', titles: [{ ...tv, top10_index: 1 }, { ...film, top10_index: 2 }] },
  ] });
  const result = htmlCatalog(sc, html, community);
  assert.deepEqual(result.items, [
    { type: 'film', title: film.name, detailPath: '/it/titles/4-lalba-il-mare', year: 2023, runtime: '92 min', rating: 7.5,
      genre: 'Azione / Crime', poster: images + 'poster.webp', backdrop: images + 'bg.webp', sections: ['Novità', 'Top 10'], rank: 2 },
    { type: 'tv', title: 'Bora', detailPath: '/it/titles/8-bora', description: 'La costa.', featured: true,
      sections: ['Novità', 'Top 10'], rank: 1 },
  ]);
  assert.equal(htmlCatalog(sc, html, euro), null);
  assert.equal(htmlCatalog(sc, html.replace('StreamingCommunity', 'Titolo generico'), community), null);
  assert.equal(htmlCatalog(sc, page({ sliders: [{ titles: [tv, tv] }] }), community), null);
});

test('una riga di archivio non basta per attivare il dominio e non espone campi interni', () => {
  const html = page({ titles: [{ ...tv, release_date: '2020-04-04', extra: 'privato' }] }, 'Titles/Browse');
  assert.deepEqual(parse(sc, html, community), [{ type: 'tv', title: 'Bora', year: 2020, detailPath: '/it/titles/8-bora' }]);
  assert.equal(htmlCatalog(sc, html, community), null);
  assert.equal(htmlCatalog(sc, page({ titles: [film, tv] }, 'Titles/Browse'), community), null);
});

test('StreamingCommunity usa solo JSON dell’app, titoli pubblici e immagini del titolo selezionato', () => {
  const invalid = [null, {}, ...[{ id: 0 }, { slug: 'un/titolo' }, { slug: '../titolo' }, { slug: 'bora/season-1' },
    { slug: 'a%2fb' }, { name: 'https://esempio.it' }, { name: '&lt;img&gt;' }, { public: false },
    { coming_soon: true }, { type: 'altro' }].map(patch => ({ ...tv, ...patch }))];
  const images = [{ type: 'poster', filename: '../p.webp' }, { type: 'poster', filename: 'p.webp', imageable_id: 5 },
    { type: 'cover', filename: 'a.jpg?x=3' }, { type: 'background', filename: 'i.svg' }];
  const html = page({ sliders: [{ titles: [...invalid, { ...tv, images }] }] });
  assert.deepEqual(parse(sc, html, community), [{ type: 'tv', title: 'Bora', detailPath: '/it/titles/8-bora' }]);
  for (const bad of [null, '<div id="app" data-page="{"></div>', '<script>' + html + '</script>', '<!--' + html + '-->',
    '<template>' + html + '</template>', html.replace('id="app"', 'id="other"')]) {
    assert.deepEqual(parse(sc, bad, community), []);
  }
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
  assert.equal(posterURL(images + 'abc.webp', community), images + 'abc.webp');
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
