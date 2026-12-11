'use strict';

const { app, BrowserWindow, dialog } = require('electron');
const path = require('node:path');

app.setName('AniMine');
app.setAppUserModelId('it.animine.desktop');
let mainWindow;
let server;
const windowBackground = '#0b0d14';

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
    titleBarStyle: 'hidden', roundedCorners: true,
    titleBarOverlay: { color: windowBackground, symbolColor: '#abb3c6', height: 36 },
    backgroundColor: windowBackground, autoHideMenuBar: true,
    icon: path.join(__dirname, 'AniMine.ico'),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
  });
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
