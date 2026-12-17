'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createUpdater, attachUpdater } = require('../desktop/updater');
const { createInstaller, cleanupStages } = require('../desktop/update-installer');

const asset = { version: '0.6.0', url: 'https://example.test/never-sent' };
const current = '0.5.0';

test('impedisce di sostituire l’app se contiene la libreria personalizzata', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anymine-installer-'));
  const old = process.env.ANIMINE_DATA_DIR;
  t.after(() => {
    if (old === undefined) delete process.env.ANIMINE_DATA_DIR;
    else process.env.ANIMINE_DATA_DIR = old;
    fs.rmSync(root, { force: true, recursive: true });
  });
  const mac = process.platform === 'darwin';
  const dir = path.join(root, mac ? 'AnyMine.app' : 'AnyMine');
  const executable = path.join(dir, mac ? 'Contents/MacOS/AnyMine' : 'AnyMine.exe');
  const library = path.join(dir, 'library');
  fs.mkdirSync(library, { recursive: true });
  process.env.ANIMINE_DATA_DIR = library;
  assert.throws(() => createInstaller(executable), /Sposta la libreria/);
  assert.deepEqual(fs.readdirSync(root), [path.basename(dir)]);
  process.env.ANIMINE_DATA_DIR = dir + '-data';
  createInstaller(executable).discard();
  assert.deepEqual(fs.readdirSync(root), [path.basename(dir)]);
});

test('il controllo è passivo, il download e il riavvio richiedono due azioni esplicite', async () => {
  const calls = [];
  const notifications = [];
  const updater = createUpdater({
    current, notify: state => notifications.push(state), quit: () => calls.push('quit'),
    lookup: async () => { calls.push('check'); return asset; },
    installer: () => ({
      async prepare(selected, progress) {
        assert.equal(selected, asset);
        calls.push('download');
        progress(50);
      },
      async start() { calls.push('start'); },
      discard() { calls.push('discard'); },
    }),
  });
  assert.equal((await updater.install()).phase, 'idle');
  await Promise.all([updater.check(), updater.check()]);
  assert.deepEqual(updater.status(), { phase: 'available', current, version: asset.version });
  assert.deepEqual(calls, ['check']);
  assert.equal((await updater.install()).phase, 'available');
  await Promise.all([updater.download(), updater.download(), updater.check(), updater.install()]);
  assert.equal(updater.status().phase, 'ready');
  assert.equal((await updater.check()).phase, 'ready');
  assert.deepEqual(calls, ['check', 'download']);
  assert.ok(notifications.some(n => n.phase === 'downloading' && n.progress === 50));
  assert.ok(notifications.every(n => !('url' in n)));
  await Promise.all([updater.install(), updater.install()]);
  updater.dispose();
  assert.deepEqual(calls, ['check', 'download', 'start', 'quit']);
});

test('se la verifica fallisce, elimina lo staging e lascia aperta la versione corrente', async () => {
  let discarded = 0;
  const updater = createUpdater({
    current, notify() {}, quit: () => assert.fail('L’app deve rimanere aperta'),
    lookup: async () => asset,
    installer: () => ({
      async prepare() { throw new Error('Pacchetto illeggibile'); },
      async start() { assert.fail(); },
      discard() { discarded++; },
    }),
  });
  await updater.check();
  await updater.download();
  assert.equal(updater.status().phase, 'error');
  assert.equal(discarded, 1);
  assert.equal((await updater.check()).phase, 'available');
});

test('se l’avvio dell’installazione fallisce, si può riprovare senza scaricare di nuovo', async () => {
  const calls = [];
  let blocked = true;
  const updater = createUpdater({
    current, notify() {}, quit: () => calls.push('quit'),
    lookup: async () => asset,
    installer: () => ({
      async prepare() { calls.push('download'); },
      async start() {
        calls.push('start');
        if (blocked) throw new Error('Installazione bloccata.');
      },
      discard() { calls.push('discard'); },
    }),
  });
  await updater.check();
  await updater.download();
  await updater.install();
  assert.deepEqual(updater.status(), { phase: 'ready', current, version: asset.version, error: 'Installazione bloccata.' });
  assert.equal((await updater.check()).phase, 'ready');
  blocked = false;
  await updater.install();
  assert.deepEqual(calls, ['download', 'start', 'start', 'quit']);
});

test('dopo un avvio riuscito rimuove solo le copie di aggiornamento vecchie', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anymine-stages-'));
  t.after(() => fs.rmSync(root, { force: true, recursive: true }));
  const mac = process.platform === 'darwin';
  const dir = path.join(root, mac ? 'AnyMine.app' : 'AnyMine');
  const executable = path.join(dir, mac ? 'Contents/MacOS/AnyMine' : 'AnyMine.exe');
  fs.mkdirSync(path.dirname(executable), { recursive: true });
  const now = Date.now();
  const make = (name, ageMinutes) => {
    const stage = path.join(root, name);
    fs.mkdirSync(path.join(stage, 'previous'), { recursive: true });
    const time = new Date(now - ageMinutes * 60000);
    fs.utimesSync(stage, time, time);
  };
  make('.anymine-update-Old123', 120);
  make('.animine-update-Old123', 120);
  make('.anymine-update-New123', 5);
  make('.anymine-update-toolong1', 120);
  make('Downloads', 120);
  fs.symlinkSync(path.join(root, 'Downloads'), path.join(root, '.anymine-update-Link12'));
  const link = path.join(root, '.anymine-update-Link12');
  const time = new Date(now - 120 * 60000);
  fs.lutimesSync(link, time, time);
  cleanupStages(executable, now);
  assert.deepEqual(fs.readdirSync(root).sort(),
    ['.animine-update-Old123', '.anymine-update-Link12', '.anymine-update-New123',
      '.anymine-update-toolong1', 'Downloads', path.basename(dir)].sort());
});

test('il controllo riprende dopo un errore di rete e non scarica se la versione è già aggiornata', async () => {
  let offline = true;
  const updater = createUpdater({
    current, notify() {}, quit: () => assert.fail(), installer: () => assert.fail(),
    lookup: async () => { if (offline) throw new Error('Offline'); return null; },
  });
  assert.equal((await updater.check()).phase, 'error');
  offline = false;
  assert.equal((await updater.check()).phase, 'current');
  assert.equal((await updater.download()).phase, 'current');
});

test('solo la pagina principale di AnyMine può chiedere aggiornamenti al processo desktop', () => {
  const origin = 'http://127.0.0.1:18787';
  const app = Object.assign(new EventEmitter(), { getVersion: () => current });
  const frame = { url: origin + '/' };
  const webContents = Object.assign(new EventEmitter(), { mainFrame: frame });
  const handlers = {};
  const win = { webContents, isDestroyed: () => false };
  attachUpdater({ app, ipcMain: { handle: (name, fn) => { handlers[name] = fn; } }, win, origin });
  assert.equal(handlers['updates:status']({ sender: webContents, senderFrame: frame }).current, current);
  for (const handle of Object.values(handlers)) {
    assert.throws(() => handle({ sender: {}, senderFrame: frame }), /non consentita/);
    assert.throws(() => handle({ sender: webContents, senderFrame: { ...frame } }), /non consentita/);
  }
  frame.url = 'https://example.test/';
  assert.throws(() => handlers['updates:install']({ sender: webContents, senderFrame: frame }), /non consentita/);
  app.emit('will-quit');
});
