'use strict';
const express = require('express');
const db = require('../db');
const auth = require('../auth');
const settings = require('../settings');
const stats = require('../stats');
const sched = require('../monitor/scheduler');
const incidents = require('../incidents');

const r = express.Router();
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

function infoLine(p) {
  const m = p.meta || {}; const o = p.public_opts || {};
  const parts = [];
  if (['discord', 'node'].includes(p.type)) {
    if (o.show_guilds !== false && m.guilds !== undefined) parts.push(`${Number(m.guilds).toLocaleString(require('../i18n').locale())} serveurs`);
    if (o.show_members && m.members !== undefined) parts.push(`${Number(m.members).toLocaleString(require('../i18n').locale())} membres`);
  }
  if (o.show_players !== false && m.players !== undefined) parts.push(`${m.players}${m.max_players ? ' / ' + m.max_players : ''} joueurs`);
  if (m.info) parts.push(String(m.info).slice(0, 80));
  if (o.show_target && p.config) parts.push(p.config.url || p.config.host || '');
  return parts.filter(Boolean).join(' · ');
}

function publicProbe(p, up) {
  const o = p.public_opts || {};
  return { id: p.id, slug: p.slug || String(p.id), name: p.name, status: p.status === 'paused' ? 'paused' : p.status, group_id: p.group_id,
    latency: o.show_latency === false ? null : p.last_latency, info: infoLine(p), uptime: up ? up.pct : null,
    players: o.show_players !== false ? (p.meta || {}).players : undefined, guilds: o.show_guilds !== false ? (p.meta || {}).guilds : undefined };
}

async function updatesFor(incId, publicOnly = true) {
  return db.all(`SELECT ts, state, message, author, auto FROM incident_updates WHERE incident_id = ? ${publicOnly ? 'AND public = 1' : ''} ORDER BY ts DESC, id DESC`, [incId]);
}

r.get('/public/status', wrap(async (req, res) => {
  const s = settings.all();
  const admin = !!(req.user && auth.isAdminRole(req.user.role));
  const period = stats.PERIODS[req.query.period] ? req.query.period : s.default_period;
  const ms = { '24h': 864e5, '7j': 7 * 864e5, '30j': 30 * 864e5, '90j': 90 * 864e5 }[period];
  const groups = await db.all('SELECT * FROM status_groups ORDER BY sort, id');
  const privateIds = new Set(groups.filter((g) => Number(g.public) === 0).map((g) => g.id));
  // Private groups: hidden from visitors, still shown to admins (with a badge).
  const rows = (await db.all('SELECT * FROM probes WHERE public = 1 AND active = 1 AND parent_id IS NULL ORDER BY sort, name')).map(sched.parseProbe)
    .filter((p) => admin || !privateIds.has(p.group_id));
  const ids = rows.map((p) => p.id);
  const [up, up30, hist] = await Promise.all([stats.uptime(ids, ms), stats.uptime(ids, 30 * 864e5), stats.history(ids, period)]);
  const probes = rows.map((p) => ({ ...publicProbe(p, up[p.id]), bars: hist.buckets[p.id] }));
  const outGroups = groups.map((g) => ({ id: g.id, name: g.name, collapsed: !!g.collapsed, private: privateIds.has(g.id), items: probes.filter((p) => p.group_id === g.id) })).filter((g) => g.items.length);
  const orphans = probes.filter((p) => !groups.some((g) => g.id === p.group_id));
  if (orphans.length) outGroups.push({ id: 0, name: groups.length ? 'Autres' : 'Services', collapsed: false, items: orphans });

  const openInc = await db.all("SELECT * FROM incidents WHERE status = 'open' AND public = 1 ORDER BY started_at DESC");
  for (const i of openInc) { i.updates = await updatesFor(i.id); i.probe_slug = (rows.find((p) => p.id === i.probe_id) || {}).slug; }
  const maints = (await db.all("SELECT * FROM maintenances WHERE public = 1 AND status IN ('active','planned') ORDER BY starts_at")).map((m) => ({
    id: m.id, ref: m.ref, title: m.title, description: m.description, status: m.status, starts_at: m.starts_at, ends_at: m.ends_at,
    steps: db.json(m.steps, []), timeline: db.json(m.timeline, []).slice(0, 5), probes: db.json(m.probe_ids, []).map((id) => (rows.find((p) => p.id === id) || {}).name).filter(Boolean) }));
  const past = await db.all("SELECT i.id, i.ref, i.title, i.started_at, i.resolved_at, i.auto_opened, i.close_mode, i.probe_id FROM incidents i WHERE i.status = 'resolved' AND i.public = 1 AND i.started_at > ? ORDER BY i.started_at DESC LIMIT 10", [Date.now() - 30 * 864e5]);
  for (const i of past) { const last = await db.get('SELECT author, auto FROM incident_updates WHERE incident_id = ? ORDER BY ts DESC, id DESC LIMIT 1', [i.id]); i.auto_closed = !!(last && last.auto); i.probe_slug = (rows.find((p) => p.id === i.probe_id) || {}).slug; }

  const vals = Object.values(up30).map((x) => x.pct).filter((x) => x !== null);
  const sum = (k) => rows.reduce((a, p) => a + (Number((p.meta || {})[k]) || 0), 0);
  const month = new Date(); month.setDate(1); month.setHours(0, 0, 0, 0);
  const incMonth = await db.get('SELECT COUNT(*) AS n FROM incidents WHERE public = 1 AND started_at >= ?', [month.getTime()]);
  const statsBlock = [{ label: 'Uptime global 30 j', value: vals.length ? require('../i18n').pct(vals.reduce((a, b) => a + b, 0) / vals.length) : '—' }];
  if (rows.some((p) => (p.meta || {}).players !== undefined)) statsBlock.push({ label: 'Joueurs connectés', value: sum('players').toLocaleString(require('../i18n').locale()) });
  if (rows.some((p) => (p.meta || {}).guilds !== undefined)) statsBlock.push({ label: 'Serveurs Discord', value: sum('guilds').toLocaleString(require('../i18n').locale()) });
  statsBlock.push({ label: 'Incidents ce mois', value: String(Number(incMonth.n)) });

  const live = probes.filter((p) => p.status !== 'paused' && !privateIds.has(p.group_id));
  const worst = live.some((p) => p.status === 'down') ? 'down' : live.some((p) => p.status === 'degraded') ? 'degraded' : live.some((p) => p.status === 'maintenance') ? 'maintenance' : 'up';
  res.json({
    site: { name: s.site_name, logo_url: s.logo_url, show_name: !s.logo_url || s.logo_show_name !== false, accent: s.accent, discord_url: s.discord_url, footer: s.footer_text, layout: s.layout, refresh_s: s.refresh_s, show_refresh: s.show_refresh !== false },
    generated_at: Date.now(),
    blocks: s.blocks, admin, user: req.user ? { username: req.user.username } : null,
    period, periodLabel: hist.label, overall: worst, counts: { incidents: openInc.length, maintenances: maints.filter((m) => m.status === 'active').length },
    groups: outGroups, incidents: openInc, maintenances: maints, past, stats: statsBlock,
  });
}));

