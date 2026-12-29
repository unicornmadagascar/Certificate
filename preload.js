const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  printPDF: () => ipcRenderer.send('print-pdf'),
  exportCertificatePDF: (citoyenData) => ipcRenderer.invoke('pdf:export-certificate', citoyenData),
  saveCitoyen: (data) => ipcRenderer.invoke('db:save-citoyen', data),
  getCitoyens: (params) => ipcRenderer.invoke('db:get-citoyens', params),
  updateCitoyen: (id, data) => ipcRenderer.invoke('db:update-citoyen', { id, data }),
  deleteCitoyen: (id) => ipcRenderer.invoke('db:delete-citoyen', id),
  getStats: (month, year, filters = {}) =>
    ipcRenderer.invoke('db:get-stats', { month, year, ...filters }),
  exportCSV: () => ipcRenderer.invoke('db:export-csv'),
  openStats: () => ipcRenderer.send('open-stats-window'),
  openRegistry: () => ipcRenderer.send('open-registry-window'),
  onRefresh: (callback) => ipcRenderer.on('refresh-data', (event, ...args) => callback(...args)),
});