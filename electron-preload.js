const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("hubbDesktop", Object.freeze({
  getWindowSources: () => ipcRenderer.invoke("hubb:get-window-sources")
}));
