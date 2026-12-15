'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { parseTime, segments, countdown, delay } = require('../public/episode-timing');

test('ogni edizione mantiene i tempi della fonte anche con intro tardiva e recap separato', () => {
  const native = [{ type: 'op', start: 253.887, end: 342.887 }];
  const community = [
    { type: 'op', start: 0, end: 90 },
    { type: 'recap', start: 0, end: 80 },
    { type: 'ed', start: 1339, end: 1429 },
  ];
  assert.deepEqual(segments(1430, native, community), [
    { type: 'recap', start: 0, end: 80, source: 'community' },
    { type: 'op', start: 253.887, end: 342.887, source: 'native' },
    { type: 'ed', start: 1339, end: 1429, source: 'community' },
  ]);
});

test('scarta intervalli impossibili, sovrapposti o lontani dall’inizio e dalla fine', () => {
  const intro = { type: 'op', start: 40, end: 100 };
  assert.deepEqual(segments(600, [intro], [
    { type: 'ed', start: 20, end: 110 },
    { type: 'recap', start: -1, end: 50 },
    { type: 'recap', start: 25, end: 42 },
    { type: 'recap', start: 410, end: 475 },
    { type: 'ed', start: 500, end: 630 },
    { type: 'ed', start: NaN, end: 580 },
  ]), [{ ...intro, source: 'native' }]);
  assert.deepEqual(segments(Infinity, [intro]), []);
});

test('i tempi personalizzati completano quelli mancanti solo su puntate di durata simile', () => {
  const saved = { duration: 1430, start: 25, end: 115, credits: 140 };
  const intro = { type: 'op', start: 45, end: 135 };
  assert.deepEqual(segments(1440, [intro], [], saved), [
    { ...intro, source: 'native' },
    { type: 'ed', start: 1300, end: 1440, source: 'custom' },
  ]);
  assert.equal(segments(1430, [], [], saved)[0].start, 25);
  assert.deepEqual(segments(2870, [], [], saved), []);
  assert.equal(parseTime('4:14'), 254);
  assert.equal(parseTime(''), null);
  assert.ok(Number.isNaN(parseTime('2:67')));
});

test('il conto parte all’inizio dell’outro e si arresta in pausa, durante la ricerca e con Resta', () => {
  const settings = { duration: 1430, rate: 1, outro: { start: 1300, end: 1430 }, enabled: true };
  const update = (previous, time, options) => countdown(previous, { ...settings, time, ...options });
  assert.equal(update(null, 1299), null);
  const start = update(null, 1300);
  assert.equal(start.left, delay);
  const playing = update(start, 1303);
  assert.equal(playing.left, delay - 3);
  assert.equal(update(playing, 1303).left, playing.left);
  assert.equal(update(playing, 1309, { rate: 2 }).left, delay - 6);
  assert.equal(update(playing, 1308).left, 0);
  assert.equal(update(playing, 1320, { seeking: true }), null);
  assert.equal(update(playing, 1304, { enabled: false }), null);
  assert.equal(update(playing, 1050), null);
  assert.equal(update(null, 1370).left, delay);
  assert.equal(update(null, 1428).left, 2);
  assert.equal(update(null, 1428, { rate: 2 }).left, 1);
});

test('il timer resta nell’outro anche se si salta alla scena successiva o si riavvolge', () => {
  const outro = { type: 'ed', start: 1250.5, end: 1340.5 };
  const update = (previous, time) => countdown(previous, { time, duration: 1430, rate: 1, outro, enabled: true });
  assert.equal(update(null, 1250), null);
  const first = update(null, 1250.5);
  assert.equal(first.left, 8);
  assert.equal(update(first, 1258.5).left, 0);
  const nearEnd = update(null, 1337);
  assert.equal(update(nearEnd, 1340.5), null);
  assert.equal(update(first, 1355), null);
  assert.equal(update(null, 1429), null);
  assert.equal(update(nearEnd, 1270).left, 8);
});

test('i tempi manuali dell’outro conservano la scena finale e rispettano i marcatori della puntata', () => {
  const saved = { duration: 1420, outro: { start: 1250, end: 1340 } };
  const custom = { type: 'ed', start: 1250, end: 1340, source: 'custom' };
  assert.deepEqual(segments(1430, [], [], saved), [custom]);
  assert.deepEqual(segments(1430, [], [], { ...saved, outro: { start: 1250 } }), [{ ...custom, end: 1430 }]);
  const native = { type: 'ed', start: 1260, end: 1350 };
  const community = { type: 'ed', start: 1300, end: 1390 };
  assert.deepEqual(segments(1430, [native], [community], saved), [{ ...native, source: 'native' }]);
  assert.deepEqual(segments(1430, [], [community], saved), [{ ...community, source: 'community' }]);
  assert.deepEqual(segments(1430, [], [], { ...saved, outro: { start: 1300, end: 1290 } }), []);
  assert.deepEqual(segments(700, [], [], saved), []);
});

test('senza un marcatore il conto si conclude solo all’ultimo fotogramma', () => {
  const update = time => countdown(null, { time, duration: 1450, rate: 1.5, enabled: true });
  assert.equal(update(1360), null);
  assert.equal(update(1444).left, 4);
  assert.equal(update(1450).left, 0);
});
