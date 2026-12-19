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
  app.get('/i18n-data.js', (req, res) => { res.type('application/javascript').set('Cache-Control', 'no-store').send(require('./i18n').clientData()); });
  const pub = path.join(cfg.ROOT, 'public');
  // no-cache = always revalidated (ETag → 304): a panel update is picked up immediately, with no stale JS.
  app.use('/assets', express.static(path.join(pub, 'assets'), { maxAge: 0, setHeaders: (res) => res.setHeader('Cache-Control', 'no-cache') }));
  const page = (name) => (req, res) => res.sendFile(path.join(pub, name));
  const needSetup = async (req, res, next) => ((await auth.hasUsers()) ? next() : res.redirect('/setup'));

  app.get('/setup', async (req, res) => ((await auth.hasUsers()) ? res.redirect('/login') : page('setup.html')(req, res)));
  app.get('/login', needSetup, (req, res) => (req.user ? res.redirect('/admin') : page('login.html')(req, res)));
  app.get(['/admin', '/admin/*'], needSetup, (req, res) => (req.user ? page('admin.html')(req, res) : res.redirect('/login')));
  app.get(['/', '/status'], needSetup, page('status.html'));
  app.get('/status/:slug', needSetup, page('service.html'));
  app.get('/health', (req, res) => res.json({ ok: true, ts: Date.now() }));

  app.use((err, req, res, _next) => {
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
