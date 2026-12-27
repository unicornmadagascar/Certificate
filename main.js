const { app, BrowserWindow, ipcMain, dialog } = require('electron');
const path = require('path');
const { Pool } = require('pg');
const fs = require('fs');

// Configuration de la connexion PostgreSQL
const pool = new Pool({
  user: 'votre_utilisateur',
  host: 'localhost',
  database: 'registre_citoyens',
  password: 'votre_mot_de_passe',
  port: 5432,
});

let splashWindow = null;
let mainWindow = null;
let statsWindow = null;
let registryWindow = null;

// 1. Fenêtre Splash Screen (Chargement avec le Blason)
function createSplashWindow() {
  splashWindow = new BrowserWindow({
    width: 500,
    height: 420,
    frame: false,          // Supprime la barre de titre Windows
    transparent: true,     // Permet d'avoir des coins arrondis parfaits
    center: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  splashWindow.loadFile('splash.html');

  // Après 3 secondes, fermeture du Splash Screen et ouverture de la fenêtre principale
  setTimeout(() => {
    if (splashWindow && !splashWindow.isDestroyed()) {
      splashWindow.close();
    }
    createMainWindow();
  }, 3000);
}

// 2. Fenêtre Principale (Formulaire & Impression PDF)
function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true
    }
  });
  mainWindow.loadFile('index.html');
  mainWindow.on('closed', () => { mainWindow = null; });
}

// 3. Fenêtre du Tableau de bord Statistique
function createStatsWindow() {
  if (statsWindow) { statsWindow.focus(); return; }
  statsWindow = new BrowserWindow({
    width: 900,
    height: 600,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true
    }
  });
  statsWindow.loadFile('stats.html');
  statsWindow.on('closed', () => { statsWindow = null; });
}

// 4. Fenêtre du Registre (Tableau, Filtres, Recherche, Dates, Suppression)
function createRegistryWindow() {
  if (registryWindow) { registryWindow.focus(); return; }
  registryWindow = new BrowserWindow({
    width: 1300,
    height: 800,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true
    }
  });
  registryWindow.loadFile('registry.html');
  registryWindow.on('closed', () => { registryWindow = null; });
}

