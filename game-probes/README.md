# game-probes — sondes push pour serveurs de jeu loués

Sur un serveur de jeu loué, vous n'avez souvent ni root, ni PM2, ni Docker. Ces petits scripts
tournent **dans le dossier du serveur** et envoient un heartbeat au panel toutes les N secondes.
Si le panel ne reçoit plus rien pendant l'intervalle + 15 s, la sonde passe **hors ligne** et un incident s'ouvre.

## Mise en place
1. Panel → **Sondes → + Nouvelle sonde → game-probe (Push)**. Réglez l'intervalle (30 s conseillé) et enregistrez.
2. Fiche de la sonde → **Réglages** : copiez le token ou l'URL de push.
3. Copiez un script dans le dossier du serveur, puis `push.env.example` → `push.env` (url + token).
4. Lancez-le (voir ci-dessous) : la sonde passe « Opérationnel » au premier envoi.

| Script | Prérequis | Joueurs | Lancement |
|---|---|---|---|
| `push.js` | Node ≥ 18 | ✅ Minecraft (SLP) et jeux Source/Steam (A2S) | `node push.js` |
| `push.sh` | sh + curl | — (test du port uniquement) | `nohup ./push.sh &` ou cron avec `ONCE=1` |
| `push.ps1` | PowerShell 5+ | ✅ Minecraft et Source/Steam (`GAME=…`) | `powershell -File push.ps1` (`-Once` pour un seul envoi) |
| `push.py` | Python 3 | ✅ Minecraft et Source/Steam (`GAME=…`) | `python3 push.py` |

Beaucoup d'hébergeurs (Pterodactyl, etc.) permettent d'ajouter une commande au démarrage : ajoutez
`node push.js &` avant la commande du serveur.

## API utilisée
`GET` ou `POST` `/api/probe/push?token=…` avec des paramètres optionnels :

| Paramètre | Effet |
|---|---|
| `status` | `up` (défaut), `down` ou `degraded` |
| `msg` | message affiché dans le panel |
| `ping` | latence en ms |
| `players`, `max_players` | joueurs affichés sur la page publique |
| `info` | texte public, ex. « Survie 1.21 » |
| `log` | ligne envoyée dans la console du panel |

Exemple minimal : `curl -fsS "https://status.exemple.fr/api/probe/push?token=phx_pr_…&players=12&max_players=64"`
