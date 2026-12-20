'use strict';
const db = require('./db');
const i18n = require('./i18n');

const DEFAULTS = {
  lang: 'en', // fr | en: whole panel + public page, for everyone
  // Public page
  site_name: 'Phénix Monitoring',
  logo_url: '',
  logo_show_name: true, // site name next to a custom logo
  logo_favicon: true, // custom logo as the browser tab icon
  logo_login: true, // custom logo on the login / setup pages
  accent: '#FF6A3D',
  discord_url: '',
  footer_text: 'Propulsé par Phénix Monitoring · auto-hébergé',
  layout: 'classic', // classic | modern
  blocks: { incident: true, maint: true, stats: true, history: true, past: true },
  default_period: '30j',
  refresh_s: 300, // full refresh of the public page (live WebSocket updates come on top)
  show_refresh: true,
  // Tags: { "<name>": { color: "#RRGGBB", hidden: bool } }. hidden = probes with this tag never show on public pages.
  tag_meta: {},
  // Monitoring / anti-spam
  min_interval_s: 20,
  max_concurrent_per_host: 2,
  user_agent: 'PhenixMonitor/1.0',
  cert_days: 14,
  domain_days: 30,
  heartbeat_retention_days: 7,
  stats_retention_days: 120,
  globalping_token: '', // optional: more Globalping credits
  // Incidents
  incident_open: 'auto',
  incident_close: 'auto',
  incident_stable_s: 300,
  tpl_open: '{service} ne répond plus ({raison}). Incident ouvert automatiquement.',
  tpl_degraded: 'Temps de réponse élevé sur {service} ({latence}). Incident ouvert automatiquement.',
  tpl_resolve: 'Service rétabli après {durée}. Incident clôturé automatiquement.',
  tpl_recovered: 'Le service répond à nouveau. En attente de clôture par un admin.',
};

// Defaults that are text shown to people: taken in the panel language when the admin never changed them.
const TEXT_DEFAULTS = ['footer_text', 'tpl_open', 'tpl_degraded', 'tpl_resolve', 'tpl_recovered'];

let cache = null;

async function load() {
  let rows = await db.all('SELECT k, v FROM settings');
  if (!rows.some((r) => r.k === 'lang')) {
    // Installs made before the language setting were French-only: they stay in French. New installs start in English.
    const probes = await db.get('SELECT COUNT(*) AS n FROM probes').catch(() => ({ n: 0 }));
    const lang = rows.length || (probes && Number(probes.n) > 0) ? 'fr' : 'en';
    await db.run('INSERT INTO settings (k, v) VALUES (?, ?)', ['lang', JSON.stringify(lang)]);
    rows = await db.all('SELECT k, v FROM settings');
  }
  const s = JSON.parse(JSON.stringify(DEFAULTS));
  for (const r of rows) {
    const v = db.json(r.v, r.v);
    if (r.k === 'blocks' && typeof v === 'object') s.blocks = { ...DEFAULTS.blocks, ...v };
    else s[r.k] = v;
  }
  i18n.setLang(s.lang);
  const stored = new Set(rows.map((r) => r.k));
  for (const k of TEXT_DEFAULTS) if (!stored.has(k)) s[k] = i18n.tr(DEFAULTS[k], s.lang);
  cache = s;
  return s;
}

const all = () => cache || DEFAULTS;
const get = (k) => all()[k];

async function set(patch) {
  for (const [k, v] of Object.entries(patch)) {
    if (!(k in DEFAULTS) && !k.startsWith('_')) continue;
    // A text default saved unchanged stays a default, so it follows a later language change.
    if (TEXT_DEFAULTS.includes(k) && (v === DEFAULTS[k] || v === i18n.tr(DEFAULTS[k], all().lang))) { await db.run('DELETE FROM settings WHERE k = ?', [k]); continue; }
    const val = JSON.stringify(v);
    const exists = await db.get('SELECT k FROM settings WHERE k = ?', [k]);
    if (exists) await db.run('UPDATE settings SET v = ? WHERE k = ?', [val, k]);
    else await db.run('INSERT INTO settings (k, v) VALUES (?, ?)', [k, val]);
  }
  return load();
}

module.exports = { DEFAULTS, load, all, get, set };
