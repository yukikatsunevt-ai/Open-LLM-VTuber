const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("aiko", {
  getStatus: () => ipcRenderer.invoke("aiko:get-status"),
  install: () => ipcRenderer.invoke("aiko:install"),
  launch: () => ipcRenderer.invoke("aiko:launch"),
  openDocs: () => ipcRenderer.invoke("aiko:open-docs"),
  onState: callback => ipcRenderer.on("setup-state", (_event, data) => callback(data)),
  onProgress: callback => ipcRenderer.on("setup-progress", (_event, data) => callback(data)),
  onLog: callback => ipcRenderer.on("setup-log", (_event, data) => callback(data))
});
