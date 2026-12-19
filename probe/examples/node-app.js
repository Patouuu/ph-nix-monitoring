// Exemple : n'importe quelle app Node.js (API, worker…).
const probe = require('../probe');

probe.init({
  url: process.env.PHX_URL || 'ws://localhost:3000',
  token: process.env.PHX_TOKEN,
  stats: () => ({ info: `${jobs} jobs traités` }),      // affiché dans le panel
  health: () => (queueLength > 1000 ? { status: 'degraded', msg: 'File saturée' } : true),
});

let jobs = 0; let queueLength = 0;
setInterval(() => { jobs++; console.log(`job #${jobs} terminé`); }, 5000);
