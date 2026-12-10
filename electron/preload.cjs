// Arayüze güvenli masaüstü köprüsü (contextIsolation açık)
const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  isDesktop: true,
  platform: process.platform,
  // Kaydet penceresi açar (path verilirse doğrudan yazar). Dönen: kaydedilen yol veya null
  saveFile: (name, data, path) => ipcRenderer.invoke('save-file', { name, data, path }),
  openProjectDialog: () => ipcRenderer.invoke('open-project-dialog'),
  readFile: (path) => ipcRenderer.invoke('read-file', path),
  saveProject: (project, path) => ipcRenderer.invoke('save-project', { project, path }),
  loadProject: (path) => ipcRenderer.invoke('load-project', path),
  // Seçilen / sürüklenen dosyanın diskteki yolu
  pathForFile: (file) => { try { return webUtils.getPathForFile(file) || null; } catch { return null; } },
  setTitle: (title) => ipcRenderer.send('set-title', title),
  onMenu: (cb) => ipcRenderer.on('menu', (_e, cmd, ...args) => cb(cmd, ...args)),
});
