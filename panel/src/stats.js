'use strict';
// Uptime & history buckets computed from stats_hourly (seconds per status per hour).
const db = require('./db');

const PERIODS = {
  '24h': { n: 24, step: 3600e3, label: 'Une case = 1 heure' },
  '7j': { n: 28, step: 6 * 3600e3, label: 'Une case = 6 heures' },
  '30j': { n: 30, step: 864e5, label: 'Une case = 1 jour' },
  '90j': { n: 90, step: 864e5, label: 'Une case = 1 jour' },
};

const uptimePct = (a) => { const tot = a.up_s + a.degraded_s + a.down_s; return tot ? ((a.up_s + a.degraded_s) / tot) * 100 : null; };

function endOf(step) {
  const t = Date.now();
  if (step >= 864e5) { const d = new Date(t); d.setHours(24, 0, 0, 0); return d.getTime(); }
  return Math.ceil(t / step) * step;
}

async function rows(ids, since) {
  if (!ids.length) return [];
  return db.all(`SELECT * FROM stats_hourly WHERE hour_ts >= ? AND probe_id IN (${ids.map(() => '?').join(',')})`, [since, ...ids]);
}

async function uptime(ids, ms) {
  const out = {}; ids.forEach((id) => { out[id] = { up_s: 0, down_s: 0, degraded_s: 0, maint_s: 0, lat_sum: 0, lat_n: 0 }; });
  for (const r of await rows(ids, Date.now() - ms)) {
    const a = out[r.probe_id]; if (!a) continue;
    a.up_s += +r.up_s; a.down_s += +r.down_s; a.degraded_s += +r.degraded_s; a.maint_s += +r.maint_s; a.lat_sum += +r.lat_sum; a.lat_n += +r.lat_n;
  }
  const res = {};
  for (const id of ids) { const a = out[id]; res[id] = { pct: uptimePct(a), avg: a.lat_n ? Math.round(a.lat_sum / a.lat_n) : null }; }
  return res;
}

// Buckets with tooltip data: uptime, downtime, latency avg/max, incidents & maintenances overlapping the bucket.
async function history(ids, period, { publicOnly = true } = {}) {
  const P = PERIODS[period] || PERIODS['30j'];
  const end = endOf(P.step);
  const start = end - P.n * P.step;
  const data = await rows(ids, start);
  const incs = ids.length ? await db.all(`SELECT id, ref, probe_id, title, kind, started_at, resolved_at, auto_opened, close_mode, public FROM incidents
    WHERE probe_id IN (${ids.map(() => '?').join(',')}) AND started_at < ? AND (resolved_at IS NULL OR resolved_at > ?)`, [...ids, end, start]) : [];
  const maints = await db.all("SELECT id, ref, title, probe_ids, starts_at, ends_at, status FROM maintenances WHERE status <> 'cancelled' AND starts_at < ? AND (ends_at IS NULL OR ends_at > ?)", [end, start]);
  const out = {};
  for (const id of ids) {
    const b = Array.from({ length: P.n }, (_, i) => ({ t0: start + i * P.step, t1: start + (i + 1) * P.step, up_s: 0, down_s: 0, degraded_s: 0, maint_s: 0, lat_sum: 0, lat_n: 0, lat_max: 0, events: [] }));
    out[id] = b;
  }
  for (const r of data) {
    const b = out[r.probe_id]; if (!b) continue;
    const i = Math.floor((r.hour_ts - start) / P.step); const x = b[i]; if (!x) continue;
    x.up_s += +r.up_s; x.down_s += +r.down_s; x.degraded_s += +r.degraded_s; x.maint_s += +r.maint_s;
    x.lat_sum += +r.lat_sum; x.lat_n += +r.lat_n; x.lat_max = Math.max(x.lat_max, +r.lat_max);
  }
  for (const inc of incs) {
    if (publicOnly && !inc.public) continue;
    for (const x of out[inc.probe_id] || []) {
      if (inc.started_at < x.t1 && (inc.resolved_at || Date.now()) > x.t0) x.events.push({ kind: inc.kind === 'degraded' ? 'warn' : 'down', ref: inc.ref, id: inc.id, title: inc.title, from: inc.started_at, to: inc.resolved_at, auto: !!(inc.auto_opened && inc.close_mode === 'auto') });
    }
  }
  for (const m of maints) {
    for (const pid of db.json(m.probe_ids, [])) for (const x of out[pid] || []) {
      if (m.starts_at < x.t1 && (m.ends_at || Date.now()) > x.t0) x.events.push({ kind: 'maint', ref: m.ref, title: m.title, from: m.starts_at, to: m.ends_at });
    }
  }
  const res = {};
  for (const id of ids) {
    res[id] = out[id].map((x) => {
      const tot = x.up_s + x.down_s + x.degraded_s + x.maint_s;
      let st = 'none';
      if (tot) st = x.down_s > 0 ? 'down' : x.degraded_s > 0 ? 'warn' : x.maint_s > 0 && !x.up_s ? 'maint' : 'ok';
      if (st === 'ok' && x.maint_s > 0) st = 'maint';
      return { t0: x.t0, t1: x.t1, st, up: uptimePct(x), down_s: x.down_s, maint_s: x.maint_s, avg: x.lat_n ? Math.round(x.lat_sum / x.lat_n) : null, max: x.lat_max || null, events: x.events.slice(0, 4) };
    });
  }
  return { buckets: res, label: P.label, period: PERIODS[period] ? period : '30j' };
}

// Latency series over 24 h in 72 buckets (20 min) from raw heartbeats.
async function latencySeries(id, hours = 24, n = 72) {
  const start = Date.now() - hours * 3600e3;
  const hb = await db.all('SELECT ts, latency, status FROM heartbeats WHERE probe_id = ? AND ts >= ? ORDER BY ts', [id, start]);
  const step = (hours * 3600e3) / n;
  const b = Array.from({ length: n }, (_, i) => ({ t: start + i * step, sum: 0, n: 0, max: 0, bad: false }));
  for (const h of hb) {
    const x = b[Math.min(n - 1, Math.floor((h.ts - start) / step))];
    if (h.latency !== null && h.latency !== undefined) { x.sum += h.latency; x.n++; x.max = Math.max(x.max, h.latency); }
    if (h.status === 'down' || h.status === 'degraded') x.bad = true;
  }
  return b.map((x) => ({ t: x.t, avg: x.n ? Math.round(x.sum / x.n) : null, max: x.max || null, bad: x.bad }));
}

module.exports = { PERIODS, uptime, history, latencySeries };
