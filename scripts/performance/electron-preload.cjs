const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('lumaLab', { invoke: (command, payload) => ipcRenderer.invoke('lab', command, payload) })
