const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const TRIAL_DAYS = 7;
const CLOCK_SKEW_MS = 5 * 60 * 1000;
const OVERRIDE_PREFIX = 'AMBO-';

// Clé publique Ed25519 (PEM) embarquée dans l'application (jamais la clé privée)
const PUBLIC_KEY_PEM = (process.env.LICENSE_PUBLIC_KEY_PEM || `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAmHfTnIVIRGcs3WF+FIdqGUm9gSZYEoEhzJ65sKYL+Ms=
-----END PUBLIC KEY-----`).replace(/\\n/g, '\n');

function getMachineId() {
  const raw = [
    os.hostname(),
    os.platform(),
    os.arch(),
    (os.cpus()?.[0]?.model || '').trim(),
  ].join('|');
  return crypto.createHash('sha256').update(raw).digest('hex').slice(0, 16).toUpperCase();
}

function getStatePath(app) {
  return path.join(app.getPath('userData'), 'license.state.json');
}

function getLocalIntegrityKey(app) {
  return crypto
    .createHash('sha256')
    .update(`${app.getPath('userData')}|${getMachineId()}|fokontany-ambohibao-state`)
    .digest();
}

function signStatePayload(app, payload) {
  return crypto
    .createHmac('sha256', getLocalIntegrityKey(app))
    .update(JSON.stringify(payload))
    .digest('hex');
}

function compareSemver(a, b) {
  const pa = String(a || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
  const pb = String(b || '0.0.0').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if (pa[i] > pb[i]) return 1;
    if (pa[i] < pb[i]) return -1;
  }
  return 0;
}

function verifyEd25519Payload(payloadObj, sigBase64) {
  if (!PUBLIC_KEY_PEM.includes('BEGIN PUBLIC KEY')) {
    return false;
  }
  const canonical = Buffer.from(JSON.stringify(payloadObj), 'utf8');
  const sig = Buffer.from(String(sigBase64 || ''), 'base64');
  return crypto.verify(null, canonical, PUBLIC_KEY_PEM, sig);
}

function writeState(app, state) {
  const filePath = getStatePath(app);
  const sig = signStatePayload(app, state.payload);
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify({ payload: state.payload, sig }, null, 2), 'utf8');
}

function evaluateState(app, payload, appVersion) {
  const now = Date.now();
  const machineId = getMachineId();

  if (typeof payload.maxObservedAt === 'number' && now + CLOCK_SKEW_MS < payload.maxObservedAt) {
    return {
      valid: false,
      status: 'clock_rollback',
      message: 'Horloge Windows reculée. Corrigez la date système ou importez une licence/code valide.',
      machineId,
      expiresAt: payload.expiresAt,
      minVersion: payload.minVersion || null,
    };
  }

  payload.lastSeenAt = now;
  payload.maxObservedAt = Math.max(payload.maxObservedAt || 0, now);

  if (payload.machineId && payload.machineId !== '*' && payload.machineId !== machineId) {
    return {
      valid: false,
      status: 'machine_mismatch',
      message: `Licence non associée à ce poste (${machineId}).`,
      machineId,
      expiresAt: payload.expiresAt,
      minVersion: payload.minVersion || null,
    };
  }

  if (payload.minVersion && compareSemver(appVersion, payload.minVersion) < 0) {
    return {
      valid: false,
      status: 'update_required',
      message: `Mise à jour requise : version ${payload.minVersion} minimum (actuelle : ${appVersion}).`,
      machineId,
      expiresAt: payload.expiresAt,
      minVersion: payload.minVersion,
    };
  }

  if (now > payload.expiresAt) {
    return {
      valid: false,
      status: 'expired',
      message: 'Licence ou période d’essai expirée. Importez un fichier .lic ou un code hors ligne.',
      machineId,
      expiresAt: payload.expiresAt,
      minVersion: payload.minVersion || null,
    };
  }

  const daysLeft = Math.max(0, Math.ceil((payload.expiresAt - now) / (24 * 60 * 60 * 1000)));
  return {
    valid: true,
    status: payload.mode || 'trial',
    message: payload.mode === 'override'
      ? `Dérogation active (${daysLeft} j restants).`
      : payload.mode === 'licensed'
        ? `Licence active (${daysLeft} j restants).`
        : `Essai gratuit (${daysLeft} j restants).`,
    machineId,
    expiresAt: payload.expiresAt,
    daysLeft,
    minVersion: payload.minVersion || null,
  };
}