r.get('/public/service/:slug', wrap(async (req, res) => {
  const row = await db.get('SELECT * FROM probes WHERE (slug = ? OR id = ?) AND public = 1', [req.params.slug, parseInt(req.params.slug, 10) || -1]);
  if (!row) return res.status(404).json({ error: 'Service introuvable' });
  const grp = row.group_id ? await db.get('SELECT public FROM status_groups WHERE id = ?', [row.group_id]) : null;
  if (grp && Number(grp.public) === 0 && !(req.user && auth.isAdminRole(req.user.role))) return res.status(404).json({ error: 'Service introuvable' });
  const p = sched.parseProbe(row);
  const ups = {};
  for (const [k, ms] of Object.entries({ '24h': 864e5, '7j': 7 * 864e5, '30j': 30 * 864e5, '90j': 90 * 864e5 })) ups[k] = (await stats.uptime([p.id], ms))[p.id].pct;
  const incs = await db.all('SELECT id, ref, title, status, state, kind, started_at, resolved_at, auto_opened, close_mode FROM incidents WHERE probe_id = ? AND public = 1 ORDER BY started_at DESC LIMIT 30', [p.id]);
  for (const i of incs) i.updates = await updatesFor(i.id);
  const hist = await stats.history([p.id], '90j');
  const s = settings.all();
  res.json({ site: { name: s.site_name, accent: s.accent, logo_url: s.logo_url, discord_url: s.discord_url, footer: s.footer_text },
    probe: { ...publicProbe(p, null), type: p.type, type_label: incidents.TYPE_LABEL(p.type), interval_s: p.interval_s, description: p.description },
    uptime: ups, latency: (p.public_opts || {}).show_latency === false ? [] : await stats.latencySeries(p.id), incidents: incs, bars: hist.buckets[p.id] });
}));

// Push endpoint for game-probes / scripts / cron jobs: GET or POST /api/probe/push?token=…
const pushHandler = wrap(async (req, res) => {
  const b = { ...(req.query || {}), ...(typeof req.body === 'object' ? req.body : {}) };
  const tok = b.token || req.headers['x-phx-token'];
  const p = tok && await db.get("SELECT id, type, active FROM probes WHERE token = ? AND type IN ('push','gameprobe')", [tok]);
  if (!p) return res.status(404).json({ ok: false, error: 'Token inconnu' });
  if (!p.active) return res.json({ ok: true, paused: true });
  const status = ['down', 'degraded'].includes(b.status) ? b.status : 'up';
  const meta = {};
  ['players', 'max_players', 'tps', 'cpu', 'mem'].forEach((k) => { if (b[k] !== undefined && b[k] !== '') meta[k] = Number(b[k]); });
  if (b.info) meta.info = String(b.info).slice(0, 120);
  if (b.version) meta.version = String(b.version).slice(0, 40);
  if (b.map) meta.map = String(b.map).slice(0, 60);
  const latency = b.ping !== undefined && b.ping !== '' ? Math.round(Number(b.ping)) : null;
  await sched.passiveBeat(p.id, { status, latency: Number.isFinite(latency) ? latency : null, msg: String(b.msg || 'Push reçu').slice(0, 300), meta });
  if (b.log) require('../util').pushLog(p.id, { level: b.level || 'info', msg: String(b.log), src: 'push' });
  res.json({ ok: true });
});
r.get('/probe/push', pushHandler);
r.post('/probe/push', pushHandler);

module.exports = r;
