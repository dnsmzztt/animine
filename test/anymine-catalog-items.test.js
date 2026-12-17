'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const model = require('../public/anymine/catalog-items');
const { merge, combine, byline, createArchive, identity } = model;
const euro = { title: 'Sotto il blu', year: 2026, source: 'eurostreaming', type: 'tv', detailPath: '/sotto-il-blu/' };
const alta = { title: 'SOTTO  IL BLU', year: 2026, source: 'altadefinizione', type: 'tv',
  detailPath: '/serie/71-sotto-il-blu-streaming.html' };
const film = { ...alta, type: 'film', detailPath: '/azione/52-sotto-il-blu-streaming.html' };

test('alterna le fonti per le serie TV e mostra film solo da AltaDefinizione', () => {
  const first = [film, { ...alta, title: 'A1' }, { ...alta, title: 'A2' }];
  const second = [{ ...euro, title: 'E1' }, { ...euro, title: 'Altro film', type: 'film' }, { ...euro, title: 'E2' }];
  assert.deepEqual(combine([first, second], 'tv').map(item => item.title), ['A1', 'E1', 'A2', 'E2']);
  assert.deepEqual(combine([first, second], 'film').map(item => item.title), [film.title]);
  assert.deepEqual(combine([[], second], 'film'), []);
  assert.deepEqual(combine([[], second], 'tv').map(item => item.title), ['E1', 'E2']);
  assert.deepEqual(combine([first, []], 'tv').map(item => item.title), ['A1', 'A2']);
});

test('nelle schede dei film salvate con entrambe le fonti resta solo il percorso di AltaDefinizione', () => {
  const legacy = Object.freeze({
    ...euro, type: 'film', poster: 'https://example.test/cover.jpg', description: 'Una spedizione in mare.',
    sources: Object.freeze(['eurostreaming', 'altadefinizione']),
    detailPaths: Object.freeze({ eurostreaming: euro.detailPath, altadefinizione: film.detailPath }),
  });
  const items = merge([legacy, euro, alta]);
  assert.equal(items.length, 2);
  assert.deepEqual(items.map(item => item.type), ['film', 'tv']);
  const [movie] = items;
  assert.equal(movie.source, 'altadefinizione');
  assert.deepEqual(movie.sources, ['altadefinizione']);
  assert.equal(movie.detailPath, film.detailPath);
  assert.deepEqual(movie.detailPaths, { altadefinizione: film.detailPath });
  assert.equal(movie.poster, legacy.poster);
  assert.equal(movie.description, legacy.description);
  assert.equal(byline(movie), 'AltaDefinizione');
  assert.equal(byline(legacy), 'AltaDefinizione');
  assert.equal(legacy.source, 'eurostreaming');
  assert.equal(legacy.detailPath, euro.detailPath);
  assert.deepEqual(merge(items), items);
});

test('la fusione delle serie copia le provenienze e unisce i percorsi senza modificare gli originali', () => {
  const original = Object.freeze({
    ...euro, sources: Object.freeze(['eurostreaming']),
    detailPaths: Object.freeze({ eurostreaming: euro.detailPath }),
  });
  const [series] = merge([original, Object.freeze({ ...alta }), original]);
  assert.equal(byline(series), 'Eurostreaming e AltaDefinizione');
  assert.deepEqual(series.detailPaths, { eurostreaming: euro.detailPath, altadefinizione: alta.detailPath });
  assert.notEqual(series.sources, original.sources);
  assert.notEqual(series.detailPaths, original.detailPaths);
  assert.deepEqual(original.sources, ['eurostreaming']);
  assert.deepEqual(original.detailPaths, { eurostreaming: euro.detailPath });
  assert.deepEqual(merge([series]), [series]);
});

test('mantiene le raccolte, la classifica e la trama completa quando una fonte tronca il testo', () => {
  const [item] = merge([{ ...alta, rank: 2, sections: ['Top 10'], description: 'La città…' },
    { ...euro, sections: ['Serie del giorno'], description: 'La città si sveglia.', featured: true }]);
  assert.deepEqual(item.sections, ['Top 10', 'Serie del giorno']);
  assert.equal(item.description, 'La città si sveglia.');
  assert.equal(item.featured, true);
  assert.equal(item.rank, 2);
});

test('separa gli omonimi di anni diversi e completa i dati solo se non ambigui', () => {
  const noYear = { ...alta, year: undefined };
  const older = { ...euro, year: 1995 };
  assert.equal(merge([noYear, older, euro]).length, 3);
  assert.equal(merge([noYear, older])[0].year, 1995);
  assert.equal(merge([euro, noYear]).length, 1);
  assert.equal(merge([euro, { ...alta, type: 'anime' }, { ...euro, source: 'altro' }, null]).length, 1);
});

