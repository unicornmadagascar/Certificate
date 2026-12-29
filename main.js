const { app, BrowserWindow, Menu, ipcMain, dialog } = require('electron');
const path = require('path');
const { Pool } = require('pg');
const fs = require('fs');

// Chargement explicite du fichier .env à la racine du projet
require('dotenv').config({ path: path.join(__dirname, '.env') });

// Configuration de la connexion PostgreSQL via .env (avec valeurs de repli locales)
const pool = new Pool({
  user: process.env.DB_USER || 'postgres',
  host: process.env.DB_HOST || 'localhost',
  database: process.env.DB_NAME || 'registre_citoyens',
  password: process.env.DB_PASSWORD || '',
  port: parseInt(process.env.DB_PORT || '5432', 10),
});

pool.on('error', (err) => {
  console.error('Erreur inattendue du pool PostgreSQL :', err);
});

let splashWindow = null;
let mainWindow = null;
let statsWindow = null;
let registryWindow = null;

// 1. Fenêtre Splash Screen (Chargement avec le Blason)
function createSplashWindow() {
  splashWindow = new BrowserWindow({
    width: 520,
    height: 470,
    frame: false,
    transparent: true,
    center: true,
    autoHideMenuBar: true,
    menuBarVisible: false,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  splashWindow.loadFile('splash.html');
  splashWindow.on('closed', () => {
    splashWindow = null;
  });

  setTimeout(() => {
    if (splashWindow && !splashWindow.isDestroyed()) {
      splashWindow.close();
    }
    if (!mainWindow || mainWindow.isDestroyed()) {
      createMainWindow();
    }
  }, 9000);
}

// 2. Fenêtre Principale (Formulaire & Impression PDF)
function createMainWindow() {
  mainWindow = new BrowserWindow({
    width: 1400,
    height: 900,
    autoHideMenuBar: true,
    menuBarVisible: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
    },
  });
  mainWindow.loadFile('index.html');
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

// 3. Fenêtre du Tableau de bord Statistique
function createStatsWindow() {
  if (statsWindow && !statsWindow.isDestroyed()) {
    statsWindow.focus();
    return;
  }

  statsWindow = new BrowserWindow({
    width: 1100,
    height: 760,
    autoHideMenuBar: true,
    menuBarVisible: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
    },
  });
  statsWindow.loadFile('stats.html');
  statsWindow.on('closed', () => {
    statsWindow = null;
  });
}

// 4. Fenêtre du Registre (Tableau, Filtres, Recherche, Dates, Suppression)
function createRegistryWindow() {
  if (registryWindow && !registryWindow.isDestroyed()) {
    registryWindow.focus();
    return;
  }

  registryWindow = new BrowserWindow({
    width: 1300,
    height: 800,
    autoHideMenuBar: true,
    menuBarVisible: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
    },
  });

  registryWindow.webContents.on('did-fail-load', (event, errorCode, errorDescription) => {
    console.error('Échec chargement registry.html :', errorCode, errorDescription);
  });

  registryWindow.loadFile('registry.html');
  registryWindow.on('closed', () => {
    registryWindow = null;
  });
}

// Démarrage de l'application avec le Splash Screen
app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  createSplashWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createSplashWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', async () => {
  try {
    await pool.end();
  } catch (err) {
    console.error('Erreur fermeture pool PostgreSQL :', err);
  }
});

// Événements IPC pour la navigation entre fenêtres
ipcMain.on('open-stats-window', () => {
  console.log('IPC reçu : open-stats-window');
  createStatsWindow();
});

ipcMain.on('open-registry-window', () => {
  console.log('IPC reçu : open-registry-window');
  createRegistryWindow();
});

// Impression PDF de la fenêtre émettrice (ou fenêtre principale)
ipcMain.on('print-pdf', (event) => {
  const win = BrowserWindow.fromWebContents(event.sender) || mainWindow;
  if (!win || win.isDestroyed()) return;

  win.webContents.print({ silent: false, printBackground: true }, (success, failureReason) => {
    if (!success) {
      console.error('Échec impression PDF :', failureReason);
    }
  });
});

