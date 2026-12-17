'use strict';

const { findUpdate } = require('./update-feed');
const { createInstaller } = require('./update-installer');

// Il renderer riceve solo dati di presentazione. URL e percorsi rimangono nel processo principale.
function createUpdater({ current, notify, quit, lookup = findUpdate, installer = createInstaller }) {
  let state = { phase: 'idle', current };
  let asset, pending;
  function show(phase, details = {}) {
    state = { phase, current, ...details };
    notify(state);
    return state;
  }
  function failed(error) {
    pending?.discard();
    pending = asset = null;
    return show('error', { error: error.message });
  }
  async function check() {
    if (!['idle', 'current', 'available', 'error'].includes(state.phase)) return state;
    show('checking');
    try {
      asset = await lookup(current, process.platform, process.arch);
      return asset ? show('available', { version: asset.version }) : show('current');
    } catch (error) { return failed(error); }
  }
  async function download() {
    if (state.phase !== 'available') return state;
    const { version } = asset;
    show('downloading', { version });
    try {
      pending = installer();
      await pending.prepare(asset, progress => show('downloading', { version, progress }));
      return show('ready', { version });
    } catch (error) { return failed(error); }
  }
  async function install() {
    if (state.phase !== 'ready') return state;
    const { version } = asset;
    show('installing', { version });
    try {
      await pending.start();
      pending = null; // L'installer ha preso in carico i file.
      quit();
      return state;
    } catch (error) {
      // Il pacchetto verificato resta pronto: un nuovo tentativo non deve ripetere il download.
      return show('ready', { version, error: error.message });
    }
  }
  return { status: () => state, check, download, install, dispose: () => pending?.discard() };
}

function attachUpdater({ app, ipcMain, win, origin }) {
  const localPage = frame => frame && frame === win.webContents.mainFrame && frame.url === origin + '/';
  const updater = createUpdater({
    current: app.getVersion(),
    notify: state => {
      if (!win.isDestroyed() && localPage(win.webContents.mainFrame)) win.webContents.send('updates:state', state);
    },
    // Usa la stessa chiusura della finestra che salva i progressi prima di uscire.
    quit: () => win.close(),
  });
  for (const action of ['status', 'check', 'download', 'install']) {
    ipcMain.handle('updates:' + action, event => {
      if (win.isDestroyed() || event.sender !== win.webContents || !localPage(event.senderFrame)) {
        throw new Error('Richiesta non consentita.');
      }
      return updater[action]();
    });
  }
  const timer = setInterval(() => updater.check(), 4 * 60 * 60 * 1000);
  timer.unref();
  win.webContents.once('did-finish-load', () => updater.check());
  app.once('will-quit', () => {
    clearInterval(timer);
    updater.dispose();
  });
}

module.exports = { createUpdater, attachUpdater };
