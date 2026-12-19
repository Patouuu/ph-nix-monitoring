/*
 * Phénix Monitoring — probe.js
 * SDK à intégrer dans un bot Discord ou une application Node.js.
 *
 *   const probe = require('./probe');
 *   probe.init({ url: 'ws://localhost:3000', token: 'phx_pr_…', client });
 *
 * - heartbeat toutes les 10 s (serveurs, membres, ping Discord, CPU, RAM, uptime)
 * - capture de console.log / warn / error → console en direct dans le panel
 * - commandes envoyées depuis le panel → événement « command »
 * - reconnexion automatique avec backoff
 * Aucune dépendance obligatoire : utilise le WebSocket global (Node ≥ 22) ou le paquet « ws ».
 */
'use strict';
const os = require('os');
const { EventEmitter } = require('events');

const VERSION = '1.0.0';
const probe = new EventEmitter();
let opts = null; let sock = null; let timer = null; let retry = 1000; let stopped = false;
let lastCpu = process.cpuUsage(); let lastCpuAt = Date.now();
const queue = []; // logs en attente pendant une déconnexion (max 200)
const original = {};

function WS() {
  if (typeof globalThis.WebSocket === 'function') return globalThis.WebSocket;
  try { return require('ws'); } catch { throw new Error('[probe] WebSocket indisponible : utilisez Node ≥ 22 ou installez « ws » (npm i ws).'); }
}

function cpuPercent() {
  const now = Date.now(); const u = process.cpuUsage(lastCpu);
  const pct = ((u.user + u.system) / 1000) / Math.max(1, now - lastCpuAt) * 100;
  lastCpu = process.cpuUsage(); lastCpuAt = now;
  return Math.round(pct * 10) / 10;
}

function stats() {
  const s = { cpu: cpuPercent(), mem: Math.round(process.memoryUsage().rss / 1048576), uptime: Math.round(process.uptime()), node: process.version };
  const c = opts.client;
  if (c) {
    try {
      const guilds = c.guilds && c.guilds.cache;
      if (guilds) {
        s.guilds = guilds.size;
        s.members = guilds.reduce ? guilds.reduce((a, g) => a + (g.memberCount || 0), 0) : undefined;
      }
      const ping = c.ws && c.ws.ping;
      if (typeof ping === 'number' && ping >= 0) s.ping = Math.round(ping);
    } catch { /* client pas encore prêt */ }
  }
  if (typeof opts.stats === 'function') { try { Object.assign(s, opts.stats() || {}); } catch {} }
  return s;
}

function send(obj) {
  if (sock && sock.readyState === 1) { sock.send(JSON.stringify(obj)); return true; }
  return false;
}

function status() {
  const c = opts.client;
  // Discord.js : status 0 = READY. Si le client n'est pas prêt, on signale « dégradé ».
  if (c && c.ws && typeof c.ws.status === 'number' && c.ws.status !== 0) return { status: 'degraded', msg: 'Client Discord non prêt' };
  if (typeof opts.health === 'function') { try { const h = opts.health(); if (h === false) return { status: 'degraded', msg: 'Health check en échec' }; if (h && h.status) return h; } catch (e) { return { status: 'degraded', msg: e.message }; } }
  return { status: 'up' };
}

function beat() { send({ t: 'hb', ts: Date.now(), stats: stats(), version: VERSION, ...status() }); }

