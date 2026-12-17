'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const configurePreview = require('../desktop/preview-profile');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anymine-profile-'));
  const old = process.env.ANYMINE_DATA_DIR;
  const oldDownloads = process.env.ANYMINE_DOWNLOADS_DIR;
  t.after(() => {
    if (oldDownloads === undefined) delete process.env.ANYMINE_DOWNLOADS_DIR;
    else process.env.ANYMINE_DOWNLOADS_DIR = oldDownloads;
    if (old === undefined) delete process.env.ANYMINE_DATA_DIR;
    else process.env.ANYMINE_DATA_DIR = old;
    fs.rmSync(root, { recursive: true, force: true });
  });
  const source = path.join(root, 'AnyMine', 'library');
  const profile = path.join(root, 'AnyMine Preview');
  const target = path.join(profile, 'library');
  fs.mkdirSync(source, { recursive: true });
  function configure(custom = '') {
    const paths = { appData: root };
    const seed = configurePreview({
      getPath: key => paths[key],
      setPath(key, value) { paths[key] = value; },
      commandLine: { getSwitchValue: key => key === 'user-data-dir' ? custom : '' },
    });
    assert.equal(paths.userData, custom || profile);
    assert.equal(paths.sessionData, paths.userData);
    assert.equal(process.env.ANYMINE_DATA_DIR, path.join(paths.userData, 'library'));
    assert.equal(process.env.ANYMINE_DOWNLOADS_DIR, path.join(paths.userData, 'downloads'));
    return seed;
  }
  return { root, source, profile, target, configure };
}

test('la prima apertura importa solo i file della libreria nel profilo separato', t => {
  const { source, target, configure } = fixture(t);
  const names = ['domains.json', 'hidden.json', 'progress.json', 'watchlist.json'];
  for (const name of [...names, 'settings.json']) {
    fs.writeFileSync(path.join(source, name), JSON.stringify({ name }));
  }
  const seed = configure();
  assert.equal(fs.existsSync(target), false);
  seed();
  assert.deepEqual(fs.readdirSync(target).sort(), names);
  for (const name of names) {
    assert.equal(fs.readFileSync(path.join(target, name), 'utf8'), JSON.stringify({ name }));
  }
});

test('i salvataggi restano indipendenti e il riavvio conserva modifiche e rimozioni della prova', t => {
  const { source, target, configure } = fixture(t);
  const original = path.join(source, 'progress.json');
  const copy = path.join(target, 'progress.json');
  fs.writeFileSync(original, '{"episodio":1}');
  fs.writeFileSync(path.join(source, 'watchlist.json'), '[]');
  configure()();
  fs.writeFileSync(copy, '{"episodio":2}');
  assert.equal(fs.readFileSync(original, 'utf8'), '{"episodio":1}');
  fs.unlinkSync(path.join(target, 'watchlist.json'));
  fs.writeFileSync(original, '{"episodio":3}');
  configure()();
  assert.equal(fs.readFileSync(copy, 'utf8'), '{"episodio":2}');
  assert.equal(fs.existsSync(path.join(target, 'watchlist.json')), false);
  assert.equal(fs.readFileSync(original, 'utf8'), '{"episodio":3}');
});

test('i percorsi ereditati della libreria e dei download non vengono riutilizzati dalla prova', t => {
  const { root, source, target, configure } = fixture(t);
  const inherited = path.join(root, 'altra-libreria');
  fs.mkdirSync(inherited);
  fs.writeFileSync(path.join(inherited, 'progress.json'), '{"episodio":42}');
  fs.writeFileSync(path.join(source, 'progress.json'), '{"episodio":1}');
  process.env.ANYMINE_DATA_DIR = inherited;
  process.env.ANYMINE_DOWNLOADS_DIR = path.join(root, 'AnyMine', 'downloads');
  configure()();
  assert.equal(fs.readFileSync(path.join(target, 'progress.json'), 'utf8'), '{"episodio":1}');
  assert.equal(fs.readFileSync(path.join(inherited, 'progress.json'), 'utf8'), '{"episodio":42}');
});

test('con --user-data-dir la prova usa il profilo richiesto senza importare AnyMine', t => {
  const { root, source, profile, configure } = fixture(t);
  const custom = path.join(root, 'profilo-personalizzato');
  process.env.ANYMINE_DATA_DIR = source;
  fs.writeFileSync(path.join(source, 'watchlist.json'), '[]');
  configure(custom)();
  assert.equal(fs.existsSync(path.join(custom, 'library', 'watchlist.json')), false);
  assert.equal(fs.existsSync(profile), false);
  assert.throws(() => configure(path.dirname(source)), /profilo di prova separato/);
});

test('la copia ignora i collegamenti simbolici tra i file di origine', t => {
  const { root, source, target, configure } = fixture(t);
  const external = path.join(root, 'esterno.json');
  fs.writeFileSync(external, '{"privato":true}');
  try {
    fs.symlinkSync(external, path.join(source, 'progress.json'), 'file');
  } catch (error) {
    if (process.platform === 'win32' && error.code === 'EPERM') return t.skip('Collegamenti simbolici non consentiti');
    throw error;
  }
  fs.writeFileSync(path.join(source, 'watchlist.json'), '[]');
  configure()();
  assert.deepEqual(fs.readdirSync(target), ['watchlist.json']);
});

test('la prova rifiuta una cartella di destinazione collegata alla libreria stabile', t => {
  const { source, target, configure, profile } = fixture(t);
  const seed = configure();
  fs.symlinkSync(source, target, process.platform === 'win32' ? 'junction' : 'dir');
  assert.throws(seed, /cartella locale/);
  assert.throws(configure(profile), /cartella locale/);
});