function getLicenseStatus(app) {
  const appVersion = app.getVersion();
  const machineId = getMachineId();
  const filePath = getStatePath(app);
  const now = Date.now();

  if (!fs.existsSync(filePath)) {
    const payload = {
      mode: 'trial',
      org: 'Fokontany Ambohibao',
      machineId,
      issuedAt: now,
      expiresAt: now + TRIAL_DAYS * 24 * 60 * 60 * 1000,
      lastSeenAt: now,
      maxObservedAt: now,
      minVersion: '0.0.0',
    };
    writeState(app, { payload });
    return evaluateState(app, payload, appVersion);
  }

  try {
    const raw = JSON.parse(fs.readFileSync(filePath, 'utf8'));
    if (!raw?.payload || raw.sig !== signStatePayload(app, raw.payload)) {
      return {
        valid: false,
        status: 'tampered',
        message: 'État de licence altéré. Importez un fichier .lic ou un code hors ligne.',
        machineId,
      };
    }

    const result = evaluateState(app, raw.payload, appVersion);
    writeState(app, { payload: raw.payload });
    return result;
  } catch (err) {
    return {
      valid: false,
      status: 'corrupted',
      message: `Lecture de licence impossible : ${err.message}`,
      machineId,
    };
  }
}

function activateLicenseFile(app, licFilePath) {
  const content = JSON.parse(fs.readFileSync(licFilePath, 'utf8'));
  const { payload, sig } = content || {};
  if (!payload || !sig || !verifyEd25519Payload(payload, sig)) {
    return { success: false, error: 'Signature .lic invalide.' };
  }

  const expiresAt = Number(payload.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    return { success: false, error: 'Fichier de licence expiré ou date d’expiration invalide.' };
  }

  const nextState = {
    mode: 'licensed',
    org: payload.org || 'Fokontany Ambohibao',
    machineId: payload.machineId || '*',
    issuedAt: payload.issuedAt || Date.now(),
    expiresAt,
    minVersion: payload.minVersion || '0.0.0',
    lastSeenAt: Date.now(),
    maxObservedAt: Date.now(),
  };

  writeState(app, { payload: nextState });
  return { success: true, status: getLicenseStatus(app) };
}

function activateOfflineCode(app, codeRaw) {
  const cleaned = String(codeRaw || '').trim();
  if (!cleaned.startsWith(OVERRIDE_PREFIX)) {
    return { success: false, error: 'Format de code invalide (attendu : AMBO-...).' };
  }

  const encoded = cleaned.slice(OVERRIDE_PREFIX.length);
  const parts = encoded.split('.');
  if (parts.length !== 2) {
    return { success: false, error: 'Code hors ligne incomplet.' };
  }

  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(parts[0], 'base64url').toString('utf8'));
  } catch (_) {
    return { success: false, error: 'Décodage du code impossible.' };
  }

  if (!parsed?.payload || !verifyEd25519Payload(parsed.payload, parts[1])) {
    return { success: false, error: 'Signature du code hors ligne invalide.' };
  }

  const p = parsed.payload;
  const expiresAt = Number(p.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    return { success: false, error: 'Code hors ligne expiré ou date d’expiration invalide.' };
  }

  const machineId = getMachineId();
  if (p.machineId && p.machineId !== '*' && p.machineId !== machineId) {
    return { success: false, error: `Code non associé à ce poste (${machineId}).` };
  }

  const nextState = {
    mode: 'override',
    org: p.org || 'Fokontany Ambohibao',
    machineId: p.machineId || machineId,
    issuedAt: p.issuedAt || Date.now(),
    expiresAt,
    minVersion: p.minVersion || '0.0.0',
    lastSeenAt: Date.now(),
    maxObservedAt: Date.now(),
  };

  writeState(app, { payload: nextState });
  return { success: true, status: getLicenseStatus(app) };
}

module.exports = {
  getMachineId,
  getLicenseStatus,
  activateLicenseFile,
  activateOfflineCode,
};