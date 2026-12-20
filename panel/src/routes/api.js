'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const db = require('../db');
const auth = require('../auth');
const settings = require('../settings');
const cfg = require('../config');
const sched = require('../monitor/scheduler');
const incidents = require('../incidents');
const notifier = require('../notifier');
const cron = require('../cron');
const stats = require('../stats');
const { token, slugify, logs, bus } = require('../util');
const hosts = require('../hosts');

const r = express.Router();
const { requireAuth, requirePerm } = auth;
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const hub = () => require('../hub');

const TYPES = ['http', 'keyword', 'json', 'tcp', 'ping', 'dns', 'websocket', 'sftp', 'docker', 'pm2', 'systemd', 'custom', 'discord', 'node',
  'push', 'manual', 'smtp', 'snmp', 'ntp', 'rabbitmq', 'kafka', 'mqtt', 'mysql', 'postgres', 'mongodb', 'redis', 'mssql', 'oracle',
  'gamedig', 'steam', 'rcon', 'gameprobe', 'group', 'grpc', 'radius', 'globalping', 'hosted'];
const int = (v, d, min = 0, max = 1e9) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(max, Math.max(min, n)) : d; };

// ======================= Auth / setup =======================
r.get('/auth/state', wrap(async (req, res) => {
  res.json({ needsSetup: !(await auth.hasUsers()), user: req.user, envAdmin: !!(cfg.ADMIN_USERNAME && cfg.ADMIN_PASSWORD), permissions: auth.PERMISSIONS });
}));

r.post('/setup', auth.loginLimiter, wrap(async (req, res) => {
  if (await auth.hasUsers()) return res.status(409).json({ error: 'Un administrateur existe déjà.' });
  const { username, email, password, site_name } = req.body || {};
  if (!username || !/^[\w.\-]{3,32}$/.test(username)) return res.status(400).json({ error: 'Nom d’utilisateur : 3 à 32 caractères (lettres, chiffres, . _ -).' });
  if (!password || String(password).length < 8) return res.status(400).json({ error: 'Mot de passe : 8 caractères minimum.' });
  const r1 = await db.insert('users', { username, email: email || null, password_hash: await auth.hash(password), role: 'superadmin',
    permissions: JSON.stringify(auth.ALL), protected: 1, note: 'Administrateur principal', created_at: Date.now(), last_login: Date.now() });
  if (site_name) await settings.set({ site_name: String(site_name).slice(0, 80) });
  auth.setCookie(res, { id: r1.id });
  res.json({ ok: true });
}));

r.post('/auth/login', auth.loginLimiter, wrap(async (req, res) => {
  const { username, password } = req.body || {};
  const u = await db.get('SELECT * FROM users WHERE username = ? OR email = ?', [username || '', username || '']);
  if (!u || !(await auth.verify(password, u.password_hash))) return res.status(401).json({ error: 'Identifiants incorrects.' });
  await db.update('users', u.id, { last_login: Date.now() });
  auth.setCookie(res, u);
  res.json({ ok: true, user: auth.publicUser(u) });
}));

r.post('/auth/logout', (req, res) => { res.clearCookie(auth.COOKIE, { path: '/' }); res.json({ ok: true }); });

r.post('/auth/password', requireAuth, wrap(async (req, res) => {
  const { current, password } = req.body || {};
  const u = await db.get('SELECT * FROM users WHERE id = ?', [req.user.id]);
  if (!(await auth.verify(current, u.password_hash))) return res.status(400).json({ error: 'Mot de passe actuel incorrect.' });
  if (!password || password.length < 8) return res.status(400).json({ error: '8 caractères minimum.' });
  await db.update('users', u.id, { password_hash: await auth.hash(password) });
  res.json({ ok: true });
}));

// ======================= Probes =======================
const bad = (m) => Object.assign(new Error(m), { status: 400 });
// Control target. Agent: { manager: pm2|docker|systemd|custom, name }. Hosting panel: { manager: 'host', host_id | own, server, server_name }.
// A key typed for this probe only (own) is encrypted at rest and never sent back.
function sanitizeTarget(bt, exJson) {
  if (!bt || typeof bt !== 'object') return JSON.stringify(null);
  if (bt.manager !== 'host') return JSON.stringify({ manager: bt.manager, name: bt.name });
  const ex = db.json(exJson, {}) || {};
  const server = String(bt.server || '').trim();
  if (!server) throw bad('Choisissez le serveur à contrôler');
  if (!/^[A-Za-z0-9-]{4,64}$/.test(server)) throw bad('Identifiant de serveur invalide (8 caractères visibles dans l’URL du serveur sur le panel)');
  const out = { manager: 'host', server, server_name: String(bt.server_name || '').slice(0, 120) };
  if (bt.own && typeof bt.own === 'object' && bt.own.enabled) {
    const exOwn = ex.own || {};
    let keyEnc = exOwn.key_enc; let keyHint = exOwn.key_hint;
    const k = String(bt.own.key || '').trim();
    if (k && k !== '••••') { if (/^ptla_/.test(k)) throw bad('Clé « Application » (ptla_) : il faut une clé client (ptlc_), créée dans Compte → API Credentials'); keyEnc = hosts.enc(k); keyHint = hosts.hint(k); }
    if (!keyEnc) throw bad('Clé API requise');
    out.own = { type: hosts.TYPES[bt.own.type] ? bt.own.type : 'pterodactyl', url: hosts.normUrl(bt.own.url), key_enc: keyEnc, key_hint: keyHint, verify_tls: bt.own.verify_tls !== false, stop_timeout_s: int(bt.own.stop_timeout_s, 45, 10, 600) };
  } else {
    out.host_id = int(bt.host_id, null, 1);
    if (!out.host_id) throw bad('Choisissez l’hébergeur');
  }
  return JSON.stringify(out);
}

function sanitizeProbe(b, existing = {}) {
  const s = settings.all();
  const type = TYPES.includes(b.type) ? b.type : existing.type;
  if (!type) throw Object.assign(new Error('Type de sonde invalide'), { status: 400 });
  const name = String(b.name ?? existing.name ?? '').trim().slice(0, 160);
  if (!name) throw Object.assign(new Error('Nom requis'), { status: 400 });
  const passive = ['discord', 'node', 'push', 'gameprobe', 'manual', 'group'].includes(type);
  const minI = passive ? 10 : type === 'globalping' ? Math.max(120, s.min_interval_s) : s.min_interval_s;
  const iv = int(b.interval_s, existing.interval_s || 60, minI, 86400);
  const schedules = Array.isArray(b.schedules) ? b.schedules.filter((x) => x && cron.validate(String(x.cron || ''))).slice(0, 20)
    .map((x) => ({ cron: String(x.cron), label: String(x.label || '').slice(0, 80), maintenance: x.maintenance !== false, enabled: x.enabled !== false,
      announce: String(x.announce || '').slice(0, 300), announce_min: int(x.announce_min, 0, 0, 60) })) : undefined;
  const out = {
    name, type,
    group_id: b.group_id === undefined ? (existing.group_id ?? null) : b.group_id ? int(b.group_id, null) : null,
    parent_id: b.parent_id === undefined ? (existing.parent_id ?? null) : b.parent_id ? int(b.parent_id, null) : null,
    config: JSON.stringify(b.config && typeof b.config === 'object' ? b.config : db.json(existing.config, {})),
    interval_s: iv,
    down_interval_s: int(b.down_interval_s, existing.down_interval_s || Math.min(iv, 30), passive ? 10 : s.min_interval_s, 86400),
    retries: int(b.retries, existing.retries ?? 1, 0, 20),
    retry_interval_s: int(b.retry_interval_s, existing.retry_interval_s || 20, 5, 3600),
    timeout_s: int(b.timeout_s, existing.timeout_s || Math.round(iv * 0.8), 1, 300),
    resend_every: int(b.resend_every, existing.resend_every || 0, 0, 1000),
    active: b.active === undefined ? (existing.active ?? 1) : (b.active ? 1 : 0),
    public: b.public === undefined ? (existing.public ?? 1) : (b.public ? 1 : 0),
    public_opts: JSON.stringify(b.public_opts || db.json(existing.public_opts, { show_latency: true, show_guilds: true, show_members: false, show_players: true })),
    incident_open: ['auto', 'manual'].includes(b.incident_open) ? b.incident_open : (existing.incident_open || s.incident_open),
    incident_close: ['auto', 'manual'].includes(b.incident_close) ? b.incident_close : (existing.incident_close || s.incident_close),
    agent_id: b.agent_id === undefined ? (existing.agent_id ?? null) : b.agent_id ? int(b.agent_id, null) : null,
    agent_target: b.agent_target === undefined ? (existing.agent_target ?? null) : sanitizeTarget(b.agent_target, existing.agent_target),
    autorestart: JSON.stringify(b.autorestart || db.json(existing.autorestart, {})),
    notifications: JSON.stringify((() => {
      const prev = db.json(existing.notifications, {}) || {};
      if (!b.notifications || typeof b.notifications !== 'object') return prev;
      return { ...b.notifications, mute: require('../mute').sanitize(b.notifications.mute, prev.mute) };
    })()),
    tags: JSON.stringify(Array.isArray(b.tags) ? b.tags.map((t) => String(t).slice(0, 30)).slice(0, 20) : db.json(existing.tags, [])),
    description: b.description != null ? String(b.description).slice(0, 5000) : b.description === null ? '' : existing.description,
  };
  if (schedules) out.schedules = JSON.stringify(schedules);
  const tg = db.json(out.agent_target, null);
  if (tg && tg.manager === 'host') out.agent_id = null;
  if (type === 'hosted' && !(tg && tg.manager === 'host')) throw bad('Sonde « Serveur hébergé » : choisissez l’hébergeur et le serveur dans « Contrôle à distance »');
  return out;
}

