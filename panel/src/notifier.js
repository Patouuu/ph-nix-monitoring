'use strict';
// Webhooks (Discord + generic HTTP). Role mentions go in `content`, OUTSIDE the embed, otherwise Discord does not ping.
// allowed_mentions restricts pings to the selected roles only. Anti-spam: min delay per probe+event and grouping.
const https = require('https');
const http = require('http');
const db = require('./db');
const settings = require('./settings');
const cfg = require('./config');
// Messages are built in French and translated here, as they leave the panel, into the panel language.
const { tr: T } = require('./i18n');

const EVENTS = {
  down: { label: 'Incident ouvert (panne)', color: 0xF2555A, dot: '🔴' },
  degraded: { label: 'Service dégradé', color: 0xF5B841, dot: '🟡' },
  update: { label: 'Mise à jour d’incident', color: 0xA78BFA, dot: '🟣' },
  resolved: { label: 'Incident résolu / rétabli', color: 0x3DD68C, dot: '🟢' },
  maintenance: { label: 'Maintenance (planifiée / début / fin)', color: 0x5B9DFF, dot: '🔵' },
  restart: { label: 'Redémarrage automatique', color: 0xFF8A65, dot: '🟠' },
  cert: { label: 'Expiration certificat / domaine', color: 0x22D3EE, dot: '🔵' },
};
const RECAP = { color: 0xA1A1AA };
const DEFAULT_EVENTS = () => Object.fromEntries(Object.keys(EVENTS).map((k) => [k, { on: k !== 'degraded', roles: [] }]));
const FIELDS = []; // kept for API compatibility: facts are now chosen per event
const STEPS = [['detecte', 'Détecté'], ['enquete', 'Enquête'], ['identifie', 'Identifié'], ['surveillance', 'Surveillance'], ['resolu', 'Résolu']];

