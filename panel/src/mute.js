'use strict';
// Muted probes: they keep checking and recording, but send no alert while muted.
// Stored in probes.notifications.mute = { on, until (ms | null = until turned back on), reason,
//   alerts (no webhook at all), roles (no Discord role pings), incidents (no automatic incident), since }.
const db = require('./db');
const { bus, pushLog } = require('./util');

const DURATIONS = { '1h': 3600e3, '24h': 864e5, '7j': 7 * 864e5 };

const of = (p) => (p && p.notifications && p.notifications.mute) || null;
// The mute in force right now, or null.
function active(p, now = Date.now()) {
  const m = of(p);
  if (!m || !m.on) return null;
  if (m.until && m.until <= now) return null;
  return m;
}

// Cleans the mute block sent by the form. `prev` = the stored one.
// A timed mute sent back with the same `until` as stored keeps it (a save of another field does not restart it);
// the form sends until = null when a duration is picked again, so it starts from now.
function sanitize(m, prev) {
  if (!m || typeof m !== 'object' || !m.on) return { on: false };
  const now = Date.now();
  const same = prev && prev.on && m.until && prev.until === Number(m.until);
  let until = null;
  if (DURATIONS[m.dur]) until = same ? prev.until : now + DURATIONS[m.dur];
  else if (m.dur === 'date') {
    until = Number(m.until) || null;
    if (!until || until <= now) {
      if (same) return { on: false }; // ended meanwhile
      throw Object.assign(new Error('Mode muet : la date de fin doit être dans le futur'), { status: 400 });
    }
  }
  if (until && until <= now) return { on: false };
  return {
    on: true, dur: DURATIONS[m.dur] || m.dur === 'date' ? m.dur : 'inf', until,
    reason: String(m.reason || '').slice(0, 200),
    alerts: m.alerts !== false, roles: m.roles !== false, incidents: !!m.incidents,
    since: prev && prev.on && prev.since ? prev.since : now,
  };
}

// Applies a mute (or turns it off) on one probe, from the list's bulk actions.
async function set(probeId, mute) {
  const row = await db.get('SELECT notifications FROM probes WHERE id = ?', [probeId]);
  if (!row) return;
  const n = db.json(row.notifications, {}) || {};
  n.mute = sanitize(mute, n.mute);
  await db.update('probes', probeId, { notifications: JSON.stringify(n) });
}

// Every 30 s: probes whose mute has ended become audible again; a reminder goes out if they are still down.
async function tick() {
  const rows = await db.all("SELECT id, name, slug, type, status, notifications, meta, last_latency FROM probes WHERE notifications LIKE '%\"mute\"%'");
  const now = Date.now();
  for (const r of rows) {
    const n = db.json(r.notifications, {}) || {};
    const m = n.mute;
    if (!m || !m.on || !m.until || m.until > now) continue;
    n.mute = { on: false };
    await db.update('probes', r.id, { notifications: JSON.stringify(n) });
    const sched = require('./monitor/scheduler');
    const rt = sched.runtime(r.id);
    if (rt) rt.p.notifications = n;
    pushLog(r.id, { level: 'info', msg: 'Fin du mode muet : les alertes sont de nouveau envoyées.', src: 'panel' });
    await db.insert('events_log', { ts: now, level: 'info', probe_id: r.id, message: `${r.name} : fin du mode muet` });
    bus.emit('probe', { id: r.id, notifications: n });
    if (r.status === 'down' || r.status === 'degraded') {
      const p = { ...r, notifications: n, meta: db.json(r.meta, {}) };
      const down = r.status === 'down';
      require('./notifier').notify({ event: down ? 'down' : 'degraded', probe: p, kind: 'Fin du mode muet', short: down ? 'toujours hors ligne' : 'toujours dégradé',
        head: down ? `Fin du mode muet : **${r.name}** est toujours hors ligne.` : `Fin du mode muet : **${r.name}** est toujours dégradé.`,
        title: down ? `${r.name} est toujours hors ligne` : `${r.name} est toujours dégradé`,
        reason: 'Le mode muet est terminé et le service ne s’est pas rétabli entre-temps.' });
    }
  }
}

module.exports = { active, sanitize, set, tick, DURATIONS };
