'use strict';
// Hosting panels (Pterodactyl, Pelican, Pyrodactyl…) driven through their client API with a user key (ptlc_…).
// Lets a probe start / stop / restart / kill its server, read its live console, send commands and read
// resources, even when the game itself has crashed (the panel's daemon, Wings, owns the process).
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const http = require('http');
const https = require('https');
const WebSocket = require('ws');
const db = require('./db');
const cfg = require('./config');
const settings = require('./settings');
const { pushLog, bus } = require('./util');

const TYPES = { pterodactyl: 'Pterodactyl', pelican: 'Pelican', pyrodactyl: 'Pyrodactyl' };
const SIGNALS = ['start', 'stop', 'restart', 'kill'];
const SERVER_RE = /^[A-Za-z0-9-]{4,64}$/;

// ---------- secret storage (AES-256-GCM) ----------
// Key: HOSTS_KEY from .env, otherwise generated once in data/.hosts_key. Losing it means re-entering the API keys.
function masterKey() {
  let s = process.env.HOSTS_KEY;
  if (!s) {
    const file = path.join(cfg.DATA_DIR, '.hosts_key');
    if (fs.existsSync(file)) s = fs.readFileSync(file, 'utf8').trim();
    else { s = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(file, s, { mode: 0o600 }); }
  }
  return crypto.createHash('sha256').update(s).digest();
}
let KEY = null;
const key = () => (KEY = KEY || masterKey());
function enc(plain) {
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const ct = Buffer.concat([c.update(String(plain), 'utf8'), c.final()]);
  return `v1:${Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64')}`;
}
function dec(s) {
  if (!s) return '';
  if (!String(s).startsWith('v1:')) return '';
  try {
    const b = Buffer.from(String(s).slice(3), 'base64');
    const d = crypto.createDecipheriv('aes-256-gcm', key(), b.subarray(0, 12));
    d.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  } catch { return ''; }
}
const hint = (k) => (k ? `${String(k).slice(0, 5)}••••${String(k).slice(-4)}` : '');

function normUrl(u) {
  const s = String(u || '').trim().replace(/\/+$/, '');
  let x; try { x = new URL(s); } catch { throw httpErr(400, 'URL du panel invalide'); }
  if (!/^https?:$/.test(x.protocol)) throw httpErr(400, 'URL du panel : http:// ou https:// uniquement');
  return `${x.protocol}//${x.host}${x.pathname.replace(/\/+$/, '')}`;
}
function httpErr(status, message) { return Object.assign(new Error(message), { status }); }

// ---------- client API ----------
function request(conn, method, p, body, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    const u = new URL(`${conn.url}/api/client${p}`);
    const lib = u.protocol === 'https:' ? https : http;
    const data = body ? Buffer.from(JSON.stringify(body)) : null;
    const req = lib.request(u, {
      method, timeout: timeoutMs, rejectUnauthorized: conn.verify_tls !== false,
      headers: { Authorization: `Bearer ${conn.key}`, Accept: 'application/json', 'User-Agent': settings.get('user_agent'),
        ...(data ? { 'Content-Type': 'application/json', 'Content-Length': data.length } : {}) },
    }, (res) => {
      let raw = '';
      res.setEncoding('utf8');
      res.on('data', (c) => { raw += c; if (raw.length > 8e6) req.destroy(new Error('Réponse trop volumineuse')); });
      res.on('end', () => {
        let j = null; try { j = raw ? JSON.parse(raw) : null; } catch {}
        if (res.statusCode >= 200 && res.statusCode < 300) return resolve(j);
        const detail = j && j.errors && j.errors[0] && (j.errors[0].detail || j.errors[0].code);
        const msg = res.statusCode === 401 || res.statusCode === 403 ? `Clé API refusée (HTTP ${res.statusCode})`
          : res.statusCode === 404 ? 'Introuvable sur le panel (HTTP 404) : vérifiez l’URL et l’identifiant du serveur'
          : res.statusCode === 429 ? 'Limite de requêtes du panel atteinte (HTTP 429)'
          : `Panel : HTTP ${res.statusCode}${detail ? ` · ${detail}` : ''}`;
        reject(Object.assign(new Error(msg), { status: res.statusCode, detail }));
      });
    });
    req.on('timeout', () => req.destroy(new Error('Panel : délai dépassé')));
    req.on('error', (e) => reject(new Error(/certificate|self.signed|CERT/i.test(e.message) ? `Certificat HTTPS refusé (${e.code || e.message}) : décochez « Vérifier le certificat » pour un panel auto-signé` : `Panel injoignable : ${e.code || e.message}`)));
    if (data) req.write(data);
    req.end();
  });
}

