'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const model = require('../public/anymine/catalog-items');
const script = fs.readFileSync(path.join(__dirname, '../public/anymine/progress.js'), 'utf8');

const movie = { type: 'film', source: 'altadefinizione', title: 'Ritorno', year: 2022 };
const series = { type: 'tv', source: 'eurostreaming', title: 'Ritorno', year: 2022, detailPath: '/serie/ritorno/' };
const episode = { season: 1, episode: 1, position: 13.45, duration: 52.75, completed: false };

function open(storage = new Map()) {
  const window = { anyCatalogItems: model };
  const localStorage = { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) };
  vm.runInNewContext(script, { window, localStorage, Date: { now: () => 1000 } });
  return window.anyProgress;
}

test('mantiene una posizione per episodio, indipendente dalla fonte e dal film omonimo', () => {
  const storage = new Map([['animaflow:source', 'saturn']]);
  const progress = open(storage);
  const alternate = { ...series, source: 'altadefinizione', detailPath: '/serie/13-ritorno-streaming.html' };
  progress.save(movie, { position: 10, duration: 150 });
  progress.save({ ...series, stream: 'non archiviare' }, episode);
  progress.save(series, { ...episode, episode: 2 });
  progress.save(alternate, { ...episode, position: 14.96 });
  const after = open(storage);
  assert.equal(after.history().length, 3);
  assert.equal(after.get(series, 1, 1).position, 14.96);
  assert.equal(after.get(alternate, 1, 2).position, episode.position);
  assert.equal(after.latest(series).episode, 1);
  assert.equal(after.latest(series).item.detailPaths.eurostreaming, series.detailPath);
  assert.equal(after.latest(series).item.detailPaths.altadefinizione, alternate.detailPath);
  assert.equal(after.get(movie, 1, 1).position, 10);
  assert.equal(after.latest({ ...movie, year: 1996 }), null);
  assert.equal(storage.size, 2);
  assert.equal(storage.get('animaflow:source'), 'saturn');
  assert.doesNotMatch([...storage.values()].join(''), /non archiviare/);
});

test('riapre un film importato dalla vecchia scheda con il solo percorso di AltaDefinizione', () => {
  const storage = new Map();
  const detailPath = '/azione/23-ritorno-streaming.html';
  const [imported] = model.merge([{
    ...movie, source: 'eurostreaming', sources: ['eurostreaming', 'altadefinizione'], detailPath: '/ritorno/',
    detailPaths: { eurostreaming: '/ritorno/', altadefinizione: detailPath },
  }]);
  const progress = open(storage);
  progress.save(imported, episode);
  const resumed = open(storage).resume('film')[0].item;
  assert.equal(resumed.source, 'altadefinizione');
  assert.equal(resumed.detailPath, detailPath);
  assert.deepEqual(Object.keys(resumed.detailPaths), ['altadefinizione']);
  assert.equal(resumed.detailPaths.altadefinizione, detailPath);
  assert.equal(model.byline(resumed), 'AltaDefinizione');
  assert.doesNotMatch([...storage.values()].join(''), /eurostreaming/);
});

test('dopo un episodio completo indica il prossimo anche quando cambia la stagione', () => {
  const progress = open();
  const next = { season: 2, episode: 1 };
  progress.save(series, { ...episode, episode: 6, completed: true, next });
  const upcoming = progress.resume('tv')[0];
  assert.equal(upcoming.upNext, true);
  assert.equal(upcoming.season, 2);
  assert.equal(upcoming.episode, 1);
  assert.equal(upcoming.record, null);
  assert.equal(progress.latest(series).episode, 6);
  assert.equal(progress.latest(series).completed, true);
  progress.save(series, { ...episode, ...next });
  assert.equal(progress.resume('tv')[0].upNext, false);
  assert.equal(progress.resume('tv')[0].record.position, episode.position);
  progress.save(series, { ...episode, ...next, completed: true });
  progress.save(movie, { ...episode, completed: true, next });
  assert.equal(progress.resume().length, 0);
  assert.equal(progress.history().length, 3);
  assert.equal(progress.latest(movie).position, episode.duration);
  progress.remove(series, 2, 1);
  assert.equal(progress.latest(series).episode, 6);
  assert.equal(progress.get(series, 2, 1), null);
});

