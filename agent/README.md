# Agent machine Phénix

L'agent tourne sur la machine qui héberge vos services. Il reçoit les ordres du panel
(**vérifier, démarrer, arrêter, redémarrer, kill, logs en direct**) et les exécute avec PM2, Docker,
Systemd ou vos propres commandes. Il fonctionne même si le bot a complètement planté :
c'est lui qui permet l'**auto-restart**.

## Installation
1. Panel → **Paramètres → Agents → + Ajouter un agent**, puis copiez le token.
2. Sur la machine (Node ≥ 22, sinon `npm i ws`) :
   ```bash
   cp agent.config.example.json agent.config.json   # mettez url + token
   node agent.js
   ```
   ou sans fichier : `PHX_URL=wss://status.exemple.fr PHX_TOKEN=phx_ag_… node agent.js`
3. Pour le garder actif : `pm2 start agent.js --name phenix-agent`, ou le service systemd fourni
   (`phenix-agent.service`).
4. Dans le panel, créez une sonde **Processus PM2 / Conteneur Docker / Service Systemd / Commande personnalisée**,
   ou liez l'agent à une sonde existante (bot probe.js, HTTP…) dans la section *Auto-restart* du formulaire.

## Gestionnaires
| Type | Vérification | Actions | Logs |
|---|---|---|---|
| PM2 | `pm2 jlist` (statut, CPU, RAM, redémarrages) | `pm2 start/stop/restart`, kill = SIGKILL du PID | `pm2 logs --raw` |
| Docker | `docker inspect` (running, healthcheck) | `docker start/stop/restart/kill` | `docker logs -f` |
| Systemd | `systemctl show` | `systemctl start/stop/restart/kill` | `journalctl -u -f` |
| Custom | votre commande `check` (code 0 = OK) | `start/stop/restart/kill` définis | votre commande `logs` |

Systemd : avec `"sudo": true`, l'agent lance `sudo -n systemctl …`. Autorisez uniquement ce dont il a besoin,
par exemple dans `/etc/sudoers.d/phenix` :
```
phenix ALL=(root) NOPASSWD: /bin/systemctl start mon-bot, /bin/systemctl stop mon-bot, /bin/systemctl restart mon-bot, /bin/journalctl -u mon-bot *
```

## Sécurité
- Aucune commande n'est passée à un shell sous Linux/macOS : arguments séparés (`execFile`).
- Les noms de services reçus du panel sont filtrés (`A-Z a-z 0-9 _ . @ : - /`).
- Les commandes **custom** ne peuvent être définies **que** dans `agent.config.json` : le panel ne peut
  qu'appeler un nom déjà défini, jamais envoyer une commande arbitraire.
- `managers` permet de désactiver un gestionnaire sur une machine.
- Le token se régénère depuis le panel (l'ancien est immédiatement refusé).
