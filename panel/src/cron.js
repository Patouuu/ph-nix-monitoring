'use strict';
// Scheduled restarts (node-cron), stored per probe in probes.schedules = [{ cron, label, maintenance, enabled }].
const nodeCron = require('node-cron');
const db = require('./db');
const { pushLog } = require('./util');
const incidents = require('./incidents');

const jobs = new Map(); // probeId -> [task]

async function runSchedule(probeId, s) {
  const sched = require('./monitor/scheduler');
  const hub = require('./hub');
  const p = await sched.loadProbe(probeId);
  if (!p || !hub.hasControl(p)) return pushLog(probeId, { level: 'warn', msg: `Redémarrage programmé ignoré : ni agent ni hébergeur lié (${s.cron})`, src: 'cron' });
  // Optional warning sent to the server console, then the restart waits `announce_min` minutes.
  if (s.announce) {
    try { await hub.sendCommand(p, s.announce, 'cron'); pushLog(p.id, { level: 'info', msg: `Annonce avant redémarrage : ${s.announce}`, src: 'cron' }); }
    catch (e) { pushLog(p.id, { level: 'warn', msg: `Annonce non envoyée : ${e.message}`, src: 'cron' }); }
    if (s.announce_min > 0) await new Promise((r) => setTimeout(r, s.announce_min * 60e3));
  }
  let maintId = null;
  if (s.maintenance) {
    const ref = await incidents.nextRef('maintenances', 'MNT');
    const t = Date.now();
    const r = await db.insert('maintenances', { ref, title: `${p.name} — redémarrage programmé`, description: s.label || 'Redémarrage programmé',
      probe_ids: JSON.stringify([p.id]), starts_at: t, ends_at: t + 5 * 60e3, status: 'active', steps: '[]', timeline: '[]', announce: 0,
      auto_messages: 0, suppress_incidents: 1, public: 1, created_by: 'cron', created_at: t });
    maintId = r.id;
    await incidents.refreshMaint();
  }
  try {
    const out = await hub.control(p, 'restart');
    pushLog(p.id, { level: out.ok ? 'info' : 'error', msg: `Redémarrage programmé (${s.cron}) : ${out.ok ? 'OK' : 'échec'}`, src: 'cron' });
  } catch (e) { pushLog(p.id, { level: 'error', msg: `Redémarrage programmé échoué : ${e.message}`, src: 'cron' }); }
  if (maintId) setTimeout(async () => { await db.update('maintenances', maintId, { status: 'done', ends_at: Date.now() }); await incidents.refreshMaint(); }, 90e3);
}

function register(probe) {
  unregister(probe.id);
  const list = (probe.schedules || []).filter((s) => s && s.enabled !== false && nodeCron.validate(s.cron));
  if (!probe.active || !list.length) return;
  jobs.set(probe.id, list.map((s) => nodeCron.schedule(s.cron, () => runSchedule(probe.id, s).catch((e) => console.error('[cron]', e)))));
}
function unregister(id) { (jobs.get(id) || []).forEach((t) => t.stop()); jobs.delete(id); }

async function start() {
  const rows = await db.all("SELECT id, active, schedules FROM probes WHERE schedules IS NOT NULL AND schedules <> '[]'");
  rows.forEach((r) => register({ id: r.id, active: r.active, schedules: db.json(r.schedules, []) }));
}

module.exports = { start, register, unregister, validate: (c) => nodeCron.validate(c) };
