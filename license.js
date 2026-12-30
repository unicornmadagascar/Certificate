const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync } = require('child_process');

const TRIAL_DAYS = 7;
const CLOCK_SKEW_MS = 5 * 60 * 1000;
const OVERRIDE_PREFIX = 'AMBO-';

const REG_KEY = 'HKCU\\Software\\FokontanyAmbohibao\\LicenseGuard';
const REG_VALUE = 'StateToken';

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

function computeRegistryMac(data) {
  const key = crypto
    .createHash('sha256')
    .update(`${getMachineId()}|fokontany-ambohibao-reg-guard-v1`)
    .digest();
  return crypto.createHmac('sha256', key).update(JSON.stringify(data)).digest('hex');
}

function readRegistryGuard() {
  if (process.platform !== 'win32') return null;
  try {
    const out = execFileSync('reg', ['query', REG_KEY, '/v', REG_VALUE], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const match = out.match(/REG_SZ\s+(.+)/);
    if (!match) return null;
    const parsed = JSON.parse(match[1].trim());
    if (!parsed?.data || parsed.mac !== computeRegistryMac(parsed.data)) return null;
    return parsed.data;
  } catch (_) {
    return null;
  }
}

function writeRegistryGuard(data) {
  if (process.platform !== 'win32') return;
  try {
    const envelope = JSON.stringify({ data, mac: computeRegistryMac(data) });
    execFileSync('reg', ['add', REG_KEY, '/v', REG_VALUE, '/t', 'REG_SZ', '/d', envelope, '/f'], {
      stdio: 'ignore',
    });
  } catch (_) {
    // Ignorer si la stratégie Windows interdit l'écriture registre
  }
}

function syncRegistryGuard(payload) {
  const current = readRegistryGuard() || {};
  const machineId = getMachineId();
  const next = {
    machineId,
    trialStartedAt: current.trialStartedAt || (payload.mode === 'trial' ? payload.issuedAt : null),
    trialExpiresAt: current.trialExpiresAt || (payload.mode === 'trial' ? payload.expiresAt : null),
    maxObservedAt: Math.max(current.maxObservedAt || 0, payload.maxObservedAt || 0, payload.lastSeenAt || 0),
    lastMode: payload.mode || current.lastMode || 'trial',
    lastExpiresAt: Math.max(current.lastExpiresAt || 0, payload.expiresAt || 0),
  };
  writeRegistryGuard(next);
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
  syncRegistryGuard(state.payload);
}

function evaluateState(app, payload, appVersion) {
  const now = Date.now();
  const machineId = getMachineId();
  const guard = readRegistryGuard();
  const observedCeiling = Math.max(
    typeof payload.maxObservedAt === 'number' ? payload.maxObservedAt : 0,
    typeof guard?.maxObservedAt === 'number' ? guard.maxObservedAt : 0
  );

  if (observedCeiling > 0 && now + CLOCK_SKEW_MS < observedCeiling) {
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
  payload.maxObservedAt = Math.max(observedCeiling, now);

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
    const guard = readRegistryGuard();
    const sameMachineGuard = guard && (!guard.machineId || guard.machineId === machineId);

    // Si l'essai a déjà été consommé sur ce poste, on ne recrée pas un nouvel essai gratuit
    if (sameMachineGuard && (guard.trialStartedAt || guard.lastExpiresAt)) {
      const expiresAt = guard.trialExpiresAt || guard.lastExpiresAt || now;
      const payload = {
        mode: 'expired',
        org: 'Fokontany Ambohibao',
        machineId,
        issuedAt: guard.trialStartedAt || now,
        expiresAt,
        lastSeenAt: now,
        maxObservedAt: Math.max(guard.maxObservedAt || 0, now),
        minVersion: '0.0.0',
      };
      writeState(app, { payload });
      return {
        valid: false,
        status: 'expired',
        message: 'Période d’essai déjà consommée ou licence expirée. Importez un fichier .lic ou un code hors ligne.',
        machineId,
        expiresAt,
        minVersion: '0.0.0',
      };
    }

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

  const machineId = getMachineId();
  if (payload.machineId && payload.machineId !== '*' && payload.machineId !== machineId) {
    return { success: false, error: `Licence non associée à ce poste (${machineId}).` };
  }

  const guard = readRegistryGuard();
  const nextState = {
    mode: 'licensed',
    org: payload.org || 'Fokontany Ambohibao',
    machineId: payload.machineId || '*',
    issuedAt: payload.issuedAt || Date.now(),
    expiresAt,
    minVersion: payload.minVersion || '0.0.0',
    lastSeenAt: Date.now(),
    maxObservedAt: Math.max(guard?.maxObservedAt || 0, Date.now()),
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

  const guard = readRegistryGuard();
  const nextState = {
    mode: 'override',
    org: p.org || 'Fokontany Ambohibao',
    machineId: p.machineId || machineId,
    issuedAt: p.issuedAt || Date.now(),
    expiresAt,
    minVersion: p.minVersion || '0.0.0',
    lastSeenAt: Date.now(),
    maxObservedAt: Math.max(guard?.maxObservedAt || 0, Date.now()),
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