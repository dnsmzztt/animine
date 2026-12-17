'use strict';

const fs = require('node:fs');
const path = require('node:path');

// La presenza della cartella indica che la prima importazione è già terminata.
// Pubblica la copia completa in un solo passaggio, anche se AnyMine è aperta.
function seedLibrary(source, target) {
  const current = fs.lstatSync(target, { throwIfNoEntry: false });
  if (current) {
    if (!current.isDirectory()) throw new Error('La libreria di prova non è una cartella locale.');
    return;
  }
  if (!source) return;
  const temporary = fs.mkdtempSync(path.join(path.dirname(target), '.library-'));
  try {
    for (const name of ['watchlist.json', 'progress.json', 'hidden.json', 'domains.json']) {
      const file = path.join(source, name);
      if (!fs.lstatSync(file, { throwIfNoEntry: false })?.isFile()) continue;
      fs.copyFileSync(file, path.join(temporary, name), fs.constants.COPYFILE_EXCL);
    }
    fs.renameSync(temporary, target);
  } catch (error) {
    fs.rmSync(temporary, { recursive: true, force: true });
    throw new Error('Impossibile creare la copia di prova. La libreria di AnyMine è rimasta intatta.', { cause: error });
  }
}

// Configura anche Chromium prima del blocco di istanza e della creazione della sessione.
module.exports = function configurePreview(app) {
  const base = app.getPath('appData');
  const original = path.join(base, 'AnyMine');
  const custom = app.commandLine.getSwitchValue('user-data-dir');
  const profile = custom ? path.resolve(custom) : path.join(base, 'AnyMine Preview');
  fs.mkdirSync(profile, { recursive: true, mode: 0o700 });
  if (fs.existsSync(original) && fs.realpathSync(profile) === fs.realpathSync(original)) {
    throw new Error('Scegli un profilo di prova separato da AnyMine.');
  }
  app.setPath('userData', profile);
  app.setPath('sessionData', profile);
  const target = path.join(profile, 'library');
  // Libreria e coda dei download non devono ereditare i percorsi della versione stabile.
  process.env.ANYMINE_DATA_DIR = target;
  process.env.ANYMINE_DOWNLOADS_DIR = path.join(profile, 'downloads');
  return () => seedLibrary(custom ? null : path.join(original, 'library'), target);
};
