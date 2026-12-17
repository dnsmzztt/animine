'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { previousName } = require('../public/profile-migration');
const migrate = new vm.Script(fs.readFileSync(require.resolve('../public/profile-migration'), 'utf8'));
const legacy = previousName.toLowerCase() + ':';

function launch(data, overrides = {}) {
  const localStorage = {
    get length() { return data.size; },
    key: index => [...data.keys()][index] ?? null,
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
    removeItem: key => data.delete(key),
    ...overrides,
  };
  migrate.runInNewContext({ window: { localStorage } });
}

test('la prima apertura trasferisce fonte, lettore, tempi e notifiche senza cambiare i progressi', () => {
  const settings = new Map([
    ['speed', '1.5'], ['aniskip', 'off'], ['auto-next', 'off'], ['auto-intro', 'on'],
    ['timing:unity:23:it', '{"start":20,"end":110,"outro":1400}'],
    ['timing:saturn:451:sub', '{"start":0,"end":92}'],
    ['new-episodes', '{"a":1}'], ['notified-episodes', '["b"]'],
  ]);
  const unchanged = [
    ['anymine:preview:online-progress:v1', '{"abc":{"position":32}}'],
    ['anymine:preview:catalog-favorites:v1', '[]'],
    [legacy + 'unrelated', 'altro'], ['other:speed', '2'],
  ];
  const data = new Map([...unchanged, ['animaflow:source', 'saturn'],
    ...[...settings].map(([key, value]) => [legacy + key, value])]);
  const expected = new Map([...unchanged, ['anymine:source', 'saturn'],
    ...[...settings].map(([key, value]) => ['anymine:' + key, value])]);
  launch(data);
  assert.deepEqual(data, expected);
  launch(data);
  assert.deepEqual(data, expected);
});

test('la migrazione conserva sempre le preferenze AnyMine più recenti', () => {
  const data = new Map([[legacy + 'speed', '1.5'], ['anymine:speed', '1.25'],
    ['animaflow:source', 'unity'], ['anymine:source', 'saturn']]);
  launch(data);
  assert.deepEqual([...data], [['anymine:speed', '1.25'], ['anymine:source', 'saturn']]);
});

test('se una scrittura fallisce conserva il dato originale e riprova al riavvio', () => {
  const data = new Map([[legacy + 'speed', '2'], [legacy + 'auto-next', 'off']]);
  launch(data, { setItem(key, value) {
    if (key === 'anymine:speed') throw new Error('QuotaExceededError');
    data.set(key, value);
  } });
  assert.equal(data.get(legacy + 'speed'), '2');
  assert.equal(data.get('anymine:auto-next'), 'off');
  launch(data);
  assert.equal(data.get('anymine:speed'), '2');
  assert.equal(data.has(legacy + 'speed'), false);
});

test('la migrazione tollera lo storage bloccato dal browser', () => {
  const window = { get localStorage() { throw new Error('SecurityError'); } };
  assert.doesNotThrow(() => migrate.runInNewContext({ window }));
});
