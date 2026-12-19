'use strict';
// WebSocket hub on /ws:
//   ?role=probe&token=…  probe.js inside a bot/app (heartbeats, logs, stats, receives console commands)
//   ?role=agent&token=…  agent.js on a machine (start/stop/restart, status checks, log streams)
//   ?role=client         admin UI (session cookie) — live probes, logs, console
//   ?role=public         public status page — sanitized live status
const { WebSocketServer } = require('ws');
const crypto = require('crypto');
const db = require('./db');
const auth = require('./auth');
const { bus, pushLog, logs } = require('./util');
const hosts = require('./hosts');

const probeConns = new Map(); // probeId -> ws
const agentConns = new Map(); // agentId -> ws
const clients = new Set();
const publics = new Set();
const pending = new Map(); // reqId -> {resolve, timer}
const streams = new Map(); // probeId -> {agentId, subs:Set<ws>}

const sched = () => require('./monitor/scheduler');
const send = (ws, obj) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(obj)); };
const NAME_RE = /^[A-Za-z0-9_.@:\-/]+$/;

function init(server) {
  const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 1 << 20 });
  wss.on('connection', async (ws, req) => {
    const url = new URL(req.url, 'http://x');
    const role = url.searchParams.get('role');
    const tok = url.searchParams.get('token') || req.headers['x-phx-token'];
    ws.isAlive = true;
    ws.on('pong', () => { ws.isAlive = true; });
    try {
      if (role === 'probe') return await onProbe(ws, tok, req);
      if (role === 'agent') return await onAgent(ws, tok, req);
      if (role === 'client') return await onClient(ws, req);
      publics.add(ws);
      ws.on('close', () => publics.delete(ws));
    } catch (e) { send(ws, { t: 'error', error: e.message }); ws.close(); }
  });
  setInterval(() => {
    wss.clients.forEach((ws) => { if (!ws.isAlive) return ws.terminate(); ws.isAlive = false; try { ws.ping(); } catch {} });
  }, 30000);

  bus.on('probe', (s) => {
    for (const c of clients) if (auth.can(c.user, 'probes.view')) send(c, { t: 'probe', probe: s });
    if (s.public) for (const c of publics) send(c, { t: 'status', probe: { id: s.id, status: s.status, last_latency: s.last_latency, meta: publicMeta(s.meta) } });
  });
  bus.on('log', (probeId, e) => {
    for (const c of clients) if (c.subs && c.subs.has(probeId)) send(c, { t: 'log', probeId, entry: e });
  });
  bus.on('hoststats', (probeId, st) => {
    for (const c of clients) if (c.subs && c.subs.has(probeId)) send(c, { t: 'hoststats', probeId, stats: st });
  });
  bus.on('incident', (inc) => {
    for (const c of clients) send(c, { t: 'incident', incident: inc });
    for (const c of publics) send(c, { t: 'refresh' });
  });
  bus.on('maintenance', (m) => { for (const c of clients) send(c, { t: 'maintenance', id: m.id }); for (const c of publics) send(c, { t: 'refresh' }); });
}

const publicMeta = (m) => { if (!m) return {}; const { guilds, members, players, max_players, info } = m; return { guilds, members, players, max_players, info }; };

// ---------- probe.js ----------
async function onProbe(ws, tok) {
  const p = tok && await db.get("SELECT id, name, type FROM probes WHERE token = ? AND type IN ('discord','node')", [tok]);
  if (!p) { send(ws, { t: 'error', error: 'Token de sonde invalide' }); return ws.close(4001, 'bad token'); }
  const old = probeConns.get(p.id); if (old && old !== ws) old.close(4000, 'replaced');
  probeConns.set(p.id, ws);
  send(ws, { t: 'welcome', probe: { id: p.id, name: p.name }, interval: 10 });
  pushLog(p.id, { level: 'info', msg: 'probe.js connecté au panel', src: 'panel' });
  ws.on('message', async (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'hb' || m.t === 'hello') {
      const st = m.stats || {};
      const meta = { guilds: st.guilds, members: st.members, discord_ping: st.ping, cpu: st.cpu, mem: st.mem, uptime_s: st.uptime, version: m.version || st.version, node: st.node, info: st.info, custom: st.custom };
      Object.keys(meta).forEach((k) => meta[k] === undefined && delete meta[k]);
      const latency = typeof st.ping === 'number' && st.ping >= 0 ? Math.round(st.ping) : (m.rtt ?? null);
      await sched().passiveBeat(p.id, { status: m.status === 'degraded' ? 'degraded' : 'up', latency, msg: m.msg || 'Heartbeat probe.js', meta });
      if (m.t === 'hb') send(ws, { t: 'ack', ts: m.ts });
    } else if (m.t === 'log') {
      pushLog(p.id, { level: m.level, msg: m.msg, ts: m.ts, src: 'app' });
    } else if (m.t === 'cmd.result') {
      pushLog(p.id, { level: m.ok === false ? 'error' : 'info', msg: `‹ ${m.output ?? ''}`, src: 'app' });
    }
  });
  ws.on('close', () => {
    if (probeConns.get(p.id) === ws) { probeConns.delete(p.id); pushLog(p.id, { level: 'warn', msg: 'probe.js déconnecté', src: 'panel' }); }
  });
}