async function probeOut(row, user) {
  const p = sched.parseProbe(row);
  const r = sched.runtime(p.id);
  const canManage = auth.can(user, 'probes.manage');
  if (!canManage) { p.token = p.token ? '••••' : null; if (p.config) ['password', 'rcon_password', 'connection_string', 'auth', 'proxy', 'radius_secret', 'radius_password', 'gp_token'].forEach((k) => { if (p.config[k]) p.config[k] = '••••'; }); }
  p.connected = hub().isConnected(p.id);
  p.agent_online = p.agent_id ? hub().agentOnline(p.agent_id) : null;
  const tg = p.agent_target;
  if (tg && tg.manager === 'host') {
    if (tg.own) { delete tg.own.key_enc; tg.own.key = '••••'; tg.own.enabled = true; }
    const h = tg.host_id ? await db.get('SELECT id, name, type, status, last_error FROM hosts WHERE id = ?', [tg.host_id]) : null;
    p.host = tg.own ? { name: 'Clé propre à la sonde', type: tg.own.type, status: 'own' } : h ? { id: h.id, name: h.name, type: h.type, status: h.status || 'unknown', error: h.last_error || '' } : { name: 'Hébergeur supprimé', status: 'error' };
  }
  p.next_at = r ? r.nextAt : null;
  return p;
}

r.get('/probes', requirePerm('probes.view'), wrap(async (req, res) => {
  const rows = await db.all('SELECT * FROM probes ORDER BY sort, name');
  const ids = rows.map((x) => x.id);
  const up24 = await stats.uptime(ids, 864e5);
  const out = [];
  for (const row of rows) { const p = await probeOut(row, req.user); p.uptime_24h = up24[p.id] ? up24[p.id].pct : null; out.push(p); }
  res.json(out);
}));

r.get('/probes/:id', requirePerm('probes.view'), wrap(async (req, res) => {
  const row = await db.get('SELECT * FROM probes WHERE id = ?', [req.params.id]);
  if (!row) return res.status(404).json({ error: 'Sonde introuvable' });
  const p = await probeOut(row, req.user);
  const [u24, u7, u30] = await Promise.all([stats.uptime([p.id], 864e5), stats.uptime([p.id], 7 * 864e5), stats.uptime([p.id], 30 * 864e5)]);
  p.uptime = { '24h': u24[p.id].pct, '7j': u7[p.id].pct, '30j': u30[p.id].pct, avg24: u24[p.id].avg };
  p.latency = await stats.latencySeries(p.id);
  p.heartbeats = await db.all('SELECT ts, status, latency, msg FROM heartbeats WHERE probe_id = ? ORDER BY ts DESC LIMIT 50', [p.id]);
  const incs = await db.all('SELECT * FROM incidents WHERE probe_id = ? ORDER BY started_at DESC LIMIT 20', [p.id]);
  for (const i of incs) i.updates = await db.all('SELECT * FROM incident_updates WHERE incident_id = ? ORDER BY ts DESC, id DESC', [i.id]);
  p.incidents = incs;
  res.json(p);
}));

r.post('/probes', requirePerm('probes.manage'), wrap(async (req, res) => {
  const data = sanitizeProbe(req.body || {});
  data.token = ['discord', 'node', 'push', 'gameprobe'].includes(data.type) ? token('phx_pr') : null;
  data.slug = slugify(data.name);
  data.created_at = Date.now(); data.status = 'pending'; data.status_since = Date.now();
  data.sort = Date.now() % 1e6;
  const ins = await db.insert('probes', data);
  await sched.startProbe(ins.id);
  cron.register(await sched.loadProbe(ins.id));
  bus.emit('probes:changed');
  res.json(await probeOut(await db.get('SELECT * FROM probes WHERE id = ?', [ins.id]), req.user));
}));

r.put('/probes/:id', requirePerm('probes.manage'), wrap(async (req, res) => {
  const ex = await db.get('SELECT * FROM probes WHERE id = ?', [req.params.id]);
  if (!ex) return res.status(404).json({ error: 'Sonde introuvable' });
  const data = sanitizeProbe(req.body || {}, ex);
  // Keep secrets that came back masked.
  const oldCfg = db.json(ex.config, {}); const newCfg = db.json(data.config, {});
  for (const k of Object.keys(newCfg)) if (newCfg[k] === '••••') newCfg[k] = oldCfg[k];
  data.config = JSON.stringify(newCfg);
  if (!ex.token && ['discord', 'node', 'push', 'gameprobe'].includes(data.type)) data.token = token('phx_pr');
  if (data.name !== ex.name) data.slug = slugify(data.name);
  await db.update('probes', ex.id, data);
  await sched.reload(ex.id);
  if (data.agent_target !== ex.agent_target) hosts.restartStream(ex.id);
  cron.register(await sched.loadProbe(ex.id));
  bus.emit('probes:changed');
  res.json(await probeOut(await db.get('SELECT * FROM probes WHERE id = ?', [ex.id]), req.user));
}));

r.post('/probes/:id/duplicate', requirePerm('probes.manage'), wrap(async (req, res) => {
  const ex = await db.get('SELECT * FROM probes WHERE id = ?', [req.params.id]);
  if (!ex) return res.status(404).json({ error: 'Sonde introuvable' });
  const { id, ...copy } = ex;
  Object.assign(copy, { name: `${ex.name} (copie)`, slug: slugify(`${ex.name}-copie`), status: 'pending', status_since: Date.now(), created_at: Date.now(),
    token: ex.token ? token('phx_pr') : null, last_check: null, last_latency: null, last_msg: null, meta: null });
  const ins = await db.insert('probes', copy);
  await sched.startProbe(ins.id);
  res.json({ id: ins.id });
}));

async function deleteProbe(id) {
  sched.stopProbe(id); cron.unregister(id); hosts.stop(id);
  await db.run('DELETE FROM heartbeats WHERE probe_id = ?', [id]);
  await db.run('DELETE FROM stats_hourly WHERE probe_id = ?', [id]);
  await db.run('UPDATE probes SET parent_id = NULL WHERE parent_id = ?', [id]);
  await db.run('DELETE FROM probes WHERE id = ?', [id]);
}
async function setActive(id, active) {
  await db.update('probes', id, { active, status: active ? 'pending' : 'paused', status_since: Date.now() });
  if (active) await sched.startProbe(id); else sched.stopProbe(id);
  bus.emit('probe', { id, status: active ? 'pending' : 'paused', active });
}

r.delete('/probes/:id', requirePerm('probes.manage'), wrap(async (req, res) => {
  await deleteProbe(+req.params.id);
  bus.emit('probes:changed');
  res.json({ ok: true });
}));

r.post('/probes/:id/pause', requirePerm('probes.manage'), wrap(async (req, res) => {
  const active = req.body && req.body.active ? 1 : 0;
  await setActive(+req.params.id, active);
  res.json({ ok: true, active });
}));

