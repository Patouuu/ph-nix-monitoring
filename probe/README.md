# probe.js — SDK Phénix Monitoring

Branchez un bot Discord ou une app Node.js au panel en 3 lignes.

```js
const probe = require('./probe');
probe.init({ url: 'ws://localhost:3000', token: 'phx_pr_…', client }); // client discord.js optionnel
```

1. Dans le panel : **Sondes → + Nouvelle sonde → Bot Discord (probe.js)** ou **Application Node.js (probe.js)**.
2. Copiez le token (fiche de la sonde → Réglages).
3. Copiez `probe.js` dans votre projet (ou `npm i <chemin>/probe`) et appelez `probe.init`.

Node ≥ 22 : aucune dépendance. Node 18–21 : `npm i ws`.

## Ce qui est envoyé
| Toutes les 10 s | Détail |
|---|---|
| heartbeat | statut up/dégradé, ping Discord, serveurs, membres, CPU %, RAM (Mo), uptime |
| console | `console.log/info/warn/error/debug` (désactivable : `console: false`) |
| crash | les exceptions non gérées sont journalisées ; l'app plante toujours normalement |

Sans heartbeat pendant l'intervalle + 15 s, la sonde passe **hors ligne**, un incident s'ouvre et l'agent peut redémarrer le bot (voir `agent/`).

## Options
| Option | Rôle |
|---|---|
| `url` | URL du panel (`ws://`, `wss://`, `http(s)://` accepté) |
| `token` | token de la sonde |
| `client` | client discord.js (serveurs / membres / ping) |
| `console` | capture de la console (défaut `true`) |
| `interval` | intervalle du heartbeat en secondes (défaut 10) |
| `stats()` | stats perso fusionnées, ex. `{ info: '3 files' }` |
| `health()` | `false` ou `{ status: 'degraded', msg }` pour signaler un problème |

## Commandes depuis le panel
```js
probe.on('command', (cmd, reply) => { if (cmd === 'ping') reply('pong'); });
```
Événements : `connected`, `disconnected`. Méthodes : `probe.log/warn/error(...)`, `probe.beat()`, `probe.stop()`.
