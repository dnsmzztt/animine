'use strict';

const { ipcRenderer } = require('electron');

ipcRenderer.on('window-corners', (_event, rounded) => {
  document.documentElement.classList.toggle('window-rounded', rounded);
});