// Bulk actions from the probes list (selected rows).
r.post('/probes/bulk', requirePerm('probes.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  const ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(Number).filter((x) => x > 0))].slice(0, 1000);
  if (!ids.length) throw bad('Aucune sonde sélectionnée');
  const rows = await db.all(`SELECT id, tags FROM probes WHERE id IN (${ids.map(() => '?').join(',')})`, ids);
  const tag = cleanTag(b.tag);
  switch (b.action) {
    case 'tag_add': case 'tag_remove':
      if (!tag) throw bad('Nom d’étiquette requis');
      for (const p of rows) {
        const t = db.json(p.tags, []) || [];
        const next = b.action === 'tag_add' ? (t.includes(tag) ? t : [...t, tag].slice(0, 20)) : t.filter((x) => x !== tag);
        if (next.length !== t.length) { await db.update('probes', p.id, { tags: JSON.stringify(next) }); const rt1 = sched.runtime(p.id); if (rt1) rt1.p.tags = next; }
      }
      break;
    case 'pause': case 'resume':
      for (const p of rows) await setActive(p.id, b.action === 'resume' ? 1 : 0);
      break;
    case 'mute': case 'unmute':
      for (const p of rows) {
        await require('../mute').set(p.id, b.action === 'mute' ? { on: true, dur: b.dur || 'inf', reason: b.reason } : { on: false });
        const fresh = await sched.loadProbe(p.id); const rt1 = sched.runtime(p.id);
        if (rt1) rt1.p.notifications = fresh.notifications;
        bus.emit('probe', { id: p.id, notifications: fresh.notifications });
      }
      break;
    case 'maintenance': {
      if (!auth.can(req.user, 'maintenance.manage')) return res.status(403).json({ error: 'Permission requise : maintenance.manage' });
      const min = int(b.minutes, 60, 5, 7 * 1440); const now = Date.now();
      await db.insert('maintenances', { ref: await incidents.nextRef('maintenances', 'MNT'), title: String(b.title || 'Maintenance').slice(0, 255), description: '',
        probe_ids: JSON.stringify(rows.map((p) => p.id)), starts_at: now, ends_at: now + min * 60e3, status: 'active', steps: '[]', timeline: '[]',
        announce: 0, auto_messages: 0, suppress_incidents: 1, public: 1, created_by: req.user.username, created_at: now });
      await incidents.refreshMaint(); bus.emit('maintenance', { id: 0 });
      break;
    }
    case 'delete':
      for (const p of rows) await deleteProbe(p.id);
      break;
    default: throw bad('Action inconnue');
  }
  bus.emit('probes:changed');
  hub().broadcastPublicRefresh();
  res.json({ ok: true, count: rows.length });
}));

// ======================= Tags =======================
const cleanTag = (t) => String(t == null ? '' : t).trim().replace(/\s+/g, ' ').slice(0, 30);
const HEX = /^#[0-9a-f]{6}$/i;
r.get('/tags', requirePerm('probes.view'), wrap(async (req, res) => {
  const meta = settings.get('tag_meta') || {};
  const count = {};
  (await db.all('SELECT tags FROM probes')).forEach((p) => (db.json(p.tags, []) || []).forEach((t) => { count[t] = (count[t] || 0) + 1; }));
  const names = [...new Set([...Object.keys(count), ...Object.keys(meta)])].sort((a, b) => a.localeCompare(b));
  res.json(names.map((n) => ({ name: n, count: count[n] || 0, color: (meta[n] && meta[n].color) || null, hidden: !!(meta[n] && meta[n].hidden) })));
}));
// Colour, "hidden from public pages", and rename (applied to every probe that has the tag).
r.put('/tags/:name', requirePerm('probes.manage'), wrap(async (req, res) => {
  const name = cleanTag(req.params.name); const b = req.body || {};
  if (!name) throw bad('Nom d’étiquette requis');
  const meta = { ...(settings.get('tag_meta') || {}) };
  const cur = { ...(meta[name] || {}) };
  if (b.color !== undefined) { if (b.color && !HEX.test(b.color)) throw bad('Couleur invalide (format #RRGGBB)'); cur.color = b.color ? b.color.toUpperCase() : null; }
  if (b.hidden !== undefined) cur.hidden = !!b.hidden;
  let target = name;
  if (b.rename !== undefined && cleanTag(b.rename) !== name) {
    target = cleanTag(b.rename);
    if (!target) throw bad('Nom d’étiquette requis');
    for (const p of await db.all('SELECT id, tags FROM probes')) {
      const t = db.json(p.tags, []) || [];
      if (!t.includes(name)) continue;
      const next = [...new Set(t.map((x) => (x === name ? target : x)))];
      await db.update('probes', p.id, { tags: JSON.stringify(next) }); const rt1 = sched.runtime(p.id); if (rt1) rt1.p.tags = next;
    }
    for (const pg of await db.all('SELECT id, tags FROM status_pages')) {
      const t = db.json(pg.tags, []) || [];
      if (t.includes(name)) await db.update('status_pages', pg.id, { tags: JSON.stringify([...new Set(t.map((x) => (x === name ? target : x)))]) });
    }
    delete meta[name];
    cur.color = cur.color || (meta[target] && meta[target].color) || null;
  }
  meta[target] = cur;
  await settings.set({ tag_meta: meta });
  bus.emit('probes:changed'); hub().broadcastPublicRefresh();
  res.json({ ok: true, name: target, ...cur });
}));
// Removes the tag from every probe (and from the pages that list it).
r.delete('/tags/:name', requirePerm('probes.manage'), wrap(async (req, res) => {
  const name = cleanTag(req.params.name);
  for (const p of await db.all('SELECT id, tags FROM probes')) {
    const t = db.json(p.tags, []) || [];
    if (t.includes(name)) { const next = t.filter((x) => x !== name); await db.update('probes', p.id, { tags: JSON.stringify(next) }); const rt1 = sched.runtime(p.id); if (rt1) rt1.p.tags = next; }
  }
  for (const pg of await db.all('SELECT id, tags FROM status_pages')) {
    const t = db.json(pg.tags, []) || [];
    if (t.includes(name)) await db.update('status_pages', pg.id, { tags: JSON.stringify(t.filter((x) => x !== name)) });
  }
  const meta = { ...(settings.get('tag_meta') || {}) }; delete meta[name];
  await settings.set({ tag_meta: meta });
  bus.emit('probes:changed'); hub().broadcastPublicRefresh();
  res.json({ ok: true });
}));

// ======================= User groups =======================
const groupOut = (g) => ({ id: g.id, name: g.name, description: g.description || '', members: db.json(g.members, []) || [], created_at: g.created_at });
const canPickGroups = (req, res, next) => (auth.can(req.user, 'users.manage') || auth.can(req.user, 'status.edit') ? next() : res.status(403).json({ error: 'Permission requise : users.manage' }));
r.get('/user-groups', canPickGroups, wrap(async (req, res) => res.json((await db.all('SELECT * FROM user_groups ORDER BY name')).map(groupOut))));
async function groupBody(b) {
  const name = String(b.name || '').trim().slice(0, 120);
  if (!name) throw bad('Nom du groupe requis');
  const out = { name, description: String(b.description || '').slice(0, 190) };
  if (Array.isArray(b.members)) {
    const ids = [...new Set(b.members.map(Number).filter((x) => x > 0))];
    const known = ids.length ? (await db.all(`SELECT id FROM users WHERE id IN (${ids.map(() => '?').join(',')})`, ids)).map((u) => u.id) : [];
    out.members = JSON.stringify(known);
  }
  return out;
}
r.post('/user-groups', requirePerm('users.manage'), wrap(async (req, res) => {
  const data = await groupBody(req.body || {}); data.created_at = Date.now(); if (!data.members) data.members = '[]';
  const ins = await db.insert('user_groups', data);
  res.json(groupOut(await db.get('SELECT * FROM user_groups WHERE id = ?', [ins.id])));
}));
r.put('/user-groups/:id', requirePerm('users.manage'), wrap(async (req, res) => {
  const g = await db.get('SELECT * FROM user_groups WHERE id = ?', [req.params.id]);
  if (!g) return res.status(404).json({ error: 'Groupe introuvable' });
  const b = req.body || {};
  await db.update('user_groups', g.id, await groupBody({ name: g.name, description: g.description, ...b }));
  res.json(groupOut(await db.get('SELECT * FROM user_groups WHERE id = ?', [g.id])));
}));
r.delete('/user-groups/:id', requirePerm('users.manage'), wrap(async (req, res) => {
  const id = +req.params.id;
  await db.run('DELETE FROM user_groups WHERE id = ?', [id]);
  for (const pg of await db.all('SELECT id, user_groups FROM status_pages')) {
    const l = db.json(pg.user_groups, []) || [];
    if (l.includes(id)) await db.update('status_pages', pg.id, { user_groups: JSON.stringify(l.filter((x) => x !== id)) });
  }
  res.json({ ok: true });
}));