function connect() {
  if (stopped) return;
  const Impl = WS();
  const base = opts.url.replace(/^http/, 'ws').replace(/\/+$/, '');
  const url = `${base}/ws?role=probe&token=${encodeURIComponent(opts.token)}`;
  sock = new Impl(url);
  const on = (ev, fn) => (sock.addEventListener ? sock.addEventListener(ev, fn) : sock.on(ev, fn));
  on('open', () => {
    retry = 1000;
    send({ t: 'hello', ts: Date.now(), stats: stats(), version: VERSION, host: os.hostname() });
    while (queue.length) send(queue.shift());
    clearInterval(timer); timer = setInterval(beat, (opts.interval || 10) * 1000);
    probe.emit('connected');
  });
  on('message', (ev) => {
    let m; try { m = JSON.parse(typeof ev === 'string' ? ev : ev.data !== undefined ? ev.data : ev.toString()); } catch { return; }
    if (m.t === 'welcome' && m.interval && !opts.interval) { clearInterval(timer); timer = setInterval(beat, m.interval * 1000); }
    if (m.t === 'error') original.error ? original.error.call(console, `[probe] ${m.error}`) : null;
    if (m.t === 'cmd') handleCommand(m);
  });
  on('close', () => {
    clearInterval(timer); probe.emit('disconnected');
    if (!stopped) setTimeout(connect, retry = Math.min(retry * 2, 30000));
  });
  on('error', () => { /* la fermeture déclenche la reconnexion */ });
}

async function handleCommand(m) {
  const reply = (output, ok = true) => send({ t: 'cmd.result', ok, output: String(output ?? '').slice(0, 4000) });
  if (probe.listenerCount('command') === 0) return reply(`Commande reçue (${m.cmd}) mais aucun gestionnaire « command » n'est défini.`, false);
  try {
    const out = await new Promise((resolve, reject) => {
      let done = false;
      const r = (v) => { if (!done) { done = true; resolve(v); } };
      probe.emit('command', m.cmd, r, { user: m.user, reject });
      setTimeout(() => r(undefined), 15000);
    });
    if (out !== undefined) reply(out);
  } catch (e) { reply(e.message, false); }
}

function log(level, args) {
  const msg = args.map((a) => (typeof a === 'string' ? a : a instanceof Error ? a.stack || a.message : (() => { try { return JSON.stringify(a); } catch { return String(a); } })())).join(' ').slice(0, 4000);
  const entry = { t: 'log', level, msg, ts: Date.now() };
  if (!send(entry)) { queue.push(entry); if (queue.length > 200) queue.shift(); }
}

function captureConsole() {
  for (const [fn, level] of [['log', 'info'], ['info', 'info'], ['warn', 'warn'], ['error', 'error'], ['debug', 'debug']]) {
    original[fn] = console[fn];
    console[fn] = (...args) => { original[fn].apply(console, args); try { log(level, args); } catch {} };
  }
}

/**
 * @param {object} o
 * @param {string} o.url      URL du panel (ws://… ou http://…)
 * @param {string} o.token    Token de la sonde (affiché dans le panel)
 * @param {object} [o.client] Client discord.js (optionnel) pour serveurs / membres / ping
 * @param {boolean} [o.console=true] Capturer console.* vers le panel
 * @param {number} [o.interval] Intervalle du heartbeat en secondes (défaut : 10)
 * @param {function} [o.stats]  Retourne des stats perso, ex. () => ({ info: '3 files' })
 * @param {function} [o.health] Retourne false ou { status:'degraded', msg } si l'app est malade
 */
probe.init = function init(o) {
  if (opts) return probe;
  if (!o || !o.url || !o.token) throw new Error('[probe] init({ url, token }) requis');
  opts = { console: true, ...o };
  if (opts.console) captureConsole();
  // Observe sans changer le comportement : l'app plante toujours normalement (l'agent pourra la relancer).
  process.on('uncaughtExceptionMonitor', (e, origin) => { log('error', [origin || 'uncaughtException', e]); });
  connect();
  return probe;
};
probe.log = (...a) => log('info', a);
probe.warn = (...a) => log('warn', a);
probe.error = (...a) => log('error', a);
probe.beat = () => beat();
probe.stop = () => { stopped = true; clearInterval(timer); if (sock) sock.close(); for (const k of Object.keys(original)) console[k] = original[k]; };
probe.VERSION = VERSION;

module.exports = probe;
