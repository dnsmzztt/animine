'use strict';

const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame && process.argv.includes('--anymine-catalog')) {
  contextBridge.exposeInMainWorld('anyViewer', {
    details: item => ipcRenderer.invoke('viewer:details', item),
    latest: item => ipcRenderer.invoke('viewer:latest', item),
    download: selection => ipcRenderer.invoke('viewer:download', selection),
    play: selection => ipcRenderer.invoke('viewer:play', selection),
    control: command => ipcRenderer.invoke('viewer:control', command),
    fullscreen: enabled => ipcRenderer.invoke('viewer:fullscreen', enabled),
    onCatalogOrigin: callback => { ipcRenderer.on('viewer:catalog-origin', (_event, origin) => callback(origin)); },
    onFullscreen: callback => { ipcRenderer.on('viewer:fullscreen', (_event, enabled) => callback(enabled)); },
    stop: options => ipcRenderer.invoke('viewer:stop', options),
    resize: bounds => ipcRenderer.send('viewer:resize', bounds),
    listen: callback => { ipcRenderer.on('viewer:state', (_event, data) => callback(data)); },
  });
}

if (process.isMainFrame && process.argv.includes('--anymine-updates')) {
  contextBridge.exposeInMainWorld('anyMineUpdates', {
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
  contextBridge.exposeInMainWorld('anyMineDesktop', {
    chooseDownloadFolder: () => ipcRenderer.invoke('downloads:choose-folder'),
  });
}

ipcRenderer.on('window-corners', (_event, radius) => {
  const root = document.documentElement;
  root.style.setProperty('--window-radius', `${radius}px`);
  root.classList.toggle('window-rounded', radius > 0);
});