test('la Home ordina i progressi reali, Film e Serie TV restano separati dagli anime e dagli esempi', () => {
  const progress = open();
  progress.save(movie, episode);
  progress.save(series, episode);
  const anime = [{ item: { title: 'Anime' }, latest: { updatedAt: 1002 } }];
  const local = [
    { item: { title: 'Locale', type: 'film' }, record: { updatedAt: 1003, played: true } },
    { item: { title: 'Demo', type: 'tv' }, record: { updatedAt: 1004, played: false } },
  ];
  const rows = type => progress.continueWatching(type, anime, local);
  assert.deepEqual(Array.from(rows('all'), row => row.latest.updatedAt), [1003, 1002, 1001, 1000]);
  assert.deepEqual(Array.from(rows('film'), row => row.item.type), ['film', 'film']);
  assert.deepEqual(Array.from(rows('tv'), row => row.item.type), ['tv']);
});

test('scarta tempi o puntate non validi senza cancellare un salvataggio buono', () => {
  const storage = new Map([['anymine:preview:online-progress:v1', '{']]);
  const progress = open(storage);
  progress.save(series, episode);
  for (const patch of [{ position: 0 }, { position: -1 }, { duration: Infinity }, { season: 0 }, { episode: 1.5 }]) {
    assert.equal(progress.save(series, { ...episode, ...patch }), null);
  }
  assert.equal(progress.history().length, 1);
  assert.equal(open(storage).latest(series).position, episode.position);
});

test('riguardare un episodio salta quelli già finiti senza perdere il successivo', () => {
  const progress = open();
  const next = { season: 2, episode: 1 };
  progress.save(series, { ...episode, episode: 2, completed: true, next });
  progress.save(series, { ...episode, completed: true, next: { season: 1, episode: 2 } });
  assert.equal(progress.resume('tv').length, 1);
  assert.equal(progress.resume('tv')[0].season, 2);
  assert.equal(progress.resume('tv')[0].upNext, true);
  progress.save(series, { ...episode, ...next, position: 34 });
  progress.save(series, { ...episode, completed: true, next: { season: 1, episode: 2 } });
  assert.equal(progress.resumeFor(series).record.position, 34);
  progress.save(series, { ...episode, ...next, completed: true });
  assert.equal(progress.resume('tv').length, 0);
});

test('recupera e aggiorna i progressi già salvati con la vecchia fonte dei film', () => {
  const key = 'anymine:preview:online-progress:v1';
  const item = { ...movie, source: 'eurostreaming', detailPath: '/film/ritorno/' };
  const storage = new Map([[key, JSON.stringify([{ item, records: [{ ...episode, updatedAt: 750 }] }])]]);
  const progress = open(storage);
  const resumed = progress.resume('film')[0].item;
  assert.equal(resumed.source, 'altadefinizione');
  assert.equal(resumed.detailPath, undefined);
  progress.save(resumed, { ...episode, position: 18 });
  assert.equal(open(storage).get(movie).position, 18);
  assert.doesNotMatch(storage.get(key), /eurostreaming|\/film\/ritorno/);
});

test('la stessa scheda con e senza anno riprende i progressi solo quando il percorso è univoco', () => {
  const storage = new Map();
  const withoutYear = { ...series, year: undefined };
  const progress = open(storage);
  progress.save(withoutYear, episode);
  assert.equal(progress.latest(series)?.position, episode.position);
  assert.equal(progress.latest({ ...series, detailPath: '/serie/altro/' }), null);
  progress.save(series, { ...episode, episode: 2 });
  const restored = open(storage);
  assert.equal(restored.resume('tv').length, 1);
  assert.equal(restored.get(withoutYear, 1, 2).item.year, series.year);
  assert.equal(restored.latest({ ...series, year: 1985 }), null);
  restored.remove(withoutYear, 1, 2);
  assert.equal(restored.latest(series).episode, 1);
  restored.save({ ...series, year: 1985 }, episode);
  assert.equal(restored.get(withoutYear), null);
  assert.equal(restored.resume('tv').length, 2);
});
