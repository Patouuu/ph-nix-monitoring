'use strict';
// Per-probe scheduling with anti-ban protections: global minimum interval, per-host concurrency,
// progressive backoff while down, ±10 % jitter, Retry-After / 429 honouring, retries before "down".
const https = require('https');
const db = require('../db');
const settings = require('../settings');
const checks = require('./checks');
const incidents = require('../incidents');
const { bus, pushLog, fmtDuration } = require('../util');
const { notify } = require('../notifier');

const rt = new Map();
const hostSlots = new Map();
const RANK = { up: 0, pending: 0, maintenance: 1, degraded: 2, down: 3 };
const ACTIVE = (t) => !checks.PASSIVE.includes(t);
const hub = () => require('../hub');

function parseProbe(row) {
  if (!row) return null;
  return {
    ...row,
    config: db.json(row.config, {}), public_opts: db.json(row.public_opts, {}), agent_target: db.json(row.agent_target, null),
    autorestart: db.json(row.autorestart, {}), schedules: db.json(row.schedules, []), notifications: db.json(row.notifications, {}),
    tags: db.json(row.tags, []), meta: db.json(row.meta, {}),
  };
}
const loadProbe = async (id) => parseProbe(await db.get('SELECT * FROM probes WHERE id = ?', [id]));

function hostOf(p) {
  const c = p.config || {};
  if (p.type === 'globalping') return 'api.globalping.io';
  if (p.type === 'hosted') { const tg = p.agent_target || {}; return `host-panel-${tg.host_id || (tg.own && tg.own.url) || p.id}`; }
  if (c.url) { try { return new URL(c.url).hostname; } catch { return c.url; } }
  return c.host || `probe-${p.id}`;
}

async function withSlot(host, limit, fn) {
  let s = hostSlots.get(host);
  if (!s) { s = { active: 0, queue: [] }; hostSlots.set(host, s); }
  if (s.active >= limit) await new Promise((res) => s.queue.push(res));
  s.active++;
  try { return await fn(); } finally { s.active--; const n = s.queue.shift(); if (n) n(); }
}

function schedule(id, delayMs) {
  const r = rt.get(id);
  if (!r) return;
  clearTimeout(r.timer);
  r.nextAt = Date.now() + delayMs;
  r.timer = setTimeout(() => tick(id).catch((e) => console.error('[monitor]', id, e)), Math.max(250, delayMs));
}

function nextDelay(p, r, st, res) {
  const s = settings.all();
  let base = (st === 'down' ? p.down_interval_s : p.interval_s) || 60;
  if (ACTIVE(p.type)) base = Math.max(base, s.min_interval_s || 20);
  if (p.type === 'globalping') base = Math.max(base, 120); // API quota
  if (st === 'down' && p.config.backoff !== false) { r.backoff = Math.min((r.backoff || 1) * 2, 64); base = Math.min(base * r.backoff, Math.max(600, base)); } else r.backoff = 1;
  let ms = base * 1000;
  if (p.config.jitter !== false) ms *= 0.9 + Math.random() * 0.2;
  if (res && res.retryAfter) ms = Math.max(ms, Math.min(res.retryAfter, 3600) * 1000);
  return ms;
}

async function tick(id) {
  const r = rt.get(id);
  if (!r) return;
  const p = r.p;
  if (p.type === 'manual') return;
  if (p.type === 'group') { await evalGroup(p.id); return schedule(id, Math.max(30, p.interval_s) * 1000); }
  if (!ACTIVE(p.type)) {
    // Passive probe (probe.js, push, game-probe): down when no signal within interval + grace.
    const grace = Math.max(15, Math.round(p.interval_s * 0.5)) * 1000;
    const silent = Date.now() - (r.lastSeen || r.startedAt);
    if (silent > p.interval_s * 1000 + grace) {
      await handle(r, { status: 'down', latency: null, msg: r.lastSeen ? `Aucun signal depuis ${fmtDuration(silent)}` : 'Aucun signal reçu' });
    } else if (r.lastSeen && Date.now() - (r.lastRecorded || 0) >= p.interval_s * 1000) {
      await handle(r, { status: r.lastPushStatus || 'up', latency: r.lastLatency, msg: r.lastMsg || 'Signal reçu', meta: {} });
    }
    return schedule(id, Math.min(p.interval_s * 1000, 30000));
  }
  const limit = p.config.max_concurrent || settings.get('max_concurrent_per_host') || 2;
  let res;
  try {
    res = await withSlot(hostOf(p), limit, () => checks.run(p, { agentCheck: (pp) => hub().agentCheck(pp), hostCheck: (pp) => require('../hosts').check(pp) }));
  } catch (e) { res = { status: 'down', latency: null, msg: e.message }; }
  if (!rt.has(id)) return;
  const st = await handle(r, res);
  if (st === 'retry') return schedule(id, Math.max(5, p.retry_interval_s || 20) * 1000);
  schedule(id, nextDelay(p, r, st, res));
}

