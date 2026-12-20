'use strict';
// Incidents (auto open on each down, auto/manual close per probe) and maintenances (planned windows with progress steps).
const db = require('./db');
const settings = require('./settings');
const { bus, tpl, fmtDuration } = require('./util');
const { notify, ts: dts } = require('./notifier');
const cfg = require('./config');
const linkOf = (probe) => (probe && probe.slug ? `${cfg.PUBLIC_URL}/status/${probe.slug}` : `${cfg.PUBLIC_URL}/status`);
const players = (p) => (p && p.meta && p.meta.players !== undefined ? `${p.meta.players}${p.meta.max_players ? ` / ${p.meta.max_players}` : ''}` : null);

const STATES = { detecte: 'Détecté', enquete: 'Enquête', identifie: 'Identifié', surveillance: 'Surveillance', retabli: 'Rétabli', resolu: 'Résolu', redemarrage: 'Redémarrage', info: 'Info' };
const TYPE_LABEL = (t) => ({ http: 'HTTP(s)', keyword: 'HTTP(s) – Mot-clé', json: 'HTTP(s) – JSON', discord: 'Bot Discord', node: 'App Node.js', grpc: 'gRPC', radius: 'RADIUS', globalping: 'Globalping (multi-régions)', tcp: 'Port TCP', ping: 'Ping', dns: 'DNS', push: 'Push', gameprobe: 'Serveur de jeu', gamedig: 'Serveur de jeu', rcon: 'Serveur de jeu (RCON)', docker: 'Docker', pm2: 'PM2', systemd: 'Systemd', hosted: 'Serveur hébergé' }[t] || t);

async function nextRef(table, prefix) {
  const r = await db.get(`SELECT COUNT(*) AS n FROM ${table}`);
  return `#${prefix}-${String((r ? Number(r.n) : 0) + 1).padStart(4, '0')}`;
}

async function getIncident(id) {
  const inc = await db.get('SELECT * FROM incidents WHERE id = ?', [id]);
  if (!inc) return null;
  inc.updates = await db.all('SELECT * FROM incident_updates WHERE incident_id = ? ORDER BY ts DESC, id DESC', [id]);
  return inc;
}

const openFor = (probeId) => db.get("SELECT * FROM incidents WHERE probe_id = ? AND status = 'open' ORDER BY id DESC LIMIT 1", [probeId]);

async function addUpdate(incId, { state, message, author = 'auto', auto = false, isPublic = true, notifyIt = true }) {
  const ts = Date.now();
  await db.insert('incident_updates', { incident_id: incId, ts, state, message, author, auto: auto ? 1 : 0, public: isPublic ? 1 : 0 });
  const patch = { state };
  if (state === 'resolu') { patch.status = 'resolved'; patch.resolved_at = ts; }
  await db.update('incidents', incId, patch);
  const inc = await getIncident(incId);
  bus.emit('incident', inc);
  if (notifyIt) {
    const probe = inc.probe_id ? await loadProbeLite(inc.probe_id) : null;
    const who = probe ? probe.name : inc.title;
    const text = String(message || '').trim();
    if (state === 'resolu') {
      notify({
        event: 'resolved', probe, ref: inc.ref, ts, kind: 'Incident résolu', link: linkOf(probe),
        head: probe ? `**${who}** est de nouveau en ligne.` : `L’incident **${who}** est résolu.`,
        title: probe ? `${who} est de nouveau en ligne` : `${who} · résolu`,
        reason: auto ? text : null, team: auto ? null : text,
        facts: [['Durée de la panne', fmtDuration(ts - inc.started_at)], ['Latence', probe && probe.last_latency != null ? `${probe.last_latency} ms` : null], ['Joueurs', players(probe)], ['Service', probe ? TYPE_LABEL(probe.type) : null]],
      });
    } else {
      const label = STATES[state] || state;
      notify({
        event: 'update', probe, ref: inc.ref, ts, kind: 'Mise à jour', step: state === 'retabli' ? 'surveillance' : state, link: linkOf(probe),
        head: `Mise à jour sur **${who}** : ${label.toLowerCase()}.`, title: `${who} · ${label.toLowerCase()}`,
        reason: auto ? text : null, team: auto ? null : text, short: label.toLowerCase(),
        facts: [['Étape', label], ['Par', auto ? 'Automatique' : 'L’équipe'], ['Panne depuis', dts(inc.started_at)]],
      });
    }
  }
  return inc;
}

