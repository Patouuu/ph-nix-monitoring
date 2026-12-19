<div align="center">

# 🔥 Phénix Monitoring

**Self-hosted monitoring for servers, websites, Discord bots and game servers, with a live public status page.**

[English](#english) · [Français](#français)

![Public status page](docs/screenshots/en/status-page.png)

</div>

---

<a id="english"></a>

## English

Phénix Monitoring is a self-hosted monitoring panel built with Node.js. It watches your services, opens incidents automatically,
posts alerts to Discord and shows everything on a public status page that updates in real time. It can also **control** what it
monitors: start, stop, restart or kill a service through an agent or a Pterodactyl panel, and show its live console.

### Features

- **40+ probe types**: HTTP(s), keyword, JSON query, TCP, ping, DNS, WebSocket, SSH/SFTP, gRPC, SMTP, SNMP, NTP, MQTT, RabbitMQ, Kafka,
  RADIUS, databases (MySQL/MariaDB, PostgreSQL, SQL Server, Oracle, MongoDB, Redis), game servers (GameDig, Steam, RCON), multi-region
  checks with Globalping, push/heartbeat, Docker, PM2, Systemd…
- **Discord bots & Node.js apps** via `probe.js` (3 lines): heartbeat, guild/member counts, live console, remote commands.
- **Pterodactyl / Pelican / Pyrodactyl**: connect a panel with a client API key, then start, restart, stop or kill servers, read the
  coloured live console, send commands and auto-restart crashed servers.
- **Incidents & maintenance**: automatic incidents with a public timeline, scheduled maintenance with steps, auto or manual closing.
- **Discord webhooks**: one colour per event, role pings, anti-spam grouping, live preview and test message.
- **Your own logo**: uploaded from the panel, shown on the status page, the admin panel, the login page, the tab icon and Discord.
- **Public status page**: real-time updates over WebSocket, 24h/7d/30d/90d history, groups (public or private), one page per service.
- **Users & permissions**: 14 permissions, admin account defined in `.env`.
- **SQLite by default** (nothing to install) or **MySQL/MariaDB**.
- **English or French** interface, chosen once for the whole panel by an admin.

### Screenshots

| | |
|---|---|
| ![Overview](docs/screenshots/en/overview.png) | ![Probes](docs/screenshots/en/probes.png) |
| **Overview**: global status, incidents, upcoming maintenance, recent events | **Probes**: groups, latency, 24h uptime |
| ![Live console](docs/screenshots/en/probe-console.png) | ![Hosts](docs/screenshots/en/hosts.png) |
| **Probe page**: power buttons and the live, coloured Pterodactyl console | **Hosts**: Pterodactyl servers, CPU and RAM |
| ![Incident](docs/screenshots/en/incident.png) | ![Discord webhook](docs/screenshots/en/discord-webhook.png) |
| **Incident** timeline | **Discord webhook** editor with live preview |
| ![New probe](docs/screenshots/en/probe-form.png) | ![Service page](docs/screenshots/en/service-page.png) |
| **Probe form** with anti-ban settings | **Public service page** |

### Repository layout

```
panel/        REST API + WebSocket + web interface (status page, admin) + database
probe/        probe.js: SDK for a Discord bot or Node.js app (3 lines)
agent/        machine agent: PM2, Docker, Systemd, custom commands (start/stop/restart/kill/logs)
game-probes/  push scripts for rented game servers (Node, sh, PowerShell, Python)
```

### Deployment

Requirements: **Node.js 22.13 or later** (built-in SQLite, no native build) or **Docker**.

First get the code:

```bash
git clone https://github.com/Patouuu/ph-nix-monitoring.git
cd ph-nix-monitoring
```

Then create the configuration file by copying the example (the example is in the `panel` folder):

```bash
cp panel/.env.example panel/.env          # Windows PowerShell: Copy-Item panel\.env.example panel\.env
```

Edit `panel/.env` and set at least `ADMIN_USERNAME`, `ADMIN_PASSWORD` (8 characters or more, not `change-moi`) and, in production,
`PUBLIC_URL` (for example `https://status.example.com`). This same `panel/.env` file is used by Docker Compose, PM2 and Node.js.

#### Option 1: Docker (recommended)

The panel image is published on GitHub Container Registry with every release: `ghcr.io/patouuu/ph-nix-monitoring`.

```bash
docker compose up -d                       # pulls the latest image
PHENIX_VERSION=1.2.0 docker compose up -d  # or pin a version
docker compose up -d --build               # or build the image from the sources
```

- `docker-compose.yml` loads `panel/.env` into the container (`env_file`). It refuses to start if the file is missing.
- `HOST`, `PORT` and `SQLITE_PATH` are set by `docker-compose.yml` inside the container. To change the published port, edit the left
  side of `ports` (for example `"8080:3000"`).
- The panel listens on port `3000`. Data (database and keys) is kept in the `phenix-data` volume.
- For MariaDB, uncomment the `db` service in `docker-compose.yml`, then set `DB_TYPE=mysql` and `DB_HOST=db` in `panel/.env`.
- Logs: `docker compose logs -f panel`.

**Without cloning the repository**: each [release](https://github.com/Patouuu/ph-nix-monitoring/releases) ships a
`docker-compose.yml` pinned to its version and an `env.example`. Put them in the same folder, then:

```bash
mkdir -p panel && mv env.example panel/.env   # then edit panel/.env
docker compose up -d
```

#### Option 2: PM2

```bash
cd panel
npm install --omit=dev
pm2 start src/server.js --name phenix-panel
pm2 save
pm2 startup      # Linux: start on boot (run the command it prints)
```

- Use a **single instance** (no cluster mode): live connections and checks run in one process.
- On Windows, `pm2 startup` is not supported: use a tool such as `pm2-installer` or a scheduled task.

#### Option 3: plain Node.js

```bash
cd panel
npm install
npm start
```

#### First start

- Status page: `http://localhost:3000`
- Admin panel: `http://localhost:3000/admin` (log in with the account from `.env`)
- The interface is in **English** by default. To switch to French: **Settings → System → Language**. It applies to every user and
  to the public page.

#### Behind a reverse proxy (HTTPS)

Set `TRUST_PROXY=true` and `PUBLIC_URL=https://status.example.com`, and forward WebSockets on `/ws`. Nginx example:

```nginx
server {
    server_name status.example.com;
    location / {
        proxy_pass http://127.0.0.1:3000;
        proxy_http_version 1.1;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Caddy handles WebSockets on its own: `status.example.com { reverse_proxy 127.0.0.1:3000 }`.

### Configuration (`panel/.env`)

| Variable | Default | Description |
|---|---|---|
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Listening port and address |
| `PUBLIC_URL` | `http://localhost:3000` | Public address, used in links and webhooks |
| `JWT_SECRET` | *(generated)* | Session secret; empty = generated in `data/.jwt_secret` |
| `HOSTS_KEY` | *(generated)* | Encryption key for hosting API keys; empty = generated in `data/.hosts_key` |
| `SESSION_DAYS` | `7` | Session length |
| `TRUST_PROXY` | `false` | `true` behind Nginx, Caddy, Traefik… |
| `DB_TYPE` | `sqlite` | `sqlite` or `mysql` |
| `SQLITE_PATH` | `./data/phenix.db` | SQLite file |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | | MySQL/MariaDB connection (tables are created automatically) |
| `ADMIN_USERNAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` | | Built-in admin account, created at start-up. It has every permission and cannot be deleted |
| `ADMIN_FORCE_SYNC` | `false` | `true` = reapply `ADMIN_PASSWORD` at each start (lost password) |

Without an admin account in `.env`, a `/setup` page is shown on first start.

### Connecting your services

- **Pterodactyl / Pelican / Pyrodactyl**: on the hosting panel, open your avatar → **API Credentials** and create a **client** key
  (`ptlc_…`; the `ptla_` application key does not work). In Phénix: **Hosts → + Add a host**, then **Create a probe** next to a server.
- **Discord bot / Node.js app**: create a *Discord bot (probe.js)* probe, copy its token, then:
  ```js
  const probe = require('./probe');
  probe.init({ url: 'wss://status.example.com', token: 'phx_pr_…', client }); // discord.js client is optional
  ```
  See [probe/README.md](probe/README.md).
- **Machine agent** (PM2, Docker, Systemd, auto-restart): see [agent/README.md](agent/README.md).
- **Rented game server** without root: see [game-probes/README.md](game-probes/README.md).

A detailed guide (probe types, anti-ban settings, groups, webhooks, permissions, security) is available in French:
[docs/guide-fr.md](docs/guide-fr.md).

### Updating

```bash
docker compose pull && docker compose up -d                        # Docker (published image)
git pull && docker compose up -d --build                           # Docker (built from the sources)
git pull && cd panel && npm install --omit=dev && pm2 restart phenix-panel     # PM2
```

The database is migrated automatically at start-up. Compare `panel/.env.example` with your `panel/.env` after an update: new
settings may have been added.

### Publishing a release (maintainers)

The [release workflow](.github/workflows/release.yml) builds the panel image (`linux/amd64` and `linux/arm64`), pushes it to
`ghcr.io/patouuu/ph-nix-monitoring` and creates the GitHub release with its notes, `docker-compose.yml` and `env.example`.

Use the release script (on Windows, run it from Git Bash). It checks that the branch is clean and up to date, bumps the version
in `panel/package.json`, commits it, then creates and pushes the `vX.Y.Z` tag that starts the workflow:

```bash
scripts/release.sh patch      # 1.0.0 -> 1.0.1 (also: minor, major, or an explicit version such as 1.4.0 / 1.4.0-rc.1)
scripts/release.sh            # release the current version of panel/package.json
scripts/release.sh minor -y   # without confirmation
```

You can also push a tag by hand (`git tag v1.2.0 && git push origin v1.2.0`) or start the workflow from
**Actions → Release → Run workflow** and enter the version (`1.2.0`): the tag is then created for you.

- Image tags: `1.2.0`, `1.2`, `1` (from 1.0.0) and `latest`. A pre-release such as `v1.2.0-rc.1` only gets `1.2.0-rc.1`.
- The first time, make the package public so that `docker compose pull` works without logging in: on GitHub, open
  **Packages → ph-nix-monitoring → Package settings → Change visibility**.

### Backup

Back up the `panel/data/` folder (or the `phenix-data` Docker volume). It holds:

- `phenix.db`: the SQLite database;
- `.hosts_key`: the key that decrypts the hosting API keys (without it, those keys must be entered again);
- `.jwt_secret`: the session secret (without it, users just log in again).
- `uploads/`: the uploaded logo.

With MySQL, also back up the database. **Never publish `panel/.env` or `panel/data/`.**

### License

**Use-only license. All rights reserved.** You may install and run Phénix Monitoring for your own needs. You may **not** modify it,
redistribute it, republish it, sell it, or publish a derived or renamed version. The author credit at the bottom of the pages must stay in place. See [LICENSE](LICENSE) for the full terms.

---

<a id="français"></a>

## Français

Phénix Monitoring est un panel de monitoring auto-hébergé, écrit en Node.js. Il surveille vos services, ouvre les incidents tout seul,
envoie des alertes sur Discord et affiche tout sur une page de statut publique mise à jour en temps réel. Il peut aussi **piloter**
ce qu'il surveille : démarrer, arrêter, redémarrer ou tuer un service via un agent ou un panel Pterodactyl, et afficher sa console
en direct.

### Fonctionnalités

- **Plus de 40 types de sondes** : HTTP(s), mot-clé, requête JSON, TCP, ping, DNS, WebSocket, SSH/SFTP, gRPC, SMTP, SNMP, NTP, MQTT,
  RabbitMQ, Kafka, RADIUS, bases de données (MySQL/MariaDB, PostgreSQL, SQL Server, Oracle, MongoDB, Redis), serveurs de jeu (GameDig,
  Steam, RCON), multi-régions avec Globalping, push/heartbeat, Docker, PM2, Systemd…
- **Bots Discord et apps Node.js** via `probe.js` (3 lignes) : heartbeat, nombre de serveurs et de membres, console en direct,
  commandes à distance.
- **Pterodactyl / Pelican / Pyrodactyl** : on connecte un panel avec une clé API client, puis on démarre, redémarre, arrête ou tue
  les serveurs, on lit la console en couleurs, on envoie des commandes, et les serveurs plantés redémarrent tout seuls.
- **Incidents et maintenances** : incidents automatiques avec chronologie publique, maintenances programmées avec étapes,
  clôture automatique ou manuelle.
- **Webhooks Discord** : une couleur par événement, pings de rôles, regroupement anti-spam, aperçu en direct et message de test.
- **Votre logo** : envoyé depuis le panel, affiché sur la page de statut, le panel admin, la page de connexion, l'onglet et Discord.
- **Page de statut publique** : temps réel par WebSocket, historique 24 h / 7 j / 30 j / 90 j, groupes publics ou privés,
  une page par service.
- **Utilisateurs et permissions** : 14 permissions, compte admin défini dans `.env`.
- **SQLite par défaut** (rien à installer) ou **MySQL/MariaDB**.
- Interface en **anglais ou en français**, choisie une fois pour tout le panel par un admin.

### Captures d'écran

![Page de statut publique](docs/screenshots/fr/status-page.png)

| | |
|---|---|
| ![Vue d'ensemble](docs/screenshots/fr/overview.png) | ![Sondes](docs/screenshots/fr/probes.png) |
| **Vue d'ensemble** : état global, incidents, maintenance à venir, derniers événements | **Sondes** : groupes, latence, disponibilité 24 h |
| ![Console en direct](docs/screenshots/fr/probe-console.png) | ![Hébergeurs](docs/screenshots/fr/hosts.png) |
| **Fiche d'une sonde** : boutons d'alimentation et console Pterodactyl en couleurs | **Hébergeurs** : serveurs Pterodactyl, CPU et RAM |
| ![Incident](docs/screenshots/fr/incident.png) | ![Webhook Discord](docs/screenshots/fr/discord-webhook.png) |
| **Chronologie** d'un incident | **Webhook Discord** avec aperçu en direct |
| ![Nouvelle sonde](docs/screenshots/fr/probe-form.png) | ![Page d'un service](docs/screenshots/fr/service-page.png) |
| **Formulaire de sonde** avec la protection anti-ban | **Page publique d'un service** |

### Organisation du dépôt

```
panel/        API REST + WebSocket + interface web (statut public, admin) + base de données
probe/        probe.js : SDK pour un bot Discord ou une app Node.js (3 lignes)
agent/        agent machine : PM2, Docker, Systemd, commandes perso (start/stop/restart/kill/logs)
game-probes/  scripts push pour serveurs de jeu loués (Node, sh, PowerShell, Python)
```

### Déploiement

Prérequis : **Node.js 22.13 ou plus récent** (SQLite intégré, aucune compilation) ou **Docker**.

Récupérez d'abord le code :

```bash
git clone https://github.com/Patouuu/ph-nix-monitoring.git
cd ph-nix-monitoring
```

Créez ensuite le fichier de configuration en copiant l'exemple (il se trouve dans le dossier `panel`) :

```bash
cp panel/.env.example panel/.env          # Windows PowerShell : Copy-Item panel\.env.example panel\.env
```

Éditez `panel/.env` et renseignez au minimum `ADMIN_USERNAME`, `ADMIN_PASSWORD` (8 caractères ou plus, pas `change-moi`) et,
en production, `PUBLIC_URL` (par exemple `https://status.mondomaine.fr`). Ce même fichier `panel/.env` sert à Docker Compose, à PM2
et à Node.js.

#### Option 1 : Docker (conseillé)

L'image du panel est publiée sur GitHub Container Registry à chaque release : `ghcr.io/patouuu/ph-nix-monitoring`.

```bash
docker compose up -d                       # télécharge la dernière image
PHENIX_VERSION=1.2.0 docker compose up -d  # ou fixe une version
docker compose up -d --build               # ou construit l'image depuis les sources
```

- `docker-compose.yml` charge `panel/.env` dans le conteneur (`env_file`). Il refuse de démarrer si le fichier n'existe pas.
- `HOST`, `PORT` et `SQLITE_PATH` sont fixés par `docker-compose.yml` dans le conteneur. Pour changer le port publié, modifiez la
  partie gauche de `ports` (par exemple `"8080:3000"`).
- Le panel écoute sur le port `3000`. Les données (base et clés) sont dans le volume `phenix-data`.
- Pour MariaDB : décommentez le service `db` dans `docker-compose.yml`, puis mettez `DB_TYPE=mysql` et `DB_HOST=db` dans `panel/.env`.
- Logs : `docker compose logs -f panel`.

**Sans cloner le dépôt** : chaque [release](https://github.com/Patouuu/ph-nix-monitoring/releases) fournit un
`docker-compose.yml` figé sur sa version et un `env.example`. Placez-les dans le même dossier, puis :

```bash
mkdir -p panel && mv env.example panel/.env   # puis éditez panel/.env
docker compose up -d
```

#### Option 2 : PM2

```bash
cd panel
npm install --omit=dev
pm2 start src/server.js --name phenix-panel
pm2 save
pm2 startup      # Linux : démarrage au boot (lancez la commande affichée)
```

- Une **seule instance** (pas de mode cluster) : les connexions en direct et les vérifications tournent dans un seul processus.
- Sous Windows, `pm2 startup` n'existe pas : utilisez par exemple `pm2-installer` ou une tâche planifiée.

#### Option 3 : Node.js seul

```bash
cd panel
npm install
npm start
```

#### Premier démarrage

- Page de statut : `http://localhost:3000`
- Panel admin : `http://localhost:3000/admin` (connexion avec le compte du `.env`)
- L'interface est en **anglais** par défaut. Pour passer en français : **Settings → System → Language**. Le choix s'applique
  à tous les utilisateurs et à la page publique.

#### Derrière un reverse proxy (HTTPS)

Mettez `TRUST_PROXY=true` et `PUBLIC_URL=https://status.mondomaine.fr`, et laissez passer les WebSockets sur `/ws`.
L'exemple Nginx de la [partie anglaise](#behind-a-reverse-proxy-https) fonctionne tel quel. Avec Caddy, une ligne suffit :
`status.mondomaine.fr { reverse_proxy 127.0.0.1:3000 }`.

### Configuration (`panel/.env`)

| Variable | Défaut | Rôle |
|---|---|---|
| `PORT` / `HOST` | `3000` / `0.0.0.0` | Port et adresse d'écoute |
| `PUBLIC_URL` | `http://localhost:3000` | Adresse publique, utilisée dans les liens et les webhooks |
| `JWT_SECRET` | *(généré)* | Secret des sessions ; vide = généré dans `data/.jwt_secret` |
| `HOSTS_KEY` | *(généré)* | Clé de chiffrement des clés API des hébergeurs ; vide = générée dans `data/.hosts_key` |
| `SESSION_DAYS` | `7` | Durée des sessions |
| `TRUST_PROXY` | `false` | `true` derrière Nginx, Caddy, Traefik… |
| `DB_TYPE` | `sqlite` | `sqlite` ou `mysql` |
| `SQLITE_PATH` | `./data/phenix.db` | Fichier SQLite |
| `DB_HOST`, `DB_PORT`, `DB_NAME`, `DB_USER`, `DB_PASSWORD` | | Connexion MySQL/MariaDB (tables créées automatiquement) |
| `ADMIN_USERNAME`, `ADMIN_EMAIL`, `ADMIN_PASSWORD` | | Compte admin d'office, créé au démarrage. Il a tous les accès et ne peut pas être supprimé |
| `ADMIN_FORCE_SYNC` | `false` | `true` = réapplique `ADMIN_PASSWORD` à chaque démarrage (mot de passe perdu) |

Sans compte admin dans le `.env`, une page `/setup` s'affiche au premier lancement.

### Brancher vos services

- **Pterodactyl / Pelican / Pyrodactyl** : sur le panel de l'hébergeur, avatar → **API Credentials**, créez une clé **client**
  (`ptlc_…` ; la clé application `ptla_` ne fonctionne pas). Dans Phénix : **Hébergeurs → + Ajouter un hébergeur**, puis
  **Créer une sonde** à côté d'un serveur.
- **Bot Discord / app Node.js** : créez une sonde *Bot Discord (probe.js)*, copiez son token, puis :
  ```js
  const probe = require('./probe');
  probe.init({ url: 'wss://status.mondomaine.fr', token: 'phx_pr_…', client }); // client discord.js optionnel
  ```
  Voir [probe/README.md](probe/README.md).
- **Agent machine** (PM2, Docker, Systemd, auto-restart) : voir [agent/README.md](agent/README.md).
- **Serveur de jeu loué** sans accès root : voir [game-probes/README.md](game-probes/README.md).

Le guide détaillé (types de sondes, anti-ban, groupes, webhooks, permissions, sécurité) est dans
[docs/guide-fr.md](docs/guide-fr.md).

### Mise à jour

```bash
docker compose pull && docker compose up -d                        # Docker (image publiée)
git pull && docker compose up -d --build                           # Docker (construite depuis les sources)
git pull && cd panel && npm install --omit=dev && pm2 restart phenix-panel     # PM2
```

La base est mise à jour automatiquement au démarrage. Après une mise à jour, comparez `panel/.env.example` avec votre `panel/.env` :
de nouveaux réglages ont pu être ajoutés.

### Publier une release (mainteneurs)

Le [workflow de release](.github/workflows/release.yml) construit l'image du panel (`linux/amd64` et `linux/arm64`), la publie sur
`ghcr.io/patouuu/ph-nix-monitoring` et crée la release GitHub avec ses notes, `docker-compose.yml` et `env.example`.

Utilisez le script de release (sous Windows, lancez-le depuis Git Bash). Il vérifie que la branche est propre et à jour, change la
version dans `panel/package.json`, la commite, puis crée et pousse le tag `vX.Y.Z` qui lance le workflow :

```bash
scripts/release.sh patch      # 1.0.0 -> 1.0.1 (aussi : minor, major, ou une version explicite comme 1.4.0 / 1.4.0-rc.1)
scripts/release.sh            # publie la version actuelle de panel/package.json
scripts/release.sh minor -y   # sans confirmation
```

Vous pouvez aussi pousser un tag à la main (`git tag v1.2.0 && git push origin v1.2.0`) ou lancer le workflow depuis
**Actions → Release → Run workflow** en saisissant la version (`1.2.0`) : le tag est alors créé automatiquement.

- Tags de l'image : `1.2.0`, `1.2`, `1` (à partir de 1.0.0) et `latest`. Une pré-version comme `v1.2.0-rc.1` reçoit seulement
  `1.2.0-rc.1`.
- La première fois, rendez le package public pour que `docker compose pull` marche sans connexion : sur GitHub, ouvrez
  **Packages → ph-nix-monitoring → Package settings → Change visibility**.

### Sauvegarde

Sauvegardez le dossier `panel/data/` (ou le volume Docker `phenix-data`). Il contient :

- `phenix.db` : la base SQLite ;
- `.hosts_key` : la clé qui déchiffre les clés API des hébergeurs (sans elle, il faut ressaisir ces clés) ;
- `.jwt_secret` : le secret des sessions (sans lui, les utilisateurs doivent juste se reconnecter).
- `uploads/` : le logo envoyé depuis le panel.

Avec MySQL, sauvegardez aussi la base. **Ne publiez jamais `panel/.env` ni `panel/data/`.**

### Licence

**Licence d'utilisation seule. Tous droits réservés.** Vous pouvez installer et utiliser Phénix Monitoring pour vos propres besoins.
Vous ne pouvez **pas** le modifier, le redistribuer, le republier, le vendre, ni publier une version dérivée ou renommée. Le crédit de l'auteur en bas des pages doit rester en place.
Les conditions complètes sont dans [LICENSE](LICENSE) (en anglais, qui fait foi).
