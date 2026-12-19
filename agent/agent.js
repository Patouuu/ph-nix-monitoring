#!/usr/bin/env node
/*
 * Phénix Monitoring — agent machine
 * Tourne sur le serveur qui héberge vos services et exécute, à la demande du panel :
 *   check / start / stop / restart / kill / logs  pour PM2, Docker, Systemd ou des commandes perso.
 * Indépendant des bots : il peut relancer un bot complètement planté.
 *
 * Sécurité :
 *  - les commandes sont lancées SANS shell (execFile / spawn), arguments séparés ;
 *  - les noms de services sont validés (lettres, chiffres, _ . @ : - /) ;
 *  - les commandes « custom » ne peuvent être définies QUE dans agent.config.json, jamais par le panel.
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, spawn } = require('child_process');

const VERSION = '1.0.0';
const CONFIG_PATH = process.env.PHX_AGENT_CONFIG || path.join(__dirname, 'agent.config.json');
let file = {};
if (fs.existsSync(CONFIG_PATH)) {
  try { file = JSON.parse(fs.readFileSync(CONFIG_PATH, 'utf8')); } catch (e) { console.error(`[agent] ${CONFIG_PATH} invalide : ${e.message}`); process.exit(1); }
}
const cfg = {
  url: process.env.PHX_URL || file.url || 'ws://localhost:3000',
  token: process.env.PHX_TOKEN || file.token,
  sudo: process.env.PHX_SUDO ? process.env.PHX_SUDO === '1' : !!file.sudo,
  managers: file.managers || ['pm2', 'docker', 'systemd', 'custom'],
  commands: file.commands || {},
  docker: file.docker_bin || 'docker',
  pm2: file.pm2_bin || 'pm2',
};
if (!cfg.token) { console.error('[agent] Token manquant : PHX_TOKEN=… ou "token" dans agent.config.json'); process.exit(1); }

const NAME_RE = /^[A-Za-z0-9_.@:\-/]+$/;
const WIN = process.platform === 'win32';
const log = (...a) => console.log(new Date().toISOString(), '[agent]', ...a);

// ---------- process helpers ----------
function run(cmd, args, timeout = 60000) {
  return new Promise((resolve) => {
    // Sous Windows, pm2/docker sont des .cmd : un shell est nécessaire, les arguments sont déjà validés par NAME_RE.
    const shell = WIN && !/\.exe$/i.test(cmd);
    execFile(cmd, args, { timeout, maxBuffer: 4 << 20, windowsHide: true, shell }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: String(stdout || ''), err: String(stderr || (err && !stdout ? err.message : '')) });
    });
  });
}
const sudo = (cmd, args) => (cfg.sudo && !WIN ? ['sudo', ['-n', cmd, ...args]] : [cmd, args]);
const tail = (s, n = 600) => { s = String(s || '').trim(); return s.length > n ? '…' + s.slice(-n) : s; };

// ---------- managers ----------
const M = {
  pm2: {
    async find(name) {
      const r = await run(cfg.pm2, ['jlist'], 20000);
      if (r.code) throw new Error(`pm2 jlist : ${tail(r.err) || 'échec'}`);
      let list; try { list = JSON.parse(r.out.slice(r.out.indexOf('['))); } catch { throw new Error('Sortie pm2 illisible'); }
      return { list, p: list.find((x) => x.name === name || String(x.pm_id) === name) };
    },
    async check(name) {
      const { p } = await this.find(name);
      if (!p) return { ok: false, msg: `Processus PM2 « ${name} » introuvable` };
      const e = p.pm2_env || {}; const mon = p.monit || {};
      const ok = e.status === 'online';
      return { ok, msg: `${e.status} · ${e.restart_time || 0} redémarrage(s)`, meta: { cpu: mon.cpu, mem: mon.memory ? Math.round(mon.memory / 1048576) : undefined, pid: p.pid, restarts: e.restart_time, uptime_s: e.pm_uptime ? Math.round((Date.now() - e.pm_uptime) / 1000) : undefined } };
    },
    async action(name, action) {
      if (action === 'kill') {
        const { p } = await this.find(name);
        if (!p || !p.pid) return { ok: false, output: 'Aucun PID' };
        try { process.kill(p.pid, 'SIGKILL'); } catch (e) { return { ok: false, output: e.message }; }
        await run(cfg.pm2, ['stop', name]);
        return { ok: true, output: `PID ${p.pid} tué (SIGKILL) puis arrêté dans PM2` };
      }
      const r = await run(cfg.pm2, [action, name]);
      return { ok: r.code === 0, output: tail(r.out + r.err) };
    },
    logs: (name) => [cfg.pm2, ['logs', name, '--raw', '--lines', '50']],
    async list() { try { const { list } = await this.find('__none__'); return list.map((x) => ({ manager: 'pm2', name: x.name, status: x.pm2_env && x.pm2_env.status })); } catch { return []; } },
  },

  docker: {
    async check(name) {
      const r = await run(cfg.docker, ['inspect', '--format', '{{json .State}}', name], 20000);
      if (r.code) return { ok: false, msg: tail(r.err) || `Conteneur « ${name} » introuvable` };
      let s; try { s = JSON.parse(r.out.trim()); } catch { return { ok: false, msg: 'Sortie docker illisible' }; }
      const health = s.Health && s.Health.Status;
      if (!s.Running) return { ok: false, msg: `${s.Status}${s.ExitCode ? ` (code ${s.ExitCode})` : ''}` };
      return { ok: true, status: health === 'unhealthy' ? 'degraded' : 'up', msg: `running${health ? ` · ${health}` : ''}`, meta: { pid: s.Pid, restarts: s.RestartCount } };
    },
    async action(name, action) {
      const r = await run(cfg.docker, [action, name]);
      return { ok: r.code === 0, output: tail(r.out + r.err) };
    },
    logs: (name) => [cfg.docker, ['logs', '-f', '--tail', '50', name]],
    async list() {
      const r = await run(cfg.docker, ['ps', '-a', '--format', '{{.Names}}\t{{.State}}'], 15000);
      return r.code ? [] : r.out.trim().split('\n').filter(Boolean).map((l) => { const [n, s] = l.split('\t'); return { manager: 'docker', name: n, status: s }; });
    },
  },

  systemd: {
    async check(name) {
      const r = await run('systemctl', ['show', name, '--no-page', '-p', 'ActiveState,SubState,MainPID,NRestarts,LoadState'], 15000);
      if (r.code) return { ok: false, msg: tail(r.err) || 'systemctl indisponible' };
      const v = Object.fromEntries(r.out.trim().split('\n').map((l) => { const i = l.indexOf('='); return [l.slice(0, i), l.slice(i + 1)]; }));
      if (v.LoadState === 'not-found') return { ok: false, msg: `Unité « ${name} » introuvable` };
      return { ok: v.ActiveState === 'active', status: v.ActiveState === 'reloading' ? 'degraded' : 'up', msg: `${v.ActiveState} (${v.SubState})`, meta: { pid: +v.MainPID || undefined, restarts: v.NRestarts !== undefined ? +v.NRestarts : undefined } };
    },
    async action(name, action) {
      const args = action === 'kill' ? ['kill', '-s', 'SIGKILL', name] : [action, name];
      const [c, a] = sudo('systemctl', args);
      const r = await run(c, a);
      return { ok: r.code === 0, output: tail(r.out + r.err) || `systemctl ${action} ${name}` };
    },
    logs: (name) => sudo('journalctl', ['-u', name, '-f', '-n', '50', '-o', 'cat', '--no-pager']),
    async list() {
      if (WIN) return [];
      const r = await run('systemctl', ['list-units', '--type=service', '--all', '--no-legend', '--plain', '--no-pager'], 15000);
      return r.code ? [] : r.out.trim().split('\n').filter(Boolean).map((l) => { const p = l.trim().split(/\s+/); return { manager: 'systemd', name: p[0], status: p[2] }; });
    },
  },

  // Commandes définies localement : "commands": { "mon-bot": { "check": ["node", "check.js"], "start": [...], "stop": [...], "restart": [...], "logs": ["tail", "-f", "bot.log"] } }
  custom: {
    def(name) {
      const d = cfg.commands[name];
      if (!d) throw new Error(`Commande « ${name} » non définie dans agent.config.json`);
      return d;
    },
    async exec(argv, opts = {}) {
      if (!Array.isArray(argv) || !argv.length) return null;
      return run(argv[0], argv.slice(1).map(String), opts.timeout || 60000);
    },
    async check(name) {
      const d = this.def(name);
      if (!d.check) return { ok: false, msg: 'Pas de commande « check » définie' };
      const r = await this.exec(d.check, { timeout: 20000 });
      return { ok: r.code === 0, msg: tail(r.out || r.err, 200) || `code ${r.code}` };
    },
    async action(name, action) {
      const d = this.def(name);
      let argv = d[action];
      if (!argv && action === 'restart' && d.stop && d.start) {
        const a = await this.exec(d.stop); const b = await this.exec(d.start);
        return { ok: b.code === 0, output: tail(`${a.out}${a.err}\n${b.out}${b.err}`) };
      }
      if (!argv && action === 'kill') argv = d.stop;
      if (!argv) return { ok: false, output: `Pas de commande « ${action} » définie` };
      if (action === 'start' && d.detach) {
        const ch = spawn(argv[0], argv.slice(1), { detached: true, stdio: 'ignore', windowsHide: true, cwd: d.cwd });
        ch.unref();
        return { ok: true, output: `Lancé (PID ${ch.pid})` };
      }
      const r = await this.exec(argv);
      return { ok: r.code === 0, output: tail(r.out + r.err) };
    },
    logs(name) { const d = this.def(name); return d.logs ? [d.logs[0], d.logs.slice(1)] : null; },
    async list() { return Object.keys(cfg.commands).map((n) => ({ manager: 'custom', name: n })); },
  },
};

function manager(target) {
  if (!target || !target.manager || !M[target.manager]) throw new Error('Gestionnaire inconnu');
  if (!cfg.managers.includes(target.manager)) throw new Error(`Gestionnaire « ${target.manager} » désactivé sur cet agent`);
  if (!target.name || !NAME_RE.test(target.name)) throw new Error('Nom de service invalide');
  return M[target.manager];
}

// ---------- log streams ----------
const streams = new Map(); // stream id -> child
function startLogs(stream, target) {
  stopLogs(stream);
  const m = manager(target);
  const argv = m.logs(target.name);
  if (!argv) throw new Error('Aucune source de logs pour ce service');
  const [cmd, args] = argv;
  const ch = spawn(cmd, args, { windowsHide: true, shell: WIN && !/\.exe$/i.test(cmd) });
  streams.set(stream, ch);
  const pipe = (level) => { let buf = ''; return (chunk) => { buf += chunk; const lines = buf.split(/\r?\n/); buf = lines.pop(); for (const l of lines) if (l.trim()) send({ t: 'log', stream, level: /error|err!|exception|fatal/i.test(l) ? 'error' : /warn/i.test(l) ? 'warn' : level, line: l.slice(0, 4000) }); }; };
  ch.stdout.on('data', pipe('info'));
  ch.stderr.on('data', pipe('warn'));
  ch.on('error', (e) => send({ t: 'log', stream, level: 'error', line: `Flux de logs : ${e.message}` }));
  ch.on('close', () => { if (streams.get(stream) === ch) streams.delete(stream); });
  // Sécurité : un flux sans spectateur est coupé après 30 min.
  setTimeout(() => { if (streams.get(stream) === ch) stopLogs(stream); }, 30 * 60e3).unref();
}
function stopLogs(stream) { const ch = streams.get(stream); if (ch) { streams.delete(stream); try { ch.kill(); } catch {} } }

// ---------- connection ----------
let sock = null; let retry = 1000; let metricsTimer = null;
const WSImpl = (() => { if (typeof globalThis.WebSocket === 'function') return globalThis.WebSocket; try { return require('ws'); } catch { console.error('[agent] Node ≥ 22 requis, ou installez « ws » (npm i ws).'); process.exit(1); } })();
function send(o) { if (sock && sock.readyState === 1) sock.send(JSON.stringify(o)); }
function info() {
  return { hostname: os.hostname(), platform: `${os.platform()} ${os.release()}`, arch: os.arch(), version: VERSION, node: process.version,
    load: os.loadavg().map((x) => Math.round(x * 100) / 100), mem_total: Math.round(os.totalmem() / 1048576), mem_free: Math.round(os.freemem() / 1048576), uptime_s: Math.round(os.uptime()), managers: cfg.managers };
}

async function handle(m) {
  const reply = (o) => send({ t: 'res', id: m.id, ...o });
  try {
    if (m.t === 'check') return reply(await manager(m.target).check(m.target.name));
    if (m.t === 'action') {
      if (!['start', 'stop', 'restart', 'kill'].includes(m.action)) return reply({ ok: false, output: 'Action refusée' });
      log(`${m.action} ${m.target.manager}:${m.target.name}`);
      return reply(await manager(m.target).action(m.target.name, m.action));
    }
    if (m.t === 'logs.start') { startLogs(m.stream, m.target); return m.id && reply({ ok: true }); }
    if (m.t === 'logs.stop') { stopLogs(m.stream); return m.id && reply({ ok: true }); }
    if (m.t === 'list') {
      const all = await Promise.all(cfg.managers.filter((k) => M[k]).map((k) => M[k].list().catch(() => [])));
      return reply({ ok: true, services: all.flat() });
    }
    if (m.id) reply({ ok: false, error: 'Message inconnu' });
  } catch (e) { if (m.id) reply({ ok: false, msg: e.message, output: e.message }); }
}

function connect() {
  const base = cfg.url.replace(/^http/, 'ws').replace(/\/+$/, '');
  sock = new WSImpl(`${base}/ws?role=agent&token=${encodeURIComponent(cfg.token)}`);
  const on = (ev, fn) => (sock.addEventListener ? sock.addEventListener(ev, fn) : sock.on(ev, fn));
  on('open', () => {
    retry = 1000; log(`connecté à ${base}`);
    send({ t: 'hello', info: info() });
    clearInterval(metricsTimer); metricsTimer = setInterval(() => send({ t: 'metrics', info: info() }), 30000);
  });
  on('message', (ev) => {
    let m; try { m = JSON.parse(typeof ev === 'string' ? ev : ev.data !== undefined ? ev.data : ev.toString()); } catch { return; }
    if (m.t === 'welcome') log(`authentifié en tant que « ${m.agent.name} »`);
    else if (m.t === 'error') log('erreur du panel :', m.error);
    else handle(m);
  });
  on('close', (ev) => {
    clearInterval(metricsTimer);
    for (const k of [...streams.keys()]) stopLogs(k);
    const code = ev && ev.code; if (code === 4001) log('token refusé par le panel');
    setTimeout(connect, retry = Math.min(retry * 2, 30000));
  });
  on('error', () => {});
}

log(`Phénix agent ${VERSION} · gestionnaires : ${cfg.managers.join(', ')}${cfg.sudo ? ' · sudo' : ''}`);
connect();
process.on('SIGINT', () => { for (const k of [...streams.keys()]) stopLogs(k); process.exit(0); });
process.on('SIGTERM', () => { for (const k of [...streams.keys()]) stopLogs(k); process.exit(0); });