// Records a result: retries, degraded threshold, maintenance, heartbeat + hourly stats, transitions, auto-restart.
async function handle(r, res, { noRetry = false } = {}) {
  const p = r.p;
  let st = res.status;
  if (st === 'down' && !noRetry && ACTIVE(p.type) && r.fails < (p.retries || 0) && p.status !== 'down') {
    r.fails++;
    r.lastMsg = `${res.msg} (tentative ${r.fails}/${p.retries})`;
    bus.emit('probe', summary(p, { pendingMsg: r.lastMsg }));
    return 'retry';
  }
  if (st !== 'down') r.fails = 0;
  const thr = +(p.config.degraded_ms || 0);
  if (st === 'up' && thr && res.latency && res.latency > thr) { st = 'degraded'; res.msg = `${res.msg} · ${res.latency} ms > ${thr} ms`; }
  if (incidents.maintenanceFor(p.id)) st = 'maintenance';

  const t = Date.now();
  const dur = r.lastTs ? Math.min(t - r.lastTs, p.interval_s * 2000) : p.interval_s * 1000;
  r.lastTs = t;
  r.lastRecorded = t;
  const key = { up: 'up_s', down: 'down_s', degraded: 'degraded_s', maintenance: 'maint_s' }[st] || 'up_s';
  const hour = Math.floor(t / 3600e3) * 3600e3;
  await db.addStat(p.id, hour, { [key]: Math.round(dur / 1000), lat: res.latency || 0 });
  await db.insert('heartbeats', { probe_id: p.id, ts: t, status: st, latency: res.latency ?? null, msg: String(res.msg || '').slice(0, 500) });

  const prev = p.status;
  const prevSince = p.status_since;
  const meta = { ...(p.meta || {}), ...(res.meta || {}) };
  if (res.cert) meta.cert = res.cert;
  const patch = { status: st, last_check: t, last_latency: res.latency ?? null, last_msg: String(res.msg || '').slice(0, 500), meta: JSON.stringify(meta) };
  if (prev !== st) patch.status_since = t;
  await db.update('probes', p.id, patch);
  Object.assign(p, patch, { meta });

  if (prev !== st) {
    const muted = require('../mute').active(p) ? ' · survenu en mode muet' : '';
    pushLog(p.id, { level: st === 'up' ? 'info' : st === 'down' ? 'error' : 'warn', msg: `Statut : ${prev} → ${st} · ${res.msg || ''}${muted}`, src: 'panel' });
    await db.insert('events_log', { ts: t, level: st === 'down' ? 'error' : st === 'up' ? 'info' : 'warn', probe_id: p.id, message: `${p.name} : ${prev} → ${st}${res.msg ? ' · ' + require('../i18n').tr(res.msg) : ''}${muted ? require('../i18n').tr(muted) : ''}` });
    incidents.onTransition(p, prev, st, res, prevSince).catch((e) => console.error('[incidents]', e));
    if (p.parent_id) evalGroup(p.parent_id).catch(() => {});
  }
  bus.emit('probe', summary(p));
  autoRestart(r, st).catch((e) => console.error('[autorestart]', e));
  certCheck(p, r).catch(() => {});
  return st;
}

// Human name of what controls a probe, for messages: hosting panel or agent.
async function controlName(p) {
  const tg = p.agent_target || {};
  if (tg.manager === 'host') {
    if (tg.own) return 'la clé API de la sonde';
    const h = tg.host_id ? await db.get('SELECT name FROM hosts WHERE id = ?', [tg.host_id]) : null;
    return h ? h.name : 'l’hébergeur';
  }
  const a = p.agent_id ? await db.get('SELECT name FROM agents WHERE id = ?', [p.agent_id]) : null;
  return a ? `l’agent ${a.name}${tg.manager ? ` (${tg.manager})` : ''}` : 'l’agent';
}