// Notifier toutes les fenêtres ouvertes lors d'un changement (CRUD)
function notifyAllWindows(channel, data) {
  if (registryWindow && !registryWindow.isDestroyed()) registryWindow.webContents.send(channel, data);
  if (statsWindow && !statsWindow.isDestroyed()) statsWindow.webContents.send(channel, data);
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, data);
}

// Helper : construction des clauses SQL pour les filtres sexe & tranche d'âge
function buildDemographicFilters(sexe, ageGroup, values = []) {
  const clauses = [];

  if (sexe && ['M', 'F'].includes(String(sexe).toUpperCase())) {
    values.push(String(sexe).toUpperCase());
    clauses.push(`UPPER(TRIM(sexe)) = $${values.length}`);
  }

  if (ageGroup === 'CHILDREN') {
    clauses.push('age IS NOT NULL AND age BETWEEN 0 AND 14');
  } else if (ageGroup === 'YOUTH') {
    clauses.push('age IS NOT NULL AND age BETWEEN 15 AND 35');
  } else if (ageGroup === 'ADULTS') {
    clauses.push('age IS NOT NULL AND age >= 36');
  }

  return {
    sql: clauses.length ? ` AND ${clauses.join(' AND ')}` : '',
    values,
  };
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
    const parsedAge = data.age !== undefined && data.age !== null && String(data.age).trim() !== ''
      ? parseInt(data.age, 10)
      : null;

    const values = [
      data.crnum,
      data.nom,
      data.sexe,
      data.matrimoniale,
      Number.isNaN(parsedAge) ? null : parsedAge,
      data.datenais,
      data.lieunais,
      data.pere,
      data.mere,
      data.cin,
      data.cincal,
      data.residence,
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
ipcMain.handle('db:get-citoyens', async (event, { searchFilter, startDate, endDate } = {}) => {
  try {
    let query = 'SELECT * FROM citoyens WHERE 1=1';
    const values = [];
    let paramIndex = 1;

    if (searchFilter && searchFilter.trim() !== '') {
      query += ` AND (nom ILIKE $${paramIndex} OR cin ILIKE $${paramIndex} OR crnum ILIKE $${paramIndex})`;
      values.push(`%${searchFilter.trim()}%`);
      paramIndex++;
    }

    if (startDate) {
      query += ` AND date_enregistrement >= $${paramIndex}::date`;
      values.push(startDate);
      paramIndex++;
    }

    if (endDate) {
      query += ` AND date_enregistrement < ($${paramIndex}::date + interval '1 day')`;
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
    const citizenId = parseInt(id, 10);
    if (!Number.isInteger(citizenId) || citizenId <= 0) {
      return { success: false, error: 'Identifiant citoyen invalide.' };
    }

    const query = `
      UPDATE citoyens
      SET crnum = $1, nom = $2, sexe = $3, matrimoniale = $4, age = $5,
          datenais = $6, lieunais = $7, pere = $8, mere = $9, cin = $10, cincal = $11, residence = $12
      WHERE id = $13
      RETURNING id;
    `;
    const parsedAge = data.age !== undefined && data.age !== null && String(data.age).trim() !== ''
      ? parseInt(data.age, 10)
      : null;

    const values = [
      data.crnum,
      data.nom,
      data.sexe,
      data.matrimoniale,
      Number.isNaN(parsedAge) ? null : parsedAge,
      data.datenais,
      data.lieunais,
      data.pere,
      data.mere,
      data.cin,
      data.cincal,
      data.residence,
      citizenId,
    ];

    const result = await pool.query(query, values);
    if (result.rows.length === 0) {
      return { success: false, error: 'Citoyen introuvable.' };
    }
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
    const citizenId = parseInt(id, 10);
    if (!Number.isInteger(citizenId) || citizenId <= 0) {
      return { success: false, error: 'Identifiant citoyen invalide.' };
    }

    const result = await pool.query('DELETE FROM citoyens WHERE id = $1 RETURNING id;', [citizenId]);
    if (result.rows.length === 0) {
      return { success: false, error: 'Citoyen introuvable.' };
    }
    notifyAllWindows('refresh-data');
    return { success: true, id: result.rows[0].id };
  } catch (error) {
    console.error('Erreur suppression DB :', error);
    return { success: false, error: error.message };
  }
});

// 5. Obtenir les statistiques filtrées par mois, année, sexe et tranche d'âge + série quotidienne
ipcMain.handle('db:get-stats', async (event, { month, year, sexe = 'ALL', ageGroup = 'ALL' } = {}) => {
  try {
    const monthInt = parseInt(month, 10);
    const yearInt = parseInt(year, 10);

    const demoTotal = buildDemographicFilters(sexe, ageGroup, []);
    const totalQuery = await pool.query(
      `SELECT COUNT(*) FROM citoyens WHERE 1=1${demoTotal.sql};`,
      demoTotal.values
    );
    const totalCitoyens = parseInt(totalQuery.rows[0].count, 10);

    const periodValues = [monthInt, yearInt];
    const demoPeriod = buildDemographicFilters(sexe, ageGroup, periodValues);
    const filteredQuery = await pool.query(
      `
      SELECT COUNT(*) FROM citoyens
      WHERE EXTRACT(MONTH FROM date_enregistrement) = $1
        AND EXTRACT(YEAR FROM date_enregistrement) = $2${demoPeriod.sql};
    `,
      demoPeriod.values
    );
    const periodeCitoyens = parseInt(filteredQuery.rows[0].count, 10);

    const dailyValues = [monthInt, yearInt];
    const demoDaily = buildDemographicFilters(sexe, ageGroup, dailyValues);
    const dailyQuery = await pool.query(
      `
      SELECT EXTRACT(DAY FROM date_enregistrement)::int AS day, COUNT(*)::int AS count
      FROM citoyens
      WHERE EXTRACT(MONTH FROM date_enregistrement) = $1
        AND EXTRACT(YEAR FROM date_enregistrement) = $2${demoDaily.sql}
      GROUP BY day
      ORDER BY day ASC;
    `,
      demoDaily.values
    );

    const demoLast = buildDemographicFilters(sexe, ageGroup, []);
    const lastQuery = await pool.query(
      `SELECT MAX(date_enregistrement) AS max FROM citoyens WHERE 1=1${demoLast.sql};`,
      demoLast.values
    );
    const dernierEnregistrement = lastQuery.rows[0].max;

    return {
      success: true,
      stats: {
        totalCitoyens,
        periodeCitoyens,
        dernierEnregistrement: dernierEnregistrement
          ? new Date(dernierEnregistrement).toLocaleDateString('fr-FR')
          : 'Aucun',
        dailySeries: dailyQuery.rows,
      },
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
      return { success: false, error: 'Aucune donnée à exporter.' };
    }

    const { filePath } = await dialog.showSaveDialog({
      title: 'Exporter le Registre des Citoyens',
      defaultPath: `registre_citoyens_${new Date().toISOString().slice(0, 10)}.csv`,
      filters: [{ name: 'Fichiers CSV', extensions: ['csv'] }],
    });

    if (!filePath) {
      return { success: false, cancelled: true };
    }

    const headers = [
      'ID', 'CR N°', 'Nom et Prénom', 'Sexe', 'Matrimoniale', 'Âge',
      'Date Naissance', 'Lieu Naissance', 'Père', 'Mère', 'CIN',
      'Délivré Le/A', 'Adresse Résidentielle', 'Date Enregistrement',
    ];

    let csvContent = '\uFEFF';
    csvContent += headers.join(';') + '\n';

    rows.forEach((row) => {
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
        `"${new Date(row.date_enregistrement).toLocaleDateString('fr-FR')}"`,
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