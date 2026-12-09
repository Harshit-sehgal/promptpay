const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ateva', {
  onTick: (fn) => ipcRenderer.on('tick', (_e, data) => fn(data)),
  hide: () => ipcRenderer.send('hide'),
  info: () => ipcRenderer.invoke('info'),
});