async function autoRestart(r, st) {
  const p = r.p;
  const ar = p.autorestart || {};
  if (st !== 'down') { r.downSince = null; return; }
  if (!r.downSince) r.downSince = Date.now();
  if (!ar.enabled || !hub().hasControl(p)) return;
  const after = (ar.after_s || 60) * 1000;
  r.restarts = (r.restarts || []).filter((x) => Date.now() - x < 10 * 60e3);
  if (Date.now() - r.downSince < after || r.restarts.length >= (ar.max_attempts || 3)) return;
  if (r.restarting) return;
  r.restarting = true;
  r.restarts.push(Date.now());
  const n = r.restarts.length;
  try {
    const out = await hub().control(p, 'restart');
    const msg = `Redémarrage automatique (tentative ${n}/${ar.max_attempts || 3}) : ${out.ok ? 'commande exécutée' : 'échec'}${out.output ? ' · ' + String(out.output).slice(0, 200) : ''}`;
    pushLog(p.id, { level: out.ok ? 'info' : 'error', msg, src: 'panel' });
    const inc = await incidents.openFor(p.id);
    if (inc) await incidents.addUpdate(inc.id, { state: 'redemarrage', message: msg, auto: true, notifyIt: false });
    const via = await controlName(p);
    notify({ event: 'restart', probe: p, ref: inc ? inc.ref : null, kind: 'Redémarrage automatique',
      head: out.ok ? `**${p.name}** est en cours de redémarrage.` : `Le redémarrage de **${p.name}** a échoué.`,
      title: out.ok ? `${p.name} redémarre` : `${p.name} : redémarrage impossible`,
      reason: `Hors ligne depuis ${fmtDuration(Date.now() - r.downSince)} : Phénix a ${out.ok ? 'relancé' : 'tenté de relancer'} le service via **${via}**.${!out.ok && out.output ? `\n${String(out.output).slice(0, 300)}` : ''}`,
      short: out.ok ? 'redémarrage' : 'redémarrage échoué',
      facts: [['Tentative', `${n} sur ${ar.max_attempts || 3}`], ['Action', 'Redémarrer'], ['Résultat', out.ok ? '🟢 Commande acceptée' : '🔴 Échec']] });
    if (!out.ok && n >= (ar.max_attempts || 3) && ar.on_fail === 'stop') await hub().control(p, 'stop');
  } catch (e) {
    pushLog(p.id, { level: 'error', msg: `Auto-restart impossible : ${e.message}`, src: 'panel' });
  } finally { r.restarting = false; }
}

