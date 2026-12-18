const { contextBridge, ipcRenderer } = require('electron');
contextBridge.exposeInMainWorld('rolePanel', {
  read: refresh => ipcRenderer.invoke('live2d:role-panel', refresh ? 'refresh' : 'current'),
  settings: () => ipcRenderer.invoke('live2d:role-panel', 'settings'),
  usage: () => ipcRenderer.invoke('live2d:role-panel', 'usage')
});
