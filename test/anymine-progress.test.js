'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');
const model = require('../public/anymine/catalog-items');
const script = fs.readFileSync(path.join(__dirname, '../public/anymine/progress.js'), 'utf8');

const movie = { type: 'film', source: 'streamingcommunity', title: 'Ritorno', year: 2022 };
const series = { type: 'tv', source: 'eurostreaming', title: 'Ritorno', year: 2022, detailPath: '/serie/ritorno/' };
const episode = { season: 1, episode: 1, position: 13.45, duration: 52.75, completed: false };

function open(storage = new Map()) {
  const window = { anyCatalogItems: model };
  const localStorage = { getItem: key => storage.get(key), setItem: (key, value) => storage.set(key, value) };
  vm.runInNewContext(script, { window, localStorage, Date: { now: () => 1000 } });
  return window.anyProgress;
}

test('mantiene una posizione per episodio, indipendente dalla fonte e dal film omonimo', () => {
  const storage = new Map([['anymine:source', 'saturn']]);
  const progress = open(storage);
  const alternate = { ...series, source: 'streamingcommunity', detailPath: '/it/titles/13-ritorno' };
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
  assert.equal(after.latest(series).item.detailPaths.streamingcommunity, alternate.detailPath);
  assert.equal(after.get(movie, 1, 1).position, 10);
  assert.equal(after.latest({ ...movie, year: 1996 }), null);
  assert.equal(storage.size, 2);
  assert.equal(storage.get('anymine:source'), 'saturn');
  assert.doesNotMatch([...storage.values()].join(''), /non archiviare/);
});

