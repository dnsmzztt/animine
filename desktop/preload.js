'use strict';

const { ipcRenderer } = require('electron');

ipcRenderer.on('window-corners', (_event, radius) => {
  const root = document.documentElement;
  root.style.setProperty('--window-radius', `${radius}px`);
  root.classList.toggle('window-rounded', radius > 0);
});
