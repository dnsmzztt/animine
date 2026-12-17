'use strict';

const fs = require('node:fs');
const path = require('node:path');

// Includi solo i file necessari all'avvio, mai i dati della libreria locale.
module.exports = function copyApp(bundle, extraFiles = []) {
  const root = path.resolve(__dirname, '..');
  for (const name of [
    'package.json', 'server.js', 'sources.js', 'source-domains.js', 'store.js', 'downloads',
    'desktop/main.js', 'desktop/preload.js', 'desktop/updater.js', 'desktop/update-feed.js',
    'desktop/update-installer.js', 'public', ...extraFiles,
  ]) {
    fs.cpSync(path.join(root, name), path.join(bundle, name), { recursive: true });
  }
};
