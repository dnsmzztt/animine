'use strict';

const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { findUpdate } = require('./update-feed');
const { createInstaller } = require('./update-installer');

// Con Rosetta process.arch descrive l'app Intel, non il processore del Mac.
async function updateArchitecture(app, { platform, arch }, run = promisify(execFile)) {
  if (platform !== 'darwin' || arch !== 'x64' || !app) return arch;
  const translated = app.runningUnderARM64Translation;
  if (typeof translated === 'boolean') return translated ? 'arm64' : 'x64';

  // Compatibilità con i runtime che non espongono il flag di Electron.
  try {
    const { stdout } = await run('/usr/sbin/sysctl', ['-n', 'hw.optional.arm64'], { timeout: 1500, maxBuffer: 128 });
    if (stdout.trim() === '1') return 'arm64';
    if (stdout.trim() === '0') return 'x64';
  } catch { /* Una risposta mancante non identifica il processore. */ }
  throw new Error('Impossibile verificare il tipo di processore del Mac. Riprova.');
}

// Il renderer riceve solo dati di presentazione. URL e percorsi rimangono nel processo principale.
function createUpdater({ current, notify, quit, app, runtime = process, lookup = findUpdate, installer = createInstaller }) {
  let state = { phase: 'idle', current };
  let asset, pending, targetArch;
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
      targetArch = await updateArchitecture(app, runtime);
      asset = await lookup(current, runtime.platform, targetArch);
      return asset ? show('available', { version: asset.version }) : show('current');
    } catch (error) { return failed(error); }
  }
  async function download() {
    if (state.phase !== 'available') return state;
    const { version } = asset;
    show('downloading', { version });
    try {
      pending = installer();
      await pending.prepare(asset, progress => show('downloading', { version, progress }), targetArch);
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
    app, current: app.getVersion(),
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

module.exports = { createUpdater, attachUpdater, updateArchitecture };