test('Carica altri conserva la pagina fallita e Riprova fa ripartire solo la fonte interrotta', async () => {
  const calls = [];
  let first = true;
  const next = createArchive([alta.source, euro.source], async (source, page) => {
    calls.push([source, page]);
    if (source === euro.source && first) {
      first = false;
      return { failed: [source], more: [], items: [] };
    }
    const item = { ...(source === euro.source ? euro : alta), title: source + page };
    return { failed: [], more: page < 3 ? [source] : [], items: [item] };
  });
  assert.deepEqual((await next()).failed, [euro.source]);
  const second = await next();
  assert.deepEqual(second.failed, [euro.source]);
  assert.equal(second.hasMore, true);
  const retried = await next(true);
  assert.deepEqual(retried.failed, []);
  assert.equal(retried.items.length, 3);
  assert.equal((await next()).hasMore, true);
  const end = await next();
  assert.equal(end.hasMore, false);
  assert.equal(end.items.length, 6);
  assert.deepEqual(calls, [
    [alta.source, 1], [euro.source, 1], [alta.source, 2], [euro.source, 1],
    [alta.source, 3], [euro.source, 2], [euro.source, 3],
  ]);
});

test('le pagine successive completano le serie senza anno senza duplicarle o confondere i remake', async () => {
  const next = createArchive([alta.source, euro.source], async (source, page) => {
    if (source === euro.source) return { items: [{ ...euro, year: undefined }], more: [], failed: [] };
    const first = { ...film, title: 'Altro titolo' };
    const item = [first, alta, { ...alta, year: 1997 }][page - 1];
    return { items: [item], more: page < 3 ? [source] : [], failed: [] };
  });
  const first = await next();
  assert.equal(first.items.length, 2);
  assert.equal(first.items[1].year, undefined);
  const second = await next();
  assert.equal(second.items.length, 2);
  assert.equal(second.items[1].year, 2026);
  assert.deepEqual(second.items[1].detailPaths, { [euro.source]: euro.detailPath, [alta.source]: alta.detailPath });
  assert.deepEqual([...second.changed], [identity(alta)]);
  const third = await next();
  assert.deepEqual(third.items.slice(1).map(item => item.year), [undefined, 2026, 1997]);
  assert.deepEqual(third.items[1].sources, [euro.source]);
});

test('senza rete la ricerca trova i preferiti anche con trattini, accenti e apostrofi diversi', () => {
  const window = { anyCatalogItems: model };
  const saved = [{ ...film, title: 'Spider-Man' }, { ...euro, title: 'L’estate in città' }];
  const localStorage = { getItem: () => JSON.stringify(saved) };
  const document = { createElement: () => ({ setAttribute() {} }), body: { append() {} } };
  vm.runInNewContext(fs.readFileSync(require.resolve('../public/anymine/catalog'), 'utf8'), { window, localStorage, document });
  const { search } = window.anyCatalog;
  assert.equal(search('spiderman')[0].title, 'Spider-Man');
  assert.equal(search("l'estate in citta")[0].title, 'L’estate in città');
  assert.equal(search('citta eurostreaming')[0].type, 'tv');
  assert.equal(search('Spider-Man 2026')[0].type, 'film');
  assert.equal(search('spider città').length, 0);
  assert.equal(search('...').length, 0);
});

test('un vecchio preferito non sostituisce il percorso appena trovato dalla ricerca', () => {
  const [saved] = merge([{ ...euro, detailPath: '/sotto-il-blu-vecchio/' }, alta]);
  const [item] = model.search([euro, saved], euro.title);
  assert.equal(item.detailPath, euro.detailPath);
  assert.deepEqual(item.detailPaths, { [euro.source]: euro.detailPath, [alta.source]: alta.detailPath });
  assert.equal(saved.detailPaths[euro.source], '/sotto-il-blu-vecchio/');
});

test('unisce La Gabbia (Serie TV) a La gabbia senza riscrivere gli identificativi salvati', () => {
  const withLabel = { ...euro, title: 'La Gabbia (Serie TV)', year: undefined, detailPath: '/la-gabbia-serie-tv/' };
  const withoutLabel = { ...alta, title: 'La gabbia', year: '2024', detailPath: '/serie-tv/28104-la-gabbia-streaming.html' };
  const legacy = JSON.stringify([JSON.stringify(['tv', 'la gabbia (serie tv)']), '']);
  assert.equal(identity(withLabel), legacy);
  assert.equal(identity(merge([withLabel])[0]), legacy);
  for (const pair of [[withLabel, withoutLabel], [withoutLabel, withLabel]]) {
    const items = merge(pair);
    assert.equal(items.length, 1);
    assert.equal(identity(items[0]), identity(withoutLabel));
    assert.deepEqual(items[0].detailPaths, { [alta.source]: withoutLabel.detailPath, [euro.source]: withLabel.detailPath });
  }
  assert.equal(merge([withLabel, withoutLabel, { ...withoutLabel, year: 1998 }]).length, 3);
  assert.equal(merge([{ ...withLabel, year: 1998 }, withoutLabel]).length, 2);
  assert.equal(merge([{ ...withLabel, title: 'La gabbia (UK)' }, withoutLabel]).length, 2);
  assert.equal(merge([{ ...film, title: 'La gabbia (Serie TV)' }, { ...film, title: 'La gabbia' }]).length, 2);
});
