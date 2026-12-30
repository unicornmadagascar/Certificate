const fs = require('fs');
const crypto = require('crypto');

// Usage :
// 1. Générer la paire de clés (une seule fois) :
//    node generate-license.js --gen-keys
// 2. Générer un fichier .lic :
//    node generate-license.js --machine 1A2B3C4D --days 180 --min-version 1.1.0 --out ambohibao.lic
// 3. Générer un code de dérogation hors ligne (ex. 5 jours) :
//    node generate-license.js --machine 1A2B3C4D --days 5 --code

const args = process.argv.slice(2);
const getArg = (flag) => {
  const i = args.indexOf(flag);
  return i >= 0 ? args[i + 1] : null;
};

if (args.includes('--gen-keys')) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  fs.writeFileSync('private_ed25519.pem', privateKey.export({ type: 'pkcs8', format: 'pem' }));
  fs.writeFileSync('public_ed25519.pem', publicKey.export({ type: 'spki', format: 'pem' }));
  console.log('Clés générées : private_ed25519.pem (SECRET) et public_ed25519.pem');
  process.exit(0);
}

const privateKeyPem = fs.readFileSync('private_ed25519.pem', 'utf8');
const machineId = (getArg('--machine') || '*').toUpperCase();
const days = parseInt(getArg('--days') || '30', 10);
const minVersion = getArg('--min-version') || '0.0.0';
const now = Date.now();

const payload = {
  org: 'Fokontany Ambohibao',
  machineId,
  issuedAt: now,
  expiresAt: now + days * 24 * 60 * 60 * 1000,
  minVersion,
};

const sigBase64 = crypto
  .sign(null, Buffer.from(JSON.stringify(payload), 'utf8'), privateKeyPem)
  .toString('base64');

if (args.includes('--code')) {
  const body = Buffer.from(JSON.stringify({ payload }), 'utf8').toString('base64url');
  const sigUrl = Buffer.from(sigBase64, 'base64').toString('base64url');
  console.log(`AMBO-${body}.${sigUrl}`);
} else {
  const out = getArg('--out') || 'license.lic';
  fs.writeFileSync(out, JSON.stringify({ payload, sig: sigBase64 }, null, 2), 'utf8');
  console.log(`Fichier généré : ${out}`);
}