function mapServer(a) {
  const allocs = ((a.relationships || {}).allocations || {}).data || [];
  const def = (allocs.find((x) => x.attributes && x.attributes.is_default) || allocs[0] || {}).attributes || null;
  return {
    id: a.identifier, uuid: a.uuid, name: a.name, node: a.node, description: a.description || '',
    limits: a.limits || {}, suspended: !!a.is_suspended, installing: !!a.is_installing || a.status === 'installing',
    status: a.status || null, ip: def ? (def.ip_alias || def.ip) : null, port: def ? def.port : null,
  };
}

async function listServers(conn) {
  const out = [];
  for (let page = 1; page <= 20; page++) {
    const j = await request(conn, 'GET', `?page=${page}&per_page=100${conn.admin_all ? '&type=admin-all' : ''}`);
    (j && j.data || []).forEach((x) => out.push(mapServer(x.attributes || {})));
    const pg = j && j.meta && j.meta.pagination;
    if (!pg || pg.current_page >= pg.total_pages) break;
  }
  return out;
}

async function resources(conn, server) {
  if (!SERVER_RE.test(server || '')) throw httpErr(400, 'Identifiant de serveur invalide');
  const j = await request(conn, 'GET', `/servers/${server}/resources`);
  const a = (j && j.attributes) || {}; const r = a.resources || {};
  return { state: a.current_state || 'offline', suspended: !!a.is_suspended, cpu: r.cpu_absolute ?? null, mem: r.memory_bytes ?? null,
    disk: r.disk_bytes ?? null, rx: r.network_rx_bytes ?? null, tx: r.network_tx_bytes ?? null, uptime_ms: r.uptime ?? null };
}

const details = async (conn, server) => mapServer(((await request(conn, 'GET', `/servers/${server}`)) || {}).attributes || {});
async function power(conn, server, signal) {
  if (!SIGNALS.includes(signal)) throw httpErr(400, 'Action inconnue');
  if (!SERVER_RE.test(server || '')) throw httpErr(400, 'Identifiant de serveur invalide');
  await request(conn, 'POST', `/servers/${server}/power`, { signal });
}
async function command(conn, server, cmd) {
  if (!SERVER_RE.test(server || '')) throw httpErr(400, 'Identifiant de serveur invalide');
  try { await request(conn, 'POST', `/servers/${server}/command`, { command: String(cmd).slice(0, 1000) }); }
  catch (e) { if (e.status === 502) throw new Error('Le serveur doit être démarré pour recevoir une commande'); throw e; }
}

// ---------- connections ----------
function rowOut(h) {
  return { id: h.id, name: h.name, type: h.type, type_label: TYPES[h.type] || h.type, url: h.url, key_hint: h.key_hint, verify_tls: !!Number(h.verify_tls),
    admin_all: !!Number(h.admin_all), stop_timeout_s: Number(h.stop_timeout_s) || 45, status: h.status || 'unknown', last_error: h.last_error || '', last_check: h.last_check, server_count: h.server_count };
}
async function connOf(id) {
  const h = await db.get('SELECT * FROM hosts WHERE id = ?', [id]);
  if (!h) throw httpErr(404, 'Hébergeur introuvable (supprimé ?)');
  return { id: h.id, name: h.name, type: h.type, url: h.url, key: dec(h.api_key), verify_tls: !!Number(h.verify_tls), admin_all: !!Number(h.admin_all), stop_timeout_s: Number(h.stop_timeout_s) || 45 };
}
// Connection used by a probe: its own URL + key, or a saved host.
async function connFor(p) {
  const tg = p.agent_target || {};
  if (tg.manager !== 'host') throw new Error('Cette sonde n’est pas liée à un hébergeur');
  if (tg.own && tg.own.url) {
    const k = dec(tg.own.key_enc);
    if (!k) throw new Error('Clé API propre à la sonde manquante ou illisible : saisissez-la de nouveau');
    return { id: null, name: 'clé de la sonde', type: tg.own.type || 'pterodactyl', url: tg.own.url, key: k, verify_tls: tg.own.verify_tls !== false, stop_timeout_s: Number(tg.own.stop_timeout_s) || 45 };
  }
  if (!tg.host_id) throw new Error('Aucun hébergeur choisi');
  return connOf(tg.host_id);
}
const isHost = (p) => !!(p && p.agent_target && p.agent_target.manager === 'host' && p.agent_target.server);