// ======================= Extra status pages =======================
const pageOut = (p) => ({ id: p.id, name: p.name, slug: p.slug, tags: db.json(p.tags, []) || [], probe_ids: db.json(p.probe_ids, []) || [],
  private: !!Number(p.private), hide_main: !!Number(p.hide_main), user_groups: db.json(p.user_groups, []) || [], group_by: p.group_by === 'tags' ? 'tags' : 'groups', sort: p.sort, created_at: p.created_at });
async function pageBody(b, ex) {
  const name = String(b.name ?? (ex && ex.name) ?? '').trim().slice(0, 120);
  if (!name) throw bad('Nom de la page requis');
  const slug = String(b.slug ?? (ex && ex.slug) ?? slugify(name)).trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,59}$/.test(slug)) throw bad('Adresse : lettres minuscules, chiffres et tirets uniquement (60 max)');
  const dupe = await db.get('SELECT id FROM status_pages WHERE slug = ?', [slug]);
  if (dupe && (!ex || dupe.id !== ex.id)) throw bad('Cette adresse est déjà utilisée par une autre page');
  const probe = await db.get('SELECT name FROM probes WHERE slug = ?', [slug]);
  if (probe) throw bad(`Cette adresse est déjà celle de la sonde « ${probe.name} » (/status/${slug})`);
  const tags = [...new Set((Array.isArray(b.tags) ? b.tags : db.json(ex && ex.tags, []) || []).map(cleanTag).filter(Boolean))].slice(0, 50);
  const probeIds = [...new Set((Array.isArray(b.probe_ids) ? b.probe_ids : db.json(ex && ex.probe_ids, []) || []).map(Number).filter((x) => x > 0))];
  const priv = b.private === undefined ? !!(ex && Number(ex.private)) : !!b.private;
  const hideMain = b.hide_main === undefined ? !!(ex && Number(ex.hide_main)) : !!b.hide_main;
  const groups = [...new Set((Array.isArray(b.user_groups) ? b.user_groups : db.json(ex && ex.user_groups, []) || []).map(Number).filter((x) => x > 0))];
  return { name, slug, tags: JSON.stringify(tags), probe_ids: JSON.stringify(probeIds), private: priv ? 1 : 0, hide_main: hideMain ? 1 : 0,
    user_groups: JSON.stringify(groups), group_by: (b.group_by ?? (ex && ex.group_by)) === 'tags' ? 'tags' : 'groups' };
}
r.get('/status-pages', requirePerm('status.edit'), wrap(async (req, res) => res.json((await db.all('SELECT * FROM status_pages ORDER BY sort, id')).map(pageOut))));
r.post('/status-pages', requirePerm('status.edit'), wrap(async (req, res) => {
  const data = await pageBody(req.body || {}); data.created_at = Date.now();
  const n = await db.get('SELECT COUNT(*) AS n FROM status_pages'); data.sort = Number(n.n);
  const ins = await db.insert('status_pages', data);
  res.json(pageOut(await db.get('SELECT * FROM status_pages WHERE id = ?', [ins.id])));
}));
r.put('/status-pages/:id', requirePerm('status.edit'), wrap(async (req, res) => {
  const ex = await db.get('SELECT * FROM status_pages WHERE id = ?', [req.params.id]);
  if (!ex) return res.status(404).json({ error: 'Page introuvable' });
  await db.update('status_pages', ex.id, await pageBody(req.body || {}, ex));
  hub().broadcastPublicRefresh();
  res.json(pageOut(await db.get('SELECT * FROM status_pages WHERE id = ?', [ex.id])));
}));
r.delete('/status-pages/:id', requirePerm('status.edit'), wrap(async (req, res) => {
  await db.run('DELETE FROM status_pages WHERE id = ?', [req.params.id]); res.json({ ok: true });
}));

r.post('/probes/:id/token', requirePerm('probes.manage'), wrap(async (req, res) => {
  const t = token('phx_pr');
  await db.update('probes', req.params.id, { token: t });
  res.json({ token: t });
}));

r.post('/probes/:id/check', requirePerm('probes.view'), wrap(async (req, res) => { await sched.runNow(+req.params.id); res.json({ ok: true }); }));

r.post('/probes/:id/manual', requirePerm('probes.manage'), wrap(async (req, res) => {
  const st = ['up', 'down', 'degraded'].includes(req.body.status) ? req.body.status : 'up';
  await sched.setManual(+req.params.id, st, req.body.msg);
  res.json({ ok: true });
}));

r.post('/probes/test', requirePerm('probes.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  let target = b.agent_target;
  if (target && target.manager === 'host') {
    const ex = b.id ? await db.get('SELECT agent_target FROM probes WHERE id = ?', [b.id]) : null;
    try { target = JSON.parse(sanitizeTarget(target, ex && ex.agent_target)); } catch (e) { return res.json({ status: 'down', latency: null, msg: e.message }); }
  }
  const out = await sched.testConfig({ id: 0, type: b.type, config: b.config || {}, timeout_s: int(b.timeout_s, 15, 1, 60), agent_id: b.agent_id, agent_target: target });
  res.json(out);
}));

r.post('/probes/:id/action', wrap(async (req, res) => {
  const action = String((req.body || {}).action || '');
  const perm = action === 'stop' || action === 'kill' ? 'service.stop' : 'service.restart';
  if (!auth.can(req.user, perm)) return res.status(403).json({ error: `Permission requise : ${perm}` });
  const p = await sched.loadProbe(req.params.id);
  if (!p) return res.status(404).json({ error: 'Sonde introuvable' });
  try { const out = await hub().control(p, action); res.json({ ok: !!out.ok, output: out.output || '' }); } catch (e) { res.status(400).json({ error: e.message }); }
}));

// Live state of the hosting-panel server behind a probe (resources + limits).
r.get('/probes/:id/host', requirePerm('probes.view'), wrap(async (req, res) => {
  const p = await sched.loadProbe(req.params.id);
  if (!p || !hosts.isHost(p)) return res.status(404).json({ error: 'Sonde non liée à un hébergeur' });
  try {
    const conn = await hosts.connFor(p);
    const [r1, d] = await Promise.all([hosts.resources(conn, p.agent_target.server), hosts.details(conn, p.agent_target.server).catch(() => null)]);
    res.json({ ...r1, limits: d ? d.limits : {}, name: d ? d.name : p.agent_target.server_name, ip: d && d.ip, port: d && d.port, live: hosts.liveStats.get(p.id) || null });
  } catch (e) { res.json({ error: e.message }); }
}));

r.get('/probes/:id/logs', requirePerm('console.read'), (req, res) => res.json(logs.get(+req.params.id) || []));

