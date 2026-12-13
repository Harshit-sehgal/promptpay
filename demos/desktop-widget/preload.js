const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('ateva', {
  onTick: (fn) => {
    const handler = (_e, data) => fn(data);
    ipcRenderer.on('tick', handler);
    return () => ipcRenderer.removeListener('tick', handler);
  },
  hide: () => ipcRenderer.send('hide'),
  info: () => ipcRenderer.invoke('info'),
});
