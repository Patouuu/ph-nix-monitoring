/* Phénix admin SPA — probe form, settings, webhooks */
(function () {
  const { esc, api, toast, fmt } = PHX;
  const A = window.A;
  const $view = () => document.getElementById('view');
  const can = (p) => A.can(p);

  // ---------- tiny binding helpers (data-k="config.url") ----------
  const getK = (o, k) => k.split('.').reduce((a, x) => (a == null ? undefined : a[x]), o);
  const setK = (o, k, v) => { const ks = k.split('.'); let t = o; ks.slice(0, -1).forEach((x) => { if (t[x] == null || typeof t[x] !== 'object') t[x] = {}; t = t[x]; }); t[ks[ks.length - 1]] = v; };
  const inp = (d, label, k, o = {}) => {
    const v = getK(d, k); const id = `f_${k.replace(/\./g, '_')}`;
    const attrs = `id="${id}" data-k="${k}" data-type="${o.type === 'number' ? 'num' : 'str'}" ${o.placeholder ? `placeholder="${esc(o.placeholder)}"` : ''} ${o.req ? 'required' : ''} ${o.min !== undefined ? `min="${o.min}"` : ''}`;
    const ctl = o.options ? `<select class="in" ${attrs}>${o.options.map(([val, n]) => `<option value="${esc(val)}" ${String(v ?? o.def ?? '') === String(val) ? 'selected' : ''}>${esc(n)}</option>`).join('')}</select>`
      : o.area ? `<textarea class="in ${o.code ? 'code' : ''}" rows="${o.rows || 3}" ${attrs}>${esc(v ?? '')}</textarea>`
      : `<input class="in ${o.code ? 'code' : ''}" type="${o.type || 'text'}" value="${esc(v ?? '')}" ${attrs} autocomplete="off">`;
    return `<label class="field" for="${id}" style="${o.wide ? 'grid-column:1/-1' : ''}">${label}${ctl}${o.hint ? `<span class="hint">${o.hint}</span>` : ''}</label>`;
  };
  const chk = (d, label, k, hint, def = false) => `<label class="ck"><input type="checkbox" data-k="${k}" data-type="bool" ${(getK(d, k) ?? def) ? 'checked' : ''}><span>${label}${hint ? `<span class="hint" style="display:block">${hint}</span>` : ''}</span></label>`;
  const card = (title, body, sub) => `<section class="card pad stack"><div><h2 style="margin:0;font-size:15px;font-weight:600">${title}</h2>${sub ? `<p class="hint" style="margin:4px 0 0">${sub}</p>` : ''}</div>${body}</section>`;

  const HTTP = ['http', 'keyword', 'json'];
  const AGENT = ['docker', 'pm2', 'systemd', 'custom'];
  const PASSIVE = ['discord', 'node', 'push', 'gameprobe', 'manual', 'group'];
  const DEF_PORT = { radius: 1812, smtp: 25, sftp: 22, redis: 6379, rabbitmq: 5672, mqtt: 1883, kafka: 9092, mssql: 1433, oracle: 1521, mongodb: 27017, postgres: 5432, mysql: 3306, ntp: 123, snmp: 161, rcon: 25575 };

  // ======================= Probe form =======================
  A.views.probeForm = {
    async render(parts) {
      const id = parts[1] && parts[1] !== 'new' ? +parts[1] : null;
      const qs = new URLSearchParams(location.hash.split('?')[1] || '');
      if (!can('probes.manage')) { $view().innerHTML = '<div class="empty">Permission « Gérer les sondes » requise.</div>'; return; }
      const hooks = await api('GET', '/api/webhooks').catch(() => []);
      this.hooks = hooks;
      if (id) {
        const p = await api('GET', `/api/probes/${id}`);
        this.d = { ...p, config: p.config || {}, autorestart: p.autorestart || {}, notifications: p.notifications || {}, public_opts: p.public_opts || {}, agent_target: p.agent_target || {}, schedules: p.schedules || [], tags: p.tags || [] };
      } else if (qs.get('host') && qs.get('server')) {
        this.d = { type: 'hosted', name: qs.get('sname') || '', group_id: null, interval_s: 60, down_interval_s: 30, retries: 1, retry_interval_s: 20, timeout_s: 20, resend_every: 0, active: 1, public: 1,
          incident_open: A.settings.incident_open, incident_close: A.settings.incident_close, description: '', tags: [], schedules: [], agent_id: null,
          agent_target: { manager: 'host', host_id: +qs.get('host'), server: qs.get('server'), server_name: qs.get('sname') || '' },
          config: { host: qs.get('ip') || '', port: qs.get('port') ? +qs.get('port') : null, backoff: true, jitter: true },
          autorestart: { enabled: false, after_s: 120, max_attempts: 3, on_fail: 'notify' }, notifications: { webhooks: null, roles: [] },
          public_opts: { show_latency: false, show_guilds: true, show_members: false, show_players: true } };
      } else {
        this.d = { type: 'http', name: '', group_id: qs.get('group') ? +qs.get('group') : null, interval_s: 60, down_interval_s: 30, retries: 1, retry_interval_s: 20, timeout_s: 48, resend_every: 0, active: 1, public: 1,
          incident_open: A.settings.incident_open, incident_close: A.settings.incident_close, description: '', tags: [], schedules: [], agent_id: null, agent_target: {},
          config: { method: 'GET', accepted_codes: ['200-299'], max_redirects: 10, backoff: true, jitter: true, body_encoding: 'json' },
          autorestart: { enabled: false, after_s: 60, max_attempts: 3, on_fail: 'notify' }, notifications: { webhooks: null, roles: [] },
          public_opts: { show_latency: true, show_guilds: true, show_members: false, show_players: true } };
      }
      this.id = id; this.menu = false; this.q = ''; this.dirty = false; this.srv = {};
      this.draw();
    },
    draw() {
      const d = this.d; const t = d.type; const c = d.config;
      const passive = PASSIVE.includes(t);
      const minI = passive ? 10 : t === 'globalping' ? Math.max(120, A.settings.min_interval_s) : A.settings.min_interval_s;
      const groupOpts = [['', '— Aucun —'], ...A.groups.map((g) => [g.id, `${g.name}${Number(g.public) === 0 ? ' (privé)' : ''}`]), ...(can('probes.manage') || can('status.edit') ? [['__new', '+ Créer un groupe…']] : [])];
      const agentOpts = [['', '— Aucun agent —'], ...A.agents.map((a) => [a.id, `${a.name}${a.online ? ' · en ligne' : ' · hors ligne'}`])];

      // type-specific fields
      let spec = '';
      if (HTTP.includes(t)) spec += inp(d, 'URL', 'config.url', { req: true, placeholder: 'https://exemple.fr/health', wide: true, code: true });
      if (t === 'keyword') spec += inp(d, 'Mot-clé recherché', 'config.keyword', { req: true }) + `<div class="stack" style="gap:6px;justify-content:flex-end">${chk(d, 'Sensible à la casse', 'config.keyword_case')}${chk(d, 'Inverser (le mot-clé ne doit PAS apparaître)', 'config.keyword_invert')}</div>`;
      if (t === 'json') spec += inp(d, 'Chemin JSON', 'config.json_path', { placeholder: 'data.status', code: true, req: true }) + inp(d, 'Valeur attendue', 'config.json_expected', { placeholder: 'ok (vide = présent)' });
      if (['tcp', 'ping', 'dns', 'smtp', 'sftp', 'redis', 'rabbitmq', 'mqtt', 'kafka', 'mssql', 'oracle', 'mongodb', 'postgres', 'mysql', 'ntp', 'snmp', 'gamedig', 'steam', 'rcon', 'radius'].includes(t) && !(t === 'kafka' && c.brokers)) spec += inp(d, t === 'dns' ? 'Nom de domaine' : 'Hôte', 'config.host', { req: !c.connection_string, placeholder: t === 'dns' ? 'exemple.fr' : '192.168.1.10 ou exemple.fr', code: true });
      if (['tcp', 'smtp', 'sftp', 'redis', 'rabbitmq', 'mqtt', 'kafka', 'mssql', 'oracle', 'mongodb', 'postgres', 'mysql', 'ntp', 'snmp', 'gamedig', 'steam', 'radius'].includes(t)) spec += inp(d, 'Port', 'config.port', { type: 'number', placeholder: DEF_PORT[t] ? String(DEF_PORT[t]) : '', req: t === 'tcp' });
      if (t === 'dns') spec += inp(d, 'Type d’enregistrement', 'config.record', { options: ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS', 'SRV', 'CAA'].map((x) => [x, x]) }) + inp(d, 'Résolveur(s)', 'config.resolver', { placeholder: '1.1.1.1, 8.8.8.8' }) + inp(d, 'Valeur attendue (optionnel)', 'config.expected');
      if (t === 'websocket') spec += inp(d, 'URL WebSocket', 'config.url', { req: true, placeholder: 'wss://exemple.fr/ws', wide: true, code: true }) + chk(d, 'Ignorer les erreurs TLS', 'config.ignore_tls');
      if (t === 'snmp') spec += inp(d, 'Communauté', 'config.community', { placeholder: 'public' }) + inp(d, 'OID', 'config.oid', { placeholder: '1.3.6.1.2.1.1.3.0 (sysUpTime)', code: true });
      if (t === 'grpc') spec += inp(d, 'Adresse gRPC', 'config.url', { req: true, code: true, wide: true, placeholder: 'grpcs://api.exemple.fr:443 ou grpc://10.0.0.5:50051', hint: 'grpcs:// = TLS, grpc:// = en clair (h2c). Le serveur doit exposer grpc.health.v1.Health.' })
        + inp(d, 'Service (optionnel)', 'config.grpc_service', { code: true, placeholder: 'vide = santé globale du serveur' }) + `<div class="stack" style="gap:6px;justify-content:flex-end">${chk(d, 'Ignorer les erreurs TLS', 'config.ignore_tls')}</div>`
        + inp(d, 'Métadonnées (JSON, optionnel)', 'config.grpc_metadata', { area: true, rows: 2, code: true, wide: true, placeholder: '{ "authorization": "Bearer …" }' });
      if (t === 'radius') spec += inp(d, 'Secret partagé', 'config.radius_secret', { type: 'password', req: true }) + inp(d, 'Utilisateur de test', 'config.radius_user', { placeholder: 'monitor' })
        + inp(d, 'Mot de passe de test', 'config.radius_password', { type: 'password' }) + inp(d, 'NAS-Identifier', 'config.radius_nas_id', { placeholder: 'phenix-monitor' })
        + inp(d, 'Called-Station-Id (optionnel)', 'config.radius_called') + inp(d, 'Calling-Station-Id (optionnel)', 'config.radius_calling')
        + `<div style="grid-column:1/-1">${chk(d, 'Considérer « Access-Reject » comme en ligne', 'config.radius_reject_ok', 'Utile sans compte de test : on vérifie seulement que le serveur répond et que le secret est bon.')}</div>`;
      if (t === 'globalping') spec += inp(d, 'Mesure', 'config.gp_type', { options: [['ping', 'Ping'], ['http', 'HTTP(s)'], ['dns', 'DNS']], def: 'ping' })
        + inp(d, c.gp_type === 'http' ? 'URL' : 'Hôte / domaine', 'config.target', { req: true, code: true, placeholder: c.gp_type === 'http' ? 'https://exemple.fr/health' : 'exemple.fr' })
        + inp(d, 'Emplacements', 'config.gp_locations', { placeholder: 'FR, DE, US, Asia… (vide = monde)', hint: 'Pays, villes, continents, ASN ou fournisseurs séparés par des virgules.' })
        + inp(d, 'Nombre de sondes', 'config.gp_limit', { type: 'number', min: 1, placeholder: '1', hint: '1 à 5. Chaque sonde consomme du quota Globalping.' })
        + (c.gp_type === 'http' ? inp(d, 'Méthode', 'config.method', { options: [['HEAD', 'HEAD'], ['GET', 'GET']] }) + inp(d, 'Codes acceptés', 'config.accepted_codes_txt', { placeholder: '200-299' }) : '')
        + (c.gp_type === 'dns' ? inp(d, 'Type d’enregistrement', 'config.record', { options: ['A', 'AAAA', 'CNAME', 'MX', 'TXT', 'NS'].map((x) => [x, x]) }) : '')
        + `<div style="grid-column:1/-1" class="hint">Vérifie depuis le réseau mondial de sondes Globalping. Intervalle minimum 120 s pour respecter le quota gratuit ; ajoutez un token dans Paramètres → Surveillance pour plus de crédits. Toutes les sondes OK → en ligne, une partie → dégradé.</div>`;
      if (['mongodb', 'postgres', 'mssql', 'oracle'].includes(t)) spec += inp(d, 'Utilisateur', 'config.user', { hint: 'Vide = simple test du port.' }) + inp(d, 'Mot de passe', 'config.password', { type: 'password' })
        + inp(d, t === 'oracle' ? 'Service (SID / service name)' : 'Base', 'config.database', { placeholder: { mongodb: 'admin', postgres: 'postgres', mssql: 'master', oracle: 'XEPDB1' }[t] })
        + (t !== 'mongodb' ? inp(d, 'Requête', 'config.query', { code: true, placeholder: t === 'oracle' ? 'SELECT 1 FROM DUAL' : 'SELECT 1' }) : inp(d, 'authSource', 'config.auth_source', { placeholder: 'admin' }))
        + inp(d, 'Chaîne de connexion (remplace les champs ci-dessus)', 'config.connection_string', { code: true, wide: true, placeholder: { mongodb: 'mongodb+srv://user:pass@cluster/db', postgres: 'postgres://user:pass@host:5432/db', mssql: 'Server=host,1433;User Id=…;Password=…;Encrypt=true', oracle: 'host:1521/XEPDB1' }[t] })
        + `<div class="stack" style="gap:6px;justify-content:flex-end">${chk(d, 'Connexion chiffrée (TLS)', 'config.ssl')}</div>`;
      if (t === 'kafka') spec += inp(d, 'Brokers (optionnel)', 'config.brokers', { code: true, wide: true, placeholder: 'kafka1:9092, kafka2:9092 (remplace hôte/port)' })
        + inp(d, 'Utilisateur SASL', 'config.user') + inp(d, 'Mot de passe SASL', 'config.password', { type: 'password' })
        + inp(d, 'Mécanisme SASL', 'config.sasl_mechanism', { options: [['plain', 'PLAIN'], ['scram-sha-256', 'SCRAM-SHA-256'], ['scram-sha-512', 'SCRAM-SHA-512']] })
        + `<div class="stack" style="gap:6px;justify-content:flex-end">${chk(d, 'TLS', 'config.ssl')}</div>`;
      if (t === 'mysql') spec += inp(d, 'Utilisateur', 'config.user') + inp(d, 'Mot de passe', 'config.password', { type: 'password' }) + inp(d, 'Base', 'config.database') + inp(d, 'Requête', 'config.query', { placeholder: 'SELECT 1', code: true });
      if (t === 'gamedig') spec += inp(d, 'Jeu (identifiant GameDig)', 'config.game', { placeholder: 'minecraft, csgo, rust, ark, fivem…', hint: 'Liste : github.com/gamedig/node-gamedig' });
      if (t === 'rcon') spec += inp(d, 'Port RCON', 'config.rcon_port', { type: 'number', placeholder: '25575' }) + inp(d, 'Mot de passe RCON', 'config.rcon_password', { type: 'password' }) + inp(d, 'Commande de statut', 'config.rcon_command', { placeholder: 'list', hint: 'Sa réponse sert à compter les joueurs (ex. « There are 3 of a max of 20 players »).' });
      if (AGENT.includes(t)) spec += inp(d, 'Agent', 'agent_id', { options: agentOpts, req: true }) + inp(d, t === 'docker' ? 'Nom du conteneur' : t === 'pm2' ? 'Nom du processus PM2' : t === 'systemd' ? 'Nom de l’unité' : 'Nom de la commande (définie dans agent.config.json)', 'config.target', { req: true, code: true, placeholder: t === 'systemd' ? 'nginx.service' : 'mon-bot' });
      if (['discord', 'node'].includes(t)) spec += `<div style="grid-column:1/-1" class="hint">Le bot se connecte lui-même au panel avec probe.js. Il est « hors ligne » s'il n'envoie plus de heartbeat pendant l'intervalle + 15 s. ${this.id ? 'Le token est dans Réglages de la sonde.' : 'Le token sera généré à l’enregistrement.'}</div>`;
      if (t === 'hosted') spec += '<div style="grid-column:1/-1" class="hint">État lu depuis l’API du panel (en ligne, démarrage, arrêté), avec CPU et RAM. Choisissez l’hébergeur et le serveur dans « Contrôle à distance » plus bas. Pour vérifier que le jeu répond vraiment aux joueurs, préférez une sonde GameDig contrôlée par le même hébergeur.</div>';
      if (['push', 'gameprobe'].includes(t)) spec += `<div style="grid-column:1/-1" class="hint">Le service appelle l'URL de push à chaque intervalle. Sans appel pendant l'intervalle + 15 s → hors ligne. ${t === 'gameprobe' ? 'Scripts prêts à l’emploi dans le dossier game-probes/ (Node, bash, PowerShell, Python).' : ''}</div>`;
      if (t === 'manual') spec += '<div style="grid-column:1/-1" class="hint">Le statut est défini à la main depuis la fiche de la sonde.</div>';
      if (t === 'group') spec += `<div style="grid-column:1/-1" class="hint">Le statut du groupe est le pire statut de ses sondes enfants. Choisissez le groupe parent dans le formulaire de chaque sonde enfant.</div>`;
      const parentOpts = [['', '— Aucun —'], ...A.probes.filter((p) => p.type === 'group' && p.id !== this.id).map((p) => [p.id, p.name])];

      const advHttp = HTTP.includes(t) ? card('HTTP avancé', `<div class="f2">
        ${inp(d, 'Méthode', 'config.method', { options: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].map((x) => [x, x]) })}
        ${inp(d, 'Codes acceptés', 'config.accepted_codes_txt', { placeholder: '200-299, 301', hint: 'Plages séparées par des virgules.' })}
        ${inp(d, 'Encodage du corps', 'config.body_encoding', { options: [['json', 'JSON'], ['form', 'Formulaire'], ['xml', 'XML'], ['raw', 'Brut']] })}
        ${inp(d, 'Redirections max.', 'config.max_redirects', { type: 'number', min: 0 })}
        ${inp(d, 'Corps de la requête', 'config.body', { area: true, code: true, wide: true, placeholder: '{ "ping": true }' })}
        ${inp(d, 'En-têtes (JSON)', 'config.headers', { area: true, code: true, wide: true, placeholder: '{ "X-Api-Key": "…" }' })}
        ${inp(d, 'Authentification', 'config.auth.type', { options: [['', 'Aucune'], ['basic', 'Basic'], ['bearer', 'Bearer']] })}
        ${c.auth && c.auth.type === 'basic' ? inp(d, 'Utilisateur', 'config.auth.user') + inp(d, 'Mot de passe', 'config.auth.pass', { type: 'password' }) : ''}
        ${c.auth && c.auth.type === 'bearer' ? inp(d, 'Jeton', 'config.auth.token', { type: 'password' }) : ''}
        ${inp(d, 'Famille IP', 'config.ip_family', { options: [['', 'Auto'], ['4', 'IPv4'], ['6', 'IPv6']] })}
        ${inp(d, 'Proxy HTTP(S) (optionnel)', 'config.proxy', { code: true, wide: true, placeholder: 'http://utilisateur:motdepasse@proxy.exemple.fr:3128', hint: 'Les URL https:// passent par un tunnel CONNECT. SOCKS non pris en charge.' })}
        </div><div class="row" style="gap:8px 22px">
        ${chk(d, 'Ignorer les erreurs TLS/SSL', 'config.ignore_tls')}${chk(d, 'Notifier l’expiration du certificat', 'config.cert_expiry', `${A.settings.cert_days} jours avant`)}
        ${chk(d, 'Notifier l’expiration du domaine', 'config.domain_expiry', 'via RDAP, 2×/jour max')}${chk(d, 'Mode inversé (en ligne si la requête échoue)', 'config.invert')}
        ${chk(d, 'Cachebuster (paramètre aléatoire)', 'config.cachebuster')}${chk(d, 'Conserver la réponse en cas d’erreur', 'config.store_error')}</div>`) : '';

      const ar = d.autorestart || {};
      const hasAgentTarget = AGENT.includes(t) || d.agent_id;
      const roles = (d.notifications.roles || []);
      const hookSel = d.notifications.webhooks;
      const sch = d.schedules || [];

      $view().innerHTML = `<a href="${this.id ? `#/probes/${this.id}` : '#/probes'}" class="small" style="color:var(--muted);text-decoration:none">← ${this.id ? esc(d.name) : 'Sondes'}</a>
        <div class="page-h"><h1>${this.id ? 'Modifier la sonde' : 'Nouvelle sonde'}</h1>${this.id ? '<button class="btn danger" data-del>Supprimer la sonde</button>' : ''}</div>
        <form id="pf" class="cols" novalidate><div class="main">
        ${card('Général', `<div class="f2">
          <div class="field" style="position:relative;grid-column:1/-1">Type de sonde
            <button type="button" class="in row" data-menu style="justify-content:space-between;text-align:left;cursor:pointer" aria-haspopup="listbox" aria-expanded="${this.menu}"><span>${esc(A.typeLabel(t))} <span class="dim small">· ${esc(A.typeGroup(t))}</span></span><span class="dim">▾</span></button>
            ${this.menu ? `<div class="typemenu"><input class="in" id="tq" placeholder="Rechercher un type…" value="${esc(this.q)}" aria-label="Rechercher un type" style="margin-bottom:10px">
              <div style="columns:3 190px;column-gap:14px">${A.TYPES.map(([g, items]) => { const its = items.filter(([k, n]) => !this.q || `${k} ${n} ${g}`.toLowerCase().includes(this.q.toLowerCase())); return its.length ? `<div style="break-inside:avoid;margin-bottom:10px"><div class="tiny dim" style="font-weight:500;letter-spacing:.06em;text-transform:uppercase;padding:4px 10px">${g}</div>${its.map(([k, n]) => `<button type="button" class="opt ${k === t ? 'on' : ''}" data-type="${k}">${n}</button>`).join('')}</div>` : ''; }).join('')}</div></div>` : ''}
            ${A.hasGuide(t) ? `<a class="small" href="#/wiki/${t}" target="_blank" rel="noopener" style="align-self:flex-start">Aide pour ce type de sonde ↗</a>` : ''}
          </div>
          ${inp(d, 'Nom affiché', 'name', { req: true, placeholder: 'ex. API publique' })}
          ${inp(d, 'Groupe (page de statut)', 'group_id', { options: groupOpts })}
          ${spec}
          ${parentOpts.length > 1 && t !== 'group' ? inp(d, 'Sonde parente (groupe)', 'parent_id', { options: parentOpts }) : ''}
        </div>`)}
        ${t !== 'manual' ? card('Fréquence & protection anti-ban', `<div class="f2">
          ${inp(d, `${passive ? 'Heartbeat attendu toutes les' : 'Vérifier toutes les'} (s)`, 'interval_s', { type: 'number', min: minI, hint: `Minimum ${minI} s (réglage global).` })}
          ${!passive ? inp(d, 'Intervalle quand hors ligne (s)', 'down_interval_s', { type: 'number', min: minI }) : ''}
          ${!passive ? inp(d, 'Tentatives avant « hors ligne »', 'retries', { type: 'number', min: 0 }) : ''}
          ${!passive ? inp(d, 'Intervalle entre tentatives (s)', 'retry_interval_s', { type: 'number', min: 5 }) : ''}
          ${!passive ? inp(d, 'Délai d’expiration (s)', 'timeout_s', { type: 'number', min: 1 }) : ''}
          ${!passive ? inp(d, 'Requêtes simultanées max. vers cet hôte', 'config.max_concurrent', { type: 'number', min: 1, placeholder: String(A.settings.max_concurrent_per_host) }) : ''}
          ${!passive ? inp(d, 'Seuil « dégradé » (ms)', 'config.degraded_ms', { type: 'number', min: 0, placeholder: '0 = désactivé' }) : ''}
          ${inp(d, 'Renvoyer la notification toutes les N vérifications en panne', 'resend_every', { type: 'number', min: 0, hint: '0 = jamais' })}
          </div>${!passive ? `<div class="row" style="gap:8px 22px">${chk(d, 'Backoff progressif quand hors ligne', 'config.backoff', '×2 à chaque échec, jusqu’à ×64', true)}${chk(d, 'Jitter ±10 %', 'config.jitter', 'évite les vérifications synchronisées', true)}</div>
          <p class="hint" style="margin:0">Les réponses 429 et l'en-tête Retry-After sont toujours respectés : la sonde passe en « dégradé » et attend le délai demandé.</p>` : ''}`) : ''}
        ${advHttp}
        ${card('Contrôle à distance & auto-restart', this.controlHtml(d, t), 'Qui peut démarrer, arrêter et redémarrer ce service depuis le panel, même s’il a complètement planté.')}
        </div><div class="aside">
        ${card('Incidents', `<div><div class="k" style="margin-bottom:6px">Ouverture</div><div class="seg full">${[['auto', 'Automatique à chaque panne'], ['manual', 'Manuelle']].map(([k, n]) => `<button type="button" data-set="incident_open:${k}" class="${d.incident_open === k ? 'on' : ''}">${n}</button>`).join('')}</div></div>
          <div><div class="k" style="margin-bottom:6px">Clôture</div><div class="seg full">${[['auto', 'Auto + message'], ['manual', 'Par un admin']].map(([k, n]) => `<button type="button" data-set="incident_close:${k}" class="${d.incident_close === k ? 'on' : ''}">${n}</button>`).join('')}</div></div>`)}
        ${card('Notifications', `${this.muteHtml(d)}<hr class="sep"><div class="field">Webhooks<div class="stack" style="gap:6px">
          <label class="ck"><input type="radio" name="hk" value="default" ${!Array.isArray(hookSel) ? 'checked' : ''}>Webhooks par défaut</label>
          <label class="ck"><input type="radio" name="hk" value="custom" ${Array.isArray(hookSel) ? 'checked' : ''}>Choisir</label>
          ${Array.isArray(hookSel) ? `<div class="row" style="gap:6px">${this.hooks.map((h) => `<button type="button" class="chip ${hookSel.includes(h.id) ? 'on' : ''}" data-hook="${h.id}">${esc(h.name)}</button>`).join('') || '<span class="hint">Aucun webhook. <a href="#/webhooks">Créer</a></span>'}</div>` : ''}</div></div>
          <div class="field">Rôles Discord à pinger en plus (pour cette sonde)<div class="row" style="gap:6px">${roles.map((r, i) => `<span class="chip role on">@${esc(r.name || r.id || r)}<button type="button" data-delrole="${i}" aria-label="Retirer" style="background:none;border:0;color:inherit;cursor:pointer;padding:0 0 0 4px">✕</button></span>`).join('')}</div>
          <div class="row" style="gap:6px"><input class="in" style="flex:1 1 120px" id="rname" placeholder="Nom (ex. Staff)" aria-label="Nom du rôle"><input class="in code" style="flex:1 1 150px" id="rid" placeholder="ID du rôle" aria-label="ID du rôle"><button type="button" class="btn sm" data-addrole>Ajouter</button></div>
          <span class="hint">Discord → Paramètres → Rôles → clic droit → Copier l'identifiant. Les pings sont ajoutés hors de l'embed.</span></div>`)}
        ${card('Page publique', `${chk(d, 'Afficher sur la page de statut', 'public')}
          ${d.public ? `<div class="stack" style="gap:6px">${chk(d, 'Afficher la latence', 'public_opts.show_latency')}${['discord', 'node'].includes(t) ? chk(d, 'Afficher le nombre de serveurs', 'public_opts.show_guilds') + chk(d, 'Afficher le nombre de membres', 'public_opts.show_members') : ''}${['gamedig', 'steam', 'rcon', 'gameprobe', 'push'].includes(t) ? chk(d, 'Afficher les joueurs', 'public_opts.show_players') : ''}</div>` : ''}`)}
        ${card('Organisation', `${inp(d, 'Description (publique)', 'description', { area: true, rows: 2 })}${this.tagsHtml(d)}`)}
        </div></form>
        <div class="savebar"><div class="row" style="max-width:1320px;margin:0 auto;padding:12px 32px">
          <span class="small dim grow" id="testres">${this.lastTest ? this.lastTest : ''}</span>
          ${!PASSIVE.includes(t) ? '<button class="btn" data-test>Tester maintenant</button>' : ''}<a class="btn" href="${this.id ? `#/probes/${this.id}` : '#/probes'}">Annuler</a><button class="btn primary" data-save>${this.id ? 'Enregistrer' : 'Créer la sonde'}</button></div></div>`;

      // derived text fields
      const ac = document.querySelector('[data-k="config.accepted_codes_txt"]'); if (ac) ac.value = (c.accepted_codes || ['200-299']).join(', ');
      if (this.menu) { const tq = document.getElementById('tq'); tq.focus(); tq.setSelectionRange(tq.value.length, tq.value.length); tq.oninput = () => { this.q = tq.value; this.draw(); }; }

      const root = $view();
      root.oninput = (e) => this.onField(e);
      root.onchange = (e) => this.onField(e);
      root.onclick = (e) => this.click(e);
      root.onkeydown = (e) => { if (e.key === 'Enter' && e.target.id === 'tagin') { e.preventDefault(); const b = root.querySelector('button[data-addtag=""]'); if (b) b.click(); } };
    },
    // Tags: chips of the probe's tags, a field to add one (existing ones suggested), colours from Étiquettes & pages → Étiquettes.
    tagsHtml(d) {
      const mine = d.tags || [];
      const others = (A.tags || []).map((t) => t.name).filter((n) => !mine.includes(n));
      return `<div class="field">Étiquettes
        <div class="row" style="gap:6px">${mine.map((t, i) => `<span class="tagc" style="font-size:12px;padding:2px 4px 2px 9px"><span class="d" style="background:${esc(A.tagColor(t))}"></span>${esc(t)}<button type="button" data-deltag="${i}" aria-label="Retirer ${esc(t)}" style="background:none;border:0;color:var(--dim);cursor:pointer;padding:0 4px;font-size:12px">✕</button></span>`).join('') || '<span class="hint">Aucune étiquette.</span>'}</div>
        <div class="row" style="flex-wrap:nowrap;gap:6px"><input class="in" id="tagin" maxlength="30" list="tagsug" placeholder="ex. prod, client-x, interne" aria-label="Nouvelle étiquette" autocomplete="off"><button type="button" class="btn sm" data-addtag>Ajouter</button></div>
        <datalist id="tagsug">${others.map((n) => `<option value="${esc(n)}">`).join('')}</datalist>
        ${others.length ? `<div class="row" style="gap:6px">${others.slice(0, 12).map((n) => `<button type="button" class="tagf" data-addtag="${esc(n)}" style="min-height:26px"><span class="d" style="background:${esc(A.tagColor(n))}"></span>+ ${esc(n)}</button>`).join('')}</div>` : ''}
        <span class="hint">Servent à filtrer la liste, à agir sur plusieurs sondes et à remplir les pages de statut. Couleurs dans <a href="#/labels/tags">Étiquettes & pages</a>.</span></div>`;
    },
    // Mute: the probe keeps checking and recording, but sends no alert (see src/mute.js).
    muteHtml(d) {
      const m = d.notifications.mute || { on: false };
      const DUR = [['1h', '1 heure', 3600e3], ['24h', '24 heures', 864e5], ['7j', '7 jours', 7 * 864e5], ['date', 'Jusqu’à une date…'], ['inf', 'Jusqu’à réactivation']];
      const cur = DUR.find((x) => x[0] === m.dur) || DUR[0];
      const until = m.dur === 'inf' ? null : m.until || (cur[2] ? Date.now() + cur[2] : null);
      const txt = m.dur === 'inf' ? 'Reste muette tant que vous ne la réactivez pas.' : m.dur === 'date' && !m.until ? 'Choisissez la date et l’heure de fin.'
        : `Redevient sonore le ${fmt.dayTime(until)}${m.until ? '' : ' (compté à partir de l’enregistrement)'}.`;
      return `<button type="button" class="toggle ${m.on ? 'on' : ''}" data-mute aria-pressed="${!!m.on}" style="align-items:flex-start"><span class="tr" style="margin-top:2px"></span><span class="stack" style="gap:2px"><span style="font-weight:500">Rendre la sonde muette</span><span class="hint">Les tests, l’historique et la page de statut continuent ; seules les alertes sont coupées.</span></span></button>
        ${m.on ? `<div class="stack" style="gap:10px;padding-left:44px">
          <div class="field">Durée<div class="row" style="gap:6px">${DUR.map(([k, l]) => `<button type="button" class="chip ${m.dur === k ? 'on' : ''}" data-mdur="${k}" aria-pressed="${m.dur === k}">${l}</button>`).join('')}</div>
            ${m.dur === 'date' ? `<input class="in" type="datetime-local" id="mdate" value="${m.until ? fmt.localInput(m.until) : ''}" aria-label="Fin du mode muet">` : ''}<span class="hint">${txt}</span></div>
          <div class="stack" style="gap:6px">${chk(d, 'Couper toutes les alertes (Discord, webhooks)', 'notifications.mute.alerts', '', true)}
            ${m.alerts === false ? chk(d, 'Couper seulement les mentions de rôles Discord', 'notifications.mute.roles', 'Les alertes partent, sans pinger personne.', true) : ''}
            ${chk(d, 'Ne pas ouvrir d’incident automatiquement', 'notifications.mute.incidents', 'Les pannes restent dans l’historique, marquées « survenu en mode muet ».')}</div>
          ${inp(d, 'Raison (facultatif, visible dans le panel)', 'notifications.mute.reason', { placeholder: 'ex. Migration du serveur en cours' })}</div>` : ''}`;
    },
    ctlOf(d) {
      if (AGENT.includes(d.type)) return 'agent';
      if (d.type === 'hosted' || (d.agent_target && d.agent_target.manager === 'host')) return 'host';
      return d.agent_id ? 'agent' : 'none';
    },
    setCtl(k) {
      const d = this.d;
      if (k === 'none') { d.agent_id = null; d.agent_target = {}; }
      if (k === 'agent') { d.agent_target = { manager: 'pm2', name: '' }; }
      if (k === 'host') { d.agent_id = null; d.agent_target = { manager: 'host', host_id: (A.hosts || [])[0] ? A.hosts[0].id : null, server: '', server_name: '' }; }
      this.ctl = k; this.draw();
    },
    // Server list of the chosen connection (saved host or the probe's own key), loaded once per draw target.
    loadSrv(key, fn) {
      this.srv = this.srv || {};
      if (this.srv[key]) return this.srv[key];
      this.srv[key] = { loading: true };
      fn().then((list) => { this.srv[key] = { list }; }).catch((x) => { this.srv[key] = { error: x.message }; }).finally(() => { if (A.cur === this) this.draw(); });
      return this.srv[key];
    },
    controlHtml(d, t) {
      const ctl = this.ctlOf(d);
      const ar = d.autorestart || {};
      const sch = d.schedules || [];
      const agentOpts = [['', '— Choisir un agent —'], ...A.agents.map((a) => [a.id, `${a.name}${a.online ? ' · en ligne' : ' · hors ligne'}`])];
      const radio = (k, n, sub) => `<button type="button" class="card" data-ctl="${k}" aria-pressed="${ctl === k}" style="text-align:left;padding:12px 14px;cursor:pointer;color:inherit;font:inherit;${ctl === k ? 'border-color:var(--accent);background:rgba(255,106,61,.06)' : 'background:var(--bg)'}"><span style="display:block;font-size:13px;font-weight:500">${n}</span><span class="small dim">${sub}</span></button>`;
      let html = '';
      if (!AGENT.includes(t) && t !== 'hosted') html += `<div class="field">Contrôlé par<div class="grid" style="--min:170px;gap:10px">${radio('none', 'Rien', 'surveillance seule')}${radio('agent', 'Agent machine', 'PM2, Docker, Systemd')}${radio('host', 'Hébergeur (API)', 'Pterodactyl, Pelican…')}</div></div>`;
      if (ctl === 'agent' && !AGENT.includes(t)) {
        html += `<div class="f2">${inp(d, 'Agent', 'agent_id', { options: agentOpts })}${d.agent_id ? inp(d, 'Gestionnaire', 'agent_target.manager', { options: [['pm2', 'PM2'], ['docker', 'Docker'], ['systemd', 'Systemd'], ['custom', 'Commande perso']], def: 'pm2' }) + inp(d, 'Nom du service', 'agent_target.name', { code: true, placeholder: 'mon-bot' }) : ''}</div>`;
        if (!A.agents.length) html += '<p class="hint" style="margin:0">Aucun agent. Ajoutez-en un dans <a href="#/settings">Paramètres → Agents</a>, puis lancez <code>agent.js</code> sur la machine du service.</p>';
      }
      if (ctl === 'host') {
        const tg = d.agent_target = d.agent_target || { manager: 'host' };
        tg.manager = 'host';
        const own = tg.own && tg.own.enabled;
        let sv;
        if (!own) {
          const hosts = A.hosts || [];
          if (!hosts.length) html += `<p class="hint" style="margin:0">Aucun hébergeur enregistré. ${can('hosts.manage') ? '<a href="#/hosts">Ajouter un hébergeur</a>, ou cochez « clé propre à cette sonde ».' : 'Demandez à un admin d’en ajouter un, ou cochez « clé propre à cette sonde ».'}</p>`;
          if (hosts.length && !tg.host_id) tg.host_id = hosts[0].id;
          sv = tg.host_id ? this.loadSrv(`h${tg.host_id}`, () => api('GET', `/api/hosts/${tg.host_id}/servers`)) : null;
          html += `<div class="f2">${hosts.length ? inp(d, 'Connexion', 'agent_target.host_id', { options: hosts.map((h) => [h.id, `${h.name} · ${h.status === 'ok' ? 'connecté' : h.status === 'error' ? 'erreur' : 'non vérifié'}`]) }) : ''}${this.serverField(d, sv)}</div>`;
        } else {
          sv = this.srv && this.srv.own;
          html += `<div class="f2">${inp(d, 'Type de panel', 'agent_target.own.type', { options: A.HOST_TYPES, def: 'pterodactyl' })}${inp(d, 'URL du panel', 'agent_target.own.url', { code: true, placeholder: 'https://panel.exemple.fr', req: true })}
            ${inp(d, 'Clé API client', 'agent_target.own.key', { type: 'password', code: true, placeholder: tg.own.key === '••••' ? 'enregistrée (laisser pour garder)' : 'ptlc_…', hint: 'Avatar → API Credentials → Create sur le panel. Un sous-utilisateur limité à ce serveur suffit.' })}
            ${inp(d, 'Kill si l’arrêt bloque (s)', 'agent_target.own.stop_timeout_s', { type: 'number', min: 10, placeholder: '45' })}<div class="stack" style="gap:8px;justify-content:flex-end">${chk(d, 'Vérifier le certificat HTTPS', 'agent_target.own.verify_tls', '', true)}<button type="button" class="btn sm" data-ownload style="align-self:flex-start">Tester et charger les serveurs</button></div>
            ${this.serverField(d, sv)}</div>`;
        }
        html += `<div class="card" style="border-style:dashed;padding:12px 14px;background:transparent">${chk(d, 'Utiliser une clé propre à cette sonde', 'agent_target.own.enabled', 'URL + clé saisies ici au lieu d’une connexion enregistrée (serveur d’un autre compte, sous-utilisateur limité à ce serveur…).')}</div>`;
      }
      if (ctl === 'none') return html + '<p class="hint" style="margin:0">Choisissez un agent ou un hébergeur pour pouvoir démarrer, arrêter, redémarrer automatiquement ou programmer des redémarrages.</p>';
      html += `<hr class="sep"><div class="stack" style="gap:10px">${chk(d, 'Redémarrer automatiquement quand la sonde est hors ligne', 'autorestart.enabled', ctl === 'host' ? 'Via le panel : fonctionne même si le jeu est figé (kill puis démarrage s’il reste bloqué à l’arrêt, délai réglable dans l’hébergeur).' : '')}
        ${ar.enabled ? `<div class="f2">${inp(d, 'Après (s) hors ligne', 'autorestart.after_s', { type: 'number', min: 10 })}${inp(d, 'Tentatives max. / 10 min', 'autorestart.max_attempts', { type: 'number', min: 1 })}${inp(d, 'Si toutes les tentatives échouent', 'autorestart.on_fail', { options: [['notify', 'Notifier seulement'], ['stop', 'Arrêter le service']] })}</div>
          <p class="hint" style="margin:0">Chaque redémarrage est ajouté à la timeline de l’incident et notifié sur Discord.</p>` : ''}</div>
        <hr class="sep"><div class="stack" style="gap:8px"><div class="row" style="justify-content:space-between"><span style="font-weight:500;font-size:14px">Redémarrages programmés</span><button type="button" class="btn sm" data-addsch>+ Ajouter</button></div>
        ${sch.map((s, i) => `<div class="card stack" style="padding:10px 12px;gap:8px;background:var(--bg)"><div class="row" style="flex-wrap:nowrap;gap:8px"><input class="in code" style="flex:1 1 140px" data-k="schedules.${i}.cron" value="${esc(s.cron)}" placeholder="0 4 * * *" aria-label="Expression cron"><input class="in" style="flex:2 1 160px" data-k="schedules.${i}.label" value="${esc(s.label || '')}" placeholder="Libellé" aria-label="Libellé">
          <label class="ck small" style="white-space:nowrap"><input type="checkbox" data-k="schedules.${i}.maintenance" data-type="bool" ${s.maintenance !== false ? 'checked' : ''}>maintenance</label><button type="button" class="btn sm ghost" data-delsch="${i}" aria-label="Supprimer">✕</button></div>
          <div class="row" style="flex-wrap:nowrap;gap:8px"><input class="in code" style="flex:3 1 200px" data-k="schedules.${i}.announce" value="${esc(s.announce || '')}" placeholder="Message console avant (optionnel), ex. say Redémarrage dans 5 minutes" aria-label="Commande d'annonce"><input class="in" type="number" min="0" max="60" style="flex:0 0 90px" data-k="schedules.${i}.announce_min" data-type="num" value="${esc(s.announce_min ?? 0)}" aria-label="Minutes entre l'annonce et le redémarrage"><span class="small dim" style="white-space:nowrap">min avant</span></div></div>`).join('')
          || '<p class="hint" style="margin:0">Aucun. Format cron : minute heure jour mois jour-semaine (ex. <code>0 4 * * *</code> = tous les jours à 4 h).</p>'}
        ${sch.some((s) => s.announce) ? '<p class="hint" style="margin:0">L’annonce part à l’heure du cron, le redémarrage suit après le nombre de minutes indiqué.</p>' : ''}</div>`;
      return html;
    },
    serverField(d, sv) {
      const tg = d.agent_target;
      if (sv && sv.list) {
        const opts = [['', '— Choisir le serveur —'], ...sv.list.map((s) => [s.id, `${s.name} (${s.id})`])];
        if (tg.server && !sv.list.some((s) => s.id === tg.server)) opts.push([tg.server, `${tg.server_name || tg.server} (introuvable)`]);
        return inp(d, 'Serveur', 'agent_target.server', { options: opts, req: true });
      }
      return `<label class="field">Serveur<input class="in code" data-k="agent_target.server" data-type="str" value="${esc(tg.server || '')}" placeholder="identifiant, ex. 1a2b3c4d" required autocomplete="off">
        <span class="hint">${sv && sv.loading ? '<span class="spin" style="width:10px;height:10px"></span> Chargement de la liste…' : sv && sv.error ? `<span style="color:var(--down)">${esc(sv.error)}</span>` : 'Les 8 caractères visibles dans l’URL du serveur sur le panel (/server/1a2b3c4d).'}</span></label>`;
    },
    onField(e) {
      const el = e.target.closest('[data-k]');
      if (el) {
        let v = el.dataset.type === 'bool' ? el.checked : el.value;
        if (el.dataset.type === 'num') v = v === '' ? null : Number(v);
        if (el.dataset.k === 'group_id' && v === '__new') {
          el.value = this.d.group_id || '';
          A.groupModal().then((g) => { if (g) { this.d.group_id = g.id; toast(`Groupe « ${g.name} » créé`, 'ok'); } this.draw(); });
          return;
        }
        if (['group_id', 'agent_id', 'parent_id', 'agent_target.host_id'].includes(el.dataset.k)) v = v ? Number(v) : null;
        setK(this.d, el.dataset.k, v);
        this.dirty = true;
        if (el.dataset.k === 'agent_target.server' && el.tagName === 'SELECT') { const o = el.options[el.selectedIndex]; this.d.agent_target.server_name = o ? o.text.replace(/\s*\([^)]*\)$/, '') : ''; }
        if (el.dataset.k === 'agent_target.host_id' && e.type === 'change') this.d.agent_target.server = '';
        // redraw for fields that change the layout
        if (e.type === 'change' && /^(config\.auth\.type|agent_id|autorestart\.enabled|public|config\.gp_type|agent_target\.host_id|agent_target\.own\.enabled)$/.test(el.dataset.k)) this.draw();
      }
      if (e.target.name === 'hk' && e.type === 'change') { this.d.notifications.webhooks = e.target.value === 'custom' ? [] : null; this.draw(); }
      if (e.target.id === 'mdate' && e.type === 'change') { const t = new Date(e.target.value).getTime(); this.d.notifications.mute.until = Number.isFinite(t) ? t : null; this.dirty = true; this.draw(); }
      if (el && el.dataset.k === 'notifications.mute.alerts' && e.type === 'change') this.draw();
    },
    collect() {
      const d = JSON.parse(JSON.stringify(this.d));
      if (d.config.accepted_codes_txt !== undefined) { d.config.accepted_codes = String(d.config.accepted_codes_txt).split(',').map((x) => x.trim()).filter(Boolean); delete d.config.accepted_codes_txt; }
      if (d.tags_txt !== undefined) { d.tags = String(d.tags_txt).split(',').map((x) => x.trim()).filter(Boolean); delete d.tags_txt; }
      if (AGENT.includes(d.type)) d.agent_target = { manager: d.type, name: d.config.target };
      else if (d.agent_target && d.agent_target.manager === 'host') {
        const tg = d.agent_target;
        if (!(tg.own && tg.own.enabled)) delete tg.own; else if (tg.own.verify_tls === undefined) tg.own.verify_tls = true;
        if (!tg.server) throw new Error('Choisissez le serveur à contrôler');
      } else if (d.agent_id && d.agent_target && !d.agent_target.manager) d.agent_target.manager = 'pm2';
      else if (!d.agent_id) d.agent_target = null;
      (d.schedules || []).forEach((x) => { x.announce_min = Number(x.announce_min) || 0; });
      if (d.config.headers && typeof d.config.headers === 'string' && d.config.headers.trim()) { try { JSON.parse(d.config.headers); } catch { throw new Error('En-têtes : JSON invalide'); } }
      return d;
    },
    async click(e) {
      const b = e.target.closest('button'); if (!b) return;
      const d = this.d;
      if (b.dataset.menu !== undefined) { this.menu = !this.menu; this.q = ''; return this.draw(); }
      if (b.dataset.type && b.classList.contains('opt')) {
        d.type = b.dataset.type; this.menu = false;
        if (DEF_PORT[d.type] && !d.config.port && d.type !== 'rcon') d.config.port = null;
        if (PASSIVE.includes(d.type) && d.interval_s < 10) d.interval_s = 30;
        if (!PASSIVE.includes(d.type) && d.interval_s < A.settings.min_interval_s) d.interval_s = A.settings.min_interval_s;
        if (d.type === 'hosted' && !(d.agent_target && d.agent_target.manager === 'host')) { d.agent_id = null; d.agent_target = { manager: 'host', host_id: (A.hosts || [])[0] ? A.hosts[0].id : null, server: '' }; }
        if (d.type === 'globalping') { if (d.interval_s < 300) d.interval_s = 300; if (d.down_interval_s < 120) d.down_interval_s = 120; d.config.gp_type = d.config.gp_type || 'ping'; d.timeout_s = Math.max(d.timeout_s || 0, 30); }
        return this.draw();
      }
      if (b.dataset.set) { const [k, v] = b.dataset.set.split(':'); d[k] = v; return this.draw(); }
      if (b.dataset.ctl) return this.setCtl(b.dataset.ctl);
      if (b.dataset.ownload !== undefined) {
        const o = (d.agent_target && d.agent_target.own) || {};
        if (!o.url) return toast('URL du panel requise', 'err');
        this.srv = this.srv || {}; this.srv.own = { loading: true }; this.draw();
        const r = await api('POST', '/api/hosts/test', { url: o.url, key: o.key, verify_tls: o.verify_tls !== false, probe_id: this.id || undefined }).catch((x) => ({ ok: false, error: x.message }));
        this.srv.own = r.ok ? { list: r.servers } : { error: r.error };
        toast(r.ok ? `Connexion réussie · ${r.servers.length} serveur(s)` : r.error, r.ok ? 'ok' : 'err');
        return this.draw();
      }
      if (b.dataset.addsch !== undefined) { d.schedules.push({ cron: '0 4 * * *', label: 'Redémarrage quotidien', maintenance: true, enabled: true }); return this.draw(); }
      if (b.dataset.delsch) { d.schedules.splice(+b.dataset.delsch, 1); return this.draw(); }
      if (b.dataset.mute !== undefined) { d.notifications.mute = d.notifications.mute && d.notifications.mute.on ? { on: false } : { on: true, dur: '1h', until: null, alerts: true, roles: true, incidents: false, reason: '' }; return this.draw(); }
      if (b.dataset.mdur) { const mu = d.notifications.mute; mu.dur = b.dataset.mdur; mu.until = null; return this.draw(); }
      if (b.dataset.addtag !== undefined) {
        const inpT = document.getElementById('tagin');
        const v = (b.dataset.addtag || (inpT ? inpT.value : '')).trim().replace(/\s+/g, ' ').slice(0, 30);
        if (!v) { if (inpT) inpT.focus(); return; }
        d.tags = [...new Set([...(d.tags || []), v])].slice(0, 20); this.draw();
        const n = document.getElementById('tagin'); if (n) n.focus(); return;
      }
      if (b.dataset.deltag !== undefined) { d.tags.splice(+b.dataset.deltag, 1); return this.draw(); }
      if (b.dataset.hook) { const id = +b.dataset.hook; const l = d.notifications.webhooks; const i = l.indexOf(id); if (i >= 0) l.splice(i, 1); else l.push(id); return this.draw(); }
      if (b.dataset.addrole !== undefined) {
        const id = document.getElementById('rid').value.trim(); const name = document.getElementById('rname').value.trim();
        if (!/^\d{5,25}$/.test(id) && !['everyone', 'here'].includes(id)) return toast('ID de rôle invalide (chiffres uniquement, ou everyone / here)', 'err');
        d.notifications.roles = [...(d.notifications.roles || []), { id, name: name || id }]; return this.draw();
      }
      if (b.dataset.delrole) { d.notifications.roles.splice(+b.dataset.delrole, 1); return this.draw(); }
      if (b.dataset.test !== undefined) {
        b.disabled = true; const out = document.getElementById('testres'); out.innerHTML = '<span class="spin"></span> Test en cours…';
        try { const x = this.collect(); const r = await api('POST', '/api/probes/test', { id: this.id || undefined, type: x.type, config: x.config, timeout_s: x.timeout_s, agent_id: x.agent_id, agent_target: x.agent_target });
          this.lastTest = `<span style="color:${r.status === 'up' ? 'var(--ok)' : r.status === 'degraded' ? 'var(--warn)' : 'var(--down)'}">● ${esc(PHX.STATUS[r.status] || r.status)}</span> · ${esc(r.msg || '')}${r.latency != null ? ` · ${r.latency} ms` : ''}`;
        } catch (x) { this.lastTest = `<span style="color:var(--down)">${esc(x.message)}</span>`; }
        out.innerHTML = this.lastTest; b.disabled = false; return;
      }
      if (b.dataset.save !== undefined) {
        const f = document.getElementById('pf');
        const bad = [...f.querySelectorAll('[required]')].find((x) => !x.value);
        if (bad) { bad.focus(); return toast('Champ requis manquant', 'err'); }
        b.disabled = true;
        try {
          const body = this.collect();
          const r = this.id ? await api('PUT', `/api/probes/${this.id}`, body) : await api('POST', '/api/probes', body);
          toast(this.id ? 'Sonde enregistrée' : 'Sonde créée', 'ok'); this.lastTest = '';
          await A.refreshCommon(); A.go(`#/probes/${r.id}`);
        } catch (x) { toast(x.message, 'err'); b.disabled = false; }
        return;
      }
      if (b.dataset.del !== undefined) {
        if (!(await A.confirm(`Supprimer « ${d.name} » et tout son historique ?`))) return;
        await api('DELETE', `/api/probes/${this.id}`); toast('Sonde supprimée', 'ok'); await A.refreshCommon(); A.go('#/probes');
      }
    },
  };

  // ======================= Settings =======================
  A.views.settings = {
    tab: 'public',
    async render(parts) {
      if (parts && ['tags', 'pages'].includes(parts[1])) { location.replace(`#/labels/${parts[1]}`); return; }
      if (parts && parts[1]) this.tab = parts[1];
      const s = await api('GET', '/api/settings'); A.settings = s.settings; A.env = s.env;
      await A.refreshCommon();
      this.s = JSON.parse(JSON.stringify(A.settings));
      this.draw();
    },
    draw() {
      const s = this.s; const full = can('settings.manage'); const pub = full || can('status.edit');
      const tabs = [['public', 'Page publique', pub], ['groups', 'Groupes', pub || can('probes.manage')], ['incidents', 'Incidents', full], ['monitoring', 'Surveillance', full], ['agents', 'Agents', full], ['account', 'Mon compte', true], ['system', 'Système', full]].filter((x) => x[2]);
      if (!tabs.some((x) => x[0] === this.tab)) this.tab = tabs[0][0];
      const B = [['incident', 'Incident en cours'], ['maint', 'Maintenances'], ['stats', 'Statistiques'], ['history', 'Historique (cases)'], ['past', 'Incidents passés']];
      let body = '';
      if (this.tab === 'public') body = `<div class="cols"><div class="main">${card('Identité', `<div class="f2">${inp(s, 'Nom du site', 'site_name')}<div class="field" style="grid-column:1/-1"><span>Logo</span>
            <div class="logo-drop" id="logodrop"><span class="logo-prev">${s.logo_url ? `<img src="${esc(s.logo_url)}" alt="Logo actuel">` : PHX.logoMark('', 46)}</span>
              <div class="stack" style="gap:4px;min-width:0"><div style="font-weight:500;overflow-wrap:anywhere">${s.logo_url ? esc(s.logo_url.split('/').pop()) : 'Aucun logo : la flamme Phénix est utilisée'}</div><span class="hint">Glissez une image ici, ou utilisez le bouton. PNG, JPG, WebP, GIF ou SVG · 2 Mo max · carré conseillé</span></div></div>
            <div class="row"><button type="button" class="btn primary sm" data-logoup>Envoyer un logo</button>${s.logo_url ? '<button type="button" class="btn sm" data-logodel>Supprimer</button>' : ''}<input type="file" id="logofile" accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml" hidden></div></div>
          ${inp(s, 'Ou une adresse (URL)', 'logo_url', { placeholder: 'https://…/logo.png', wide: true })}
          <div class="stack" style="gap:6px;grid-column:1/-1">${chk(s, 'Afficher le nom à côté du logo', 'logo_show_name', '', true)}${chk(s, 'Utiliser aussi comme icône d’onglet (favicon)', 'logo_favicon', '', true)}${chk(s, 'Afficher sur la page de connexion', 'logo_login', '', true)}</div>
          <label class="field">Couleur d'accent<div class="row" style="flex-wrap:nowrap"><input type="color" data-k="accent" value="${esc(s.accent)}" style="width:44px;height:38px;border:0;background:none;padding:0" aria-label="Couleur d'accent"><input class="in code" data-k="accent" value="${esc(s.accent)}"></div></label>
          ${inp(s, 'Lien Discord', 'discord_url', { placeholder: 'https://discord.gg/…' })}${inp(s, 'Texte du pied de page', 'footer_text', { wide: true })}</div>`)}
        ${card('Blocs affichés', `<div class="stack" style="gap:4px">${B.map(([k, n]) => `<button type="button" class="toggle ${s.blocks[k] !== false ? 'on' : ''}" data-block="${k}" aria-pressed="${s.blocks[k] !== false}"><span class="tr"></span>${n}</button>`).join('')}</div>`, 'Un bloc désactivé reste visible pour les admins connectés, avec un badge « Masqué au public ».')}</div>
        <div class="aside">${card('Style des services', `<div class="seg full"><button type="button" data-layout="classic" class="${s.layout !== 'modern' ? 'on' : ''}">Classique</button><button type="button" data-layout="modern" class="${s.layout === 'modern' ? 'on' : ''}">Moderne</button></div>
          <p class="hint" style="margin:0">${s.layout === 'modern' ? 'Cartes espacées et épurées, gros pourcentage d’uptime.' : 'Liste dense avec barres d’historique fines.'}</p>
          ${inp(s, 'Période par défaut', 'default_period', { options: [['24h', '24 heures'], ['7j', '7 jours'], ['30j', '30 jours'], ['90j', '90 jours']] })}`)}
          ${card('Actualisation', `${inp(s, 'Rechargement complet toutes les', 'refresh_s', { type: 'number', options: [['60', '1 minute'], ['120', '2 minutes'], ['300', '5 minutes'], ['600', '10 minutes'], ['1800', '30 minutes']] })}${chk(s, 'Afficher « Dernière mise à jour » et le compte à rebours en bas de page', 'show_refresh', '', true)}<p class="hint" style="margin:0">Les changements de statut arrivent déjà en direct (WebSocket) ; ce rechargement est une sécurité en plus.</p>`)}
          <a class="btn" href="/" target="_blank" rel="noopener">Ouvrir la page publique ↗</a></div></div>`;
      if (this.tab === 'groups') body = card('Groupes de la page de statut', `<div class="stack" style="gap:8px">${A.groups.map((g, i) => `<div class="row" style="flex-wrap:nowrap;gap:8px"><span class="mono dim" style="width:20px">${i + 1}</span><input class="in" value="${esc(g.name)}" data-gname="${g.id}" aria-label="Nom du groupe">
          <span class="small dim" style="white-space:nowrap">${A.probes.filter((p) => p.group_id === g.id).length} sondes</span>
          <label class="ck small" style="white-space:nowrap"><input type="checkbox" data-gpubs="${g.id}" ${Number(g.public) !== 0 ? 'checked' : ''}>public</label><label class="ck small" style="white-space:nowrap"><input type="checkbox" data-gcol="${g.id}" ${g.collapsed ? 'checked' : ''}>replié</label>
          <button type="button" class="btn sm ghost" data-gup="${i}" ${i === 0 ? 'disabled' : ''} aria-label="Monter">↑</button><button type="button" class="btn sm ghost" data-gdown="${i}" ${i === A.groups.length - 1 ? 'disabled' : ''} aria-label="Descendre">↓</button><button type="button" class="btn sm ghost" data-gdel="${g.id}" aria-label="Supprimer">✕</button></div>`).join('') || '<p class="hint" style="margin:0">Aucun groupe : toutes les sondes publiques sont affichées ensemble.</p>'}
          <div class="row" style="flex-wrap:nowrap"><input class="in" id="gnew" placeholder="ex. Jeux, Bots, Web…" aria-label="Nouveau groupe"><button type="button" class="btn" data-gadd>+ Créer le groupe</button></div></div>`, 'Les groupes se gèrent aussi depuis la page Sondes. Un groupe privé reste visible dans le panel et pour les admins, mais pas pour les visiteurs. Les sondes sans groupe apparaissent dans « Autres ».');
      if (this.tab === 'incidents') body = `<div class="cols"><div class="main">${card('Comportement par défaut (nouvelles sondes)', `<div class="f2">${inp(s, 'Ouverture des incidents', 'incident_open', { options: [['auto', 'Automatique à chaque panne'], ['manual', 'Manuelle']] })}${inp(s, 'Clôture', 'incident_close', { options: [['auto', 'Automatique + message'], ['manual', 'Par un admin']] })}
          ${inp(s, 'Stabilité avant clôture auto (s)', 'incident_stable_s', { type: 'number', min: 0 })}</div>`)}
        ${card('Messages automatiques', `${inp(s, 'Ouverture (panne)', 'tpl_open', { area: true, rows: 2 })}${inp(s, 'Ouverture (dégradé)', 'tpl_degraded', { area: true, rows: 2 })}${inp(s, 'Clôture automatique', 'tpl_resolve', { area: true, rows: 2 })}${inp(s, 'Rétabli (clôture manuelle)', 'tpl_recovered', { area: true, rows: 2 })}
          <p class="hint" style="margin:0">Variables : ${(fmt.lang === 'fr' ? ['{service}', '{durée}', '{raison}', '{latence}'] : ['{service}', '{duration}', '{reason}', '{latency}']).map((v) => `<code>${v}</code>`).join(' ')}</p>`)}</div></div>`;
      if (this.tab === 'monitoring') body = card('Limites globales (anti-spam / anti-ban)', `<div class="f2">${inp(s, 'Intervalle minimum (s)', 'min_interval_s', { type: 'number', min: 5, hint: 'Aucune sonde active ne peut descendre en dessous.' })}${inp(s, 'Requêtes simultanées max. par hôte', 'max_concurrent_per_host', { type: 'number', min: 1 })}
          ${inp(s, 'User-Agent', 'user_agent', { wide: true })}${inp(s, 'Alerte certificat (jours avant)', 'cert_days', { type: 'number' })}${inp(s, 'Alerte domaine (jours avant)', 'domain_days', { type: 'number' })}
          ${inp(s, 'Conservation des heartbeats (jours)', 'heartbeat_retention_days', { type: 'number' })}${inp(s, 'Conservation des statistiques (jours)', 'stats_retention_days', { type: 'number' })}
          ${inp(s, 'Token Globalping (optionnel)', 'globalping_token', { type: 'password', wide: true, placeholder: 'gp_…', hint: 'Créez-le sur dash.globalping.io : plus de mesures par heure pour les sondes Globalping.' })}</div>`);
      if (this.tab === 'agents') body = card('Agents machine', `<p class="hint" style="margin:0">Installez <code>agent/</code> sur chaque machine (PM2, Docker, Systemd). Il se connecte au panel avec son token et exécute start/stop/restart même si le bot est planté.</p>
          <a class="small" href="#/wiki/agent" style="align-self:flex-start">Guide d’installation de l’agent →</a>
          ${A.agents.map((a) => `<div class="card" style="padding:12px 14px;background:var(--surface-2)"><div class="row"><span style="color:${a.online ? 'var(--ok)' : 'var(--dim)'}">●</span><span style="font-weight:500">${esc(a.name)}</span><span class="small dim">${a.online ? 'en ligne' : 'hors ligne'}${a.info && a.info.hostname ? ` · ${esc(a.info.hostname)}` : ''}${a.last_seen ? ` · vu ${fmt.ago(a.last_seen)}` : ''}</span><span class="grow"></span>
            <button type="button" class="btn sm" data-acopy="${esc(a.token || '')}">Copier le token</button><button type="button" class="btn sm" data-arot="${a.id}">Régénérer</button><button type="button" class="btn sm ghost" data-adel="${a.id}" aria-label="Supprimer">✕</button></div>
            <pre class="in code" style="margin:10px 0 0;white-space:pre;overflow-x:auto;font-size:12px">PHX_URL=${esc(location.origin.replace(/^http/, 'ws'))} PHX_TOKEN=${esc(a.token || '…')} node agent.js</pre></div>`).join('')}
          <div class="row" style="flex-wrap:nowrap"><input class="in" id="anew" placeholder="Nom de la machine (ex. vps-01)" aria-label="Nom de l'agent"><button type="button" class="btn" data-aadd>+ Ajouter un agent</button></div>`);
      if (this.tab === 'account') body = card('Changer mon mot de passe', `<form id="pwf" class="stack" style="max-width:420px"><label class="field">Mot de passe actuel<input class="in" type="password" name="current" required autocomplete="current-password"></label><label class="field">Nouveau mot de passe<input class="in" type="password" name="password" required minlength="8" autocomplete="new-password"></label><button class="btn primary" style="align-self:flex-start">Mettre à jour</button></form>
          ${A.me.protected && A.env.env_admin === A.me.username ? '<p class="hint" style="margin:0">Ce compte est défini dans .env. Si ADMIN_FORCE_SYNC=true, le mot de passe du .env sera réappliqué au prochain démarrage.</p>' : ''}`);
      if (this.tab === 'system') body = card('Langue', `<label class="field" style="max-width:320px">Langue du panel<select class="in" id="langsel" data-noi18n>${[['fr', 'Français'], ['en', 'English']].map(([v, n]) => `<option value="${v}"${(A.settings.lang || 'fr') === v ? ' selected' : ''}>${n}</option>`).join('')}</select></label>`, 'S’applique à tout le panel et à la page publique, pour tous les utilisateurs.') + card('Système', `<div class="stack" style="gap:8px">${[['Base de données', A.env.db], ['URL publique', A.env.public_url || location.origin], ['Port', A.env.port], ['Admin .env', A.env.env_admin || 'non défini']].map(([k, v]) => `<div class="row"><span class="k" style="width:160px">${k}</span><code>${esc(v)}</code></div>`).join('')}</div>
          <p class="hint" style="margin:0">Pour passer sur MySQL / MariaDB : renseignez DB_TYPE=mysql, DB_HOST, DB_NAME, DB_USER, DB_PASSWORD dans panel/.env puis redémarrez. Les tables sont créées automatiquement.</p>`);
      const saveable = ['public', 'incidents', 'monitoring'].includes(this.tab);
      $view().innerHTML = `<div class="page-h"><h1>Paramètres</h1></div><nav class="tabs">${tabs.map(([k, n]) => `<button data-tab="${k}" class="${this.tab === k ? 'on' : ''}">${n}</button>`).join('')}</nav><div id="sbody" class="stack">${body}</div>
        ${saveable ? '<div class="savebar"><div class="row" style="max-width:1320px;margin:0 auto;padding:12px 32px;justify-content:flex-end"><button class="btn" data-reset>Annuler</button><button class="btn primary" data-save>Enregistrer</button></div></div>' : ''}`;
      const root = $view();
      root.oninput = root.onchange = (e) => {
        const el = e.target.closest('[data-k]'); if (!el) return;
        let v = el.type === 'checkbox' ? el.checked : el.value; if (el.dataset.type === 'num') v = v === '' ? null : Number(v);
        setK(s, el.dataset.k, v);
        if (el.dataset.k === 'accent') root.querySelectorAll('[data-k="accent"]').forEach((x) => { if (x !== el) x.value = v; });
      };
      root.onclick = (e) => this.click(e);
      const lf = document.getElementById('logofile');
      if (lf) {
        const dz = document.getElementById('logodrop');
        lf.onchange = () => { if (lf.files[0]) this.uploadLogo(lf.files[0]); };
        dz.ondragover = (e) => { e.preventDefault(); dz.classList.add('over'); };
        dz.ondragleave = () => dz.classList.remove('over');
        dz.ondrop = (e) => { e.preventDefault(); dz.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) this.uploadLogo(f); };
      }
      const langSel = document.getElementById('langsel');
      // Saved at once: the server then reloads every open page (admin and public) in the new language.
      if (langSel) langSel.onchange = async () => {
        langSel.disabled = true;
        try { await api('PUT', '/api/settings', { lang: langSel.value }); location.reload(); }
        catch (x) { toast(x.message, 'err'); langSel.disabled = false; }
      };
      const pwf = document.getElementById('pwf');
      if (pwf) pwf.onsubmit = async (e) => { e.preventDefault(); try { await api('POST', '/api/auth/password', Object.fromEntries(new FormData(pwf))); toast('Mot de passe mis à jour', 'ok'); pwf.reset(); } catch (x) { toast(x.message, 'err'); } };
      root.querySelectorAll('[data-gname]').forEach((i) => { i.onchange = async () => { await api('PUT', `/api/groups/${i.dataset.gname}`, { name: i.value }); toast('Groupe renommé', 'ok'); await A.refreshCommon(); }; });
      root.querySelectorAll('[data-gpubs]').forEach((i) => { i.onchange = async () => { await api('PUT', `/api/groups/${i.dataset.gpubs}`, { public: i.checked }); toast(i.checked ? 'Groupe public' : 'Groupe privé (admin uniquement)', 'ok'); await A.refreshCommon(); }; });
      root.querySelectorAll('[data-gcol]').forEach((i) => { i.onchange = async () => { await api('PUT', `/api/groups/${i.dataset.gcol}`, { collapsed: i.checked }); await A.refreshCommon(); }; });
    },
    // Saved at once (like the language): the other unsaved fields of the form are kept.
    async uploadLogo(f) {
      if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/svg+xml'].includes(f.type)) return toast('Format non pris en charge (PNG, JPG, WebP, GIF ou SVG)', 'err');
      if (f.size > 2 * 1024 * 1024) return toast('Image trop lourde (2 Mo max)', 'err');
      try {
        const res = await fetch('/api/settings/logo', { method: 'POST', headers: { 'Content-Type': f.type }, body: f, credentials: 'same-origin' });
        let d = null; try { d = await res.json(); } catch {}
        if (!res.ok) throw new Error((d && d.error) || `Erreur ${res.status}`);
        this.setLogo(d.logo_url); toast('Logo enregistré', 'ok');
      } catch (x) { toast(x.message, 'err'); }
    },
    setLogo(url) { A.settings.logo_url = url; this.s.logo_url = url; A.drawBrand(); this.draw(); },
    async click(e) {
      const b = e.target.closest('button'); if (!b) return; const s = this.s;
      try {
        if (b.dataset.tab) { this.tab = b.dataset.tab; history.replaceState(null, '', `#/settings/${b.dataset.tab}`); return this.draw(); }
        if (b.dataset.logoup !== undefined) return document.getElementById('logofile').click();
        if (b.dataset.logodel !== undefined) { await api('DELETE', '/api/settings/logo'); this.setLogo(''); return toast('Logo supprimé', 'ok'); }
        if (b.dataset.block) { s.blocks = { ...s.blocks, [b.dataset.block]: s.blocks[b.dataset.block] === false }; return this.draw(); }
        if (b.dataset.layout) { s.layout = b.dataset.layout; return this.draw(); }
        if (b.dataset.reset !== undefined) { this.s = JSON.parse(JSON.stringify(A.settings)); return this.draw(); }
        if (b.dataset.save !== undefined) { A.settings = await api('PUT', '/api/settings', s); this.s = JSON.parse(JSON.stringify(A.settings)); PHX.applyAccent(A.settings.accent); A.drawBrand(); toast('Paramètres enregistrés', 'ok'); return this.draw(); }
        if (b.dataset.gadd !== undefined) { const n = document.getElementById('gnew').value.trim(); if (!n) return; await api('POST', '/api/groups', { name: n }); await A.refreshCommon(); return this.draw(); }
        if (b.dataset.gdel) { if (!(await A.confirm('Supprimer ce groupe ? Ses sondes passeront dans « Autres ».'))) return; await api('DELETE', `/api/groups/${b.dataset.gdel}`); await A.refreshCommon(); return this.draw(); }
        if (b.dataset.gup || b.dataset.gdown) { const i = +(b.dataset.gup || b.dataset.gdown); const j = b.dataset.gup ? i - 1 : i + 1; const ids = A.groups.map((g) => g.id); [ids[i], ids[j]] = [ids[j], ids[i]]; await api('POST', '/api/groups/order', { ids }); await A.refreshCommon(); return this.draw(); }
        if (b.dataset.aadd !== undefined) { const n = document.getElementById('anew').value.trim(); if (!n) return; await api('POST', '/api/agents', { name: n }); await A.refreshCommon(); return this.draw(); }
        if (b.dataset.acopy !== undefined) return A.copy(b.dataset.acopy);
        if (b.dataset.arot) { if (!(await A.confirm('Régénérer le token ? L’agent actuel sera déconnecté jusqu’à mise à jour de sa config.'))) return; await api('POST', `/api/agents/${b.dataset.arot}/token`); await A.refreshCommon(); return this.draw(); }
        if (b.dataset.adel) { if (!(await A.confirm('Supprimer cet agent ? Les sondes liées seront détachées.'))) return; await api('DELETE', `/api/agents/${b.dataset.adel}`); await A.refreshCommon(); return this.draw(); }
      } catch (x) { toast(x.message, 'err'); }
    },
  };

  // ======================= Étiquettes & pages =======================
  // Tags, extra status pages (public or private) and the access groups that open private pages.
  A.views.labels = {
    tab: 'tags',
    async render(parts) {
      if (parts && parts[1]) this.tab = parts[1];
      this.pg = null;
      await A.refreshCommon();
      [this.pages, this.ugroups, this.users] = await Promise.all([
        can('status.edit') ? api('GET', '/api/status-pages').catch(() => []) : [],
        can('status.edit') || can('users.manage') ? api('GET', '/api/user-groups').catch(() => []) : [],
        can('users.manage') ? api('GET', '/api/users').catch(() => []) : []]);
      this.draw();
    },
    draw() {
      const tabs = [['tags', 'Étiquettes', can('probes.view'), (A.tags || []).length], ['pages', 'Pages de statut', can('status.edit'), this.pages.length],
        ['groups', 'Groupes d’accès', can('users.manage') || can('status.edit'), this.ugroups.length]].filter((x) => x[2]);
      if (!tabs.length) { $view().innerHTML = '<div class="empty">Accès refusé</div>'; return; }
      if (!tabs.some((x) => x[0] === this.tab)) this.tab = tabs[0][0];
      const body = this.tab === 'tags' ? this.tagsBody() : this.tab === 'pages' ? this.pagesBody() : this.groupsBody();
      $view().innerHTML = `<div class="page-h"><div><h1>Étiquettes & pages</h1><p class="small dim" style="margin:4px 0 0">Les étiquettes rangent les sondes ; les pages de statut les montrent à qui vous voulez ; les groupes d’accès ouvrent les pages privées.</p></div></div>
        <nav class="tabs">${tabs.map(([k, n, , c]) => `<button data-tab="${k}" class="${this.tab === k ? 'on' : ''}">${n} <span class="dim small">${c || ''}</span></button>`).join('')}</nav><div class="stack">${body}</div>`;
      const root = $view();
      root.oninput = root.onchange = (e) => { if (this.extraField(e)) return; this.groupField(e); };
      root.onclick = async (e) => {
        const b = e.target.closest('button'); if (!b) return;
        try {
          if (b.dataset.tab) { this.tab = b.dataset.tab; this.pg = null; history.replaceState(null, '', `#/labels/${b.dataset.tab}`); return this.draw(); }
          if (await this.extraClick(b)) return;
          await this.groupClick(b);
        } catch (x) { toast(x.message, 'err'); }
      };
    },
    // ---------- Étiquettes ----------
    tagsBody() {
      const tags = A.tags || []; const m = can('probes.manage');
      if (!tags.length) return card('Étiquettes', '<p class="hint" style="margin:0">Aucune étiquette pour l’instant. Ajoutez-en dans le formulaire d’une sonde (carte « Organisation ») ou en sélectionnant plusieurs sondes dans la liste.</p>');
      const same = (a, b) => String(a || '').toUpperCase() === String(b || '').toUpperCase();
      return card('Étiquettes', `<div class="stack" style="gap:0">${tags.map((t, i) => { const c = A.tagColor(t.name); return `<div class="stack" style="gap:10px;padding:14px 0;${i ? 'border-top:1px solid var(--line)' : ''}">
        <div class="row" style="gap:10px"><span style="width:12px;height:12px;border-radius:50%;background:${esc(c)};flex:none"></span>
          ${m ? `<input class="in" style="flex:0 1 220px;font-weight:600" value="${esc(t.name)}" data-tname="${esc(t.name)}" maxlength="30" aria-label="Nom de l’étiquette ${esc(t.name)}">` : `<span style="font-weight:600">${esc(t.name)}</span>`}
          <span class="small dim">${t.count} sonde${t.count > 1 ? 's' : ''}</span>${t.hidden ? '<span class="tag">Masquée des pages publiques</span>' : ''}<span class="grow"></span>
          <span class="small dim">Aperçu</span>${A.tagChip(t.name)}<span class="pill" style="background:${esc(c)};color:${A.onColor(c)};font-weight:600">${esc(t.name)}</span>
          ${m ? `<button type="button" class="btn sm ghost" data-tdel="${esc(t.name)}" style="color:var(--down)" aria-label="Supprimer l’étiquette ${esc(t.name)}">Supprimer</button>` : ''}</div>
        ${m ? `<div class="row" style="gap:8px;padding-left:22px"><span class="k" style="width:60px">Couleur</span>${A.TAG_PALETTE.map(([n, hex]) => `<button type="button" class="sw ${same(hex, t.color) ? 'on' : ''}" style="background:${hex}" data-tcolor="${esc(t.name)}" data-hex="${hex}" aria-label="${n}" aria-pressed="${same(hex, t.color)}"></button>`).join('')}
          <input type="color" value="${esc(c)}" data-tpick="${esc(t.name)}" aria-label="Couleur personnalisée pour ${esc(t.name)}" style="width:34px;height:34px;border:1px solid var(--line-2);border-radius:8px;background:none;padding:0;cursor:pointer">
          <input class="in code" style="width:100px" value="${esc(t.color || '')}" placeholder="${esc(c)}" maxlength="7" data-thex="${esc(t.name)}" aria-label="Code couleur de ${esc(t.name)}" spellcheck="false">
          ${t.color ? `<button type="button" class="btn sm ghost" data-tcolor="${esc(t.name)}" data-hex="">Couleur auto</button>` : ''}
          <label class="ck small" style="margin-left:auto"><input type="checkbox" data-thid="${esc(t.name)}" ${t.hidden ? 'checked' : ''}>Masquer des pages publiques</label></div>` : ''}</div>`; }).join('')}</div>`,
      'Une étiquette masquée retire ses sondes de la page publique et des pages publiques supplémentaires ; elles restent visibles dans le panel, pour les admins et sur les pages privées. Renommer ou supprimer s’applique à toutes les sondes.');
    },
    async saveTag(name, patch) {
      try { await api('PUT', `/api/tags/${encodeURIComponent(name)}`, patch); await A.refreshCommon(); this.draw(); }
      catch (x) { toast(x.message, 'err'); this.draw(); }
    },
    // ---------- Pages de statut ----------
    // Probes a page will show (same rules as the server, src/routes/public.js).
    pageProbes(pg) {
      const hidden = new Set((A.tags || []).filter((t) => t.hidden).map((t) => t.name));
      const priv = new Set(A.groups.filter((g) => Number(g.public) === 0).map((g) => g.id));
      const on = (x, p) => x.probe_ids.includes(p.id) || (p.tags || []).some((t) => x.tags.includes(t));
      const others = (this.pages || []).filter((x) => x.id !== pg.id);
      const reserved = (p) => others.some((x) => x.private && on(x, p)) || (!pg.hide_main && others.some((x) => x.hide_main && !x.private && on(x, p)));
      return A.probes.filter((p) => p.active && !p.parent_id && on(pg, p)
        && (pg.private || (Number(p.public) === 1 && !priv.has(p.group_id) && !(p.tags || []).some((t) => hidden.has(t)) && !reserved(p))));
    },
    pagesBody() {
      if (this.pg) return this.pageForm();
      const ug = (id) => (this.ugroups.find((g) => g.id === id) || {}).name;
      return `<div class="row" style="justify-content:space-between"><p class="hint" style="margin:0;flex:1 1 400px">En plus de la page principale, créez des pages qui ne montrent que certaines sondes (par étiquette ou une par une) : une page par client, une page interne… Rien n’est créé automatiquement.</p>
        <button type="button" class="btn primary" data-pgnew>+ Nouvelle page</button></div>
        ${this.pages.length ? this.pages.map((pg) => { const n = this.pageProbes(pg).length; return `<section class="card pad stack" style="gap:10px"><div class="row">
          <span style="font-weight:600;font-size:15px">${esc(pg.name)}</span><a class="mono small" href="/status/${esc(pg.slug)}" target="_blank" rel="noopener">/status/${esc(pg.slug)} ↗</a>
          ${pg.private ? '<span class="pill" style="background:var(--surface-2);border:1px solid var(--line-2);color:var(--muted)">Privée</span>' : '<span class="pill" style="background:rgba(61,214,140,.1);color:var(--ok)">Publique</span>'}
          ${pg.hide_main && !pg.private ? '<span class="pill" style="background:var(--surface-2);border:1px solid var(--line-2);color:var(--muted)">Hors page principale</span>' : ''}
          <span class="grow"></span><label class="ck small" title="Page privée : seuls les groupes d’accès choisis, après connexion"><input type="checkbox" data-pgpub="${pg.id}" ${pg.private ? 'checked' : ''}>Privée</label><button type="button" class="btn sm" data-pgedit="${pg.id}">Modifier</button><button type="button" class="btn sm ghost" data-pgdel="${pg.id}" style="color:var(--down)">Supprimer</button></div>
          <div class="row small" style="gap:6px">${pg.tags.map((t) => A.tagChip(t)).join('')}${pg.probe_ids.length ? `<span class="dim">+ ${pg.probe_ids.length} sonde(s) choisie(s) à la main</span>` : ''}<span class="dim">· ${n} sonde${n > 1 ? 's' : ''} affichée${n > 1 ? 's' : ''}</span></div>
          ${pg.private ? `<div class="small muted">Visible par : ${pg.user_groups.map(ug).filter(Boolean).map(esc).join(', ') || 'les admins seulement'}</div>` : ''}</section>`; }).join('')
        : '<div class="empty">Aucune page supplémentaire. La page principale reste à l’adresse /status.</div>'}`;
    },
    pageForm() {
      const pg = this.pg; const tags = (A.tags || []).filter((t) => t.count > 0 || pg.tags.includes(t.name));
      const list = this.pageProbes(pg); const n = list.length;
      const allowed = this.ugroups.filter((g) => pg.user_groups.includes(g.id)).map((g) => g.name);
      const who = (title, text, color, border) => `<div class="card pad stack" style="gap:6px;${border ? `border-color:${border}` : ''}"><div style="font-weight:600;font-size:14px">${title}</div><span class="small" style="color:${color}">${text}</span></div>`;
      return `<div class="row"><button type="button" class="btn sm ghost" data-pgback>← Pages de statut</button><h2 style="margin:0;font-size:17px">${pg.id ? `Modifier « ${esc(pg.name)} »` : 'Nouvelle page de statut'}</h2></div>
      <div class="cols"><div class="main">${card('Page', `<div class="f2">
          <label class="field">Nom de la page<input class="in" data-pg="name" value="${esc(pg.name)}" maxlength="120" placeholder="ex. Interne, Client X" required></label>
          <label class="field">Adresse<div class="row" style="flex-wrap:nowrap;gap:0;background:var(--bg);border:1px solid var(--line-2);border-radius:10px;padding-left:12px"><span class="mono small dim">/status/</span><input class="in code" data-pg="slug" value="${esc(pg.slug)}" maxlength="60" style="border:0;background:transparent;padding-left:2px" aria-label="Adresse de la page" spellcheck="false"></div></label></div>
        <div class="field">Sondes affichées : toutes celles qui portent l’une de ces étiquettes
          <div class="row" style="gap:6px">${tags.map((t) => { const on = pg.tags.includes(t.name); return `<button type="button" class="tagf${on ? ' on' : ''}" data-pgtag="${esc(t.name)}" aria-pressed="${on}"><span class="d" style="background:${esc(A.tagColor(t.name))}"></span>${esc(t.name)}<span class="dim tiny">${t.count}</span></button>`; }).join('') || '<span class="hint">Aucune étiquette : ajoutez-en aux sondes, ou choisissez les sondes une par une.</span>'}</div></div>
        <div class="stack" style="gap:8px"><button type="button" class="btn sm ghost" data-pgpick style="align-self:flex-start">${pg.pick ? '▾' : '▸'} Ou choisir des sondes une par une${pg.probe_ids.length ? ` (${pg.probe_ids.length})` : ''}</button>
          ${pg.pick ? `<div class="row" style="gap:6px">${A.probes.filter((p) => !p.parent_id).map((p) => `<button type="button" class="chip ${pg.probe_ids.includes(p.id) ? 'on' : ''}" data-pgprobe="${p.id}" aria-pressed="${pg.probe_ids.includes(p.id)}">${esc(p.name)}</button>`).join('')}</div>` : ''}</div>
        <div class="field">Sections de la page<div class="seg" style="align-self:flex-start"><button type="button" data-pggb="groups" class="${pg.group_by !== 'tags' ? 'on' : ''}">Par groupe</button><button type="button" data-pggb="tags" class="${pg.group_by === 'tags' ? 'on' : ''}">Par étiquette</button></div>
          <span class="hint">${pg.group_by === 'tags' ? 'Une section par étiquette choisie ci-dessus.' : 'Les mêmes groupes que la page principale (Jeux, Bots…).'}</span></div>`)}
        ${card('Visibilité', `<label class="ck" style="align-items:flex-start"><input type="checkbox" data-pgpriv ${pg.private ? 'checked' : ''}><span><span style="font-weight:600">Page privée</span><span class="hint" style="display:block">Décochée : tout le monde peut voir la page. Cochée : seuls les groupes choisis, après connexion.</span></span></label>
          ${pg.private ? `<div class="stack" style="gap:8px;padding-left:28px"><span class="k">Groupes autorisés à voir la page</span>
            ${this.ugroups.map((g) => `<label class="ck"><input type="checkbox" data-pgug="${g.id}" ${pg.user_groups.includes(g.id) ? 'checked' : ''}><span class="grow">${esc(g.name)}</span><span class="small dim">${g.members.length} membre${g.members.length > 1 ? 's' : ''}</span></label>`).join('') || '<p class="hint" style="margin:0">Aucun groupe d’utilisateurs pour l’instant.</p>'}
            <a class="small" href="#/labels/groups">Gérer les groupes d’accès →</a><span class="hint">Les admins voient toujours toutes les pages.</span></div>`
          : `<label class="ck" style="align-items:flex-start"><input type="checkbox" data-pghide ${pg.hide_main ? 'checked' : ''}><span><span style="font-weight:600">Ne pas afficher ses sondes sur la page principale</span><span class="hint" style="display:block">Les sondes de cette page n’apparaissent plus sur /status : on ne les voit qu’avec le lien de cette page. Pratique pour une page client, sans compte à créer.</span></span></label>
            ${pg.hide_main ? '<p class="hint" style="margin:0;padding-left:28px">La page n’est listée nulle part, mais toute personne qui connaît son adresse peut l’ouvrir : préférez une adresse difficile à deviner.</p>' : ''}`}
          <span class="hint">Les sondes d’une page privée sont toujours retirées des pages publiques.</span>`)}
        <div class="row" style="justify-content:flex-end"><button type="button" class="btn" data-pgback>Annuler</button><button type="button" class="btn primary" data-pgsave>${pg.id ? 'Enregistrer' : 'Créer la page'}</button></div></div>
      <div class="aside"><div class="stack" style="gap:10px"><span class="k">Ce que verra quelqu’un qui ouvre /status/${esc(pg.slug || '…')}</span>
        ${pg.private ? who('Visiteur non connecté', 'Redirigé vers la connexion : « Cette page de statut est privée. »', 'var(--muted)') + who('Connecté, hors des groupes choisis', 'Accès refusé', 'var(--down)') + who(`Membre de : ${esc(allowed.join(', ') || 'aucun groupe')}`, `Voit la page et ses ${n} sonde(s)`, 'var(--ok)', 'var(--ok-dim)')
          : who('Tout le monde', `Page publique, sans connexion, avec ses ${n} sonde(s)`, 'var(--ok)') + (pg.hide_main && !pg.private ? who('Page principale /status', 'N’affiche plus ces sondes (les admins les voient, marquées « Masqué au public »)', 'var(--muted)') : '')}
        ${n ? `<div class="card pad stack" style="gap:6px"><span class="k">Sondes sur la page</span>${list.slice(0, 12).map((p) => `<div class="row small ${PHX.st(p.active ? p.status : 'paused')}" style="flex-wrap:nowrap"><span class="st-dot"></span><span class="grow">${esc(p.name)}</span></div>`).join('')}${n > 12 ? `<span class="small dim">… et ${n - 12} autre(s)</span>` : ''}</div>` : ''}
        ${!pg.private ? '<p class="hint" style="margin:0">Sur une page publique, seules les sondes affichées sur la page de statut (hors groupes privés et étiquettes masquées) apparaissent.</p>' : ''}</div></div></div>`;
    },
    slug: (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60),
    // Fields of the Étiquettes and Pages tabs. Returns true when handled.
    extraField(e) {
      const t = e.target; const d = t.dataset;
      if (d.pg) {
        const pg = this.pg; pg[d.pg] = t.value;
        if (d.pg === 'slug') pg.slugTouched = true;
        if (d.pg === 'name' && !pg.slugTouched) { pg.slug = this.slug(t.value); const sl = document.querySelector('[data-pg="slug"]'); if (sl) sl.value = pg.slug; }
        return true;
      }
      const mine = d.tname !== undefined || d.thex !== undefined || d.tpick !== undefined || d.thid !== undefined || d.pgpriv !== undefined || d.pghide !== undefined || d.pgug !== undefined || d.pgpub !== undefined;
      if (e.type !== 'change') return mine;
      if (d.tname !== undefined) { const v = t.value.trim(); if (v && v !== d.tname) this.saveTag(d.tname, { rename: v }); else t.value = d.tname; return true; }
      if (d.tpick !== undefined) { this.saveTag(d.tpick, { color: t.value.toUpperCase() }); return true; }
      if (d.thex !== undefined) { let v = t.value.trim(); if (v && v[0] !== '#') v = `#${v}`; if (v && !/^#[0-9a-f]{6}$/i.test(v)) { toast('Format : #RRGGBB', 'err'); return true; } this.saveTag(d.thex, { color: v || null }); return true; }
      if (d.thid !== undefined) { this.saveTag(d.thid, { hidden: t.checked }); return true; }
      if (d.pgpriv !== undefined) { this.pg.private = t.checked; this.draw(); return true; }
      if (d.pghide !== undefined) { this.pg.hide_main = t.checked; this.draw(); return true; }
      if (d.pgpub !== undefined) {
        const pg = this.pages.find((x) => x.id === +d.pgpub);
        api('PUT', `/api/status-pages/${pg.id}`, { private: t.checked }).then(async () => {
          this.pages = await api('GET', '/api/status-pages');
          toast(t.checked ? `Page privée : ${pg.user_groups.length ? 'seuls ses groupes d’accès la voient' : 'aucun groupe choisi, seuls les admins la voient'}` : 'Page publique : tout le monde peut la voir', 'ok'); this.draw();
        }).catch((x) => { toast(x.message, 'err'); this.draw(); });
        return true;
      }
      if (d.pgug !== undefined) { const id = +d.pgug; const l = this.pg.user_groups; this.pg.user_groups = t.checked ? [...new Set([...l, id])] : l.filter((x) => x !== id); this.draw(); return true; }
      return false;
    },
    async extraClick(b) {
      const d = b.dataset;
      if (d.tcolor !== undefined) { await this.saveTag(d.tcolor, { color: d.hex || null }); return true; }
      if (d.tdel !== undefined) {
        const t = (A.tags || []).find((x) => x.name === d.tdel);
        if (await A.confirm(`Supprimer l’étiquette « ${d.tdel} » ?${t && t.count ? ` Elle sera retirée de ${t.count} sonde(s) ; les sondes ne sont pas supprimées.` : ''}`)) { await api('DELETE', `/api/tags/${encodeURIComponent(d.tdel)}`); await A.refreshCommon(); toast('Étiquette supprimée', 'ok'); this.draw(); }
        return true;
      }
      if (d.pgnew !== undefined) { this.pg = { name: '', slug: '', tags: [], probe_ids: [], private: false, hide_main: false, user_groups: [], group_by: 'groups', pick: false }; this.draw(); const i = document.querySelector('[data-pg="name"]'); if (i) i.focus(); return true; }
      if (d.pgedit !== undefined) { const pg = this.pages.find((x) => x.id === +d.pgedit); this.pg = { ...JSON.parse(JSON.stringify(pg)), slugTouched: true, pick: pg.probe_ids.length > 0 }; this.draw(); return true; }
      if (d.pgback !== undefined) { this.pg = null; this.draw(); return true; }
      if (d.pgtag !== undefined) { const l = this.pg.tags; this.pg.tags = l.includes(d.pgtag) ? l.filter((x) => x !== d.pgtag) : [...l, d.pgtag]; this.draw(); return true; }
      if (d.pgprobe !== undefined) { const id = +d.pgprobe; const l = this.pg.probe_ids; this.pg.probe_ids = l.includes(id) ? l.filter((x) => x !== id) : [...l, id]; this.draw(); return true; }
      if (d.pgpick !== undefined) { this.pg.pick = !this.pg.pick; this.draw(); return true; }
      if (d.pggb !== undefined) { this.pg.group_by = d.pggb; this.draw(); return true; }
      if (d.pgsave !== undefined) {
        const pg = this.pg;
        if (!pg.name.trim()) { toast('Nom de la page requis', 'err'); document.querySelector('[data-pg="name"]').focus(); return true; }
        if (!pg.tags.length && !pg.probe_ids.length) { toast('Choisissez au moins une étiquette ou une sonde', 'err'); return true; }
        const body = { name: pg.name.trim(), slug: pg.slug || this.slug(pg.name), tags: pg.tags, probe_ids: pg.probe_ids, private: pg.private, hide_main: !!pg.hide_main, user_groups: pg.user_groups, group_by: pg.group_by };
        const out = pg.id ? await api('PUT', `/api/status-pages/${pg.id}`, body) : await api('POST', '/api/status-pages', body);
        toast(pg.id ? 'Page enregistrée' : `Page créée : /status/${out.slug}`, 'ok');
        this.pg = null; this.pages = await api('GET', '/api/status-pages'); this.draw(); return true;
      }
      if (d.pgdel !== undefined) {
        const pg = this.pages.find((x) => x.id === +d.pgdel);
        if (await A.confirm(`Supprimer la page « ${pg.name} » (/status/${pg.slug}) ? Les sondes ne sont pas supprimées.`)) { await api('DELETE', `/api/status-pages/${pg.id}`); this.pages = await api('GET', '/api/status-pages'); toast('Page supprimée', 'ok'); this.draw(); }
        return true;
      }
      return false;
    },
    // ---------- Groupes d’accès ----------
    groupsBody() {
      const m = can('users.manage');
      const usedBy = (g) => this.pages.filter((pg) => pg.private && pg.user_groups.includes(g.id));
      const uname = (id) => (this.users.find((x) => x.id === id) || {}).username;
      return `<p class="hint" style="margin:0">Un groupe d’accès réunit des comptes du panel. Cochez-le sur une page de statut privée : seuls ses membres (et les admins) peuvent l’ouvrir, après connexion. Ce ne sont pas les groupes de sondes.</p>
        ${this.ugroups.length ? this.ugroups.map((g) => { const pages = usedBy(g); return `<section class="card pad stack" style="gap:12px">
          <div class="row" style="gap:10px">${m ? `<input class="in" style="flex:0 1 260px;font-weight:600" value="${esc(g.name)}" data-ugname="${g.id}" maxlength="120" aria-label="Nom du groupe">` : `<span style="font-weight:600;font-size:15px">${esc(g.name)}</span>`}
            <span class="small dim">${g.members.length} membre${g.members.length > 1 ? 's' : ''}</span><span class="grow"></span>
            ${m ? `<button type="button" class="btn sm ghost" data-ugdel="${g.id}" style="color:var(--down)" aria-label="Supprimer le groupe ${esc(g.name)}">Supprimer</button>` : ''}</div>
          <div class="stack" style="gap:6px"><span class="k">Membres</span>
            ${m ? `<div class="row" style="gap:6px">${this.users.filter((u) => u.role === 'user').map((u) => { const on = g.members.includes(u.id); return `<button type="button" class="chip ${on ? 'on' : ''}" data-ugm="${g.id}" data-uid="${u.id}" aria-pressed="${on}">${esc(u.username)}</button>`; }).join('') || '<span class="hint">Aucun compte « Utilisateur » : créez-en dans Utilisateurs.</span>'}</div>
              <span class="hint">Cliquez sur un compte pour l’ajouter ou le retirer. Les admins voient déjà toutes les pages.</span>`
              : `<span class="small muted">${g.members.map(uname).filter(Boolean).map(esc).join(', ') || `${g.members.length} membre(s)`}</span>`}</div>
          ${can('status.edit') ? `<div class="row small" style="gap:6px"><span class="k">Pages ouvertes</span>${pages.map((pg) => `<a class="mono" href="/status/${esc(pg.slug)}" target="_blank" rel="noopener">/status/${esc(pg.slug)}</a>`).join(' ') || '<span class="dim">aucune pour l’instant</span>'}</div>` : ''}</section>`; }).join('')
        : '<div class="empty">Aucun groupe d’accès pour l’instant.</div>'}
        ${m ? '<div class="row" style="flex-wrap:nowrap"><input class="in" id="ugnew" placeholder="ex. Client X, Équipe dev, Support" aria-label="Nouveau groupe d’accès" maxlength="120"><button type="button" class="btn primary" data-ugadd>+ Créer le groupe</button></div>' : ''}`;
    },
    async groupField(e) {
      const i = e.target.closest('[data-ugname]'); if (!i || e.type !== 'change') return;
      const v = i.value.trim(); if (!v) return this.draw();
      try { await api('PUT', `/api/user-groups/${i.dataset.ugname}`, { name: v }); this.ugroups = await api('GET', '/api/user-groups'); toast('Groupe renommé', 'ok'); this.draw(); } catch (x) { toast(x.message, 'err'); }
    },
    async groupClick(b) {
      const d = b.dataset;
      if (d.ugm) {
        const g = this.ugroups.find((x) => x.id === +d.ugm); const uid = +d.uid;
        await api('PUT', `/api/user-groups/${g.id}`, { members: g.members.includes(uid) ? g.members.filter((x) => x !== uid) : [...g.members, uid] });
        this.ugroups = await api('GET', '/api/user-groups'); return this.draw();
      }
      if (d.ugadd !== undefined) {
        const inp = document.getElementById('ugnew'); const n = inp.value.trim(); if (!n) return inp.focus();
        await api('POST', '/api/user-groups', { name: n }); this.ugroups = await api('GET', '/api/user-groups'); toast(`Groupe « ${n} » créé`, 'ok'); return this.draw();
      }
      if (d.ugdel) {
        const g = this.ugroups.find((x) => x.id === +d.ugdel);
        if (!(await A.confirm(`Supprimer le groupe « ${g.name} » ? Ses membres perdront l’accès aux pages privées qui l’utilisent.`))) return;
        await api('DELETE', `/api/user-groups/${g.id}`);
        [this.ugroups, this.pages] = await Promise.all([api('GET', '/api/user-groups'), can('status.edit') ? api('GET', '/api/status-pages') : []]);
        toast('Groupe supprimé', 'ok'); return this.draw();
      }
    },
  };

  // ======================= Webhooks =======================
  A.views.webhooks = {
    async render() {
      this.list = await api('GET', '/api/webhooks');
      $view().innerHTML = `<div class="page-h"><div><h1>Webhooks</h1><p class="small dim" style="margin:4px 0 0">Discord (embed + pings de rôles) ou HTTP générique (JSON).</p></div><a class="btn primary" href="#/webhooks/new">+ Nouveau webhook</a></div>
        ${this.list.length ? `<section class="card" style="overflow:hidden"><div class="tw"><table class="t" style="min-width:640px"><thead><tr><th scope="col" style="width:30%">Nom</th><th scope="col" style="width:14%">Type</th><th scope="col" style="width:30%">Événements</th><th scope="col" style="width:12%">Par défaut</th><th scope="col" style="width:14%">Actif</th></tr></thead><tbody>
          ${this.list.map((h) => `<tr><th scope="row"><a href="#/webhooks/${h.id}">${esc(h.name)}</a></th><td class="muted">${h.kind === 'http' ? 'HTTP' : 'Discord'}</td><td class="small muted">${Object.entries(h.events).filter(([, v]) => v.on).length} / ${Object.keys(h.events).length}</td><td>${h.is_default ? 'Oui' : 'Non'}</td><td style="color:${h.active ? 'var(--ok)' : 'var(--dim)'}">${h.active ? '● Actif' : '○ Inactif'}</td></tr>`).join('')}</tbody></table></div></section>`
          : '<div class="empty">Aucun webhook. Créez-en un pour recevoir les alertes sur Discord.</div>'}`;
    },
  };

  A.views.webhookForm = {
    async render(parts) {
      if (!this.meta) this.meta = await api('GET', '/api/webhooks/meta');
      this.id = parts[1] !== 'new' ? +parts[1] : null;
      if (this.id) { const list = await api('GET', '/api/webhooks'); this.h = list.find((x) => x.id === this.id); if (!this.h) throw new Error('Webhook introuvable'); }
      else this.h = { name: 'Discord — alertes', kind: 'discord', url: '', username: '', avatar_url: '', link_url: location.origin, min_delay_s: 60, group_threshold: 5, is_default: 1, active: 1,
        events: Object.fromEntries(Object.keys(this.meta.events).map((k) => [k, { on: k !== 'degraded', roles: [] }])), fields: [...this.meta.fields] };
      this.ev = 'down'; this.view = 'preview';
      this.draw();
    },
    draw() {
      const h = this.h; const E = this.meta.events;
      $view().innerHTML = `<a href="#/webhooks" class="small" style="color:var(--muted);text-decoration:none">← Webhooks</a>
        <div class="page-h"><h1>${this.id ? esc(h.name) : 'Nouveau webhook'}</h1><div class="row">${this.id ? '<button class="btn danger" data-del>Supprimer</button><button class="btn" data-test>Envoyer un test</button>' : ''}<button class="btn primary" data-save>Enregistrer</button></div></div>
        <div class="cols"><div class="main" style="flex-basis:440px">
          ${card('Connexion', `<div class="f2">${inp(h, 'Nom', 'name')}${inp(h, 'Type', 'kind', { options: [['discord', 'Discord'], ['http', 'HTTP générique (JSON)']] })}${inp(h, 'URL du webhook', 'url', { wide: true, code: true, placeholder: 'https://discord.com/api/webhooks/…' })}
            ${h.kind === 'discord' ? inp(h, 'Nom d’affichage', 'username', { placeholder: 'Phénix Monitoring' }) + inp(h, 'Avatar (URL)', 'avatar_url') : ''}${inp(h, 'Lien des embeds', 'link_url', { wide: true, placeholder: location.origin })}</div>
            <div class="row" style="gap:8px 22px">${chk(h, 'Actif', 'active')}${chk(h, 'Utilisé par défaut par toutes les sondes', 'is_default')}</div>`)}
          ${card('Événements & rôles à pinger', `<div class="stack" style="gap:10px">${Object.entries(E).map(([k, e]) => { const ev = h.events[k] || { on: false, roles: [] }; return `<div class="stack" style="gap:6px;padding-bottom:10px;border-bottom:1px solid var(--line)">
            <div class="row"><button type="button" class="toggle ${ev.on ? 'on' : ''}" data-evon="${k}" aria-pressed="${!!ev.on}"><span class="tr"></span>${esc(e.label)}</button><span class="grow"></span><span style="width:10px;height:10px;border-radius:2px;background:#${e.color.toString(16).padStart(6, '0')}"></span></div>
            ${ev.on && h.kind === 'discord' ? `<div class="row" style="gap:6px">${(ev.roles || []).map((r, i) => `<span class="chip role on">@${esc(r.name || r.id || r)}<button type="button" data-evdel="${k}:${i}" style="background:none;border:0;color:inherit;cursor:pointer;padding:0 0 0 4px" aria-label="Retirer">✕</button></span>`).join('')}<button type="button" class="chip" data-evadd="${k}">+ rôle</button></div>` : ''}</div>`; }).join('')}</div>
            <p class="hint" style="margin:0">Les mentions sont placées dans le message, hors de l'embed (sinon Discord ne notifie pas). <code>allowed_mentions</code> est limité aux rôles choisis.</p>`)}
          ${card('Anti-spam', `<div class="f2">${inp(h, 'Délai min. entre 2 messages identiques (s)', 'min_delay_s', { type: 'number', min: 0, hint: 'Par sonde et par événement.' })}${inp(h, 'Regrouper au-delà de N événements / minute', 'group_threshold', { type: 'number', min: 0, hint: '0 = jamais regrouper.' })}</div>`)}
        </div><div class="aside" style="flex-basis:460px;position:sticky;top:20px">
          <div class="row" style="justify-content:space-between"><div class="seg" style="flex-wrap:wrap">${[...Object.keys(E), 'recap'].map((k) => `<button type="button" data-ev="${k}" class="${this.ev === k ? 'on' : ''}"><span style="display:inline-block;width:8px;height:8px;border-radius:50%;margin-right:5px;background:#${((E[k] || { color: 0xA1A1AA }).color).toString(16).padStart(6, '0')}"></span>${{ down: 'Panne', update: 'MAJ', resolved: 'Résolu', maintenance: 'Maint.', restart: 'Restart', degraded: 'Dégradé', cert: 'SSL', recap: 'Récap' }[k] || k}</button>`).join('')}</div>
            <div class="seg"><button type="button" data-v="preview" class="${this.view === 'preview' ? 'on' : ''}">Aperçu</button><button type="button" data-v="json" class="${this.view === 'json' ? 'on' : ''}">JSON</button></div></div>
          <div id="pv"><div class="row dim"><span class="spin"></span></div></div></div></div>`;
      const root = $view();
      root.oninput = root.onchange = (e) => {
        const el = e.target.closest('[data-k]'); if (!el) return;
        let v = el.type === 'checkbox' ? el.checked : el.value; if (el.dataset.type === 'num') v = v === '' ? null : Number(v);
        setK(h, el.dataset.k, v);
        if (e.type === 'change' && el.dataset.k === 'kind') return this.draw();
        clearTimeout(this.pt); this.pt = setTimeout(() => this.preview(), 300);
      };
      root.onclick = (e) => this.click(e);
      this.preview();
    },
    async preview() {
      const el = document.getElementById('pv'); if (!el) return;
      let p;
      try { p = await api('POST', '/api/webhooks/preview', { hook: this.h, event: this.ev }); } catch (x) { el.innerHTML = `<div class="empty">${esc(x.message)}</div>`; return; }
      if (this.view === 'json' || this.h.kind === 'http') { el.innerHTML = `<pre class="console out" style="margin:0;white-space:pre-wrap;max-height:620px">${esc(JSON.stringify(p, null, 2))}</pre>`; return; }
      const e = (p.embeds || [])[0] || {};
      const roleName = (id) => { const r = Object.values(this.h.events).flatMap((x) => x.roles || []).find((x) => (x.id || x) === id); return r && r.name ? r.name : id; };
      const rel = (ms) => { const d = Math.round((ms - Date.now()) / 1000); const a = Math.abs(d); const [n, u] = a < 60 ? [a, 'seconde'] : a < 3600 ? [Math.round(a / 60), 'minute'] : a < 86400 ? [Math.round(a / 3600), 'heure'] : [Math.round(a / 86400), 'jour']; const t = `${n} ${u}${n > 1 ? 's' : ''}`; return d < 0 ? `il y a ${t}` : `dans ${t}`; };
      const tsf = (sec, f) => { const ms = sec * 1000; const dt = new Date(ms); return f === 'R' ? rel(ms) : f === 't' ? dt.toLocaleTimeString(PHX.fmt.lang === 'fr' ? 'fr-FR' : 'en-US', { hour: '2-digit', minute: '2-digit' }) : dt.toLocaleString(PHX.fmt.lang === 'fr' ? 'fr-FR' : 'en-US', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' }); };
      const inline = (s) => esc(s || '').replace(/&lt;t:(\d+):([a-zA-Z])&gt;/g, (m, n, f) => `<span class="tsd">${esc(tsf(+n, f))}</span>`)
        .replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
        .replace(/&lt;@&amp;(\d+)&gt;/g, (m, id) => `<span class="mention">@${esc(roleName(id))}</span>`).replace(/@(everyone|here)/g, '<span class="mention">@$1</span>');
      const md = (s) => { const out = []; let q = []; const flush = () => { if (q.length) { out.push(`<div class="q">${q.join('<br>')}</div>`); q = []; } };
        String(s || '').split('\n').forEach((l) => { if (/^> /.test(l)) q.push(inline(l.slice(2))); else { flush(); out.push(l ? `<div>${inline(l)}</div>` : '<div style="height:8px"></div>'); } }); flush(); return out.join(''); };
      const logo = A.settings.logo_url || '/assets/wh/logo.png';
      const img = (u, css) => `<img src="${esc(u)}" alt="" style="${css}">`;
      el.innerHTML = `<div class="dc"><div class="row" style="flex-wrap:nowrap;align-items:flex-start;gap:14px">
        <span style="width:40px;height:40px;border-radius:50%;flex:none;overflow:hidden">${img(p.avatar_url || logo, 'width:100%;height:100%;object-fit:cover')}</span>
        <div style="min-width:0;flex:1"><div class="row" style="gap:6px"><b style="color:#F2F3F5">${esc(p.username || 'Phénix Monitoring')}</b><span style="font-size:10px;padding:1px 5px;border-radius:3px;background:#5865F2;color:#fff;font-weight:600">APP</span><span style="font-size:12px;color:#949BA4">Aujourd'hui à ${fmt.time(Date.now())}</span></div>
        <div style="color:#DBDEE1;font-size:15px;margin-top:2px;line-height:1.4">${inline(p.content)}</div>
        ${e.title || e.description ? `<div class="emb"><span style="width:4px;flex:none;background:#${(e.color || 0).toString(16).padStart(6, '0')}"></span><div style="padding:12px 16px 14px 12px;min-width:0;flex:1">
          <div class="row" style="flex-wrap:nowrap;align-items:flex-start;gap:16px"><div style="min-width:0;flex:1">
          ${e.author ? `<div class="row" style="gap:8px;flex-wrap:nowrap">${img(logo, 'width:22px;height:22px;border-radius:50%')}<span style="font-size:13px;font-weight:600;color:#F2F3F5">${esc(e.author.name)}</span></div>` : ''}
          ${e.title ? `<div style="margin-top:6px;font-weight:700;font-size:16px;color:${e.url ? '#00A8FC' : '#F2F3F5'}">${esc(e.title)}</div>` : ''}
          ${e.description ? `<div style="margin-top:6px;font-size:14px;color:#DBDEE1;line-height:1.45">${md(e.description)}</div>` : ''}</div>
          ${img(`/assets/wh/${p._icon || 'recap'}.png`, 'width:72px;height:72px;border-radius:8px;flex:none')}</div>
          ${(e.fields || []).length ? `<div style="display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px 14px;margin-top:10px">${e.fields.map((f) => `<div class="fld"><b>${esc(f.name)}</b><span>${inline(f.value)}</span></div>`).join('')}</div>` : ''}
          ${e.footer ? `<div class="row" style="margin-top:12px;gap:8px;font-size:12px;color:#B5BAC1">${img(logo, 'width:18px;height:18px;border-radius:50%')}${esc(e.footer.text)}${e.timestamp ? ` • Aujourd’hui à ${fmt.time(Date.parse(e.timestamp))}` : ''}</div>` : ''}</div></div>` : ''}
        </div></div></div>
        ${p._images ? '' : `<p class="hint" style="margin:10px 0 0;color:var(--warn)">Logo et icônes non envoyés à Discord : PUBLIC_URL (${esc(p._public_url)}) n’est pas accessible depuis Internet. Mettez l’adresse publique du panel dans .env pour les afficher.</p>`}
        <p class="hint" style="margin:10px 0 0">allowed_mentions : <code>${esc(JSON.stringify(p.allowed_mentions || {}))}</code></p>`;
    },
    async click(e) {
      const b = e.target.closest('button'); if (!b) return; const h = this.h;
      try {
        if (b.dataset.ev) { this.ev = b.dataset.ev; return this.draw(); }
        if (b.dataset.v) { this.view = b.dataset.v; return this.draw(); }
        if (b.dataset.evon) { const k = b.dataset.evon; h.events[k] = { ...(h.events[k] || { roles: [] }), on: !(h.events[k] || {}).on }; return this.draw(); }
        if (b.dataset.evdel) { const [k, i] = b.dataset.evdel.split(':'); h.events[k].roles.splice(+i, 1); return this.draw(); }
        if (b.dataset.fld) { const f = b.dataset.fld; h.fields = h.fields.includes(f) ? h.fields.filter((x) => x !== f) : this.meta.fields.filter((x) => x === f || h.fields.includes(x)); return this.draw(); }
        if (b.dataset.evadd) {
          const k = b.dataset.evadd;
          return A.modal(`<h2 style="margin:0;font-size:17px">Ajouter un rôle à pinger · ${esc(this.meta.events[k].label)}</h2><div class="f2"><label class="field">Nom (affichage)<input class="in" name="n" placeholder="Staff"></label><label class="field">ID du rôle<input class="in code" name="i" placeholder="123456789012345678"></label></div>
            <p class="hint" style="margin:0">Ou « everyone » / « here ». Discord → Paramètres du serveur → Rôles → clic droit → Copier l'identifiant (mode développeur).</p><div class="row" style="justify-content:flex-end"><button class="btn" data-close>Annuler</button><button class="btn primary" data-go>Ajouter</button></div>`, (m, close) => {
            m.querySelector('[data-go]').onclick = () => {
              const id = m.querySelector('[name=i]').value.trim(); const name = m.querySelector('[name=n]').value.trim();
              if (!/^\d{5,25}$/.test(id) && !['everyone', 'here'].includes(id)) return toast('ID de rôle invalide', 'err');
              h.events[k].roles = [...(h.events[k].roles || []), { id, name: name || id }]; close(); this.draw();
            };
          });
        }
        if (b.dataset.save !== undefined) {
          const r = this.id ? await api('PUT', `/api/webhooks/${this.id}`, h) : await api('POST', '/api/webhooks', h);
          toast('Webhook enregistré', 'ok'); if (!this.id) A.go(`#/webhooks/${r.id}`); else { this.h = r; this.draw(); }
        }
        if (b.dataset.test !== undefined) { b.disabled = true; const r = await api('POST', `/api/webhooks/${this.id}/test`, { event: this.ev }); b.disabled = false; toast(r.ok ? 'Message de test envoyé' : `Échec : ${r.error || r.status}`, r.ok ? 'ok' : 'err'); }
        if (b.dataset.del !== undefined && await A.confirm('Supprimer ce webhook ?')) { await api('DELETE', `/api/webhooks/${this.id}`); A.go('#/webhooks'); }
      } catch (x) { toast(x.message, 'err'); b.disabled = false; }
    },
  };
})();