// ======================= Incidents =======================
r.get('/incidents', requirePerm('probes.view'), wrap(async (req, res) => {
  const list = await db.all(`SELECT i.*, p.name AS probe_name FROM incidents i LEFT JOIN probes p ON p.id = i.probe_id ORDER BY (i.status = 'open') DESC, i.started_at DESC LIMIT 200`);
  for (const i of list) { const c = await db.get('SELECT COUNT(*) AS n FROM incident_updates WHERE incident_id = ?', [i.id]); i.n_updates = Number(c.n); }
  res.json(list);
}));
r.get('/incidents/:id', requirePerm('probes.view'), wrap(async (req, res) => {
  const inc = await incidents.getIncident(req.params.id);
  if (!inc) return res.status(404).json({ error: 'Incident introuvable' });
  res.json(inc);
}));
r.post('/incidents', requirePerm('incidents.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  const probe = b.probe_id ? await sched.loadProbe(b.probe_id) : null;
  const inc = await incidents.open(probe, { title: String(b.title || 'Incident').slice(0, 255), kind: b.kind || 'down', message: b.message || '', auto: false,
    author: req.user.username, isPublic: b.public !== false, state: b.state || 'enquete' });
  if (b.close_mode) await db.update('incidents', inc.id, { close_mode: b.close_mode === 'auto' ? 'auto' : 'manual' });
  notifier.notify({ event: 'down', probe, ref: inc.ref, kind: 'Incident déclaré', head: `Incident déclaré : **${inc.title}**.`, title: inc.title, team: b.message || null, step: inc.state,
    link: probe && probe.slug ? `${cfg.PUBLIC_URL}/status/${probe.slug}` : `${cfg.PUBLIC_URL}/status`, link_label: 'Suivre l’incident sur la page de statut →', short: 'incident déclaré',
    facts: [['Statut', incidents.STATES[inc.state]], ['Service', probe ? probe.name : null], ['Ouvert', notifier.ts(Date.now())]] });
  res.json(inc);
}));
r.post('/incidents/:id/updates', requirePerm('incidents.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  const state = Object.keys(incidents.STATES).includes(b.state) ? b.state : 'info';
  const inc = await incidents.addUpdate(+req.params.id, { state, message: String(b.message || '').slice(0, 4000), author: req.user.username,
    isPublic: b.public !== false, notifyIt: b.notify !== false });
  res.json(inc);
}));
r.put('/incidents/:id', requirePerm('incidents.manage'), wrap(async (req, res) => {
  const b = req.body || {}; const patch = {};
  if (b.title) patch.title = String(b.title).slice(0, 255);
  if (b.close_mode) patch.close_mode = b.close_mode === 'auto' ? 'auto' : 'manual';
  if (b.public !== undefined) patch.public = b.public ? 1 : 0;
  await db.update('incidents', req.params.id, patch);
  const inc = await incidents.getIncident(req.params.id); bus.emit('incident', inc); res.json(inc);
}));
r.delete('/incidents/:id', requirePerm('incidents.manage'), wrap(async (req, res) => {
  await db.run('DELETE FROM incident_updates WHERE incident_id = ?', [req.params.id]);
  await db.run('DELETE FROM incidents WHERE id = ?', [req.params.id]);
  hub().broadcastPublicRefresh(); res.json({ ok: true });
}));

// ======================= Maintenances =======================
const maintOut = (m) => ({ ...m, probe_ids: db.json(m.probe_ids, []), steps: db.json(m.steps, []), timeline: db.json(m.timeline, []) });
r.get('/maintenances', requirePerm('probes.view'), wrap(async (req, res) => {
  res.json((await db.all("SELECT * FROM maintenances ORDER BY (status = 'active') DESC, (status = 'planned') DESC, starts_at DESC LIMIT 200")).map(maintOut));
}));
r.post('/maintenances', requirePerm('maintenance.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  const starts = +b.starts_at || Date.now();
  const ends = +b.ends_at || starts + 3600e3;
  if (ends <= starts) return res.status(400).json({ error: 'La fin doit être après le début.' });
  const ref = await incidents.nextRef('maintenances', 'MNT');
  const steps = (Array.isArray(b.steps) ? b.steps : []).map((s) => ({ name: String(s.name || s).slice(0, 120), done: false, ts: null })).filter((s) => s.name);
  const data = { ref, title: String(b.title || 'Maintenance').slice(0, 255), description: String(b.description || '').slice(0, 4000),
    probe_ids: JSON.stringify((b.probe_ids || []).map(Number)), starts_at: starts, ends_at: ends, status: starts <= Date.now() ? 'active' : 'planned',
    steps: JSON.stringify(steps), timeline: '[]', announce: b.announce === false ? 0 : 1, auto_messages: b.auto_messages === false ? 0 : 1,
    suppress_incidents: b.suppress_incidents === false ? 0 : 1, public: b.public === false ? 0 : 1, created_by: req.user.username, created_at: Date.now() };
  const ins = await db.insert('maintenances', data);
  const m = await db.get('SELECT * FROM maintenances WHERE id = ?', [ins.id]);
  if (data.announce) await incidents.maintTimeline(m, { state: 'planned', label: 'Maintenance planifiée', message: `${data.description || data.title} — du ${new Date(starts).toLocaleString(require('../i18n').locale())} au ${new Date(ends).toLocaleString(require('../i18n').locale())}.`, author: req.user.username }, true);
  if (data.status === 'active' && data.auto_messages) await incidents.maintTimeline(await db.get('SELECT * FROM maintenances WHERE id = ?', [ins.id]), { state: 'active', label: 'Maintenance commencée', message: data.description || 'La maintenance a commencé.', author: 'auto' }, false);
  await incidents.refreshMaint();
  bus.emit('maintenance', { id: ins.id });
  res.json(maintOut(await db.get('SELECT * FROM maintenances WHERE id = ?', [ins.id])));
}));
r.put('/maintenances/:id', requirePerm('maintenance.manage'), wrap(async (req, res) => {
  const m = await db.get('SELECT * FROM maintenances WHERE id = ?', [req.params.id]);
  if (!m) return res.status(404).json({ error: 'Maintenance introuvable' });
  const b = req.body || {}; const patch = {};
  if (Array.isArray(b.steps)) {
    const old = db.json(m.steps, []);
    const steps = b.steps.map((s, i) => ({ name: String(s.name).slice(0, 120), done: !!s.done, ts: s.done ? (old[i] && old[i].done ? old[i].ts : Date.now()) : null }));
    patch.steps = JSON.stringify(steps);
    const newly = steps.filter((s, i) => s.done && !(old[i] && old[i].done));
    for (const s of newly) await incidents.maintTimeline(m, { state: 'step', label: 'Étape terminée', message: s.name, author: req.user.username }, false);
  }
  if (b.status && ['planned', 'active', 'done', 'cancelled'].includes(b.status)) {
    patch.status = b.status;
    if (b.status === 'done') { patch.ends_at = Date.now(); await incidents.maintTimeline(m, { state: 'done', label: 'Maintenance terminée', message: b.message || 'Maintenance terminée.', author: req.user.username }, !!m.auto_messages); }
    if (b.status === 'active') patch.starts_at = Math.min(m.starts_at, Date.now());
  }
  ['title', 'description'].forEach((k) => { if (b[k] !== undefined) patch[k] = String(b[k]); });
  if (b.starts_at) patch.starts_at = +b.starts_at;
  if (b.ends_at) patch.ends_at = +b.ends_at;
  if (b.probe_ids) patch.probe_ids = JSON.stringify(b.probe_ids.map(Number));
  if (b.message && !b.status) await incidents.maintTimeline(m, { state: 'info', label: 'Mise à jour', message: String(b.message), author: req.user.username }, !!b.notify);
  await db.update('maintenances', m.id, patch);
  await incidents.refreshMaint();
  bus.emit('maintenance', { id: m.id });
  res.json(maintOut(await db.get('SELECT * FROM maintenances WHERE id = ?', [m.id])));
}));
r.delete('/maintenances/:id', requirePerm('maintenance.manage'), wrap(async (req, res) => {
  await db.run('DELETE FROM maintenances WHERE id = ?', [req.params.id]); await incidents.refreshMaint(); bus.emit('maintenance', { id: +req.params.id }); res.json({ ok: true });
}));

// ======================= Overview =======================
r.get('/overview', requirePerm('probes.view'), wrap(async (req, res) => {
  const probes = await db.all('SELECT id, name, type, status, last_latency, active FROM probes');
  const count = (st) => probes.filter((p) => p.active && p.status === st).length;
  const ids = probes.map((p) => p.id);
  const u30 = await stats.uptime(ids, 30 * 864e5);
  const vals = Object.values(u30).map((x) => x.pct).filter((x) => x !== null);
  const agents = await db.all('SELECT id FROM agents');
  res.json({
    counts: { total: probes.length, up: count('up'), degraded: count('degraded'), down: count('down'), maintenance: count('maintenance'), paused: probes.filter((p) => !p.active).length },
    uptime30: vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null,
    agents: { total: agents.length, online: agents.filter((a) => hub().agentOnline(a.id)).length },
    events: await db.all('SELECT * FROM events_log ORDER BY ts DESC LIMIT 15'),
    incidents: await db.all("SELECT i.*, p.name AS probe_name FROM incidents i LEFT JOIN probes p ON p.id = i.probe_id WHERE i.status = 'open' ORDER BY started_at DESC"),
    maintenances: (await db.all("SELECT * FROM maintenances WHERE status IN ('active','planned') ORDER BY starts_at")).map(maintOut),
  });
}));