async function markHost(id, ok, err, count) {
  if (!id) return;
  const upd = { status: ok ? 'ok' : 'error', last_error: ok ? '' : String(err || '').slice(0, 300), last_check: Date.now() };
  if (count !== undefined) upd.server_count = count;
  await db.update('hosts', id, upd).catch(() => {});
}

async function test(conn) {
  const t = Date.now();
  const servers = await listServers(conn);
  return { ok: true, ms: Date.now() - t, servers: servers.map((s) => ({ id: s.id, name: s.name, ip: s.ip, port: s.port })) };
}

// ---------- probe integration ----------
const i18n = require('./i18n');
const fmtMem = (b) => (b == null ? '—' : b >= 1073741824 ? `${i18n.dec(b / 1073741824)} ${i18n.unit('Go')}` : `${Math.round(b / 1048576)} ${i18n.unit('Mo')}`);
const STATE_FR = { running: 'En cours d’exécution', starting: 'Démarrage…', stopping: 'Arrêt en cours…', offline: 'Arrêté' };

async function check(p) {
  const t = Date.now();
  let conn;
  try { conn = await connFor(p); } catch (e) { return { status: 'down', latency: null, msg: e.message }; }
  try {
    const r = await resources(conn, p.agent_target.server);
    markHost(conn.id, true);
    const meta = { host_state: r.state, cpu: r.cpu != null ? Math.round(r.cpu) : undefined, mem: r.mem != null ? Math.round(r.mem / 1048576) : undefined,
      uptime_s: r.uptime_ms != null ? Math.round(r.uptime_ms / 1000) : undefined };
    if (r.suspended) return { status: 'down', latency: Date.now() - t, msg: 'Serveur suspendu sur le panel', meta };
    const status = r.state === 'running' ? 'up' : r.state === 'offline' ? 'down' : 'degraded';
    return { status, latency: Date.now() - t, msg: `${STATE_FR[r.state] || r.state}${r.state === 'running' ? ` · CPU ${Math.round(r.cpu || 0)} % · RAM ${fmtMem(r.mem)}` : ''}`, meta };
  } catch (e) {
    if (e.status === 401 || e.status === 403) markHost(conn.id, false, e.message);
    return { status: 'down', latency: null, msg: e.message };
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// Restart that does not stay stuck: if the server is still "stopping" after `stuckS`, it is killed then started.
// Stop and restart go through the egg's stop command; when the game ignores it, Wings waits up to 10 minutes.
// So after `stop_timeout_s` still "stopping", the server is killed (then started again for a restart).
const watchers = new Map(); // probeId -> token of the latest action
async function action(p, signal, { stuckS } = {}) {
  const conn = await connFor(p);
  const srv = p.agent_target.server;
  const limit = Math.max(10, Math.min(600, stuckS || conn.stop_timeout_s || 45));
  const token = Symbol(signal); watchers.set(p.id, token);
  const killThenStart = async (why) => {
    pushLog(p.id, { level: 'warn', msg: `${why} : kill${signal === 'restart' ? ' puis démarrage' : ''}`, src: 'host' });
    await power(conn, srv, 'kill').catch((e) => pushLog(p.id, { level: 'error', msg: `Kill : ${e.message}`, src: 'host' }));
    if (signal !== 'restart') return;
    for (let i = 0; i < 12; i++) { await sleep(2500); const r = await resources(conn, srv).catch(() => null); if (r && r.state === 'offline') break; }
    await power(conn, srv, 'start').catch((e) => pushLog(p.id, { level: 'error', msg: `Démarrage après kill : ${e.message}`, src: 'host' }));
    pushLog(p.id, { level: 'info', msg: 'Hébergeur · start → signal envoyé après kill', src: 'host' });
  };
  try {
    const before = await resources(conn, srv).catch(() => null);
    // Already stuck stopping (an earlier stop/restart the game ignored): Wings holds its power lock, so a new
    // restart would be dropped. Go straight to kill (+ start).
    if ((signal === 'restart' || signal === 'stop') && before && before.state === 'stopping') {
      (async () => killThenStart('Le serveur était déjà bloqué en arrêt'))().catch(() => {});
      return { ok: true, output: 'Serveur bloqué à l’arrêt : kill puis démarrage' };
    }
    await power(conn, srv, signal);
    pushLog(p.id, { level: 'info', msg: `Hébergeur · ${signal} → signal envoyé (${conn.name})`, src: 'host' });
    if (signal === 'restart' || signal === 'stop') {
      // The REST state lags a few seconds behind Wings: "running" right after the signal does not mean it is done.
      // Done = offline/starting seen, or uptime reset. Anything else when the limit is reached = stuck → kill.
      (async () => {
        const t0 = Date.now();
        while (Date.now() - t0 < limit * 1000) {
          await sleep(3000);
          if (watchers.get(p.id) !== token) return; // a newer action took over
          const r = await resources(conn, srv).catch(() => null);
          if (!r) continue;
          if (r.state === 'offline' || r.state === 'starting') return;
          if (r.state === 'running' && before && before.uptime_ms != null && r.uptime_ms != null && r.uptime_ms < before.uptime_ms) return;
        }
        if (watchers.get(p.id) !== token) return;
        await killThenStart(`Toujours pas arrêté après ${limit} s (la commande d’arrêt de l’egg est ignorée par le jeu)`);
      })().catch(() => {});
    }
    return { ok: true, output: 'Signal envoyé au panel' };
  } catch (e) {
    if (e.status === 401 || e.status === 403) markHost(conn.id, false, e.message);
    pushLog(p.id, { level: 'error', msg: `Hébergeur · ${signal} → ${e.message}`, src: 'host' });
    return { ok: false, output: e.message };
  }
}

async function sendCommand(p, cmd) { const conn = await connFor(p); await command(conn, p.agent_target.server, cmd); }

// ---------- live console (Wings websocket) ----------
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
const streams = new Map(); // probeId -> { subs, ws, closing, timer, retry, seen }
const replayed = new Set(); // probes whose log backlog was already pulled once in this process
const liveStats = new Map(); // probeId -> last stats

function subscribe(probeId, loadProbe) {
  let s = streams.get(probeId);
  if (!s) { s = { subs: 0, ws: null, closing: false, retry: 0, loadProbe }; streams.set(probeId, s); }
  clearTimeout(s.idle);
  s.subs++;
  if (!s.ws && !s.connecting) connect(probeId).catch(() => {});
}
function unsubscribe(probeId) {
  const s = streams.get(probeId); if (!s) return;
  s.subs = Math.max(0, s.subs - 1);
  if (!s.subs) s.idle = setTimeout(() => stop(probeId), 60000); // kept a minute to avoid reconnect churn
}
function stop(probeId) {
  const s = streams.get(probeId); if (!s) return;
  s.closing = true; clearTimeout(s.timer); clearTimeout(s.idle);
  if (s.ws) try { s.ws.close(); } catch {}
  streams.delete(probeId);
}
const restartStream = (probeId) => { const s = streams.get(probeId); if (!s) return; const subs = s.subs, lp = s.loadProbe; stop(probeId); if (subs) { for (let i = 0; i < subs; i++) subscribe(probeId, lp); } };

async function wsCreds(conn, server) {
  const j = await request(conn, 'GET', `/servers/${server}/websocket`);
  const d = (j && j.data) || {};
  if (!d.token || !d.socket) throw new Error('Réponse websocket invalide');
  return d;
}

async function connect(probeId) {
  const s = streams.get(probeId); if (!s || s.closing) return;
  s.connecting = true;
  let conn, p;
  try {
    p = await s.loadProbe(probeId);
    if (!isHost(p)) { s.connecting = false; return; }
    conn = await connFor(p);
    const cred = await wsCreds(conn, p.agent_target.server);
    const ws = new WebSocket(cred.socket, { origin: new URL(conn.url).origin, rejectUnauthorized: conn.verify_tls !== false, handshakeTimeout: 15000 });
    s.ws = ws;
    const sendEv = (event, args = [null]) => { if (ws.readyState === 1) ws.send(JSON.stringify({ event, args })); };
    ws.on('open', () => sendEv('auth', [cred.token]));
    ws.on('message', async (raw) => {
      let m; try { m = JSON.parse(raw); } catch { return; }
      const a = m.args || [];
      if (m.event === 'auth success') {
        s.retry = 0;
        pushLog(probeId, { level: 'info', msg: `Console de l’hébergeur connectée (${conn.name})`, src: 'panel' });
        if (!replayed.has(probeId)) { replayed.add(probeId); sendEv('send logs'); }
        sendEv('send stats');
      } else if (m.event === 'console output' || m.event === 'install output') {
        // Lines are pushed raw: pushLog keeps the colour codes for the console and gives the plain text in msg.
        String(a[0] || '').split(/\r?\n/).forEach((line) => { const l = line.replace(ANSI, '').trimEnd(); if (l) pushLog(probeId, { level: /\b(error|erreur|exception)\b/i.test(l) ? 'error' : /\bwarn/i.test(l) ? 'warn' : 'info', msg: line.trimEnd(), src: 'host' }); });
      } else if (m.event === 'status') {
        pushLog(probeId, { level: a[0] === 'offline' ? 'warn' : 'info', msg: `État du serveur : ${STATE_FR[a[0]] || a[0]}`, src: 'host' });
        const st = { ...(liveStats.get(probeId) || {}), state: a[0] };
        liveStats.set(probeId, st); bus.emit('hoststats', probeId, st);
      } else if (m.event === 'stats') {
        let j; try { j = JSON.parse(a[0]); } catch { return; }
        const st = { state: j.state, cpu: j.cpu_absolute, mem: j.memory_bytes, mem_limit: j.memory_limit_bytes, disk: j.disk_bytes,
          rx: j.network && j.network.rx_bytes, tx: j.network && j.network.tx_bytes, uptime_ms: j.uptime, at: Date.now() };
        liveStats.set(probeId, st); bus.emit('hoststats', probeId, st);
      } else if (m.event === 'token expiring') {
        try { const c2 = await wsCreds(conn, p.agent_target.server); sendEv('auth', [c2.token]); } catch {}
      } else if (m.event === 'token expired' || m.event === 'jwt error') {
        try { ws.close(); } catch {}
      } else if (m.event === 'daemon error' || m.event === 'daemon message') {
        pushLog(probeId, { level: m.event === 'daemon error' ? 'error' : 'info', msg: `[Wings] ${String(a[0] || '')}`, src: 'host' });
      }
    });
    ws.on('close', () => { if (s.ws === ws) s.ws = null; retry(probeId); });
    ws.on('error', (e) => { pushLog(probeId, { level: 'warn', msg: `Console de l’hébergeur : ${e.message}`, src: 'panel' }); });
  } catch (e) {
    pushLog(probeId, { level: 'warn', msg: `Console de l’hébergeur indisponible : ${e.message}`, src: 'panel' });
    if (conn && (e.status === 401 || e.status === 403)) markHost(conn.id, false, e.message);
    retry(probeId);
  } finally { s.connecting = false; }
}
function retry(probeId) {
  const s = streams.get(probeId); if (!s || s.closing || !s.subs) return;
  clearTimeout(s.timer);
  s.retry = Math.min((s.retry || 0) + 1, 6);
  s.timer = setTimeout(() => connect(probeId).catch(() => {}), Math.min(60000, 2500 * 2 ** (s.retry - 1)));
}

// ---------- periodic health of saved connections ----------
let sweepTimer = null;
async function sweep() {
  const rows = await db.all('SELECT id FROM hosts').catch(() => []);
  for (const r of rows) {
    try { const c = await connOf(r.id); const list = await listServers(c); await markHost(r.id, true, '', list.length); }
    catch (e) { await markHost(r.id, false, e.message); }
  }
}
function start() { clearInterval(sweepTimer); sweepTimer = setInterval(() => sweep().catch(() => {}), 5 * 60e3); setTimeout(() => sweep().catch(() => {}), 5000); }

module.exports = { TYPES, enc, dec, hint, normUrl, rowOut, connOf, connFor, isHost, listServers, resources, details, power, command, test, check, action,
  sendCommand, subscribe, unsubscribe, stop, restartStream, liveStats, markHost, start, fmtMem };
