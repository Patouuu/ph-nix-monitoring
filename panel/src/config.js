'use strict';
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
require('dotenv').config({ path: path.join(ROOT, '.env') });

const env = (k, d = '') => (process.env[k] !== undefined && process.env[k] !== '' ? process.env[k] : d);
const bool = (k, d = false) => { const v = env(k, ''); return v === '' ? d : /^(1|true|yes|oui|on)$/i.test(v); };

const DATA_DIR = path.resolve(ROOT, env('DATA_DIR', './data'));
fs.mkdirSync(DATA_DIR, { recursive: true });

// JWT secret: from .env, otherwise generated once and stored in data/ so sessions survive restarts.
function jwtSecret() {
  const s = env('JWT_SECRET');
  if (s && !/^change|^chaine/i.test(s)) return s;
  const file = path.join(DATA_DIR, '.jwt_secret');
  if (fs.existsSync(file)) return fs.readFileSync(file, 'utf8').trim();
  const gen = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(file, gen, { mode: 0o600 });
  console.warn('[config] JWT_SECRET absent : secret généré dans data/.jwt_secret');
  return gen;
}

const PORT = parseInt(env('PORT', '3000'), 10);

module.exports = {
  ROOT,
  DATA_DIR,
  PORT,
  HOST: env('HOST', '0.0.0.0'),
  PUBLIC_URL: env('PUBLIC_URL', `http://localhost:${PORT}`).replace(/\/$/, ''),
  JWT_SECRET: jwtSecret(),
  SESSION_DAYS: parseInt(env('SESSION_DAYS', '7'), 10),
  TRUST_PROXY: bool('TRUST_PROXY', false),

  DB_TYPE: env('DB_TYPE', 'sqlite').toLowerCase(),
  DB_HOST: env('DB_HOST', ''),
  DB_PORT: parseInt(env('DB_PORT', '3306'), 10),
  DB_NAME: env('DB_NAME', ''),
  DB_USER: env('DB_USER', ''),
  DB_PASSWORD: env('DB_PASSWORD', ''),
  SQLITE_PATH: path.resolve(ROOT, env('SQLITE_PATH', './data/phenix.db')),

  ADMIN_USERNAME: env('ADMIN_USERNAME', ''),
  ADMIN_EMAIL: env('ADMIN_EMAIL', ''),
  ADMIN_PASSWORD: env('ADMIN_PASSWORD', ''),
  ADMIN_FORCE_SYNC: bool('ADMIN_FORCE_SYNC', false),
};