async function loadProbeLite(id) {
  const p = await db.get('SELECT id, name, slug, type, status, status_since, notifications, last_latency, meta FROM probes WHERE id = ?', [id]);
  if (p) { p.notifications = db.json(p.notifications, {}); p.meta = db.json(p.meta, {}); }
  return p;
}

async function open(probe, { title, kind = 'down', message, auto = true, author = 'auto', isPublic = true, state = 'detecte' }) {
  const ref = await nextRef('incidents', 'INC');
  const ts = Date.now();
  const r = await db.insert('incidents', { ref, probe_id: probe ? probe.id : null, title, status: 'open', state, auto_opened: auto ? 1 : 0,
    close_mode: probe ? probe.incident_close : 'manual', kind, public: isPublic ? 1 : 0, started_at: ts });
  await db.insert('incident_updates', { incident_id: r.id, ts, state, message, author, auto: auto ? 1 : 0, public: isPublic ? 1 : 0 });
  const inc = await getIncident(r.id);
  bus.emit('incident', inc);
  return inc;
}

// ---- Maintenance cache ----
let activeMaint = [];
async function refreshMaint() {
  const rows = await db.all("SELECT * FROM maintenances WHERE status = 'active'");
  activeMaint = rows.map((m) => ({ ...m, probe_ids: db.json(m.probe_ids, []) }));
}
const maintenanceFor = (probeId) => activeMaint.find((m) => m.probe_ids.includes(probeId)) || null;

// ---- Transition handling (called by the scheduler) ----
async function onTransition(probe, prev, next, res, prevSince) {
  const s = settings.all();
  const vars = { service: probe.name, raison: res.msg || 'aucune réponse', latence: res.latency ? `${res.latency} ms` : '—' };
  const bad = (x) => x === 'down' || x === 'degraded';
  if (next === 'maintenance') return;
  const maint = maintenanceFor(probe.id);
  if (bad(next) && !bad(prev)) {
    if (maint && maint.suppress_incidents) return;
    const existing = await openFor(probe.id);
    const event = next === 'down' ? 'down' : 'degraded';
    let inc = existing;
    const muted = require('./mute').active(probe);
    if (!existing && probe.incident_open === 'auto' && !(muted && muted.incidents)) {
      inc = await open(probe, {
        kind: next, title: next === 'down' ? `${probe.name} hors ligne` : `Latence élevée sur ${probe.name}`,
        message: tpl(next === 'down' ? s.tpl_open : s.tpl_degraded, vars),
      });
    }
    const down = next === 'down';
    notify({
      event, probe, ref: inc ? inc.ref : null, kind: inc ? 'Incident ouvert' : down ? 'Panne détectée' : 'Service dégradé', link: linkOf(probe),
      head: down ? `**${probe.name}** ne répond plus.` : `**${probe.name}** répond lentement.`,
      title: down ? `${probe.name} est hors ligne` : `${probe.name} est lent`,
      reason: res.msg || (down ? 'Aucune réponse' : 'Temps de réponse au-dessus du seuil'), short: down ? 'hors ligne' : 'dégradé',
      link_label: inc ? 'Suivre l’incident sur la page de statut →' : 'Voir la page de statut →',
      facts: down ? [['Statut', '🔴 Hors ligne'], ['Depuis', dts(Date.now())], ['Service', TYPE_LABEL(probe.type)]]
        : [['Statut', '🟡 Dégradé'], ['Latence', vars.latence], ['Depuis', dts(Date.now())]],
    });
  } else if (next === 'up' && bad(prev)) {
    const inc = await openFor(probe.id);
    if (!inc) {
      notify({ event: 'resolved', probe, kind: 'Rétabli', link: linkOf(probe), head: `**${probe.name}** est de nouveau en ligne.`, title: `${probe.name} est de nouveau en ligne`,
        reason: 'Le service répond à nouveau.', short: 'rétabli',
        facts: [['Durée de la panne', prevSince ? fmtDuration(Date.now() - prevSince) : null], ['Latence', res.latency != null ? `${res.latency} ms` : null], ['Joueurs', players(probe)], ['Service', TYPE_LABEL(probe.type)]] });
    } else if (inc.close_mode !== 'auto') {
      await addUpdate(inc.id, { state: 'retabli', message: tpl(s.tpl_recovered, vars), auto: true });
    }
    // auto close happens in sweep() once the probe has been stable for incident_stable_s.
  }
}

