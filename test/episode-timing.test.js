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

test('il conto parte ai titoli e si arresta in pausa, durante la ricerca e con Resta', () => {
  const settings = { duration: 1430, rate: 1, credits: { start: 1300 }, enabled: true };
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

test('senza un marcatore il conto si conclude solo all’ultimo fotogramma', () => {
  const update = time => countdown(null, { time, duration: 1450, rate: 1.5, enabled: true });
  assert.equal(update(1360), null);
  assert.equal(update(1444).left, 4);
  assert.equal(update(1450).left, 0);
});
