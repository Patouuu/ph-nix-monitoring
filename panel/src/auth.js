'use strict';
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const db = require('./db');
const cfg = require('./config');

const PERMISSIONS = {
  'probes.view': 'Voir les sondes',
  'probes.manage': 'Ajouter / modifier / supprimer des sondes',
  'console.read': 'Lire les consoles et logs',
  'console.write': 'Envoyer des commandes console',
  'service.restart': 'Démarrer / redémarrer un service',
  'service.stop': 'Arrêter / kill un service',
  'schedule.manage': 'Gérer les redémarrages programmés',
  'hosts.manage': 'Gérer les hébergeurs (clés API Pterodactyl…)',
  'incidents.manage': 'Publier / clôturer des incidents',
  'maintenance.manage': 'Planifier des maintenances',
  'webhooks.manage': 'Gérer les webhooks',
  'status.edit': 'Éditer la page publique',
  'users.manage': 'Gérer les utilisateurs',
  'settings.manage': 'Modifier les paramètres',
};
const ALL = Object.keys(PERMISSIONS);
const COOKIE = 'phx_session';

const isAdminRole = (role) => role === 'superadmin' || role === 'admin';

function publicUser(u) {
  if (!u) return null;
  const perms = isAdminRole(u.role) ? ALL : db.json(u.permissions, []).filter((p) => ALL.includes(p));
  return { id: u.id, username: u.username, email: u.email, role: u.role, protected: !!u.protected, permissions: perms,
    note: u.note, last_login: u.last_login, created_at: u.created_at };
}

const hash = (pw) => bcrypt.hash(String(pw), 12);
const verify = (pw, h) => bcrypt.compare(String(pw), h || '');

function sign(user) {
  return jwt.sign({ uid: user.id }, cfg.JWT_SECRET, { expiresIn: `${cfg.SESSION_DAYS}d` });
}

function setCookie(res, user) {
  res.cookie(COOKIE, sign(user), {
    httpOnly: true, sameSite: 'lax', secure: cfg.PUBLIC_URL.startsWith('https://'),
    maxAge: cfg.SESSION_DAYS * 864e5, path: '/',
  });
}

const userCache = new Map();
async function userFromToken(tok) {
  if (!tok) return null;
  let payload;
  try { payload = jwt.verify(tok, cfg.JWT_SECRET); } catch { return null; }
  const c = userCache.get(payload.uid);
  if (c && c.exp > Date.now()) return c.user;
  const row = await db.get('SELECT * FROM users WHERE id = ?', [payload.uid]);
  const user = publicUser(row);
  userCache.set(payload.uid, { user, exp: Date.now() + 5000 });
  return user;
}
const invalidate = (uid) => userCache.delete(uid);

function parseCookies(header) {
  const out = {};
  String(header || '').split(';').forEach((p) => { const i = p.indexOf('='); if (i > 0) out[p.slice(0, i).trim()] = decodeURIComponent(p.slice(i + 1).trim()); });
  return out;
}

async function loadUser(req, _res, next) {
  try { req.user = await userFromToken(req.cookies && req.cookies[COOKIE]); } catch { req.user = null; }
  next();
}

const can = (user, perm) => !!user && (isAdminRole(user.role) || user.permissions.includes(perm));

const requireAuth = (req, res, next) => (req.user ? next() : res.status(401).json({ error: 'Connexion requise' }));
const requirePerm = (...perms) => (req, res, next) => {
  if (!req.user) return res.status(401).json({ error: 'Connexion requise' });
  if (perms.some((p) => can(req.user, p))) return next();
  return res.status(403).json({ error: `Permission requise : ${perms.join(' ou ')}` });
};

// Login rate limit: 10 attempts / 15 min per IP.
const attempts = new Map();
function loginLimiter(req, res, next) {
  const k = req.ip; const now = Date.now();
  const a = (attempts.get(k) || []).filter((t) => now - t < 15 * 60e3);
  if (a.length >= 10) return res.status(429).json({ error: 'Trop de tentatives, réessayez dans quelques minutes.' });
  a.push(now); attempts.set(k, a); next();
}

// Admin account declared in .env: created at boot with every permission, protected from deletion.
async function ensureEnvAdmin() {
  if (!cfg.ADMIN_USERNAME || !cfg.ADMIN_PASSWORD) return;
  if (/^change/i.test(cfg.ADMIN_PASSWORD) || cfg.ADMIN_PASSWORD.length < 8) {
    console.warn('[auth] ADMIN_PASSWORD absent, par défaut ou < 8 caractères : compte admin .env ignoré. Modifiez panel/.env.');
    return;
  }
  const u = await db.get('SELECT * FROM users WHERE username = ?', [cfg.ADMIN_USERNAME]);
  if (!u) {
    await db.insert('users', { username: cfg.ADMIN_USERNAME, email: cfg.ADMIN_EMAIL || null, password_hash: await hash(cfg.ADMIN_PASSWORD),
      role: 'superadmin', permissions: JSON.stringify(ALL), protected: 1, note: 'Compte défini dans .env', created_at: Date.now() });
    console.log(`[auth] Compte super-admin « ${cfg.ADMIN_USERNAME} » créé depuis .env`);
  } else {
    const patch = { role: 'superadmin', protected: 1 };
    if (cfg.ADMIN_FORCE_SYNC) patch.password_hash = await hash(cfg.ADMIN_PASSWORD);
    if (cfg.ADMIN_EMAIL) patch.email = cfg.ADMIN_EMAIL;
    await db.update('users', u.id, patch);
  }
}

const hasUsers = async () => !!(await db.get('SELECT id FROM users LIMIT 1'));

module.exports = { PERMISSIONS, ALL, COOKIE, isAdminRole, publicUser, hash, verify, setCookie, userFromToken, invalidate,
  parseCookies, loadUser, can, requireAuth, requirePerm, loginLimiter, ensureEnvAdmin, hasUsers };
