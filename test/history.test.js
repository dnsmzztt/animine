'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'anymine-history-'));
process.env.ANYMINE_DATA_DIR = dir;
const store = require('../store');
after(() => fs.rmSync(dir, { recursive: true, force: true }));

const series = { title: 'Paw & Palaces', slug: 'paw-palaces', total: 24 };

test('salva totale della serie e puntata successiva', () => {
  store.setProgress('unity:1', '13', 1400, 1400, true, 10, series, false, '14');
  const record = store.getProgress()['unity:1:13'];
  assert.equal(record.series.total, 24);
  assert.equal(record.next, '14');
  store.setProgress('unity:1', '13', 1400, 1400, true, 11, { ...series, total: -3 }, false, 'x'.repeat(30));
  assert.equal(store.getProgress()['unity:1:13'].series.total, undefined);
  assert.equal(store.getProgress()['unity:1:13'].next, undefined);
});

test('segna più episodi in una scrittura senza sovrascrivere quelli più recenti', () => {
  store.setProgress('unity:2', '3', 50, 1400, false, 500, series);
  const all = store.setProgressBatch(['1', '2', '3'].map(epNumber => ({
    animeKey: 'unity:2', epNumber, position: 0, duration: 0, completed: true, updatedAt: 100, series,
  })));
  assert.equal(all['unity:2:1'].completed, true);
  assert.equal(all['unity:2:2'].completed, true);
  assert.equal(all['unity:2:3'].completed, false, 'il progresso più recente resta');
});

test('rimuove solo le voci indicate e può svuotare tutto', () => {
  const all = store.removeProgress(['unity:2:1', 'unity:2:assente']);
  assert.equal(all['unity:2:1'], undefined);
  assert.ok(all['unity:2:2']);
  assert.deepEqual(store.clearAllProgress(), {});
  assert.deepEqual(store.getProgress(), {});
});

test('nasconde e ripristina una serie da Continua a guardare', () => {
  store.setHidden('unity:5', true, 200);
  store.setHidden('unity:5', true, 100);
  assert.equal(store.getHidden()['unity:5'], 200, 'tiene la data più recente');
  store.setHidden('unity:5', false);
  assert.equal(store.getHidden()['unity:5'], undefined);
});

test('il backup si reimporta unendo i dati e tenendo il progresso più recente', () => {
  store.addToWatchlist({ source: 'unity', id: 9, slug: 'nove', title: 'Nove' });
  store.setProgress('unity:9', '1', 300, 1400, false, 1000, series);
  store.setHidden('unity:9', true, 1500);
  const backup = JSON.parse(JSON.stringify(store.exportBackup()));
  assert.equal(backup.kind, 'anymine-backup');

  store.setProgress('unity:9', '1', 900, 1400, false, 2000, series);
  backup.progress['unity:9:2'] = { position: 1400, duration: 1400, completed: true, updatedAt: 1200 };
  backup.watchlist.push({ key: 'saturn:dieci', source: 'saturn', animeSlug: 'dieci', title: 'Dieci' });
  const result = store.importBackup(backup);
  assert.deepEqual(result, { progress: 1, watchlist: 1 });
  const progress = store.getProgress();
  assert.equal(progress['unity:9:1'].position, 900, 'il progresso locale più recente resta');
  assert.equal(progress['unity:9:2'].completed, true);
  assert.equal(store.getWatchlist().length, 2);
  assert.throws(() => store.importBackup({ kind: 'altro' }), /backup di AnyMine/);
});

test('importa i backup del profilo precedente ed esporta solo col nuovo identificativo', () => {
  const { previousName } = require('../public/profile-migration');
  const backup = { kind: previousName.toLowerCase() + '-backup', version: 1,
    progress: { 'unity:42:1': { position: 99, duration: 600, updatedAt: 12345 } } };
  assert.equal(store.importBackup(backup).progress, 1);
  const merged = store.exportBackup();
  assert.equal(merged.kind, 'anymine-backup');
  assert.equal(merged.progress['unity:42:1'].position, 99);
  assert.throws(() => store.importBackup({ ...backup, version: 99 }), /backup di AnyMine/);
});
