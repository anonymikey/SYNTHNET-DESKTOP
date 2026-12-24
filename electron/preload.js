'use strict';

// Small, fixed bridge between the dashboard page and the SYNTHNET desktop app.
// The page can only ask the main process to run approved actions. It gets no Node access.

const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('synthDesktop', {
  available: true,
  getState: () => ipcRenderer.invoke('synthnet-desktop-state'),
  run: (action) => ipcRenderer.invoke('synthnet-desktop-action', typeof action === 'string' ? action : ''),
  onStateChange: (callback) => {
    if (typeof callback !== 'function') return () => {};
    const listener = (_event, state) => { try { callback(state); } catch { /* page listener error */ } };
    ipcRenderer.on('synthnet-desktop-state-changed', listener);
    return () => ipcRenderer.removeListener('synthnet-desktop-state-changed', listener);
  }
});
