'use strict';

const { app, BrowserWindow, dialog, ipcMain, Menu } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { productName, anyminePreview = false } = require('../package.json');

const windows = process.platform === 'win32';
const port = anyminePreview ? 18788 : 18787;
const updatesEnabled = !anyminePreview && app.isPackaged && (windows || process.platform === 'darwin');
app.setName(productName);
// Mantieni la stessa origine e lo stesso profilo delle installazioni AniMine.
// La copia di prova usa invece una cartella separata e una porta dedicata.
if (!anyminePreview && !app.commandLine.hasSwitch('user-data-dir')) {
  const legacy = path.join(app.getPath('appData'), 'AniMine');
  if (fs.existsSync(legacy)) {
    app.setPath('userData', legacy);
    app.setPath('sessionData', legacy);
  }
}
if (windows) app.setAppUserModelId('it.animine.desktop');
let mainWindow;
let server;
const windows11 = windows && Number(os.release().split('.')[2]) >= 22000;
const windowBackground = '#0b0d14';

// Windows 11 ritaglia anche la X nativa. Il bordo interno segue la stessa curva.
function syncWindowCorners(win) {
  let lastRadius;
  const sync = () => {
    if (win.isDestroyed() || win.isMinimized()) return;
    const radius = win.isFullScreen() || win.isMaximized() || win.isSnapped() ? 0 : 8;
    if (radius === lastRadius) return;
    lastRadius = radius;
    win.webContents.send('window-corners', radius);
  };
  win.webContents.on('dom-ready', () => {
    lastRadius = undefined;
    sync();
  });
  for (const event of ['resize', 'moved', 'maximize', 'unmaximize', 'restore', 'enter-full-screen', 'leave-full-screen']) {
    win.on(event, sync);
  }
}

async function openLibrary() {
  process.env.ANIMINE_DATA_DIR ||= path.join(app.getPath('userData'), 'library');
  // I download stanno nel profilo utente, fuori dall'app: sopravvivono agli aggiornamenti.
  process.env.ANIMINE_BUILD = 'desktop';
  process.env.ANIMINE_DOWNLOADS_DIR ||= path.join(app.getPath('userData'), 'downloads');
  ipcMain.handle('downloads:choose-folder', async event => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return null;
    const result = await dialog.showOpenDialog(mainWindow, {
      title: 'Cartella dei download', buttonLabel: 'Usa questa cartella',
      properties: ['openDirectory', 'createDirectory'],
    });
    return result.canceled ? null : result.filePaths[0] || null;
  });
  const { createCatalogClient } = require('./catalog-client');
  const catalogClient = createCatalogClient(require('electron').session);
  require('../sources').configureCatalog(catalogClient);
  server = require('../server');
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', resolve);
  });
  const origin = 'http://127.0.0.1:' + port;
  if (process.platform === 'darwin') {
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: 'appMenu' },
      { label: 'File', submenu: [{ role: 'close' }] },
      { role: 'editMenu' },
      { label: 'Vista', submenu: [{ role: 'togglefullscreen' }] },
      { role: 'windowMenu' },
    ]));
  }
  mainWindow = new BrowserWindow({
    title: productName, width: 1340, height: 850, minWidth: 360, minHeight: 320,
    show: false, backgroundColor: windowBackground,
    ...(windows && {
      titleBarStyle: 'hidden', roundedCorners: true, frame: false, thickFrame: true,
      titleBarOverlay: { color: windowBackground, symbolColor: '#abb3c6', height: 36 },
      autoHideMenuBar: true, icon: path.join(__dirname, 'AniMine.ico'),
    }),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
      additionalArguments: ['--anymine-catalog', ...(updatesEnabled ? ['--animine-updates'] : [])],
      preload: path.join(__dirname, 'preload.js') },
  });
  if (updatesEnabled) require('./updater').attachUpdater({ app, ipcMain, win: mainWindow, origin });
  require('./online-player').attachOnline(mainWindow, origin, require('../sources'), catalogClient);
  if (windows11) syncWindowCorners(mainWindow);
  mainWindow.once('ready-to-show', () => mainWindow.show());
  if (windows) mainWindow.removeMenu();
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== origin) event.preventDefault();
  });
  let closing = false;
  mainWindow.on('close', event => {
    event.preventDefault();
    if (closing) return;
    closing = true;
    const saves = ['window.anyPlayer?.close()', 'typeof saveProgress === "function" && saveProgress(state.player)'];
    const flush = Promise.allSettled(saves.map(code => mainWindow.webContents.executeJavaScript(code)));
    Promise.race([flush, new Promise(resolve => setTimeout(resolve, 2000))])
      .finally(() => mainWindow.destroy());
  });
  await mainWindow.loadURL(anyminePreview ? origin + '/?preview=anymine' : origin);
  if (updatesEnabled) {
    const installer = require('./update-installer');
    installer.confirmStartup(app.getVersion());
    setTimeout(() => installer.cleanupStages(), 30000).unref();
  }
}

async function start() {
  const seed = anyminePreview ? require('./preview-profile')(app) : null;
  if (!app.requestSingleInstanceLock()) return app.quit();
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.on('window-all-closed', () => { server?.close(); app.quit(); });
  await app.whenReady();
  seed?.();
  await openLibrary();
}

start().catch(error => {
  dialog.showErrorBox('Avvio di ' + productName, error.code === 'EADDRINUSE'
    ? `La porta locale ${port} è occupata. Chiudi il programma che la usa e riapri ${productName}.`
    : error.message);
  app.quit();
});
