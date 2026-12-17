'use strict';

const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame && process.argv.includes('--animine-updates')) {
  contextBridge.exposeInMainWorld('aniMineUpdates', {
    status: () => ipcRenderer.invoke('updates:status'),
    check: () => ipcRenderer.invoke('updates:check'),
    download: () => ipcRenderer.invoke('updates:download'),
    install: () => ipcRenderer.invoke('updates:install'),
    onStatus(callback) {
      const receive = (_event, state) => callback(state);
      ipcRenderer.on('updates:state', receive);
      return () => ipcRenderer.removeListener('updates:state', receive);
    },
  });
}

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('aniMineDesktop', {
    chooseDownloadFolder: () => ipcRenderer.invoke('downloads:choose-folder'),
  });
}

ipcRenderer.on('window-corners', (_event, radius) => {
  const root = document.documentElement;
  root.style.setProperty('--window-radius', `${radius}px`);
  root.classList.toggle('window-rounded', radius > 0);
});
