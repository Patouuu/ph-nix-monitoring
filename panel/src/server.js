'use strict';
const path = require('path');
const http = require('http');
const express = require('express');
const cookieParser = require('cookie-parser');
const cfg = require('./config');
const db = require('./db');
const settings = require('./settings');
const auth = require('./auth');

async function main() {
  await db.init();
  await settings.load();
  await auth.ensureEnvAdmin();
  await require('./incidents').refreshMaint();

  const app = express();
  if (cfg.TRUST_PROXY) app.set('trust proxy', 1);
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('X-Frame-Options', 'SAMEORIGIN');
    next();
  });
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false }));
  app.use(cookieParser());
  app.use(auth.loadUser);

  // CSRF mitigation for cookie-authenticated writes: same-origin requests only.
  app.use('/api', (req, res, next) => {
    if (['GET', 'HEAD', 'OPTIONS'].includes(req.method) || req.path.startsWith('/probe/push')) return next();
    const origin = req.headers.origin;
    let host = null; try { host = origin ? new URL(origin).host : null; } catch { host = 'invalid'; }
    if (origin && host !== req.headers.host) return res.status(403).json({ error: 'Origine refusée' });
    next();
  });

  app.use('/api', require('./routes/public'));
  app.use('/api', require('./routes/api'));
  app.use('/api', (req, res) => res.status(404).json({ error: 'Route inconnue' }));

  // Panel language + dictionary, loaded by every page before its scripts.
  // Also carries the branding (logo, favicon), so even the login page shows it without an API call.
  const brand = () => { const s = settings.all(); return { name: s.site_name, logo: s.logo_url || '', show_name: s.logo_show_name !== false, favicon: s.logo_favicon !== false, login: s.logo_login !== false }; };
  app.get('/i18n-data.js', (req, res) => { res.type('application/javascript').set('Cache-Control', 'no-store').send(`${require('./i18n').clientData()}\nwindow.PHX_BRAND=${JSON.stringify(brand()).replace(/</g, '\\u003c')};`); });
  // Uploaded logo. CSP sandbox: an SVG opened directly can never run a script.
  const up = path.join(cfg.DATA_DIR, 'uploads');
  app.use('/uploads', express.static(up, { maxAge: '7d', immutable: true, setHeaders: (res) => res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox") }));
  app.get('/favicon.ico', (req, res) => { const b = brand(); res.redirect(b.favicon && b.logo ? b.logo : '/assets/favicon.svg'); });
  const pub = path.join(cfg.ROOT, 'public');
  // no-cache = always revalidated (ETag → 304): a panel update is picked up immediately, with no stale JS.
  app.use('/assets', express.static(path.join(pub, 'assets'), { maxAge: 0, setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));
  const page = (name) => (req, res) => res.sendFile(path.join(pub, name));
  const needSetup = async (req, res, next) => ((await auth.hasUsers()) ? next() : res.redirect('/setup'));

  app.get('/setup', async (req, res) => ((await auth.hasUsers()) ? res.redirect('/login') : page('setup.html')(req, res)));
  // ?next=/status/<slug> (private status page): back there after login. Same-site paths only.
  const nextOf = (req) => { const n = String(req.query.next || ''); return /^\/status\/[a-z0-9-]{1,60}$/.test(n) ? n : null; };
  app.get('/login', needSetup, (req, res) => (req.user ? res.redirect(nextOf(req) || '/admin') : page('login.html')(req, res)));
  app.get(['/admin', '/admin/*'], needSetup, (req, res) => (req.user ? page('admin.html')(req, res) : res.redirect('/login')));
  app.get(['/', '/status'], needSetup, page('status.html'));
  // /status/<slug>: an extra status page if one has this address, otherwise the detail page of a service.
  // A private page sends visitors who are not logged in to the login page, then back here.
  app.get('/status/:slug', needSetup, async (req, res, next) => {
    try {
      const pg = await db.get('SELECT private FROM status_pages WHERE slug = ?', [req.params.slug]);
      if (!pg) return page('service.html')(req, res);
      if (Number(pg.private) && !req.user) return res.redirect(`/login?next=${encodeURIComponent(`/status/${req.params.slug}`)}`);
      return page('status.html')(req, res);
    } catch (e) { next(e); }
  });
  app.get('/health', (req, res) => res.json({ ok: true, ts: Date.now() }));

  app.use((err, req, res, _next) => {
    if (err.type === 'entity.too.large') return res.status(413).json({ error: 'Fichier trop lourd (2 Mo max)' });
    if (err.status && err.status < 500) return res.status(err.status).json({ error: err.message });
    console.error('[http]', err);
    res.status(500).json({ error: 'Erreur interne' });
  });

  const server = http.createServer(app);
  require('./hub').init(server);
  await require('./monitor/scheduler').start();
  require('./hosts').start();
  await require('./cron').start();

  server.listen(cfg.PORT, cfg.HOST, () => {
    console.log(`\n  Phénix Monitoring prêt → ${cfg.PUBLIC_URL}`);
    console.log(`  WebSocket            → ${cfg.PUBLIC_URL.replace(/^http/, 'ws')}/ws`);
    if (cfg.ADMIN_USERNAME) console.log(`  Admin (.env)         → ${cfg.ADMIN_USERNAME}\n`);
  });

  const stop = async () => { console.log('\nArrêt…'); server.close(); await db.close().catch(() => {}); process.exit(0); };
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}

main().catch((e) => { console.error('[démarrage] échec :', e.message); process.exit(1); });