// ======================= Users =======================
r.get('/users', requirePerm('users.manage'), wrap(async (req, res) => res.json((await db.all('SELECT * FROM users ORDER BY id')).map(auth.publicUser))));
r.post('/users', requirePerm('users.manage'), wrap(async (req, res) => {
  const b = req.body || {};
  if (!/^[\w.\-]{3,32}$/.test(b.username || '')) return res.status(400).json({ error: 'Nom d’utilisateur invalide.' });
  if (!b.password || b.password.length < 8) return res.status(400).json({ error: 'Mot de passe : 8 caractères minimum.' });
  if (await db.get('SELECT id FROM users WHERE username = ?', [b.username])) return res.status(409).json({ error: 'Ce nom existe déjà.' });
  const role = b.role === 'admin' && req.user.role === 'superadmin' ? 'admin' : 'user';
  const ins = await db.insert('users', { username: b.username, email: b.email || null, password_hash: await auth.hash(b.password), role,
    permissions: JSON.stringify((b.permissions || []).filter((p) => auth.ALL.includes(p))), note: b.note || null, protected: 0, created_at: Date.now() });
  res.json(auth.publicUser(await db.get('SELECT * FROM users WHERE id = ?', [ins.id])));
}));
r.put('/users/:id', requirePerm('users.manage'), wrap(async (req, res) => {
  const u = await db.get('SELECT * FROM users WHERE id = ?', [req.params.id]);
  if (!u) return res.status(404).json({ error: 'Utilisateur introuvable' });
  const b = req.body || {}; const patch = {};
  if (u.protected && u.id !== req.user.id && req.user.role !== 'superadmin') return res.status(403).json({ error: 'Compte protégé.' });
  if (!u.protected) {
    if (Array.isArray(b.permissions)) patch.permissions = JSON.stringify(b.permissions.filter((p) => auth.ALL.includes(p)));
    if (b.role && req.user.role === 'superadmin') patch.role = b.role === 'admin' ? 'admin' : 'user';
  }
  if (b.email !== undefined) patch.email = b.email || null;
  if (b.note !== undefined) patch.note = String(b.note).slice(0, 190);
  if (b.password) { if (b.password.length < 8) return res.status(400).json({ error: '8 caractères minimum.' }); patch.password_hash = await auth.hash(b.password); }
  await db.update('users', u.id, patch); auth.invalidate(u.id);
  res.json(auth.publicUser(await db.get('SELECT * FROM users WHERE id = ?', [u.id])));
}));
r.delete('/users/:id', requirePerm('users.manage'), wrap(async (req, res) => {
  const u = await db.get('SELECT * FROM users WHERE id = ?', [req.params.id]);
  if (!u) return res.status(404).json({ error: 'Utilisateur introuvable' });
  if (u.protected) return res.status(403).json({ error: 'Ce compte est protégé et ne peut pas être supprimé.' });
  if (u.id === req.user.id) return res.status(400).json({ error: 'Vous ne pouvez pas supprimer votre propre compte.' });
  await db.run('DELETE FROM users WHERE id = ?', [u.id]); auth.invalidate(u.id);
  res.json({ ok: true });
}));

