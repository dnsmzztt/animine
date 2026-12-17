'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../public/anymine/library.js'), 'utf8');

function open(storage = new Map()) {
  const window = {};
  const localStorage = {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  };
  vm.runInNewContext(source, { window, localStorage });
  return window.anyLibrary;
}

test('AnyMine cerca per titolo, tipo e genere e conserva l’ordine delle copertine', () => {
  const library = open();
  assert.equal(library.titles.length, 9);
  assert.deepEqual(Array.from(library.search('fantascienza'), item => item.id), [0, 3]);
  assert.deepEqual(Array.from(library.search('film FANTASCIENZA'), item => item.id), [3]);
  assert.deepEqual(Array.from(library.search('Serie TV'), item => item.id), [6, 7, 8]);
  assert.deepEqual(Array.from(library.resume(), entry => entry.item.id), [6, 1, 4, 8, 2, 7, 5, 3]);
  const { item, number, record } = library.resume()[0];
  assert.equal(item.episodes[number - 1].season, 2);
  assert.equal(item.episodes[number - 1].episode, 3);
  assert.equal(record.duration - record.position, 13 * 60);
});

test('AnyMine mantiene le scelte al riavvio senza ripopolare una cronologia svuotata', () => {
  const storage = new Map([['animaflow:source', 'saturn']]);
  const library = open(storage);
  assert.equal(library.toggleFavorite(0), true);
  assert.equal(library.toggleFavorite(3), false);
  library.clearHistory();
  const next = open(storage);
  assert.deepEqual(Array.from(next.favorites(), item => item.id), [0, 2, 7]);
  assert.equal(next.history().length, 0);
  assert.equal(next.resume().length, 0);
  next.resetExamples();
  assert.equal(next.history().length, 8);
  assert.equal(storage.size, 2);
  assert.equal(storage.get('animaflow:source'), 'saturn');
});

test('AnyMine passa alla stagione successiva e preserva i secondi dei video locali', () => {
  const library = open();
  library.clearHistory();
  assert.equal(library.toggleWatched(6, 6), true);
  const next = library.resume()[0];
  assert.equal(next.number, 7);
  assert.equal(next.record, null);
  assert.equal(next.upNext, true);
  library.saveProgress(6, 7, 12.35, 18.9, false);
  assert.equal(library.resume()[0].record.position, 12.35);
  assert.equal(library.resume()[0].record.duration, 18.9);
  library.hide(6);
  assert.equal(library.resume().length, 0);
  assert.equal(library.history().length, 2);
  library.saveProgress(6, 7, 18.9, 18.9, true);
  assert.equal(library.resume()[0].number, 8);
  library.removeProgress(6, 7);
  assert.equal(library.resume()[0].number, 7);
  assert.equal(library.toggleWatched(6, 6), false);
  assert.equal(library.history().length, 0);
  library.toggleWatched(3, 1);
  assert.equal(library.history().length, 1);
  assert.equal(library.resume().length, 0);
});

test('la cronologia reale dei file locali esclude esempi e spunte manuali anche dopo il riavvio', () => {
  const storage = new Map();
  const library = open(storage);
  const actual = { playedOnly: true };
  assert.equal(library.history(actual).length, 0);
  assert.equal(library.resume(actual).length, 0);
  library.toggleWatched(6, 2);
  assert.equal(library.history(actual).length, 0);
  library.saveProgress(6, 1, 12.25, 30);
  assert.deepEqual(Array.from(open(storage).resume(actual), row => row.number), [1]);
  library.toggleWatched(6, 1);
  assert.equal(open(storage).history(actual).length, 1);
  assert.equal(open(storage).resume(actual).length, 0);
});

test('recupera le riproduzioni locali create prima di distinguere gli esempi', () => {
  const storage = new Map();
  const library = open(storage);
  library.saveProgress(2, 4, 17.4, 30.75);
  const [key, json] = [...storage][0];
  const data = JSON.parse(json);
  for (const record of Object.values(data.records)) delete record.played;
  storage.set(key, JSON.stringify(data));
  const restored = open(storage).history({ playedOnly: true });
  assert.equal(restored.length, 1);
  assert.equal(restored[0].number, 4);
  assert.equal(restored[0].record.position, 17.4);
});

test('il primo video della durata esatta dell’esempio parte da zero, poi riprende dalla chiusura', () => {
  const library = open();
  const item = library.titles[1];
  const number = 5;
  const sample = library.progress(item.id, number);
  assert.ok(sample.position > 0 && !sample.played);
  const file = { name: 'video.mp4', size: 420, lastModified: 1 };
  const input = { click() {}, files: [file] };
  const window = { anyLibrary: library, addEventListener() {} };
  let video;
  const dialog = {
    querySelector: selector => selector === '#any-file' ? input : { prepend() {} },
    setAttribute() {}, showModal() { this.open = true; }, close() { this.open = false; },
  };
  const document = {
    body: { append() {} }, addEventListener() {}, dispatchEvent() {},
    createElement(tag) {
      if (tag === 'dialog') return dialog;
      video = { duration: sample.duration, currentTime: 0, ended: false, play: async () => {},
        focus() {}, setAttribute() {}, pause() {}, removeAttribute() {}, load() {}, remove() {} };
      return video;
    },
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../public/anymine/player.js'), 'utf8'), {
    window, document, performance, CustomEvent: class {}, URL: { createObjectURL() {}, revokeObjectURL() {} },
  });
  window.anyPlayer.open(item, number);
  input.onchange();
  video.onloadedmetadata();
  assert.equal(video.currentTime, 0);
  video.currentTime = 31.25;
  window.anyPlayer.close();
  window.anyPlayer.open(item, number);
  video.onloadedmetadata();
  assert.equal(video.currentTime, 31.25);
  window.anyPlayer.close();
});