// ---------- agent.js ----------
async function onAgent(ws, tok, req) {
  const a = tok && await db.get('SELECT * FROM agents WHERE token = ?', [tok]);
  if (!a) { send(ws, { t: 'error', error: 'Token d’agent invalide' }); return ws.close(4001, 'bad token'); }
  const old = agentConns.get(a.id); if (old && old !== ws) old.close(4000, 'replaced');
  agentConns.set(a.id, ws);
  ws.agentId = a.id;
  await db.update('agents', a.id, { last_seen: Date.now() });
  send(ws, { t: 'welcome', agent: { id: a.id, name: a.name } });
  // Re-open log streams that clients are watching.
  for (const [probeId, s] of streams) if (s.agentId === a.id && s.subs.size) startStream(probeId).catch(() => {});
  ws.on('message', async (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'res' && pending.has(m.id)) { const pd = pending.get(m.id); clearTimeout(pd.timer); pending.delete(m.id); pd.resolve(m); }
    else if (m.t === 'log' && m.stream) pushLog(+m.stream, { level: m.level || 'info', msg: m.line, src: 'agent' });
    else if (m.t === 'hello' || m.t === 'metrics') {
      const info = { ...(m.info || {}), ip: req.socket.remoteAddress, at: Date.now() };
      await db.update('agents', a.id, { last_seen: Date.now(), info: JSON.stringify(info) });
    }
  });
  ws.on('close', () => { if (agentConns.get(a.id) === ws) agentConns.delete(a.id); });
}

function agentRequest(agentId, msg, timeoutMs = 20000) {
  const ws = agentConns.get(agentId);
  if (!ws || ws.readyState !== 1) return Promise.reject(new Error('Agent hors ligne'));
  const id = crypto.randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('Agent : délai dépassé')); }, timeoutMs);
    pending.set(id, { resolve, timer });
    send(ws, { ...msg, id });
  });
}

function target(p) {
  const tg = p.agent_target || {};
  const manager = ['docker', 'pm2', 'systemd', 'custom'].includes(p.type) ? p.type : tg.manager;
  const name = (p.config && p.config.target) || tg.name;
  if (!manager || !name || !NAME_RE.test(name)) throw new Error('Cible agent invalide (gestionnaire / nom)');
  return { manager, name };
}

async function agentCheck(p) {
  if (!p.agent_id) return { status: 'down', latency: null, msg: 'Aucun agent lié' };
  const started = Date.now();
  try {
    const r = await agentRequest(p.agent_id, { t: 'check', target: target(p) }, (p.timeout_s || 20) * 1000);
    return { status: r.ok ? (r.status === 'degraded' ? 'degraded' : 'up') : 'down', latency: Date.now() - started, msg: r.msg || (r.ok ? 'En cours d’exécution' : 'Arrêté'), meta: r.meta || {} };
  } catch (e) { return { status: 'down', latency: null, msg: e.message }; }
}

async function agentAction(p, action) {
  if (!['start', 'stop', 'restart', 'kill'].includes(action)) throw new Error('Action inconnue');
  if (!p.agent_id) throw new Error('Aucun agent lié à cette sonde');
  const r = await agentRequest(p.agent_id, { t: 'action', action, target: target(p) }, 60000);
  pushLog(p.id, { level: r.ok ? 'info' : 'error', msg: `Agent · ${action} → ${r.ok ? 'OK' : 'échec'}${r.output ? ' · ' + String(r.output).slice(0, 300) : ''}`, src: 'agent' });
  return r;
}