// ======================= Settings / groups / agents =======================
r.get('/settings', requireAuth, wrap(async (req, res) => {
  const all = { ...settings.all() };
  if (all.globalping_token && !auth.can(req.user, 'settings.manage')) all.globalping_token = '••••';
  res.json({ settings: all, env: { db: cfg.DB_TYPE === 'mysql' ? `MySQL ${cfg.DB_HOST}:${cfg.DB_PORT}/${cfg.DB_NAME}` : `SQLite ${cfg.SQLITE_PATH}`,
    public_url: cfg.PUBLIC_URL, env_admin: cfg.ADMIN_USERNAME || null, port: cfg.PORT } });
}));
r.put('/settings', requirePerm('settings.manage', 'status.edit'), wrap(async (req, res) => {
  const b = req.body || {};
  const publicKeys = ['site_name', 'logo_url', 'logo_show_name', 'logo_favicon', 'logo_login', 'accent', 'discord_url', 'footer_text', 'layout', 'blocks', 'default_period', 'refresh_s', 'show_refresh'];
  // Tag colours have their own route (/tags): never overwritten by a save of this form.
  const allowed = (auth.can(req.user, 'settings.manage') ? Object.keys(settings.DEFAULTS) : publicKeys).filter((k) => k !== 'tag_meta');
  const patch = {};
  for (const k of allowed) if (b[k] !== undefined) patch[k] = b[k];
  if (patch.globalping_token === '••••') delete patch.globalping_token;
  ['min_interval_s', 'max_concurrent_per_host', 'cert_days', 'domain_days', 'incident_stable_s', 'heartbeat_retention_days', 'stats_retention_days', 'refresh_s']
    .forEach((k) => { if (patch[k] !== undefined) patch[k] = int(patch[k], settings.DEFAULTS[k], k === 'min_interval_s' ? 5 : k === 'refresh_s' ? 30 : 0, k === 'refresh_s' ? 3600 : 1e6); });
  if (patch.layout && !['classic', 'modern'].includes(patch.layout)) delete patch.layout;
  if (patch.accent && !/^#[0-9a-f]{6}$/i.test(patch.accent)) delete patch.accent;
  if (patch.lang !== undefined && !require('../i18n').LANGS[patch.lang]) delete patch.lang;
  const langChanged = patch.lang !== undefined && patch.lang !== settings.get('lang');
  await settings.set(patch);
  // A language change reloads every open page (admin and public) in the new language.
  if (langChanged) hub().broadcastReload(); else hub().broadcastPublicRefresh();
  const out = { ...settings.all() };
  if (out.globalping_token && !auth.can(req.user, 'settings.manage')) out.globalping_token = '••••';
  res.json(out);
}));

// Logo upload: raw image body (2 MB max), stored in data/uploads and served from /uploads.
const LOGO_TYPES = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg' };
const LOGO_RE = /^\/uploads\/logo-[a-f0-9]{12}\.(png|jpg|webp|gif|svg)$/;
const uploadsDir = () => { const d = path.join(cfg.DATA_DIR, 'uploads'); fs.mkdirSync(d, { recursive: true }); return d; };
const dropLogo = (url) => { if (LOGO_RE.test(url || '')) fs.rm(path.join(uploadsDir(), path.basename(url)), { force: true }, () => {}); };
const looksLike = (b, ext) => {
  if (ext === 'png') return b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (ext === 'jpg') return b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
  if (ext === 'gif') return b.subarray(0, 4).toString('latin1') === 'GIF8';
  if (ext === 'webp') return b.subarray(0, 4).toString('latin1') === 'RIFF' && b.subarray(8, 12).toString('latin1') === 'WEBP';
  const t = b.toString('utf8');
  return /<svg[\s>]/i.test(t.slice(0, 4096)) && !/<script|<foreignObject|javascript:/i.test(t);
};
r.post('/settings/logo', requirePerm('settings.manage', 'status.edit'), express.raw({ type: Object.keys(LOGO_TYPES), limit: '2mb' }), wrap(async (req, res) => {
  const ext = LOGO_TYPES[String(req.headers['content-type'] || '').split(';')[0].trim()];
  if (!ext || !Buffer.isBuffer(req.body) || !req.body.length) throw bad('Format non pris en charge (PNG, JPG, WebP, GIF ou SVG)');
  if (!looksLike(req.body, ext)) throw bad('Le fichier ne correspond pas à une image valide');
  const name = `logo-${crypto.createHash('sha256').update(req.body).digest('hex').slice(0, 12)}.${ext}`;
  fs.writeFileSync(path.join(uploadsDir(), name), req.body);
  const old = settings.get('logo_url'); const url = `/uploads/${name}`;
  await settings.set({ logo_url: url });
  if (old !== url) dropLogo(old);
  hub().broadcastPublicRefresh();
  res.json({ logo_url: url });
}));
r.delete('/settings/logo', requirePerm('settings.manage', 'status.edit'), wrap(async (req, res) => {
  dropLogo(settings.get('logo_url'));
  await settings.set({ logo_url: '' });
  hub().broadcastPublicRefresh();
  res.json({ logo_url: '' });
}));

r.get('/groups', requireAuth, wrap(async (req, res) => res.json(await db.all('SELECT * FROM status_groups ORDER BY sort, id'))));
r.post('/groups', requirePerm('status.edit', 'probes.manage'), wrap(async (req, res) => {
  const n = await db.get('SELECT COUNT(*) AS n FROM status_groups');
  const ins = await db.insert('status_groups', { name: String((req.body || {}).name || 'Groupe').slice(0, 120), sort: Number(n.n), collapsed: req.body.collapsed ? 1 : 0, public: req.body.public === false ? 0 : 1 });
  hub().broadcastPublicRefresh();
  res.json(await db.get('SELECT * FROM status_groups WHERE id = ?', [ins.id]));
}));
r.put('/groups/:id', requirePerm('status.edit', 'probes.manage'), wrap(async (req, res) => {
  const b = req.body || {}; const patch = {};
  if (b.name !== undefined) patch.name = String(b.name).slice(0, 120);
  if (b.collapsed !== undefined) patch.collapsed = b.collapsed ? 1 : 0;
  if (b.public !== undefined) patch.public = b.public ? 1 : 0;
  if (b.sort !== undefined) patch.sort = int(b.sort, 0);
  await db.update('status_groups', req.params.id, patch); hub().broadcastPublicRefresh(); res.json({ ok: true });
}));
r.post('/groups/order', requirePerm('status.edit', 'probes.manage'), wrap(async (req, res) => {
  const ids = (req.body.ids || []).map(Number);
  for (let i = 0; i < ids.length; i++) await db.update('status_groups', ids[i], { sort: i });
  hub().broadcastPublicRefresh(); res.json({ ok: true });
}));
r.delete('/groups/:id', requirePerm('status.edit', 'probes.manage'), wrap(async (req, res) => {
  await db.run('UPDATE probes SET group_id = NULL WHERE group_id = ?', [req.params.id]);
  await db.run('DELETE FROM status_groups WHERE id = ?', [req.params.id]); hub().broadcastPublicRefresh(); res.json({ ok: true });
}));

// ======================= Hosting panels =======================
const canHosts = (req, res, next) => (auth.can(req.user, 'hosts.manage') || auth.can(req.user, 'probes.manage') ? next() : res.status(403).json({ error: 'Permission requise : hosts.manage' }));
async function hostUsage() {
  const rows = await db.all("SELECT id, name, agent_target FROM probes WHERE agent_target LIKE '%\"host\"%'");
  const m = {};
  rows.forEach((r1) => { const t = db.json(r1.agent_target, {}); if (t && t.host_id) (m[t.host_id] = m[t.host_id] || []).push({ id: r1.id, name: r1.name, server: t.server }); });
  return m;
}
function hostBody(b, ex) {
  const name = String(b.name || '').trim().slice(0, 120);
  if (!name) throw bad('Nom requis');
  const type = hosts.TYPES[b.type] ? b.type : 'pterodactyl';
  const url = hosts.normUrl(b.url);
  const out = { name, type, url, verify_tls: b.verify_tls === false ? 0 : 1, admin_all: b.admin_all ? 1 : 0, stop_timeout_s: int(b.stop_timeout_s, ex ? Number(ex.stop_timeout_s) || 45 : 45, 10, 600) };
  const k = String(b.key || '').trim();
  if (k && k !== '••••') {
    if (/^ptla_/.test(k)) throw bad('Clé « Application » (ptla_) : il faut une clé client (ptlc_), créée dans Compte → API Credentials');
    out.api_key = hosts.enc(k); out.key_hint = hosts.hint(k);
  } else if (!ex) throw bad('Clé API requise');
  return out;
}
r.get('/hosts', canHosts, wrap(async (req, res) => {
  const use = await hostUsage();
  res.json((await db.all('SELECT * FROM hosts ORDER BY name')).map((h) => ({ ...hosts.rowOut(h), probes: use[h.id] || [] })));
}));
r.post('/hosts', requirePerm('hosts.manage'), wrap(async (req, res) => {
  const data = hostBody(req.body || {}); data.created_at = Date.now();
  const ins = await db.insert('hosts', data);
  let t; try { t = await hosts.test(await hosts.connOf(ins.id)); await hosts.markHost(ins.id, true, '', t.servers.length); } catch (e) { t = { ok: false, error: e.message }; await hosts.markHost(ins.id, false, e.message); }
  res.json({ ...hosts.rowOut(await db.get('SELECT * FROM hosts WHERE id = ?', [ins.id])), test: t });
}));
r.put('/hosts/:id', requirePerm('hosts.manage'), wrap(async (req, res) => {
  const ex = await db.get('SELECT * FROM hosts WHERE id = ?', [req.params.id]);
  if (!ex) return res.status(404).json({ error: 'Hébergeur introuvable' });
  await db.update('hosts', ex.id, hostBody(req.body || {}, ex));
  let t; try { t = await hosts.test(await hosts.connOf(ex.id)); await hosts.markHost(ex.id, true, '', t.servers.length); } catch (e) { t = { ok: false, error: e.message }; await hosts.markHost(ex.id, false, e.message); }
  const use = (await hostUsage())[ex.id] || [];
  use.forEach((p) => hosts.restartStream(p.id));
  res.json({ ...hosts.rowOut(await db.get('SELECT * FROM hosts WHERE id = ?', [ex.id])), test: t });
}));
r.delete('/hosts/:id', requirePerm('hosts.manage'), wrap(async (req, res) => {
  const id = +req.params.id;
  const use = (await hostUsage())[id] || [];
  for (const p of use) { await db.update('probes', p.id, { agent_target: JSON.stringify(null) }); hosts.stop(p.id); await sched.reload(p.id); }
  await db.run('DELETE FROM hosts WHERE id = ?', [id]);
  res.json({ ok: true, unlinked: use.length });
}));
// Test before saving: typed key, or the stored one (host id / probe id) when the form shows it masked.
r.post('/hosts/test', canHosts, wrap(async (req, res) => {
  const b = req.body || {};
  try {
    let k = String(b.key || '').trim();
    let conn;
    if ((!k || k === '••••') && b.id) { conn = await hosts.connOf(b.id); if (b.url) conn.url = hosts.normUrl(b.url); }
    else if ((!k || k === '••••') && b.probe_id) { const p = await sched.loadProbe(b.probe_id); conn = await hosts.connFor(p); if (b.url) conn.url = hosts.normUrl(b.url); }
    else {
      if (!k) throw bad('Clé API requise');
      if (/^ptla_/.test(k)) throw bad('Clé « Application » (ptla_) : il faut une clé client (ptlc_), créée dans Compte → API Credentials');
      conn = { url: hosts.normUrl(b.url), key: k };
    }
    if (b.verify_tls !== undefined) conn.verify_tls = b.verify_tls !== false;
    if (b.admin_all !== undefined) conn.admin_all = !!b.admin_all;
    res.json(await hosts.test(conn));
  } catch (e) { res.json({ ok: false, error: e.message }); }
}));
r.get('/hosts/:id/servers', canHosts, wrap(async (req, res) => {
  let conn; try { conn = await hosts.connOf(req.params.id); } catch (e) { return res.status(404).json({ error: e.message }); }
  try {
    const list = await hosts.listServers(conn);
    await hosts.markHost(conn.id, true, '', list.length);
    if (req.query.stats) {
      let i = 0;
      const worker = async () => { while (i < list.length) { const s = list[i++]; try { Object.assign(s, await hosts.resources(conn, s.id)); } catch (e) { s.state = 'unknown'; s.error = e.message; } } };
      await Promise.all(Array.from({ length: Math.min(6, list.length) }, worker));
    }
    const use = (await hostUsage())[conn.id] || [];
    list.forEach((s) => { s.probes = use.filter((p) => p.server === s.id); });
    res.json(list);
  } catch (e) { await hosts.markHost(conn.id, false, e.message); res.status(502).json({ error: e.message }); }
}));

r.get('/agents', requireAuth, wrap(async (req, res) => {
  const list = await db.all('SELECT * FROM agents ORDER BY id');
  const full = auth.can(req.user, 'settings.manage');
  res.json(list.map((a) => ({ ...a, token: full ? a.token : undefined, info: db.json(a.info, {}), online: hub().agentOnline(a.id) })));
}));
r.post('/agents', requirePerm('settings.manage'), wrap(async (req, res) => {
  const ins = await db.insert('agents', { name: String((req.body || {}).name || 'Agent').slice(0, 120), token: token('phx_ag'), created_at: Date.now() });
  res.json(await db.get('SELECT * FROM agents WHERE id = ?', [ins.id]));
}));
r.post('/agents/:id/token', requirePerm('settings.manage'), wrap(async (req, res) => {
  const t = token('phx_ag'); await db.update('agents', req.params.id, { token: t }); res.json({ token: t });
}));
r.delete('/agents/:id', requirePerm('settings.manage'), wrap(async (req, res) => {
  await db.run('UPDATE probes SET agent_id = NULL WHERE agent_id = ?', [req.params.id]);
  await db.run('DELETE FROM agents WHERE id = ?', [req.params.id]); res.json({ ok: true });
}));
r.get('/agents/:id/services', requirePerm('probes.manage'), wrap(async (req, res) => {
  try { const out = await hub().agentRequest(+req.params.id, { t: 'list' }, 15000); res.json(out.services || []); } catch (e) { res.status(400).json({ error: e.message }); }
}));

// ======================= Webhooks =======================
const hookOut = (h) => ({ ...notifier.hookRow(h) });
r.get('/webhooks', requirePerm('webhooks.manage', 'probes.manage'), wrap(async (req, res) => res.json((await db.all('SELECT * FROM webhooks ORDER BY id')).map(hookOut))));
r.get('/webhooks/meta', requireAuth, (req, res) => res.json({ events: notifier.EVENTS, fields: notifier.FIELDS }));
function hookData(b) {
  return { name: String(b.name || 'Webhook').slice(0, 120), kind: b.kind === 'http' ? 'http' : 'discord', url: String(b.url || ''),
    username: b.username ? String(b.username).slice(0, 80) : null, avatar_url: b.avatar_url || null, link_url: b.link_url || null,
    events: JSON.stringify(b.events || notifier.DEFAULT_EVENTS()), fields: JSON.stringify(b.fields || notifier.FIELDS),
    min_delay_s: int(b.min_delay_s, 60, 0, 86400), group_threshold: int(b.group_threshold, 5, 0, 1000), is_default: b.is_default === false ? 0 : 1, active: b.active === false ? 0 : 1 };
}
r.post('/webhooks', requirePerm('webhooks.manage'), wrap(async (req, res) => {
  const d = hookData(req.body || {}); if (!/^https?:\/\//.test(d.url)) return res.status(400).json({ error: 'URL de webhook invalide.' });
  const ins = await db.insert('webhooks', { ...d, created_at: Date.now() });
  res.json(hookOut(await db.get('SELECT * FROM webhooks WHERE id = ?', [ins.id])));
}));
r.put('/webhooks/:id', requirePerm('webhooks.manage'), wrap(async (req, res) => {
  const d = hookData(req.body || {}); if (!/^https?:\/\//.test(d.url)) return res.status(400).json({ error: 'URL de webhook invalide.' });
  await db.update('webhooks', req.params.id, d);
  res.json(hookOut(await db.get('SELECT * FROM webhooks WHERE id = ?', [req.params.id])));
}));
r.delete('/webhooks/:id', requirePerm('webhooks.manage'), wrap(async (req, res) => { await db.run('DELETE FROM webhooks WHERE id = ?', [req.params.id]); res.json({ ok: true }); }));
r.post('/webhooks/preview', requirePerm('webhooks.manage'), (req, res) => {
  const b = req.body || {};
  const h = notifier.hookRow({ ...hookData(b.hook || {}), id: 0 });
  const d = sample(b.event || 'down');
  res.json({ ...notifier.discordPayload(h, d), _images: notifier.imagesOn(), _icon: d.recap ? 'recap' : d.event, _public_url: cfg.PUBLIC_URL });
});
r.post('/webhooks/:id/test', requirePerm('webhooks.manage'), wrap(async (req, res) => {
  const h = await db.get('SELECT * FROM webhooks WHERE id = ?', [req.params.id]);
  if (!h) return res.status(404).json({ error: 'Webhook introuvable' });
  const out = await notifier.sendTo(h, { ...sample((req.body || {}).event || 'down'), force: true });
  res.json({ ok: !!out.ok, status: out.status, error: out.error || (out.ok ? null : out.body) });
}));

function sample(event) {
  const t = Date.now(); const T = notifier.ts;
  const S = {
    down: { kind: 'Incident ouvert', ref: '#INC-0012', head: '**FiveM RP** ne répond plus.', title: 'FiveM RP est hors ligne', reason: 'Délai dépassé après 10 s · 3 vérifications échouées d’affilée',
      link_label: 'Suivre l’incident sur la page de statut →', facts: [['Statut', '🔴 Hors ligne'], ['Depuis', T(t - 120e3)], ['Service', 'Serveur de jeu']] },
    update: { kind: 'Mise à jour', ref: '#INC-0012', step: 'identifie', head: 'Mise à jour sur **FiveM RP** : identifié.', title: 'FiveM RP · identifié',
      team: 'La base de données ne répond plus. On redémarre le serveur, retour prévu dans quelques minutes.', facts: [['Étape', 'Identifié'], ['Par', 'L’équipe'], ['Panne depuis', T(t - 240e3)]] },
    restart: { kind: 'Redémarrage automatique', ref: '#INC-0012', head: '**FiveM RP** est en cours de redémarrage.', title: 'FiveM RP redémarre',
      reason: 'Hors ligne depuis 3 min : Phénix a relancé le service via **Pterodactyl maison**.', facts: [['Tentative', '1 sur 3'], ['Action', 'Redémarrer'], ['Résultat', '🟢 Commande acceptée']] },
    resolved: { kind: 'Incident résolu', ref: '#INC-0012', head: '**FiveM RP** est de nouveau en ligne.', title: 'FiveM RP est de nouveau en ligne', reason: 'Rétabli automatiquement après 4 min stables.',
      facts: [['Durée de la panne', '8 min'], ['Latence', '38 ms'], ['Joueurs', '27 / 64']] },
    degraded: { kind: 'Service dégradé', head: '**API publique** répond lentement.', title: 'API publique est lente', reason: 'Réponse en 2 340 ms, seuil fixé à 1 500 ms.',
      facts: [['Statut', '🟡 Dégradé'], ['Latence', '2 340 ms'], ['Depuis', T(t - 360e3)]] },
    maintenance: { kind: 'Maintenance planifiée', ref: '#MNT-0003', head: 'Maintenance prévue : **Mise à jour du serveur Minecraft**.', title: 'Mise à jour du serveur Minecraft',
      reason: 'Le serveur sera coupé pendant la mise à jour 1.21. Les mondes sont sauvegardés avant l’arrêt.', facts: [['Début', T(t + 10 * 3600e3, 'f')], ['Fin prévue', `${T(t + 10.5 * 3600e3, 't')} (30 min)`], ['Services', 'Minecraft Survie']] },
    cert: { kind: 'Certificat SSL', head: 'Le certificat de **status.exemple.fr** expire bientôt.', title: 'Certificat : 12 jours restants',
      reason: 'Pensez à le renouveler avant l’expiration, sinon les navigateurs afficheront une alerte de sécurité.', facts: [['Domaine', 'status.exemple.fr'], ['Expire le', '31 déc. 2026'], ['Émetteur', 'Let’s Encrypt']] },
    recap: { recap: true, kind: 'Récapitulatif (anti-spam)', head: '5 alertes en moins d’une minute.', title: '5 alertes en moins d’une minute',
      lines: ['🔴 **FiveM RP** · hors ligne', '🔴 **Minecraft Survie** · hors ligne', '🔴 **Bot Discord** · hors ligne', '🟡 **API publique** · dégradé', '🟢 **Site vitrine** · rétabli'],
      reason: 'Plusieurs services sont tombés en même temps : la machine ou le réseau est peut-être en cause.' },
  };
  return { event: event === 'recap' ? 'update' : event, ...(S[event] || S.down), ts: t };
}

module.exports = r;
