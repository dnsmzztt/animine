'use strict';

const { app, BrowserWindow, dialog } = require('electron');
const os = require('node:os');
const path = require('node:path');

app.setName('AniMine');
app.setAppUserModelId('it.animine.desktop');
let mainWindow;
let server;
const windows = process.platform === 'win32';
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
  server = require('../server');
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(18787, '127.0.0.1', resolve);
  });
  const origin = 'http://127.0.0.1:18787';
  mainWindow = new BrowserWindow({
    title: 'AniMine', width: 1340, height: 850, minWidth: 360, minHeight: 320,
    titleBarStyle: 'hidden', roundedCorners: true, show: false,
    // La trasparenza disattiva il frame nativo di Windows e lascia i pulsanti sopra il video in fullscreen.
    ...(windows && { frame: false, thickFrame: true }),
    titleBarOverlay: { color: windowBackground, symbolColor: '#abb3c6', height: 36 },
    backgroundColor: windowBackground, autoHideMenuBar: true,
    icon: path.join(__dirname, 'AniMine.ico'),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js') },
  });
  if (windows11) syncWindowCorners(mainWindow);
  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.removeMenu();
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (new URL(url).origin !== origin) event.preventDefault();
  });
  let closing = false;
  mainWindow.on('close', event => {
    event.preventDefault();
    if (closing) return;
    closing = true;
    const flush = mainWindow.webContents.executeJavaScript(
      'typeof saveProgress === "function" && saveProgress(state.player)'
    ).catch(() => {});
    Promise.race([flush, new Promise(resolve => setTimeout(resolve, 2000))])
      .finally(() => mainWindow.destroy());
  });
  await mainWindow.loadURL(origin);
}

if (app.requestSingleInstanceLock()) {
  app.on('second-instance', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });
  app.whenReady().then(openLibrary).catch(error => {
    dialog.showErrorBox('Avvio di AniMine', error.code === 'EADDRINUSE'
      ? 'La porta locale 18787 è occupata. Chiudi il programma che la usa e riapri AniMine.'
      : error.message);
    app.quit();
  });
  app.on('window-all-closed', () => { server?.close(); app.quit(); });
} else {
  app.quit();
}