// Closes auto-mode incidents whose probe has been back up long enough; runs every 30 s.
async function sweep() {
  const s = settings.all();
  const rows = await db.all(`SELECT i.id, i.started_at, i.close_mode, p.status, p.status_since FROM incidents i JOIN probes p ON p.id = i.probe_id
    WHERE i.status = 'open' AND i.close_mode = 'auto' AND p.status = 'up'`);
  for (const r of rows) {
    if (Date.now() - (r.status_since || 0) < s.incident_stable_s * 1000) continue;
    const dur = fmtDuration((r.status_since || Date.now()) - r.started_at);
    await addUpdate(r.id, { state: 'resolu', message: tpl(s.tpl_resolve, { 'durée': dur }), auto: true });
  }
}

// ---- Maintenances lifecycle ----
async function maintTimeline(m, entry, notifyIt) {
  const tl = db.json(m.timeline, []);
  tl.unshift({ ts: Date.now(), ...entry });
  await db.update('maintenances', m.id, { timeline: JSON.stringify(tl) });
  if (notifyIt) {
    const ids = db.json(m.probe_ids, []);
    const names = ids.length ? (await db.all(`SELECT name FROM probes WHERE id IN (${ids.map(() => '?').join(',')})`, ids)).map((r) => r.name) : [];
    const svc = names.length ? (names.length > 3 ? `${names.slice(0, 3).join(', ')} +${names.length - 3}` : names.join(', ')) : null;
    const st = entry.state;
    const head = st === 'planned' ? `Maintenance prévue : **${m.title}**.` : st === 'active' ? `Maintenance en cours : **${m.title}**.`
      : st === 'done' ? `Maintenance terminée : **${m.title}**. Les services sont rétablis.` : `Mise à jour de la maintenance **${m.title}**.`;
    const text = st === 'planned' ? (m.description || '') : (entry.message || '');
    const auto = !entry.author || entry.author === 'auto';
    const facts = st === 'done'
      ? [['Durée', fmtDuration(Date.now() - (m.starts_at || Date.now()))], ['Services', svc], ['Fin', dts(Date.now(), 't')]]
      : [['Début', dts(m.starts_at, 'f')], ['Fin prévue', m.ends_at ? `${dts(m.ends_at, 't')} (${fmtDuration(m.ends_at - m.starts_at)})` : null], ['Services', svc]];
    notify({ event: 'maintenance', ref: m.ref, kind: entry.label, head, title: m.title, link: `${cfg.PUBLIC_URL}/status`,
      reason: auto ? text : null, team: auto ? null : text, facts, short: entry.label.toLowerCase() });
  }
}

async function maintTick() {
  const t = Date.now();
  const due = await db.all("SELECT * FROM maintenances WHERE status = 'planned' AND starts_at <= ?", [t]);
  for (const m of due) {
    await db.update('maintenances', m.id, { status: 'active' });
    if (m.auto_messages) await maintTimeline(m, { state: 'active', label: 'Maintenance commencée', message: m.description || 'La maintenance a commencé.', author: 'auto' }, true);
    bus.emit('maintenance', { id: m.id });
  }
  const ended = await db.all("SELECT * FROM maintenances WHERE status = 'active' AND ends_at IS NOT NULL AND ends_at <= ?", [t]);
  for (const m of ended) {
    await db.update('maintenances', m.id, { status: 'done' });
    if (m.auto_messages) await maintTimeline(m, { state: 'done', label: 'Maintenance terminée', message: 'La maintenance est terminée, les services sont rétablis.', author: 'auto' }, true);
    bus.emit('maintenance', { id: m.id });
  }
  if (due.length || ended.length) await refreshMaint();
}

module.exports = { STATES, open, addUpdate, getIncident, openFor, onTransition, sweep, refreshMaint, maintenanceFor, maintTick, maintTimeline, nextRef, TYPE_LABEL };
