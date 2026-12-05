// The desktop app's bridge to the page (src/ui/openFile.ts). CommonJS: a sandboxed preload can't be an ES module.
// Only the native Open dialog goes through it; everything else is the page and its /api server.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('sheDesktop', {
  /** Native Open dialog for a .vmf, starting in `defaultPath` when it is a folder that exists. */
  openVmf: (defaultPath) => ipcRenderer.invoke('she:open-vmf', typeof defaultPath === 'string' ? defaultPath : null),
});
