'use strict';

const fs = require('node:fs');
const net = require('node:net');
const path = require('node:path');
const { previousName } = require('../public/profile-migration');
const { productName } = require('../package.json');

const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });
const copies = ['library', 'Local Storage'];

function directory(file) {
  const info = stat(file);
  if (!info) return false;
  if (!info.isDirectory()) throw new Error('Percorso del profilo non sicuro: ' + file);
  return true;
}

function checkTarget(target) {
  if (directory(target) && fs.readdirSync(target).length) {
    throw new Error('Sono presenti due profili. Conserva una copia dei dati e verifica la cartella ' + target);
  }
}

// Cambiano solo i percorsi interni alla cartella spostata. Un volume esterno
// scollegato o una cartella con un prefisso simile devono mantenere il loro nome.
function remapDownloads(library, from, to) {
  function remap(folder) {
    if (typeof folder !== 'string' || !path.isAbsolute(folder)) return folder;
    const relative = path.relative(from, folder);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) return folder;
    return path.join(to, relative);
  }
  for (const name of ['downloads.json', 'downloads-index.json']) {
    const file = path.join(library, name);
    if (!stat(file)) continue;
    const settings = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
    if (settings.folder) settings.folder = remap(settings.folder);
    if (Array.isArray(settings.folders)) settings.folders = settings.folders.map(remap);
    if (Array.isArray(settings.items)) {
      for (const item of settings.items) if (item?.folder) item.folder = remap(item.folder);
    }
    fs.writeFileSync(file, JSON.stringify(settings, null, 1));
  }
}

function prepare(source, target, pending) {
  const names = copies.filter(name => directory(path.join(source, name)));
  for (const name of names) checkTarget(path.join(target, name));
  const stage = fs.mkdtempSync(path.join(target, '.import-'));
  try {
    for (const name of names) {
      fs.cpSync(path.join(source, name), path.join(stage, name), {
        recursive: true,
        filter(file) {
          const info = fs.lstatSync(file);
          if (!info.isFile() && !info.isDirectory()) throw new Error('File del profilo non sicuro: ' + file);
          return true;
        },
      });
    }
    remapDownloads(path.join(stage, 'library'), path.join(source, 'downloads'), path.join(target, 'downloads'));
    fs.renameSync(stage, pending);
  } catch (error) {
    fs.rmSync(stage, { recursive: true, force: true });
    throw error;
  }
}

function publish(from, to) {
  checkTarget(to);
  if (directory(to)) fs.rmdirSync(to); // Può rimuovere soltanto una cartella vuota.
  fs.renameSync(from, to);
}

function migrate(source, target, completed) {
  // Una copia chiusa di Chromium lascia LOCK in LevelDB. Il blocco di istanza
  // e la porta dell'applicazione indicano invece un processo ancora attivo.
  const lock = path.join(source, 'SingletonLock');
  if (stat(lock)?.isSymbolicLink()) {
    const pid = Number(fs.readlinkSync(lock).split('-').pop());
    if (Number.isSafeInteger(pid) && pid > 0) {
      let active = true;
      try { process.kill(pid, 0); } catch (error) { if (error.code === 'ESRCH') active = false; }
      if (active) throw new Error('Chiudi la versione precedente prima di importare la libreria.');
    }
  }
  const pending = path.join(target, '.import-pending');
  const from = path.join(source, 'downloads');
  const to = path.join(target, 'downloads');
  const moveVideos = directory(from);
  if (moveVideos) checkTarget(to);
  // Solo una copia integralmente preparata può diventare pending. Al riavvio
  // si completano le rinomine rimaste senza ricopiare o sostituire i dati.
  if (!directory(pending)) prepare(source, target, pending);
  for (const name of copies) {
    const staged = path.join(pending, name);
    if (directory(staged)) publish(staged, path.join(target, name));
  }
  if (moveVideos) publish(from, to);
  try {
    fs.renameSync(pending, completed);
  } catch (error) {
    if (moveVideos && !stat(from)) fs.renameSync(to, from);
    throw error;
  }
}

// Prima della creazione della sessione Chromium. L'anteprima e i profili
// espliciti non devono mai importare dati o spostare file personali.
module.exports = function configureProfile(app) {
  if (app.commandLine.hasSwitch('user-data-dir')) return null;
  const base = app.getPath('appData');
  const source = path.join(base, previousName);
  const target = path.join(base, productName);
  const completed = path.join(target, '.import-complete');
  if (!directory(target)) fs.mkdirSync(target, { recursive: true, mode: 0o700 });
  app.setPath('userData', target);
  app.setPath('sessionData', target);
  if (directory(completed) || !directory(source)) return null;
  return async port => {
    const guard = net.createServer(socket => socket.destroy());
    await new Promise((resolve, reject) => {
      guard.once('error', reject);
      guard.listen(port, '127.0.0.1', resolve);
    });
    try {
      migrate(source, target, completed);
    } finally {
      await new Promise(resolve => guard.close(resolve));
    }
  };
};
