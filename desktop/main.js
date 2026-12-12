'use strict';

const { app, BrowserWindow, dialog } = require('electron');
const path = require('node:path');

app.setName('AniMine');
app.setAppUserModelId('it.animine.desktop');
let mainWindow;
let server;
const windows = process.platform === 'win32';
const windowBackground = windows ? '#00000000' : '#0b0d14';
const windowRadius = 14;

// Il rosso della X nativa viene disegnato sopra il bordo CSS. Ritagliamo solo
// l'angolo in alto a destra, seguendo la curva al centro di ogni riga.
function closeButtonShape(width, height, radius) {
  const rows = [];
  for (let y = 0; y < radius; y++) {
    const dy = radius - y - 0.5;
    const inset = Math.round(radius - Math.sqrt(radius ** 2 - dy ** 2));
    rows.push({ x: 0, y, width: width - inset, height: 1 });
  }
  rows.push({ x: 0, y: radius, width, height: height - radius });
  return rows;
}

function syncWindowCorners(win) {
  let lastRadius, lastWidth, lastHeight;
  // Su Windows una finestra trasparente può restituire false da isFullScreen anche dopo l'ingresso.
  let fullscreen = false;
  const sync = () => {
    if (win.isDestroyed() || win.isMinimized()) return;
    const radius = fullscreen || win.isMaximized() || win.isSnapped() ? 0 : windowRadius;
    const [width, height] = win.getSize();
    const radiusChanged = radius !== lastRadius;
    if (!radiusChanged && (!radius || (width === lastWidth && height === lastHeight))) return;
    lastRadius = radius;
    lastWidth = width;
    lastHeight = height;
    win.setShape(radius ? closeButtonShape(width, height, radius) : []);
    if (radiusChanged) win.webContents.send('window-corners', radius);
  };
  win.webContents.on('dom-ready', () => {
    lastRadius = undefined;
    sync();
  });
  win.on('enter-full-screen', () => {
    fullscreen = true;
    sync();
  });
  win.on('leave-full-screen', () => {
    fullscreen = false;
    sync();
  });
  for (const event of ['resize', 'maximize', 'unmaximize', 'restore']) {
    win.on(event, sync);
  }

  // La barra trasparente riceve il doppio clic ma Windows può ignorare la massimizzazione.
  const WM_NCLBUTTONDBLCLK = 0x00A3;
  const HTCAPTION = 2;
  win.hookWindowMessage(WM_NCLBUTTONDBLCLK, hit => {
    if (hit.readUInt32LE(0) !== HTCAPTION || fullscreen) return;
    const maximized = win.isMaximized();
    setImmediate(() => {
      if (win.isDestroyed() || win.isMaximized() !== maximized) return;
      if (maximized) win.unmaximize();
      else win.maximize();
    });
  });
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
    ...(windows && { frame: false, transparent: true, thickFrame: true }),
    titleBarOverlay: { color: windowBackground, symbolColor: '#abb3c6', height: 36 },
    backgroundColor: windowBackground, autoHideMenuBar: true,
    icon: path.join(__dirname, 'AniMine.ico'),
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false,
      preload: path.join(__dirname, 'preload.js') },
  });
  if (windows) syncWindowCorners(mainWindow);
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
