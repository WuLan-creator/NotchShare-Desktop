'use strict';
const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('notchProbe', {
  info: { platform: process.platform, sandboxed: process.sandboxed === true, electron: process.versions.electron },
  hitArea: area => ipcRenderer.send('probe:hit-area', area),
  onActivate: callback => { const listener = () => callback(); ipcRenderer.on('probe:activate', listener); return () => ipcRenderer.removeListener('probe:activate', listener); },
  animation: data => ipcRenderer.send('probe:animation', data),
  state: state => ipcRenderer.send('probe:state', state),
  metrics: frames => ipcRenderer.send('probe:metrics', frames),
  close: () => ipcRenderer.send('probe:close')
});