// Discord dynamic timestamps: rendered in each reader's timezone, and "R" updates by itself ("il y a 2 minutes").
const ts = (t, f = 'R') => (t ? `<t:${Math.floor(t / 1000)}:${f}>` : '—');
const isPublicUrl = (u) => { try { const h = new URL(u).hostname; return !/^(localhost|127\.|0\.0\.0\.0|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[?::1)/.test(h); } catch { return false; } };
const abs = (u) => (!u ? '' : /^https?:\/\//.test(u) ? u : `${cfg.PUBLIC_URL}${u.startsWith('/') ? '' : '/'}${u}`);
const asset = (name) => `${cfg.PUBLIC_URL}/assets/wh/${name}.png`;
const logoUrl = () => abs(settings.get('logo_url')) || asset('logo');
const quote = (t) => String(t).split('\n').map((l) => `> ${l}`).join('\n');

const lastSent = new Map(); // `${hookId}:${probeId}:${event}` -> ts
const windowCount = new Map(); // hookId -> [ts]
const buffers = new Map(); // hookId -> [payload items]

function post(url, body) {
  return new Promise((resolve) => {
    let u; try { u = new URL(url); } catch { return resolve({ ok: false, status: 0, error: 'URL invalide' }); }
    const data = Buffer.from(JSON.stringify(body));
    const req = (u.protocol === 'https:' ? https : http).request(u, { method: 'POST', timeout: 10000,
      headers: { 'Content-Type': 'application/json', 'Content-Length': data.length, 'User-Agent': settings.get('user_agent') } }, (res) => {
      let txt = ''; res.on('data', (d) => { txt += d; }); res.on('end', () => resolve({ ok: res.statusCode < 300, status: res.statusCode, body: txt }));
    });
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.on('error', (e) => resolve({ ok: false, status: 0, error: e.message }));
    req.end(data);
  });
}

async function postWithRetry(url, body) {
  for (let i = 0; i < 3; i++) {
    const r = await post(url, body);
    if (r.status !== 429) return r;
    let wait = 2000; try { wait = Math.ceil((JSON.parse(r.body).retry_after || 2) * 1000); } catch {}
    await new Promise((res) => setTimeout(res, Math.min(wait, 30000)));
  }
  return { ok: false, status: 429 };
}

function hookRow(h) {
  return { ...h, events: { ...DEFAULT_EVENTS(), ...db.json(h.events, {}) }, fields: db.json(h.fields, FIELDS) };
}

const mention = (r) => (r === 'everyone' ? '@everyone' : r === 'here' ? '@here' : `<@&${r}>`);

// Builds the Discord message for one event.
// `d` = { event, probe, ref, ts, head, kind, title, reason, team, step, link, link_label, facts: [[name, value]], lines: [] }
//   head   : one plain sentence shown above the embed, after the role pings
//   kind   : what happened (embed author line), the ref is appended
//   reason : automatic text (shown as a quote) · team: text written by an admin ("Message de l'équipe")
//   facts  : up to 3 key facts (inline fields); empty values are dropped
function discordPayload(hook, d, extraRoles = []) {
  const ev = hook.events[d.event] || { roles: [] };
  const roles = d.noRoles ? [] : [...new Set([...(ev.roles || []).map((r) => (typeof r === 'object' ? r.id : r)), ...extraRoles.map((r) => (typeof r === 'object' ? r.id : r))])].filter(Boolean);
  const site = settings.get('site_name');
  const meta = d.recap ? RECAP : EVENTS[d.event] || RECAP;
  const icon = d.recap ? 'recap' : EVENTS[d.event] ? d.event : 'recap';
  const imgs = imagesOn();
  const logo = logoUrl();
  const desc = [];
  if (d.step) {
    const i = STEPS.findIndex(([k]) => k === d.step);
    if (i >= 0) desc.push(STEPS.map(([, n], j) => (j === i ? `**${T(n)}**` : T(n))).join('  ›  '));
  }
  if (d.lines && d.lines.length) desc.push(d.lines.map((l) => T(l)).join('\n'));
  if (d.reason) desc.push(quote(T(d.reason)));
  if (d.team) desc.push(`**${T('Message de l’équipe')}**\n${quote(d.team)}`);
  const link = d.link || hook.link_url || `${cfg.PUBLIC_URL}/status`;
  if (d.link_label) desc.push(`[${T(d.link_label)}](${link})`);
  const fields = (d.facts || []).filter(([, v]) => v !== undefined && v !== null && v !== '' && v !== '—').slice(0, 3)
    .map(([name, value]) => ({ name: T(name), value: T(String(value)).slice(0, 1024), inline: true }));
  return {
    username: hook.username || site,
    avatar_url: abs(hook.avatar_url) || (imgs ? logo : undefined),
    content: [roles.map(mention).join(' '), d.head && T(d.head)].filter(Boolean).join(' ').slice(0, 1900),
    allowed_mentions: {
      parse: roles.filter((r) => r === 'everyone' || r === 'here').length ? ['everyone'] : [],
      roles: roles.filter((r) => /^\d+$/.test(r)),
    },
    embeds: [{
      author: d.kind ? { name: `${T(d.kind)}${d.ref ? ` · ${d.ref}` : ''}`.slice(0, 256), icon_url: imgs ? logo : undefined } : undefined,
      title: T(d.title || '').slice(0, 256),
      url: link,
      description: desc.join('\n\n').slice(0, 4000) || undefined,
      color: meta.color,
      thumbnail: imgs ? { url: asset(icon) } : undefined,
      fields,
      footer: { text: site, icon_url: imgs ? logo : undefined },
      timestamp: new Date(d.ts || Date.now()).toISOString(),
    }],
  };
}

function genericPayload(d) {
  return { event: d.recap ? 'recap' : d.event, kind: T(d.kind), title: T(d.title), message: T(d.head), reason: d.reason ? T(d.reason) : null, team_message: d.team || null, step: d.step || null,
    ref: d.ref || null, ts: d.ts || Date.now(), link: d.link || null, facts: Object.fromEntries((d.facts || []).filter(([, v]) => v != null && v !== '')),
    probe: d.probe ? { id: d.probe.id, name: d.probe.name, type: d.probe.type, status: d.probe.status } : null };
}

async function flush(hookId) {
  const items = buffers.get(hookId); buffers.delete(hookId);
  if (!items || !items.length) return;
  const hook = await db.get('SELECT * FROM webhooks WHERE id = ?', [hookId]);
  if (!hook) return;
  const h = hookRow(hook);
  if (h.kind !== 'discord') return postWithRetry(h.url, { event: 'summary', items: items.map(genericPayload) });
  const roles = [...new Set(items.filter((i) => !i.noRoles).flatMap((i) => (h.events[i.event] || {}).roles || []).map((r) => (typeof r === 'object' ? r.id : r)))];
  const name = (i) => (i.probe ? i.probe.name : i.title);
  const lines = items.slice(0, 15).map((i) => `${(EVENTS[i.event] || {}).dot || '⚪'} **${name(i)}** · ${T(i.short || '') || (EVENTS[i.event] ? T(EVENTS[i.event].label).toLowerCase() : i.event)}`);
  if (items.length > 15) lines.push(`… et ${items.length - 15} autre(s)`);
  const downs = new Set(items.filter((i) => i.event === 'down' && i.probe).map((i) => i.probe.id)).size;
  return postWithRetry(h.url, discordPayload(h, { recap: true, event: 'update', kind: 'Récapitulatif (anti-spam)', title: `${items.length} alertes en moins d’une minute`,
    head: `${items.length} alertes en moins d’une minute.`, lines,
    reason: downs >= 3 ? 'Plusieurs services sont tombés en même temps : la machine ou le réseau est peut-être en cause.' : null }, roles));
}

async function sendTo(hook, d) {
  const h = hookRow(hook);
  const ev = h.events[d.event];
  if (!d.force && (!ev || !ev.on)) return { skipped: 'event off' };
  const key = `${h.id}:${d.probe ? d.probe.id : 0}:${d.event}`;
  const t = Date.now();
  if (!d.force && d.event !== 'resolved' && lastSent.has(key) && t - lastSent.get(key) < (h.min_delay_s || 0) * 1000) return { skipped: 'min_delay' };
  lastSent.set(key, t);
  const win = (windowCount.get(h.id) || []).filter((x) => t - x < 60000); win.push(t); windowCount.set(h.id, win);
  if (!d.force && h.group_threshold > 0 && win.length > h.group_threshold) {
    const b = buffers.get(h.id) || []; b.push(d); buffers.set(h.id, b);
    if (b.length === 1) setTimeout(() => flush(h.id).catch(() => {}), 60000);
    return { buffered: true };
  }
  const extraRoles = d.probe && d.probe.notifications ? (d.probe.notifications.roles || []) : [];
  const body = h.kind === 'discord' ? discordPayload(h, d, extraRoles) : genericPayload(d);
  return postWithRetry(h.url, body);
}

// Sends an event to every active webhook concerned (probe-specific list, or default webhooks).
async function notify(d) {
  try {
    // Muted probe: no alert at all, or alerts without role pings, as chosen in its settings.
    const muted = d.probe ? require('./mute').active(d.probe) : null;
    if (muted && muted.alerts) return;
    if (muted && muted.roles) d = { ...d, noRoles: true };
    const hooks = await db.all('SELECT * FROM webhooks WHERE active = 1');
    const sel = d.probe && d.probe.notifications && Array.isArray(d.probe.notifications.webhooks) ? d.probe.notifications.webhooks : null;
    for (const h of hooks) {
      if (sel ? !sel.includes(h.id) : !h.is_default) continue;
      sendTo(h, d).catch((e) => console.warn('[webhook]', h.name, e.message));
    }
  } catch (e) { console.warn('[notify]', e.message); }
}

const imagesOn = () => isPublicUrl(cfg.PUBLIC_URL) || process.env.WEBHOOK_IMAGES === 'force';
module.exports = { EVENTS, FIELDS, DEFAULT_EVENTS, notify, sendTo, discordPayload, hookRow, ts, imagesOn };
