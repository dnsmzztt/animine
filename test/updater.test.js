'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { createUpdater, attachUpdater, updateArchitecture } = require('../desktop/updater');
const { createInstaller, cleanupStages, activeStage, matchesMacBinary } = require('../desktop/update-installer');

const asset = { version: '0.6.0', url: 'https://example.test/never-sent' };
const current = '0.5.0';

test('la ricerca e la verifica usano la stessa architettura, con migrazione solo da Rosetta su Mac', async () => {
  for (const [platform, arch, translated, target] of [
    ['darwin', 'x64', true, 'arm64'],
    ['darwin', 'x64', false, 'x64'],
    ['darwin', 'arm64', false, 'arm64'],
    ['win32', 'x64', true, 'x64'],
    ['win32', 'arm64', false, 'arm64'],
  ]) {
    const calls = [];
    const app = { runningUnderARM64Translation: translated };
    const updater = createUpdater({
      current, app, runtime: { platform, arch }, notify() {}, quit: () => assert.fail(),
      lookup: async (...args) => { calls.push(args); return asset; },
      installer: () => ({
        async prepare(selected, progress, chosen) { calls.push([selected, chosen]); },
        discard() {},
      }),
    });
    assert.equal((await updater.check()).phase, 'available');
    app.runningUnderARM64Translation = !translated;
    assert.equal((await updater.download()).phase, 'ready');
    assert.deepEqual(calls, [[current, platform, target], [asset, target]]);
    updater.dispose();
  }
});

test('sui Mac x64 senza flag di Electron accetta solo una risposta hardware esplicita', async () => {
  const runtime = { platform: 'darwin', arch: 'x64' };
  const query = value => updateArchitecture({}, runtime, async (file, args, options) => {
    assert.equal(file, '/usr/sbin/sysctl');
    assert.deepEqual(args, ['-n', 'hw.optional.arm64']);
    assert.ok(options.timeout > 0 && options.maxBuffer > 0);
    return { stdout: value };
  });
  assert.equal(await query('1\n'), 'arm64');
  assert.equal(await query('0\n'), 'x64');
  for (const value of ['', '1x', '2']) await assert.rejects(query(value), /processore/);
  await assert.rejects(updateArchitecture({}, runtime, async () => { throw new Error('Timeout'); }), /processore/);
});

test('la verifica Mac richiede un eseguibile Mach-O per la CPU selezionata', () => {
  const apple = 'Mach-O 64-bit executable arm64';
  const intel = 'Mach-O 64-bit executable x86_64';
  assert.ok(matchesMacBinary(apple, 'arm64'));
  assert.ok(matchesMacBinary(intel, 'x64'));
  assert.ok(matchesMacBinary('Mach-O universal binary\nAnyMine (for architecture arm64):\t' + apple, 'arm64'));
  assert.equal(matchesMacBinary(apple, 'x64'), false);
  assert.equal(matchesMacBinary(intel, 'arm64'), false);
  assert.equal(matchesMacBinary(intel, 'unknown'), false);
  assert.equal(matchesMacBinary(apple + 'e', 'arm64'), false);
  assert.equal(matchesMacBinary('ASCII text arm64', 'arm64'), false);
});

test('impedisce di sostituire l’app se contiene la libreria personalizzata', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anymine-installer-'));
  const old = process.env.ANYMINE_DATA_DIR;
  t.after(() => {
    if (old === undefined) delete process.env.ANYMINE_DATA_DIR;
    else process.env.ANYMINE_DATA_DIR = old;
    fs.rmSync(root, { force: true, recursive: true });
  });
  const mac = process.platform === 'darwin';
  const dir = path.join(root, mac ? 'AnyMine.app' : 'AnyMine');
  const executable = path.join(dir, mac ? 'Contents/MacOS/AnyMine' : 'AnyMine.exe');
  const library = path.join(dir, 'library');
  fs.mkdirSync(library, { recursive: true });
  process.env.ANYMINE_DATA_DIR = library;
  assert.throws(() => createInstaller(executable), /Sposta la libreria/);
  assert.deepEqual(fs.readdirSync(root), [path.basename(dir)]);
  process.env.ANYMINE_DATA_DIR = dir + '-data';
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

test('la pulizia asincrona rimuove solo le copie di aggiornamento vecchie', async t => {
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
  make('.other-update-Old123', 120);
  make('.anymine-update-New123', 5);
  make('.anymine-update-toolong1', 120);
  make('Downloads', 120);
  const link = path.join(root, '.anymine-update-Link12');
  // Una junction su Windows permette di provare il collegamento senza privilegi da sviluppatore.
  fs.symlinkSync(path.join(root, 'Downloads'), link, process.platform === 'win32' ? 'junction' : 'dir');
  const time = new Date(now - 120 * 60000);
  fs.lutimesSync(link, time, time);
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  const before = fs.readdirSync(root);
  const pending = cleanupStages(executable, now);
  assert.equal(typeof pending.then, 'function');
  assert.deepEqual(fs.readdirSync(root), before);
  await pending;
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.deepEqual(fs.readdirSync(path.join(root, 'Downloads')), ['previous']);
  assert.deepEqual(fs.readdirSync(root).sort(),
    ['.other-update-Old123', '.anymine-update-Link12', '.anymine-update-New123',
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

test('Windows conferma anche un aggiornamento avviato dalla 0.7.0 solo per una cartella valida', () => {
  const { previousName } = require('../public/profile-migration');
  const current = '.anymine-update-ABC234';
  const previous = '--' + previousName.toLowerCase() + '-update=';
  for (const platform of ['darwin', 'win32']) {
    assert.equal(activeStage(['--anymine-update=' + current], platform), current);
    assert.equal(activeStage(['--anymine-update=../' + current], platform), undefined);
  }
  assert.equal(activeStage([previous + current], 'win32'), current);
  assert.equal(activeStage([previous + '../' + current], 'win32'), undefined);
  assert.equal(activeStage([previous + current], 'darwin'), undefined);
});
