# Guide détaillé (français)

## Types de sondes
| Famille | Types |
|---|---|
| Général | HTTP(s), mot-clé, requête JSON (proxy HTTP(S) possible), port TCP, ping, DNS, WebSocket, SFTP/SSH, gRPC (health check) |
| Multi-régions | Globalping : ping, HTTP ou DNS depuis des sondes dans le monde entier (pays, villes, continents, ASN) |
| Machine (agent) | conteneur Docker, processus PM2, service Systemd, commande perso |
| Hébergeur | serveur hébergé sur Pterodactyl / Pelican / Pyrodactyl (état lu par l'API du panel) |
| Bots & apps | bot Discord, app Node.js (via probe.js : heartbeat, console, commandes) |
| Passif | Push HTTP, manuel |
| Spécifique | SMTP, SNMP v2c (OID au choix), NTP, MQTT, RabbitMQ, Kafka, RADIUS |
| Bases de données | MySQL/MariaDB, PostgreSQL, SQL Server, Oracle (vraie requête), MongoDB (ping), Redis (PING) |
| Jeux | GameDig, Steam, RCON (Source/Minecraft), game-probe |
| Spécial | groupe de sondes (pire statut des enfants) |

Bases de données : avec un utilisateur (ou une chaîne de connexion), la sonde se connecte vraiment et exécute
la requête. Sans identifiants, elle teste seulement le port. Les pilotes (`pg`, `mssql`, `oracledb`, `mongodb`, `kafkajs`)
sont des dépendances optionnelles : s'il en manque un, la sonde revient au test du port et l'indique dans son message.

- **gRPC** : protocole standard `grpc.health.v1.Health/Check`, en TLS (`grpcs://`) ou en clair (`grpc://`), avec un service
  et des métadonnées optionnels.
- **RADIUS** : un vrai Access-Request (avec Message-Authenticator). Option « Access-Reject = en ligne » si vous n'avez pas
  de compte de test.
- **Globalping** : intervalle minimum de 120 s pour respecter le quota gratuit. Ajoutez un token Globalping dans
  Paramètres → Surveillance pour avoir plus de crédits.
- **Proxy HTTP(S)** : `http://utilisateur:motdepasse@proxy:3128` (tunnel CONNECT pour le HTTPS ; SOCKS non pris en charge).

### Protection anti-spam / anti-ban
- **Global** : intervalle minimum et nombre de requêtes simultanées par hôte.
- **Par sonde** : intervalle, intervalle quand hors ligne, tentatives, délai entre tentatives, délai d'expiration,
  backoff progressif (×2 jusqu'à ×64), jitter ±10 %.
- Les réponses **429 / Retry-After** sont respectées.

## Hébergeurs (Pterodactyl, Pelican, Pyrodactyl)
Le menu **Hébergeurs** connecte un panel d'hébergement par sa clé API **client** (`ptlc_…`). Phénix peut alors piloter
les serveurs du compte sans rien installer dessus, même quand le jeu a planté : c'est le panel (Wings) qui tient le processus.

1. Sur le panel : avatar en haut à droite → **API Credentials** → Create. « Allowed IPs » : l'IP de la machine Phénix, ou vide.
   La clé `ptla_` (Application API de l'admin) ne convient pas.
2. Dans Phénix : **Hébergeurs → + Ajouter un hébergeur** (type, URL, clé), puis **Tester la connexion**.
   Pour un compte admin qui ne possède pas les serveurs, cochez « Inclure tous les serveurs du panel ».
3. La page liste les serveurs (état, CPU, RAM) ; **+ Créer une sonde** prépare une sonde « Serveur hébergé ».
   Une sonde existante (GameDig, TCP…) se lie dans **Contrôle à distance & auto-restart → Hébergeur (API)**.

Ce que ça donne sur la sonde :
- boutons Démarrer, Redémarrer, Arrêter, Kill ;
- console du serveur en direct, en couleurs, et envoi de commandes ;
- CPU, RAM, disque et uptime en direct ;
- auto-restart après N secondes hors ligne (si le serveur reste bloqué à l'arrêt : kill puis démarrage) ;
- redémarrages programmés, avec un message console optionnel envoyé N minutes avant.

Une clé propre à une sonde reste possible (« Utiliser une clé propre à cette sonde »), par exemple pour un sous-utilisateur
limité à un seul serveur. Les clés sont chiffrées en base (AES-256-GCM). La clé de chiffrement vient de `HOSTS_KEY` dans
`.env`, sinon elle est générée dans `data/.hosts_key` : sans ce fichier, il faut ressaisir les clés.
Si toute la machine du panel est éteinte, plus rien ne répond, mais la sonde passe hors ligne et alerte quand même.

## Groupes
- On crée, renomme, réordonne et supprime les groupes depuis la page **Sondes** (bouton « + Nouveau groupe »), ou directement
  dans le formulaire d'une sonde (« + Créer un groupe… » dans le menu Groupe).
- Chaque ligne a un menu pour déplacer la sonde dans un autre groupe. Supprimer un groupe ne supprime pas ses sondes.
- **Groupe privé** : invisible pour les visiteurs (page publique et fiche du service), visible dans le panel et pour les admins,
  avec un badge « Groupe privé · visible admin ».

## Page de statut
- Mise à jour en direct par WebSocket. Le bas de page affiche **« Dernière mise à jour »** et **« Actualisation dans »**,
  un compte à rebours avant le rechargement complet (1 à 30 min, réglable dans Paramètres → Page publique).
- Style Classique ou Moderne, blocs activables, période 24 h / 7 j / 30 j / 90 j, infobulles sur chaque case de l'historique.

## Incidents & maintenances
- Une panne ouvre automatiquement un incident. Pour chaque sonde, on choisit la clôture : **automatique** (après X s de
  stabilité, avec un message auto) ou **manuelle** (un message « rétabli » est ajouté, puis un admin clôture).
- Chaque incident a une chronologie (Détecté → Enquête → Identifié → Surveillance → Résolu), publique ou privée.
- Les maintenances ont des étapes cochables, des messages de début et de fin automatiques, et peuvent suspendre
  l'ouverture d'incidents pendant leur fenêtre.
- Les redémarrages programmés (cron) via l'agent peuvent ouvrir une maintenance de 5 min.

## Webhooks Discord
- Une couleur et une icône par événement : panne (rouge), dégradé (jaune), mise à jour (violet), rétabli (vert),
  maintenance (bleu), redémarrage (orange), certificat / domaine (cyan), récapitulatif anti-spam (gris).
- Toujours la même lecture : une phrase au-dessus du cadre (avec les rôles pingés), puis le type et la référence,
  un titre clair, la raison automatique en citation, le **Message de l'équipe** à part, et 3 infos clés.
- Les heures utilisent les horodatages Discord (« il y a 2 minutes », dans le fuseau de chaque lecteur).
- Logo du site (Paramètres) en avatar, en-tête et pied ; icônes PNG dans `panel/public/assets/wh/`
  (régénérables avec `node scripts/gen-webhook-icons.js`). Discord doit pouvoir télécharger ces images :
  elles ne sont envoyées que si `PUBLIC_URL` est une adresse publique (forcer avec `WEBHOOK_IMAGES=force`).
- Les pings de rôles sont placés **hors de l'embed** (sinon Discord ne notifie pas), et `allowed_mentions` est limité
  aux rôles choisis.
- Les rôles se choisissent par événement et par sonde.
- Anti-spam : délai minimum par sonde et par événement, et regroupement au-delà de N événements par minute.
- Le panel affiche un aperçu en direct et permet d'envoyer un message de test.
- Les messages suivent la langue choisie dans Paramètres → Système.

## Permissions
14 permissions sont disponibles : sondes (voir, gérer), console (lire, écrire), services (redémarrer, arrêter,
programmer), incidents, maintenances, hébergeurs (clés API), webhooks, page publique, utilisateurs et paramètres. Les rôles Admin et
Super-admin ont tout.

## Sécurité
- Mots de passe hachés avec bcrypt (coût 12).
- Session JWT dans un cookie httpOnly / SameSite=Lax, et contrôle d'origine sur les écritures de l'API.
- Connexion limitée à 10 tentatives par 15 min.
- Les tokens de sonde et d'agent sont révocables ; les secrets sont masqués pour les utilisateurs non gestionnaires.
- L'agent n'exécute aucune commande arbitraire : les commandes perso sont définies uniquement dans son fichier
  local.