// ---------- generic control: agent or hosting panel ----------
const hasControl = (p) => !!(p && (hosts.isHost(p) || p.agent_id));
async function control(p, action, opts = {}) {
  if (!['start', 'stop', 'restart', 'kill'].includes(action)) throw new Error('Action inconnue');
  if (hosts.isHost(p)) return hosts.action(p, action, opts);
  return agentAction(p, action);
}
const controlLabel = (p) => (hosts.isHost(p) ? 'Hébergeur' : 'Agent');
// Sends a console command through whatever channel the probe has. Returns a short description of the channel.
async function sendCommand(p, cmd, user = 'panel') {
  if (probeConns.has(p.id)) { send(probeConns.get(p.id), { t: 'cmd', cmd, user }); return 'probe.js'; }
  if (hosts.isHost(p)) { await hosts.sendCommand(p, cmd); return 'hébergeur'; }
  if (p.type === 'rcon' || (p.config && p.config.rcon_password)) {
    const r = await require('./monitor/checks').rconExec(p.config, cmd);
    pushLog(p.id, { level: 'info', msg: `‹ ${r.out || '(vide)'}`, src: 'rcon' });
    return 'RCON';
  }
  throw new Error('Aucun canal console pour cette sonde (probe.js non connecté, pas d’hébergeur ni de RCON)');
}

async function startStream(probeId) {
  const s = streams.get(probeId);
  const p = await sched().loadProbe(probeId);
  if (!s || !p || !p.agent_id) return;
  s.agentId = p.agent_id;
  try { await agentRequest(p.agent_id, { t: 'logs.start', stream: String(probeId), target: target(p) }, 10000); } catch {}
}

// ---------- admin client ----------
async function onClient(ws, req) {
  const cookies = auth.parseCookies(req.headers.cookie);
  const user = await auth.userFromToken(cookies[auth.COOKIE]);
  if (!user) { send(ws, { t: 'error', error: 'Non connecté' }); return ws.close(4001, 'auth'); }
  ws.user = user; ws.subs = new Set(); ws.hostSubs = new Set();
  clients.add(ws);
  send(ws, { t: 'welcome', user: { username: user.username } });
  ws.on('message', async (raw) => {
    let m; try { m = JSON.parse(raw); } catch { return; }
    if (m.t === 'subscribe' && auth.can(user, 'console.read')) {
      const id = +m.probeId; ws.subs.add(id);
      send(ws, { t: 'logs', probeId: id, entries: (logs.get(id) || []).slice(-300) });
      const p = await sched().loadProbe(id);
      if (hosts.isHost(p)) {
        if (!ws.hostSubs.has(id)) { ws.hostSubs.add(id); hosts.subscribe(id, (x) => sched().loadProbe(x)); }
        const st = hosts.liveStats.get(id); if (st) send(ws, { t: 'hoststats', probeId: id, stats: st });
      } else if (p && p.agent_id && (['docker', 'pm2', 'systemd', 'custom'].includes(p.type) || (p.agent_target && p.agent_target.name))) {
        let s = streams.get(id); if (!s) { s = { subs: new Set() }; streams.set(id, s); }
        s.subs.add(ws); if (s.subs.size === 1) startStream(id).catch(() => {});
      }
    } else if (m.t === 'unsubscribe') {
      unsub(ws, +m.probeId);
    } else if (m.t === 'console' && auth.can(user, 'console.write')) {
      const id = +m.probeId; const cmd = String(m.cmd || '').slice(0, 1000);
      pushLog(id, { level: 'info', msg: `› ${cmd}  (${user.username})`, src: 'panel' });
      const p = await sched().loadProbe(id);
      if (!p) return;
      try { await sendCommand(p, cmd, user.username); } catch (e) { pushLog(id, { level: 'error', msg: e.message, src: 'panel' }); }
    }
  });
  ws.on('close', () => { clients.delete(ws); for (const id of ws.subs) unsub(ws, id); });
}

function unsub(ws, id) {
  ws.subs.delete(id);
  if (ws.hostSubs && ws.hostSubs.delete(id)) hosts.unsubscribe(id);
  const s = streams.get(id);
  if (s && s.subs.delete(ws) && !s.subs.size) {
    streams.delete(id);
    if (s.agentId && agentConns.has(s.agentId)) send(agentConns.get(s.agentId), { t: 'logs.stop', stream: String(id) });
  }
}

const isConnected = (probeId) => probeConns.has(probeId);
const agentOnline = (id) => agentConns.has(id);
const broadcastPublicRefresh = () => { for (const c of publics) send(c, { t: 'refresh' }); };
const broadcastReload = () => { for (const c of [...clients, ...publics]) send(c, { t: 'reload' }); };
const sendToProbe = (probeId, msg) => send(probeConns.get(probeId), msg);

module.exports = { init, hasControl, control, controlLabel, sendCommand, agentCheck, agentAction, agentRequest, isConnected, agentOnline, broadcastPublicRefresh, broadcastReload, sendToProbe };