async function certCheck(p, r) {
  const c = p.meta && p.meta.cert;
  const s = settings.all();
  const day = new Date().toDateString();
  if (c && p.config.cert_expiry && r.certDay !== day) {
    const days = Math.floor((c.valid_to - Date.now()) / 864e5);
    if (days <= s.cert_days) {
      r.certDay = day;
      let host = p.name; try { host = new URL(p.config.url).hostname; } catch {}
      notify({ event: 'cert', probe: p, kind: 'Certificat SSL', head: `Le certificat de **${host}** expire bientôt.`, title: `Certificat : ${days} jour${days > 1 ? 's' : ''} restant${days > 1 ? 's' : ''}`,
        reason: 'Pensez à le renouveler avant l’expiration, sinon les navigateurs afficheront une alerte de sécurité.', short: `certificat, ${days} j`,
        facts: [['Domaine', host], ['Expire le', new Date(c.valid_to).toLocaleDateString(require('../i18n').locale(), { day: 'numeric', month: 'short', year: 'numeric' })], ['Émetteur', c.issuer || null]] });
    }
  }
  if (p.config.domain_expiry && p.config.url && (!r.domainAt || Date.now() - r.domainAt > 12 * 3600e3)) {
    r.domainAt = Date.now();
    let host; try { host = new URL(p.config.url).hostname; } catch { return; }
    const parts = host.split('.');
    const dom = parts.slice(/\.(co|com|org|net|gouv)\.[a-z]{2}$/.test(host) ? -3 : -2).join('.');
    const data = await new Promise((resolve) => {
      https.get(`https://rdap.org/domain/${dom}`, { timeout: 10000, headers: { Accept: 'application/rdap+json' } }, (res) => {
        if ([301, 302, 303, 307].includes(res.statusCode) && res.headers.location) {
          https.get(res.headers.location, { timeout: 10000 }, (r2) => { let t = ''; r2.on('data', (d) => { t += d; }); r2.on('end', () => resolve(t)); }).on('error', () => resolve(null));
          return res.resume();
        }
        let t = ''; res.on('data', (d) => { t += d; }); res.on('end', () => resolve(t));
      }).on('error', () => resolve(null));
    });
    try {
      const ev = (JSON.parse(data).events || []).find((e) => e.eventAction === 'expiration');
      if (ev) {
        const exp = new Date(ev.eventDate).getTime();
        p.meta.domain_expires = exp;
        await db.update('probes', p.id, { meta: JSON.stringify(p.meta) });
        const days = Math.floor((exp - Date.now()) / 864e5);
        if (days <= s.domain_days) notify({ event: 'cert', probe: p, kind: 'Nom de domaine', head: `Le domaine **${dom}** expire bientôt.`, title: `Domaine : ${days} jour${days > 1 ? 's' : ''} restant${days > 1 ? 's' : ''}`, reason: 'Renouvelez-le chez votre registrar pour éviter une coupure du site.', short: `domaine, ${days} j`, facts: [['Domaine', dom], ['Expire le', new Date(exp).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' })], ['Service', p.name]] });
      }
    } catch {}
  }
}

async function evalGroup(groupProbeId) {
  const r = rt.get(groupProbeId);
  if (!r) return;
  const kids = [...rt.values()].filter((x) => x.p.parent_id === groupProbeId && x.p.active);
  if (!kids.length) return;
  const worst = kids.reduce((a, k) => (RANK[k.p.status] > RANK[a] ? k.p.status : a), 'up');
  const bad = kids.filter((k) => k.p.status === worst).map((k) => k.p.name).join(', ');
  if (worst !== r.p.status || Date.now() - (r.lastRecorded || 0) > r.p.interval_s * 1000) {
    await handle(r, { status: worst === 'maintenance' ? 'up' : worst, latency: null, msg: worst === 'up' ? `${kids.length} membres opérationnels` : `${worst} : ${bad}` }, { noRetry: true });
  }
}

// ---- Passive signals ----
async function passiveBeat(probeId, { status = 'up', latency = null, msg = '', meta = {} } = {}) {
  const r = rt.get(probeId);
  if (!r) return;
  r.lastSeen = Date.now();
  r.lastLatency = latency;
  r.lastMsg = msg || 'Signal reçu';
  r.lastPushStatus = status;
  r.p.meta = { ...(r.p.meta || {}), ...meta };
  const changed = r.p.status !== status && !(r.p.status === 'maintenance' && incidents.maintenanceFor(probeId));
  if (changed || Date.now() - (r.lastRecorded || 0) >= r.p.interval_s * 1000) {
    await handle(r, { status, latency, msg: r.lastMsg, meta }, { noRetry: true });
  } else {
    bus.emit('probe', summary(r.p, { live: { latency, meta: r.p.meta } }));
  }
}

async function setManual(probeId, status, msg) {
  const r = rt.get(probeId);
  if (r) await handle(r, { status, latency: null, msg: msg || 'Statut manuel' }, { noRetry: true });
}

function summary(p, extra = {}) {
  const r = rt.get(p.id);
  return { id: p.id, name: p.name, type: p.type, status: p.status, status_since: p.status_since, last_check: p.last_check,
    last_latency: p.last_latency, last_msg: extra.pendingMsg || p.last_msg, meta: p.meta, group_id: p.group_id, public: p.public,
    pending: !!extra.pendingMsg, next_at: r ? r.nextAt : null, connected: hub().isConnected ? hub().isConnected(p.id) : undefined, ...extra };
}

async function startProbe(id) {
  stopProbe(id);
  const p = await loadProbe(id);
  if (!p || !p.active) return;
  rt.set(id, { p, fails: 0, backoff: 1, startedAt: Date.now(), timer: null });
  if (p.type === 'manual') return;
  schedule(id, ACTIVE(p.type) ? 500 + Math.random() * 4000 : (p.interval_s * 1000));
}
function stopProbe(id) { const r = rt.get(id); if (r) { clearTimeout(r.timer); rt.delete(id); } }
const reload = (id) => startProbe(id);

async function runNow(id) {
  const r = rt.get(id);
  if (r && ACTIVE(r.p.type)) { clearTimeout(r.timer); await tick(id); }
}

async function start() {
  const rows = await db.all('SELECT id FROM probes WHERE active = 1');
  for (const r of rows) await startProbe(r.id);
  setInterval(() => incidents.sweep().catch((e) => console.error('[sweep]', e)), 30000);
  setInterval(() => incidents.maintTick().catch((e) => console.error('[maint]', e)), 20000);
  setInterval(() => require('../mute').tick().catch((e) => console.error('[mute]', e)), 30000);
  setInterval(prune, 6 * 3600e3);
  setTimeout(prune, 60000);
  console.log(`[monitor] ${rows.length} sonde(s) active(s)`);
}

async function prune() {
  const s = settings.all();
  await db.run('DELETE FROM heartbeats WHERE ts < ?', [Date.now() - s.heartbeat_retention_days * 864e5]).catch(() => {});
  await db.run('DELETE FROM stats_hourly WHERE hour_ts < ?', [Date.now() - s.stats_retention_days * 864e5]).catch(() => {});
  await db.run('DELETE FROM events_log WHERE ts < ?', [Date.now() - 30 * 864e5]).catch(() => {});
}

// One-off test from the form (no recording).
async function testConfig(p) {
  if (!ACTIVE(p.type)) return { status: 'up', latency: null, msg: 'Sonde passive : elle passera au vert dès le premier signal reçu.' };
  return checks.run({ ...p, config: p.config || {} }, { agentCheck: (pp) => hub().agentCheck(pp), hostCheck: (pp) => require('../hosts').check(pp) });
}

const runtime = (id) => rt.get(id);
module.exports = { start, startProbe, stopProbe, reload, runNow, passiveBeat, setManual, testConfig, summary, loadProbe, parseProbe, runtime, rt };