test('riapre un film importato dalla vecchia scheda con il solo percorso di StreamingCommunity', () => {
  const storage = new Map();
  const detailPath = '/it/titles/23-ritorno';
  const [imported] = model.merge([{
    ...movie, source: 'eurostreaming', sources: ['eurostreaming', 'streamingcommunity'], detailPath: '/ritorno/',
    detailPaths: { eurostreaming: '/ritorno/', streamingcommunity: detailPath },
  }]);
  const progress = open(storage);
  progress.save(imported, episode);
  const resumed = open(storage).resume('film')[0].item;
  assert.equal(resumed.source, 'streamingcommunity');
  assert.equal(resumed.detailPath, detailPath);
  assert.deepEqual(Object.keys(resumed.detailPaths), ['streamingcommunity']);
  assert.equal(resumed.detailPaths.streamingcommunity, detailPath);
  assert.equal(model.byline(resumed), 'StreamingCommunity');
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
  assert.equal(resumed.source, 'streamingcommunity');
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

const rows = [{ season: 1, episode: 1 }, { season: 1, episode: 2 },
  { season: 2, episode: 1 }, { season: 2, episode: 2 }];

test('rimuovere da Continua a guardare nasconde solo il titolo scelto e conserva il punto di ripresa', () => {
  const storage = new Map();
  const p = open(storage);
  p.save(movie, episode);
  p.save(series, episode);
  const undo = p.hide(movie);
  assert.equal(p.hide(movie), null);
  assert.deepEqual(Array.from(p.resume(), row => row.item.type), ['tv']);
  assert.equal(p.resume('film').length, 0);
  assert.equal(p.resumeFor(movie).record.position, episode.position);
  assert.equal(p.inResume(movie), false);
  assert.equal(open(storage).history().length, 2);
  assert.equal(open(storage).resume('film').length, 0);
  undo();
  assert.equal(open(storage).inResume(movie), true);
  p.hide(movie);
  const reopened = open(storage);
  reopened.save(movie, { ...episode, position: 17 });
  assert.equal(open(storage).resume('film')[0].record.position, 17);
});

test('la rimozione della prossima puntata riguarda la serie intera e resta separata dai remake', () => {
  const storage = new Map();
  const p = open(storage);
  const remake = { ...series, year: 1998 };
  p.save(series, { ...episode, completed: true, next: rows[1] });
  p.save(remake, episode);
  p.hide(series);
  const after = open(storage);
  assert.equal(after.inResume(series), false);
  assert.equal(after.inResume(remake), true);
  assert.equal(after.resumeFor(series).episode, 2);
  after.save(series, { ...episode, ...rows[2] });
  assert.equal(open(storage).resume('tv').length, 2);
});

test('segna visto e da vedere senza inventare durata, con annullamento anche prima di avviare un film', () => {
  const storage = new Map();
  const p = open(storage);
  const undo = p.mark(movie, [rows[0]], true);
  assert.equal(p.mark(movie, [rows[0]], true), null);
  const watched = open(storage).get(movie);
  assert.equal(watched.completed, true);
  assert.equal(watched.position, 0);
  assert.equal(watched.duration, 0);
  assert.equal(p.resumeFor(movie), null);
  assert.equal(p.summary(movie).pct, 100);
  undo();
  assert.equal(p.get(movie), null);
  p.save(movie, episode);
  p.mark(movie, [rows[0]], true);
  assert.equal(p.get(movie).position, episode.duration);
  const undoClear = p.mark(movie, [rows[0]], false);
  assert.equal(p.history().length, 0);
  undoClear();
  assert.equal(open(storage).get(movie).completed, true);
  assert.equal(p.save(movie, { position: 0, duration: 0, completed: 'true' }), null);
  assert.equal(p.save(movie, { position: 1, duration: 0, completed: true }), null);
});

test('segna fino a qui attraversando le stagioni, dalla Home avanza anche su episodi mai iniziati', () => {
  const storage = new Map();
  const p = open(storage);
  p.remember(series, rows);
  assert.equal(storage.size, 0);
  p.save(series, episode);
  const old = p.summary(series);
  assert.equal(old.done, 0);
  assert.equal(old.states[0], episode.position / episode.duration);
  const undo = p.mark(series, rows.slice(0, 2), true, rows);
  assert.equal(p.summary(series).pct, 50);
  assert.equal(p.latest(series).episode, 2);
  assert.equal(p.resumeFor(series).season, 2);
  assert.equal(p.resumeFor(series).upNext, true);
  const after = open(storage);
  after.mark(series, [after.resume('tv')[0]], true);
  assert.equal(after.summary(series).done, 3);
  assert.equal(after.resumeFor(series).episode, 2);
  after.mark(series, [rows[3]], true);
  assert.equal(after.summary(series).pct, 100);
  assert.equal(after.resumeFor(series), null);
  undo();
  assert.equal(p.get(series).position, episode.position);
  assert.equal(p.get(series, 1, 2), null);
});

test('una fonte parziale non riduce la serie e un nuovo episodio può riaprire una serie finita', () => {
  const storage = new Map();
  const p = open(storage);
  p.mark(series, rows.slice(0, 2), true, rows.slice(0, 2));
  assert.equal(p.inResume(series), false);
  p.remember(series, rows);
  p.remember(series, [rows[0], rows[1], rows[1]]);
  assert.equal(p.summary(series, rows.slice(0, 2)).pct, 100);
  assert.equal(open(storage).summary(series).pct, 50);
  assert.equal(open(storage).resumeFor(series).season, 2);
  p.clear(series);
  assert.equal(open(storage).history().length, 0);
  p.save(series, episode);
  assert.equal(open(storage).summary(series).total, 4);
  const many = Array.from({ length: 300 }, (_, index) => ({ season: 1, episode: index + 1 }));
  p.mark(series, many.slice(0, -1), true, many);
  assert.equal(p.summary(series, many).pct, 99);
});

test('annullare una rimozione parziale, completa o collettiva conserva le visioni iniziate nel frattempo', () => {
  const storage = new Map();
  const p = open(storage);
  p.remember(series, rows);
  p.save(series, episode);
  p.save(series, { ...episode, ...rows[1] });
  p.save(movie, episode);
  const undoDay = p.clear(series, [rows[0]]);
  assert.equal(p.get(series), null);
  assert.equal(p.latest(series).episode, 2);
  p.save(series, { ...episode, ...rows[1], position: 45 });
  undoDay();
  assert.equal(p.get(series).position, episode.position);
  assert.equal(p.get(series, 1, 2).position, 45);
  const undoSeries = p.clear(series);
  assert.equal(p.history().length, 1);
  undoSeries();
  p.hide(movie);
  const undoAll = p.clearAll();
  assert.equal(open(storage).history().length, 0);
  assert.equal(p.clearAll(), null);
  p.save(series, { ...episode, position: 49 });
  undoAll();
  assert.equal(p.get(series).position, 49);
  assert.equal(p.get(series, 1, 2).position, 45);
  assert.equal(p.inResume(movie), false);
  p.clearAll();
  undoAll();
  assert.equal(open(storage).history().length, 0);
});

test('annullare un gruppo di visti non sovrascrive una posizione più recente', () => {
  const p = open();
  p.save(series, episode);
  const undo = p.mark(series, rows, true, rows);
  p.save(series, { ...episode, ...rows[1], position: 29 });
  undo();
  assert.equal(p.history().length, 2);
  assert.equal(p.get(series).position, episode.position);
  assert.equal(p.get(series, 1, 2).position, 29);
});

test('backup importato per episodio, comprensivo di rimozioni, indice e verifica dei dati', () => {
  const p = open();
  p.remember(series, rows.map(row => ({ ...row, url: 'https://privato.invalid' })));
  p.save(series, episode);
  p.save(movie, episode);
  p.hide(movie);
  const data = p.exportData();
  assert.doesNotMatch(JSON.stringify(data), /privato/);
  const q = open();
  q.save(series, episode);
  q.save(series, { ...episode, position: 23 });
  assert.equal(q.importData(data), 1);
  assert.equal(q.importData(data), 0);
  assert.equal(q.history().length, 2);
  assert.equal(q.inResume(movie), false);
  assert.equal(q.summary(series).total, rows.length);
  assert.equal(q.get(series).position, 23);
  data[0].records[0].position = 38;
  data[0].records[0].updatedAt = 123456;
  assert.equal(q.importData(data), 1);
  assert.equal(q.get(series).position, 38);
  assert.equal(p.get(series).position, episode.position);
  q.save(movie, episode);
  assert.equal(q.inResume(movie), true);
  assert.throws(() => q.importData({}), /non validi/);
  assert.equal(q.importData([{}, null, { item: movie, records: [{ completed: true }] },
    { item: series, records: [{ ...episode, episode: 17, updatedAt: Number.MAX_SAFE_INTEGER }] }]), 0);
  assert.equal(q.history().length, 2);
});

test('un errore di scrittura esplicita lascia inalterati i dati e permette di ritentare Annulla', () => {
  const storage = new Map();
  const p = open(storage);
  p.save(series, episode);
  const set = storage.set.bind(storage);
  storage.set = () => { throw new Error('Spazio insufficiente'); };
  for (const action of [() => p.hide(series), () => p.mark(series, rows, true, rows),
    () => p.clear(series), () => p.clearAll(), () => p.importData([])]) {
    assert.throws(action, /Spazio insufficiente/);
    assert.equal(p.inResume(series), true);
    assert.equal(p.history().length, 1);
  }
  storage.set = set;
  const undo = p.clear(series);
  storage.set = () => { throw new Error('Spazio insufficiente'); };
  assert.throws(undo, /Spazio insufficiente/);
  assert.equal(p.latest(series), null);
  storage.set = set;
  undo();
  assert.equal(open(storage).get(series).position, episode.position);
});

test('un titolo con il suffisso Serie TV conserva la ripresa nella scheda mista e dopo il riavvio', () => {
  const storage = new Map();
  const euro = { ...series, title: 'Ritorno (Serie TV)', year: undefined };
  const community = { ...series, source: 'streamingcommunity', detailPath: '/it/titles/100-ritorno' };
  const [mixed] = model.merge([euro, community]);
  const progress = open(storage);
  assert.notEqual(model.identity(euro), model.identity(mixed));
  assert.equal(model.sameTitle(euro, mixed), true);
  assert.equal(model.sameTitle(euro, community), false);
  assert.equal(model.sameTitle({ ...euro, year: 1998 }, mixed), false);
  assert.equal(model.sameTitle({ ...euro, type: 'film' }, mixed), false);
  assert.equal(model.sameTitle({ ...euro, title: 'Andata' }, mixed), false);
  progress.save(euro, episode);
  assert.equal(progress.get(mixed).position, episode.position);
  progress.save(mixed, { ...episode, position: 30 });
  const restored = open(storage);
  assert.equal(restored.history().length, 1);
  assert.equal(restored.resume().length, 1);
  assert.equal(restored.get(euro).position, 30);
  const undo = restored.hide(euro);
  assert.equal(restored.inResume(mixed), false);
  undo();
  assert.equal(restored.inResume(mixed), true);
  restored.clear(mixed);
  assert.equal(restored.latest(euro), null);
});

test('migra la cronologia locale del vecchio catalogo mantenendo ordine, episodi nascosti e anno dei remake', () => {
  const key = 'anymine:preview:online-progress:v1';
  const old = 'altadefinizione';
  const path = '/serie-tv/13-ritorno-streaming.html';
  const show = { ...series, source: old, detailPath: path, sources: [old, 'eurostreaming'],
    detailPaths: { [old]: path, eurostreaming: '/ritorno/' } };
  const film = { ...movie, source: old, detailPath: '/azione/23-ritorno-streaming.html' };
  const order = [1, 2].map(n => ({ season: 1, episode: n }));
  const storage = new Map([[key, JSON.stringify([
    { item: show, order, hiddenAt: 900, records: [{ ...episode, completed: true, updatedAt: 850 }] },
    { item: film, records: [{ ...episode, updatedAt: 830 }] },
    { item: { ...film, year: 1990 }, records: [{ ...episode, position: 11, updatedAt: 820 }] },
  ])]]);
  const progress = open(storage);
  assert.equal(progress.history().length, 3);
  assert.equal(progress.resume('tv').length, 0);
  assert.equal(progress.resumeFor(series).episode, 2);
  assert.equal(progress.get(movie).position, episode.position);
  assert.equal(progress.get({ ...movie, year: 1990 }).position, 11);
  assert.equal(progress.latest(series).item.detailPaths.eurostreaming, '/ritorno/');
  assert.equal(progress.latest(series).item.detailPath, undefined);
  assert.doesNotMatch(JSON.stringify(progress.exportData()), /altadefinizione|-streaming\.html/);
  progress.save({ ...movie, detailPath: '/it/titles/66782-ritorno' }, { ...episode, position: 22 });
  const restored = open(storage);
  assert.equal(restored.history().length, 3);
  assert.equal(restored.get(movie).position, 22);
  assert.equal(restored.latest(movie).item.detailPaths.streamingcommunity, '/it/titles/66782-ritorno');
  assert.doesNotMatch(storage.get(key), /altadefinizione|-streaming\.html/);
});
