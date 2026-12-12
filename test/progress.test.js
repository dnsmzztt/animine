'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'animine-progress-'));
process.env.ANIMINE_DATA_DIR = dir;
const store = require('../store');
const file = path.join(dir, 'progress.json');
const watchlist = path.join(dir, 'watchlist.json');
after(() => {
  if (fs.existsSync(file)) fs.unlinkSync(file);
  if (fs.existsSync(watchlist)) fs.unlinkSync(watchlist);
  fs.rmdirSync(dir);
});

test('recupera gli episodi completati dal formato precedente', () => {
  fs.writeFileSync(file, JSON.stringify({
    'unity:7:1': { position: 0, duration: 0, updatedAt: 1 },
    'unity:7:2': { position: 63, duration: 240, updatedAt: 2 },
  }));
  const records = store.getProgress();
  assert.equal(records['unity:7:1'].completed, true);
  assert.equal(records['unity:7:2'].completed, false);
  assert.equal(records['unity:7:2'].position, 63);
});

test('un salvataggio in ritardo non sovrascrive il completamento né la puntata successiva', () => {
  store.setProgress('saturn:serie', 1, 120, 120, true, 12);
  store.setProgress('saturn:serie', 2, 8, 120, false, 13);
  store.setProgress('saturn:serie', 1, 110, 120, false, 11);
  const records = store.getProgress();
  assert.equal(records['saturn:serie:1'].completed, true);
  assert.equal(records['saturn:serie:2'].position, 8);
  store.setProgress('saturn:serie', 1, 4, 120, false, 14);
  assert.equal(store.getProgress()['saturn:serie:1'].completed, false);
});

test('un salvataggio preserva la libreria se il file esistente è illeggibile', () => {
  fs.writeFileSync(file, '{');
  assert.throws(() => store.setProgress('unity:1', 1, 5, 120), SyntaxError);
  assert.equal(fs.readFileSync(file, 'utf8'), '{');
  fs.writeFileSync(file, '[]');
  assert.throws(() => store.setProgress('unity:1', 1, 5, 120), /Formato dei progressi/);
  assert.equal(fs.readFileSync(file, 'utf8'), '[]');
});

test('se la sostituzione del file fallisce resta valido il salvataggio precedente', t => {
  const saved = JSON.stringify({ 'unity:7:1': { position: 15, duration: 120 } });
  fs.writeFileSync(file, saved);
  t.mock.method(fs, 'renameSync', () => { throw new Error('File occupato'); });
  assert.throws(() => store.setProgress('unity:7', 1, 25, 120), /File occupato/);
  assert.equal(fs.readFileSync(file, 'utf8'), saved);
  assert.equal(fs.readdirSync(dir).some(name => name.endsWith('.tmp')), false);
});

test('una voce danneggiata non blocca né cancella le altre puntate o i preferiti', () => {
  fs.writeFileSync(file, '\uFEFF' + JSON.stringify({
    'unity:7:1': null,
    'unity:7:2': { position: 15, duration: 120, updatedAt: 'non valido' },
  }));
  const progress = store.setProgress('unity:7', 3, 5, 120);
  assert.equal(progress['unity:7:2'].position, 15);
  assert.equal(progress['unity:7:2'].updatedAt, 0);
  assert.equal(progress['unity:7:1'], undefined);
  assert.equal(JSON.parse(fs.readFileSync(file, 'utf8'))['unity:7:1'], null);
  fs.writeFileSync(watchlist, JSON.stringify([null, {
    key: 'unity:7', source: 'unity', id: 7, slug: 'serie', title: 'Serie', editions: 'sub',
  }]));
  const items = store.addToWatchlist({ source: 'saturn', title: 'Serie B', slug: 'serie-b' });
  assert.deepEqual(items.map(item => item.key), ['saturn:serie-b', 'unity:7']);
  assert.equal(items[1].animeId, 7);
  assert.equal(items[1].animeSlug, 'serie');
  assert.deepEqual(items[1].editions, []);
  assert.equal(store.removeFromWatchlist('unity:7').length, 1);
  assert.equal(JSON.parse(fs.readFileSync(watchlist, 'utf8'))[1], null);
});

test('la API salva i dati della serie e supporta sia la risposta minima sia i client precedenti', async t => {
  const server = require('../server');
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const endpoint = 'http://127.0.0.1:' + server.address().port + '/api/progress';
  const payload = { animeKey: 'unity:31', epNumber: '3-4', position: 10, duration: 260, updatedAt: 12 };
  const series = { title: 'Serie', slug: 'serie', poster: '/cover.jpg', preferredEdition: 'dub' };
  const save = (extra, headers) => fetch(endpoint, { method: 'POST', headers, body: JSON.stringify({ ...payload, ...extra }) });
  const saved = await save({ series: { ...series, extra: true } }, { Prefer: 'return=minimal' });
  assert.equal(saved.status, 204);
  assert.equal(await saved.text(), '');
  const restored = await (await fetch(endpoint)).json();
  assert.deepEqual(restored.progress['unity:31:3-4'].series, series);
  const legacy = await save({ position: 15, updatedAt: 13 });
  assert.equal(legacy.status, 200);
  const record = (await legacy.json()).progress['unity:31:3-4'];
  assert.deepEqual(record.series, series);
  assert.equal(record.position, 15);
  await save({ series: { title: 'Vecchio', slug: 'vecchio' } }, { Prefer: 'return=minimal' });
  assert.deepEqual(store.getProgress()['unity:31:3-4'].series, series);
  const partial = await save({ epNumber: 5, series: { title: 'Serie', slug: 'serie', preferredEdition: true, poster: {} } });
  assert.deepEqual((await partial.json()).progress['unity:31:5'].series, { title: 'Serie', slug: 'serie' });
  assert.equal((await save({ epNumber: {} })).status, 400);
});