// Démarrage de l'application avec le Splash Screen
app.whenReady().then(() => {
  createSplashWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createSplashWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// Événements IPC pour la navigation entre fenêtres
ipcMain.on('open-stats-window', () => createStatsWindow());
ipcMain.on('open-registry-window', () => createRegistryWindow());

// Notifier toutes les fenêtres ouvertes lors d'un changement (CRUD)
function notifyAllWindows(channel, data) {
  if (registryWindow && !registryWindow.isDestroyed()) registryWindow.webContents.send(channel, data);
  if (statsWindow && !statsWindow.isDestroyed()) statsWindow.webContents.send(channel, data);
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, data);
}

// ==========================================
// GESTIONNAIRES IPC (PostgreSQL)
// ==========================================

// 1. Enregistrer un nouveau citoyen
ipcMain.handle('db:save-citoyen', async (event, data) => {
  try {
    const query = `
      INSERT INTO citoyens (crnum, nom, sexe, matrimoniale, age, datenais, lieunais, pere, mere, cin, cincal, residence, date_enregistrement)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, NOW())
      RETURNING id;
    `;
    const values = [
      data.crnum, data.nom, data.sexe, data.matrimoniale,
      data.age ? parseInt(data.age, 10) : null,
      data.datenais, data.lieunais, data.pere, data.mere,
      data.cin, data.cincal, data.residence
    ];
    
    const result = await pool.query(query, values);
    notifyAllWindows('refresh-data');
    return { success: true, id: result.rows[0].id };
  } catch (error) {
    console.error('Erreur insertion DB :', error);
    return { success: false, error: error.message };
  }
});

// 2. Récupérer la liste des citoyens (avec filtres texte et dates)
ipcMain.handle('db:get-citoyens', async (event, { searchFilter, startDate, endDate }) => {
  try {
    let query = 'SELECT * FROM citoyens WHERE 1=1';
    let values = [];
    let paramIndex = 1;
    
    if (searchFilter && searchFilter.trim() !== '') {
      query += ` AND (nom ILIKE $${paramIndex} OR cin ILIKE $${paramIndex} OR crnum ILIKE $${paramIndex})`;
      values.push(`%${searchFilter}%`);
      paramIndex++;
    }

    if (startDate) {
      query += ` AND date_enregistrement >= $${paramIndex}`;
      values.push(startDate);
      paramIndex++;
    }

    if (endDate) {
      query += ` AND date_enregistrement <= $${paramIndex}::timestamp + interval '1 day' - interval '1 second'`;
      values.push(endDate);
      paramIndex++;
    }

    query += ' ORDER BY id DESC';

    const result = await pool.query(query, values);
    return { success: true, data: result.rows };
  } catch (error) {
    console.error('Erreur lecture DB :', error);
    return { success: false, error: error.message };
  }
});

// 3. Mettre à jour un citoyen
ipcMain.handle('db:update-citoyen', async (event, { id, data }) => {
  try {
    const query = `
      UPDATE citoyens 
      SET crnum = $1, nom = $2, sexe = $3, matrimoniale = $4, age = $5, 
          datenais = $6, lieunais = $7, pere = $8, mere = $9, cin = $10, cincal = $11, residence = $12
      WHERE id = $13
      RETURNING id;
    `;
    const values = [
      data.crnum, data.nom, data.sexe, data.matrimoniale,
      data.age ? parseInt(data.age, 10) : null,
      data.datenais, data.lieunais, data.pere, data.mere,
      data.cin, data.cincal, data.residence, id
    ];
    
    const result = await pool.query(query, values);
    notifyAllWindows('refresh-data');
    return { success: true, id: result.rows[0].id };
  } catch (error) {
    console.error('Erreur mise à jour DB :', error);
    return { success: false, error: error.message };
  }
});

// 4. Supprimer un citoyen
ipcMain.handle('db:delete-citoyen', async (event, id) => {
  try {
    const result = await pool.query('DELETE FROM citoyens WHERE id = $1 RETURNING id;', [id]);
    notifyAllWindows('refresh-data');
    return { success: true, id: result.rows[0].id };
  } catch (error) {
    console.error('Erreur suppression DB :', error);
    return { success: false, error: error.message };
  }
});

// 5. Obtenir les statistiques filtrées par mois et année
ipcMain.handle('db:get-stats', async (event, { month, year }) => {
  try {
    const totalQuery = await pool.query('SELECT COUNT(*) FROM citoyens;');
    const totalCitoyens = parseInt(totalQuery.rows[0].count, 10);

    const filteredQuery = await pool.query(`
      SELECT COUNT(*) FROM citoyens 
      WHERE EXTRACT(MONTH FROM date_enregistrement) = $1 
        AND EXTRACT(YEAR FROM date_enregistrement) = $2;
    `, [month, year]);
    const periodeCitoyens = parseInt(filteredQuery.rows[0].count, 10);

    const lastQuery = await pool.query('SELECT MAX(date_enregistrement) FROM citoyens;');
    const dernierEnregistrement = lastQuery.rows[0].max;

    return {
      success: true,
      stats: {
        totalCitoyens,
        periodeCitoyens,
        dernierEnregistrement: dernierEnregistrement ? new Date(dernierEnregistrement).toLocaleDateString('fr-FR') : 'Aucun'
      }
    };
  } catch (error) {
    console.error('Erreur stats DB :', error);
    return { success: false, error: error.message };
  }
});

// 6. Exporter le registre au format CSV (Excel)
ipcMain.handle('db:export-csv', async () => {
  try {
    const result = await pool.query('SELECT * FROM citoyens ORDER BY id ASC');
    const rows = result.rows;

    if (rows.length === 0) {
      return { success: false, error: "Aucune donnée à exporter." };
    }

    const { filePath } = await dialog.showSaveDialog({
      title: 'Exporter le Registre des Citoyens',
      defaultPath: `registre_citoyens_${new Date().toISOString().slice(0,10)}.csv`,
      filters: [{ name: 'Fichiers CSV', extensions: ['csv'] }]
    });

    if (!filePath) {
      return { success: false, cancelled: true };
    }

    const headers = ['ID', 'CR N°', 'Nom et Prénom', 'Sexe', 'Matrimoniale', 'Âge', 'Date Naissance', 'Lieu Naissance', 'Père', 'Mère', 'CIN', 'Délivré Le/A', 'Adresse Résidentielle', 'Date Enregistrement'];
    
    let csvContent = '\uFEFF'; // BOM UTF-8 pour Excel
    csvContent += headers.join(';') + '\n';

    rows.forEach(row => {
      const line = [
        row.id,
        `"${(row.crnum || '').replace(/"/g, '""')}"`,
        `"${(row.nom || '').replace(/"/g, '""')}"`,
        `"${(row.sexe || '').replace(/"/g, '""')}"`,
        `"${(row.matrimoniale || '').replace(/"/g, '""')}"`,
        row.age || '',
        `"${(row.datenais || '').replace(/"/g, '""')}"`,
        `"${(row.lieunais || '').replace(/"/g, '""')}"`,
        `"${(row.pere || '').replace(/"/g, '""')}"`,
        `"${(row.mere || '').replace(/"/g, '""')}"`,
        `"${(row.cin || '').replace(/"/g, '""')}"`,
        `"${(row.cincal || '').replace(/"/g, '""')}"`,
        `"${(row.residence || '').replace(/"/g, '""')}"`,
        `"${new Date(row.date_enregistrement).toLocaleDateString('fr-FR')}"`
      ];
      csvContent += line.join(';') + '\n';
    });

    fs.writeFileSync(filePath, csvContent, 'utf8');
    return { success: true, filePath };

  } catch (error) {
    console.error('Erreur export CSV :', error);
    return { success: false, error: error.message };
  }
});