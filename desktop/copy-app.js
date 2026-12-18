'use strict';

const fs = require('node:fs');
const path = require('node:path');

const styles = ['style', 'player', 'domains', 'discover', 'search', 'spotlight', 'online'];
const scripts = ['player', 'domains', 'catalog-items', 'progress', 'online', 'catalog', 'episode-news', 'search', 'spotlight', 'discover', 'app'];

// Una sola pagina per le due app desktop e per Electron in sviluppo.
// Il server web e Android continuano a usare la pagina base.
function desktopHtml(html, preview = false) {
  const opening = '<html lang="it">';
  const updates = '<script src="/app-updates.js"></script>';
  if (![opening, '</head>', updates].every(marker => html.includes(marker))) {
    throw new Error('La pagina base non contiene i riferimenti per la build desktop.');
  }
  const css = styles.map(name => `<link rel="stylesheet" href="/anymine/${name}.css">`);
  const js = (preview ? ['library', ...scripts] : scripts).map(name => `<script src="/anymine/${name}.js"></script>`);
  if (!preview) js.push(updates);
  return html
    .replace(opening, `<html lang="it" class="${preview ? 'anymine anymine-preview' : 'anymine'}">`)
    .replace('src="/logo-wide.png"', 'src="/anymine/logo.svg"')
    .replace('</head>', [...css, '</head>'].join('\n'))
    .replace(updates, js.join('\n'));
}

// Includi solo i file necessari all'avvio, mai i dati della libreria locale.
function copyApp(bundle, extraFiles = [], preview = false) {
  const root = path.resolve(__dirname, '..');
  const examples = new Set(['library.js', 'art.jpg'].map(file => path.join(root, 'public/anymine', file)));
  for (const name of [
    'package.json', 'AVVISO.md', 'server.js', 'sources.js', 'source-domains.js', 'source-pools.json', 'catalog-parser.js', 'streaming-community.js', 'store.js', 'downloads',
    'desktop/catalog-client.js', 'desktop/online-player.js', 'desktop/media-surface.js', 'desktop/player-fullscreen.js', 'preview-browse.js', 'preview-details.js',
    'desktop/main.js', 'desktop/profile.js', 'desktop/preload.js', 'desktop/updater.js', 'desktop/update-feed.js',
    'desktop/update-installer.js', 'public', ...extraFiles,
  ]) {
    fs.cpSync(path.join(root, name), path.join(bundle, name), {
      recursive: true,
      filter: file => preview || !examples.has(file),
    });
  }
  if (preview) {
    const manifest = { ...require('../package.json'), name: 'anymine-preview', anyminePreview: true };
    fs.writeFileSync(path.join(bundle, 'package.json'), JSON.stringify(manifest, null, 2) + '\n');
  }
  const index = path.join(bundle, 'public/index.html');
  fs.writeFileSync(index, desktopHtml(fs.readFileSync(index, 'utf8'), preview));
}

// Su entrambi i sistemi costruisci tutto in una cartella vuota sullo stesso volume.
// Se il secondo rename fallisce, ripristina la copia precedente prima della pulizia.
function buildInStage(output, build) {
  const parent = path.dirname(output);
  fs.mkdirSync(parent, { recursive: true });
  const stage = fs.mkdtempSync(path.join(parent, '.build-'));
  const next = path.join(stage, path.basename(output));
  const previous = path.join(stage, 'previous');
  let keepBackup = false;
  try {
    build(next, stage);
    if (fs.existsSync(output)) {
      fs.renameSync(output, previous);
      keepBackup = true;
    }
    try {
      fs.renameSync(next, output);
    } catch (error) {
      if (keepBackup) {
        fs.renameSync(previous, output);
        keepBackup = false;
      }
      throw error;
    }
    keepBackup = false;
  } finally {
    if (!keepBackup) fs.rmSync(stage, { recursive: true, force: true });
  }
}

module.exports = copyApp;
module.exports.desktopHtml = desktopHtml;
module.exports.buildInStage = buildInStage;
