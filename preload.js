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
  openMap: () => ipcRenderer.send('open-map-window'),
  onRefresh: (callback) => {
    ipcRenderer.removeAllListeners('refresh-data');
    ipcRenderer.on('refresh-data', (event, ...args) => callback(...args));
  },

  // Licence hors ligne (.lic & code AMBO-...)
  getLicenseStatus: () => ipcRenderer.invoke('license:status'),
  importLicenseFile: () => ipcRenderer.invoke('license:import-file'),
  activateOfflineCode: (code) => ipcRenderer.invoke('license:activate-code', code),
  onLicenseUpdated: (callback) => {
    ipcRenderer.removeAllListeners('license-updated');
    ipcRenderer.on('license-updated', (event, status) => callback(status));
  },
});