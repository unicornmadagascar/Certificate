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

// Helper : échappement HTML pour le rendu PDF
function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

// Helper : lecture d'une image locale en data URI (base64) pour fiabiliser printToPDF
function getImageDataUri(fileName) {
  try {
    const fullPath = path.join(__dirname, fileName);
    if (!fs.existsSync(fullPath)) return '';
    const ext = path.extname(fileName).toLowerCase().replace('.', '');
    const mime = ext === 'jpg' || ext === 'jpeg' ? 'image/jpeg' : `image/${ext || 'png'}`;
    const base64 = fs.readFileSync(fullPath).toString('base64');
    return `data:${mime};base64,${base64}`;
  } catch (err) {
    console.warn(`Image introuvable pour le PDF (${fileName}) :`, err.message);
    return '';
  }
}

// Helper : construction du HTML A4 du certificat de résidence (sans cadre noir, écriture manuscrite noire non grasse)
function buildCertificateHtml(c) {
  const certDate = new Date().toLocaleDateString('fr-FR');
  const ageText = c.age !== null && c.age !== undefined && String(c.age).trim() !== ''
    ? escapeHtml(c.age)
    : '...';

  const qrUri = getImageDataUri('qrAmbohibao.png');
  const emblemUri = getImageDataUri('RebolikaMadagasikara.png');
  const logoUri = getImageDataUri('logo.png');

  return `<!DOCTYPE html>
<html lang="fr">
<head>
  <meta charset="UTF-8">
  <style>
    @page { size: A4 portrait; margin: 12mm; }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif;
      color: #0f172a;
      background: #ffffff;
    }
    .certificate {
      border: none;
      padding: 16px 20px;
      font-size: 12px;
      line-height: 1.5;
    }
    .cert-banner {
      display: grid;
      grid-template-columns: 86px 1fr 86px;
      align-items: flex-start;
      gap: 12px;
      margin-bottom: 10px;
      text-align: center;
    }
    .cert-side-col { display: flex; justify-content: center; }
    .cert-qr-img { width: 68px; height: 68px; object-fit: contain; padding: 2px; }
    .cert-logo-img { width: 68px; height: 68px; object-fit: contain; }
    .cert-center-col { display: flex; flex-direction: column; align-items: center; gap: 2px; }
    .cert-republic-emblem { width: 96px; height: 64px; object-fit: contain; margin-bottom: 3px; }
    .cert-rep-title { font-size: 14px; font-weight: 800; text-transform: uppercase; letter-spacing: 0.8px; }
    .cert-rep-motto { font-size: 9.5px; font-weight: 700; text-transform: uppercase; letter-spacing: 0.6px; color: #334155; }
    .cert-meta-row { display: flex; justify-content: space-between; font-size: 10px; margin-bottom: 12px; }
    .cert-mg-bold { font-weight: 800; text-transform: uppercase; color: #0f172a; }
    .cert-fr-sub { display: block; font-size: 9.5px; text-transform: uppercase; letter-spacing: 0.4px; color: #334155; }
    .cert-title-wrap { text-align: center; margin: 12px 0 16px; }
    .cert-title-mg { font-size: 16px; font-weight: 800; text-transform: uppercase; text-decoration: underline; }
    .cert-title-fr { font-size: 10.5px; letter-spacing: 0.8px; color: #334155; margin-top: 2px; }
    .cert-field-row { margin-bottom: 12px; }
    .cert-val {
        color: #1d4ed8;
        font-family: 'Segoe Script', 'Bradley Hand', 'Brush Script MT', cursive;
        font-weight: 400;
        font-size: 13.5px;
     }
    .line {
        border-bottom: 1px dotted #0f172a;
        display: inline-block;
        min-height: 18px;
        padding: 0 4px;
        color: #1d4ed8;
        font-family: 'Segoe Script', 'Bradley Hand', 'Brush Script MT', cursive;
        font-weight: 400;
        font-size: 13.5px;
     }
    .cert-footer {
      margin-top: 28px;
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      font-size: 10.5px;
    }
  </style>
</head>
<body>
  <div class="certificate">
    <div class="cert-banner">
      <div class="cert-side-col">${qrUri ? `<img src="${qrUri}" alt="QR" class="cert-qr-img">` : ''}</div>
      <div class="cert-center-col">
        ${emblemUri ? `<img src="${emblemUri}" alt="Emblème" class="cert-republic-emblem">` : ''}
        <div class="cert-rep-title">REPOBLIKAN'I MADAGASIKARA</div>
        <div class="cert-rep-motto">FITIAVANA - TANINDRAZANA - FANDROSOANA</div>
      </div>
      <div class="cert-side-col">${logoUri ? `<img src="${logoUri}" alt="Blason" class="cert-logo-img">` : ''}</div>
    </div>

    <div class="cert-meta-row">
      <div>
        <span class="cert-mg-bold">FARITRA ANALAMANGA | DISTRIKA AMBOHIDRATRIMO</span>
        <span class="cert-fr-sub">REGION ANALAMANGA • DISTRICT AMBOHIDRATRIMO</span>
        <span class="cert-mg-bold" style="margin-top:4px;display:inline-block;">KAOMININA ANTEHIROKA • FOKONTANY AMBOHIBAO</span>
        <span class="cert-fr-sub">COMMUNE ANTEHIROKA • FOKONTANY AMBOHIBAO</span>
      </div>
      <div style="text-align:right;">
        <span class="cert-mg-bold">CR N° : <span class="cert-val">${escapeHtml(c.crnum || '...')}</span></span>
        <span class="cert-fr-sub">N° CERTIFICAT</span>
      </div>
    </div>

    <div class="cert-title-wrap">
      <div class="cert-title-mg">FANAMARINAM-PONENANA</div>
      <div class="cert-title-fr">CERTIFICAT DE RESIDENCE</div>
    </div>

    <div class="cert-body">
      <div class="cert-field-row">
        <span class="cert-mg-bold">NY SEFO FOKONTANY DIA MANAMARINA FA :</span>
        <span class="cert-fr-sub">LE CHEF FOKONTANY CERTIFIE QUE :</span>
      </div>
      <div class="cert-field-row">
        <span class="cert-mg-bold">ATOA, RTOA :</span>
        <span class="line" style="width:50%;">${escapeHtml(c.nom || '...')}</span>
        (<span class="cert-val">${escapeHtml(c.sexe || 'M')}</span>) -
        <span class="cert-val">${escapeHtml(c.matrimoniale || 'Célibataire')}</span>
        <span class="cert-fr-sub">MR, MME, MLLE / NOM ET PRENOMS</span>
      </div>
      <div class="cert-field-row">
        <span class="cert-mg-bold">TERAKA TAMIN'NY :</span>
        <span class="line" style="width:22%;">${escapeHtml(c.datenais || '...')}</span>
        (<span class="cert-mg-bold">ÂGE :</span> <span class="cert-val">${ageText}</span> ANS)
        <span class="cert-mg-bold">TAO :</span>
        <span class="line" style="width:24%;">${escapeHtml(c.lieunais || '...')}</span>
        <span class="cert-fr-sub">NE(E) LE / LIEU DE NAISSANCE</span>
      </div>
      <div class="cert-field-row">
        <span class="cert-mg-bold">ZANAKI' :</span>
        <span class="line" style="width:74%;">${escapeHtml(c.pere || '...')}</span>
        <span class="cert-fr-sub">FILS / FILLE DE (PERE)</span>
      </div>
      <div class="cert-field-row">
        <span class="cert-mg-bold">SY :</span>
        <span class="line" style="width:79%;">${escapeHtml(c.mere || '...')}</span>
        <span class="cert-fr-sub">ET DE (MERE)</span>
      </div>
      <div class="cert-field-row">
        <span class="cert-mg-bold">KARATRA CIN N° :</span>
        <span class="line" style="width:24%;">${escapeHtml(c.cin || '...')}</span>
        <span class="cert-mg-bold">NATAO NY :</span>
        <span class="line" style="width:34%;">${escapeHtml(c.cincal || '...')}</span>
        <span class="cert-fr-sub">CARTE NATIONALE D'IDENTITE • DELIVREE LE / A</span>
      </div>
      <div class="cert-field-row">
        <span class="cert-mg-bold">RESIDE ACTUELLEMENT A :</span>
        <span class="line" style="width:56%;">${escapeHtml(c.residence || '...')}</span>
        <span class="cert-fr-sub">ADRESSE RESIDENTIELLE</span>
      </div>
    </div>

    <div class="cert-footer">
      <div>
        <span class="cert-mg-bold">DUPLICATA DU : <span class="line" style="width:110px;"></span></span>
        <span class="cert-fr-sub">DUPLICATA EN DATE DU</span>
      </div>
      <div style="text-align:right;">
        <span class="cert-mg-bold">FAIT A AMBOHIBAO, LE <span class="cert-val">${certDate}</span></span>
        <span class="cert-fr-sub">FAIT A AMBOHIBAO</span>
        <div class="cert-mg-bold" style="margin-top:16px;">NY SEFO FOKONTANY</div>
        <span class="cert-fr-sub">LE CHEF FOKONTANY</span>
      </div>
    </div>
  </div>
</body>
</html>`;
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
// GESTIONNAIRES IPC (PostgreSQL & PDF)
// ==========================================

// Générer et enregistrer le certificat de résidence en PDF A4
ipcMain.handle('pdf:export-certificate', async (event, citoyenData) => {
  let pdfWin = null;
  try {
    const safeName = String(citoyenData?.nom || 'certificat')
      .trim()
      .replace(/[^a-zA-Z0-9_-]+/g, '_');
    const crPart = citoyenData?.crnum ? `_${String(citoyenData.crnum).trim()}` : '';

    const parentWin = BrowserWindow.fromWebContents(event.sender) || mainWindow;
    const { filePath } = await dialog.showSaveDialog(parentWin, {
      title: 'Enregistrer le Certificat de Résidence (PDF)',
      defaultPath: `certificat${crPart}_${safeName}.pdf`,
      filters: [{ name: 'Fichiers PDF', extensions: ['pdf'] }],
    });

    if (!filePath) {
      return { success: false, cancelled: true };
    }

    pdfWin = new BrowserWindow({
      show: false,
      webPreferences: { sandbox: false },
    });

    const html = buildCertificateHtml(citoyenData || {});
    await pdfWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
    await pdfWin.webContents.executeJavaScript(`
      Promise.all(
        Array.from(document.images).map((img) =>
          img.complete ? Promise.resolve() : new Promise((res) => {
            img.onload = res;
            img.onerror = res;
          })
        )
      );
    `);

    const pdfBuffer = await pdfWin.webContents.printToPDF({
      pageSize: 'A4',
      printBackground: true,
      margins: { marginType: 'none' },
    });

    fs.writeFileSync(filePath, pdfBuffer);
    return { success: true, filePath };
  } catch (error) {
    console.error('Erreur génération PDF certificat :', error);
    return { success: false, error: error.message };
  } finally {
    if (pdfWin && !pdfWin.isDestroyed()) {
      pdfWin.destroy();
    }
  }
});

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

// 3. Mettre à jour un citoyen (avec contrôle anti-doublon CR N° et audit date_modification)
ipcMain.handle('db:update-citoyen', async (event, { id, data }) => {
  try {
    const citizenId = parseInt(id, 10);
    if (!Number.isInteger(citizenId) || citizenId <= 0) {
      return { success: false, error: 'Identifiant citoyen invalide.' };
    }

    const crnumClean = data.crnum ? String(data.crnum).trim() : '';
    if (crnumClean !== '') {
      const dup = await pool.query(
        'SELECT id FROM citoyens WHERE crnum = $1 AND id <> $2 LIMIT 1;',
        [crnumClean, citizenId]
      );
      if (dup.rows.length > 0) {
        return {
          success: false,
          error: `Le CR N° "${crnumClean}" est déjà attribué au dossier #${dup.rows[0].id}.`,
        };
      }
    }

    const query = `
      UPDATE citoyens
      SET crnum = $1, nom = $2, sexe = $3, matrimoniale = $4, age = $5,
          datenais = $6, lieunais = $7, pere = $8, mere = $9, cin = $10, cincal = $11,
          residence = $12, date_modification = NOW()
      WHERE id = $13
      RETURNING id;
    `;
    const parsedAge = data.age !== undefined && data.age !== null && String(data.age).trim() !== ''
      ? parseInt(data.age, 10)
      : null;

    const values = [
      crnumClean,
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
      'Délivré Le/A', 'Adresse Résidentielle', 'Date Enregistrement', 'Date Modification',
    ];

    let csvContent = '\uFEFF';
    csvContent += headers.join(';') + '\n';

    rows.forEach((row) => {
      const enregDate = row.date_enregistrement ? new Date(row.date_enregistrement).toLocaleDateString('fr-FR') : '';
      const modDate = row.date_modification ? new Date(row.date_modification).toLocaleDateString('fr-FR') : '';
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
        `"${enregDate}"`,
        `"${modDate}"`,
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