'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const net = require('node:net');
const path = require('node:path');
const configure = require('../desktop/profile');
const { previousName } = require('../public/profile-migration');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anymine-import-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const old = path.join(root, previousName);
  const target = path.join(root, 'AnyMine');
  const paths = { appData: root };
  const app = {
    commandLine: { hasSwitch: () => false },
    getPath: key => paths[key],
    setPath(key, value) { paths[key] = value; },
  };
  function write(...parts) {
    const value = parts.pop();
    const file = path.join(...parts);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, value);
  }
  write(old, 'library', 'watchlist.json', '[1]');
  write(old, 'Local Storage', 'leveldb', '000003.log', 'preferiti');
  write(old, 'downloads', 'video.mp4', 'video');
  return { root, old, target, app, paths, write };
}

const read = (...parts) => fs.readFileSync(path.join(...parts), 'utf8');

test('migra su un profilo con sole cache, conserva i percorsi esterni e non reimporta al riavvio', async t => {
  const { root, old, target, app, paths, write } = fixture(t);
  const from = path.join(old, 'downloads');
  const to = path.join(target, 'downloads');
  const external = path.join(root, 'esterno');
  const folders = [from, external, from + '-backup'];
  write(target, 'Cache', 'file', 'cache');
  write(old, 'library', 'downloads.json', JSON.stringify({ folder: from, folders }));
  write(old, 'library', 'downloads-index.json', JSON.stringify({ items: folders.map(folder => ({ folder })) }));
  await configure(app)(0);
  assert.equal(paths.userData, target);
  assert.equal(paths.sessionData, target);
  assert.equal(read(target, 'Cache', 'file'), 'cache');
  assert.equal(read(target, 'Local Storage', 'leveldb', '000003.log'), 'preferiti');
  assert.equal(read(target, 'library', 'watchlist.json'), '[1]');
  assert.equal(read(to, 'video.mp4'), 'video');
  assert.equal(fs.existsSync(from), false);
  assert.equal(JSON.parse(read(old, 'library', 'downloads.json')).folder, from);
  const expected = [to, external, from + '-backup'];
  assert.deepEqual(JSON.parse(read(target, 'library', 'downloads.json')), { folder: to, folders: expected });
  assert.deepEqual(JSON.parse(read(target, 'library', 'downloads-index.json')).items.map(i => i.folder), expected);
  write(target, 'library', 'watchlist.json', '[]');
  assert.equal(configure(app), null);
  assert.equal(read(target, 'library', 'watchlist.json'), '[]');
});

test('la cartella esplicita e le installazioni nuove restano indipendenti', t => {
  const { old, target, app, paths } = fixture(t);
  app.commandLine.hasSwitch = key => key === 'user-data-dir';
  assert.equal(configure(app), null);
  assert.equal(paths.userData, undefined);
  assert.equal(fs.existsSync(target), false);
  app.commandLine.hasSwitch = () => false;
  fs.renameSync(old, old + '-backup');
  assert.equal(configure(app), null);
  assert.equal(paths.userData, target);
  assert.deepEqual(fs.readdirSync(target), []);
});

test('una porta occupata blocca la migrazione prima di toccare i file', async t => {
  const { app, old, target } = fixture(t);
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  await assert.rejects(configure(app)(server.address().port), { code: 'EADDRINUSE' });
  assert.equal(read(old, 'downloads', 'video.mp4'), 'video');
  assert.deepEqual(fs.readdirSync(target), []);
});

test('non apre la libreria Chromium mentre l’istanza precedente è attiva', { skip: process.platform === 'win32' }, async t => {
  const { old, app, target } = fixture(t);
  fs.symlinkSync('host-' + process.pid, path.join(old, 'SingletonLock'));
  await assert.rejects(configure(app)(0), /Chiudi la versione/);
  assert.equal(read(old, 'downloads', 'video.mp4'), 'video');
  assert.deepEqual(fs.readdirSync(target), []);
});

for (const name of ['library', 'Local Storage', 'downloads']) {
  test('non sovrascrive una cartella esistente con dati in ' + name, async t => {
    const { old, target, app, write } = fixture(t);
    write(target, name, 'da-conservare', 'intatto');
    await assert.rejects(configure(app)(0), /due profili/);
    assert.equal(read(target, name, 'da-conservare'), 'intatto');
    assert.equal(read(old, 'downloads', 'video.mp4'), 'video');
    assert.deepEqual(fs.readdirSync(target), [name]);
  });
}

test('un indice illeggibile non lascia una copia incompleta né sposta i video', async t => {
  const { old, target, app, write } = fixture(t);
  write(old, 'library', 'downloads-index.json', '{');
  await assert.rejects(configure(app)(0), SyntaxError);
  assert.deepEqual(fs.readdirSync(target), []);
  assert.equal(read(old, 'downloads', 'video.mp4'), 'video');
  write(old, 'library', 'downloads-index.json', '{}');
  await configure(app)(0);
  assert.equal(read(target, 'downloads', 'video.mp4'), 'video');
});

test('riprende una migrazione interrotta senza sovrascrivere i file già importati', async t => {
  const { old, target, app, write } = fixture(t);
  write(target, 'library', 'watchlist.json', '[2]');
  write(target, '.import-pending', 'Local Storage', 'leveldb', '000003.log', 'copia');
  await configure(app)(0);
  assert.equal(read(target, 'Local Storage', 'leveldb', '000003.log'), 'copia');
  assert.equal(read(target, 'library', 'watchlist.json'), '[2]');
  assert.equal(read(target, 'downloads', 'video.mp4'), 'video');
  assert.equal(fs.existsSync(path.join(old, 'downloads')), false);
  assert.equal(configure(app), null);
});
