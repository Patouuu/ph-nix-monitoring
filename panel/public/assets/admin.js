/* Phénix admin SPA — core, overview, probes list, probe detail, incidents, users */
(function () {
  const { esc, api, toast, fmt, STATUS, STATES, st, logoMark, timeline } = PHX;
  const A = window.A = { views: {}, me: null, settings: {}, probes: [], groups: [], agents: [], perms: {}, sock: null, live: {} };
  const $view = () => document.getElementById('view');
  const can = (p) => A.me && (A.me.role === 'superadmin' || A.me.role === 'admin' || A.me.permissions.includes(p));
  A.can = can;

  A.TYPES = [
    ['Général', [['http', 'HTTP(s)'], ['keyword', 'HTTP(s) – Mot-clé'], ['json', 'HTTP(s) – Requête JSON'], ['tcp', 'Port TCP'], ['ping', 'Ping'], ['dns', 'DNS'], ['websocket', 'WebSocket Upgrade'], ['sftp', 'SFTP / SSH'], ['grpc', 'gRPC (health check)']]],
    ['Multi-régions', [['globalping', 'Globalping (ping / HTTP / DNS)']]],
    ['Machine (agent)', [['docker', 'Conteneur Docker'], ['pm2', 'Processus PM2'], ['systemd', 'Service Systemd'], ['custom', 'Commande personnalisée']]],
    ['Bots & apps', [['discord', 'Bot Discord (probe.js)'], ['node', 'Application Node.js (probe.js)']]],
    ['Passif', [['push', 'Push (HTTP)'], ['manual', 'Manuel']]],
    ['Spécifique', [['smtp', 'SMTP'], ['snmp', 'SNMP v2c'], ['ntp', 'NTP'], ['mqtt', 'MQTT'], ['rabbitmq', 'RabbitMQ (AMQP)'], ['kafka', 'Kafka'], ['radius', 'RADIUS']]],
    ['Bases de données', [['mysql', 'MySQL / MariaDB'], ['postgres', 'PostgreSQL'], ['redis', 'Redis'], ['mongodb', 'MongoDB'], ['mssql', 'SQL Server'], ['oracle', 'Oracle']]],
    ['Serveurs de jeu', [['gamedig', 'GameDig'], ['steam', 'Serveur Steam'], ['rcon', 'RCON'], ['gameprobe', 'game-probe (Push)'], ['hosted', 'Serveur hébergé (Pterodactyl / Pelican)']]],
    ['Spécial', [['group', 'Groupe de sondes']]],
  ];
  A.typeLabel = (t) => { for (const [, items] of A.TYPES) for (const [k, n] of items) if (k === t) return n; return t; };
  A.typeGroup = (t) => (A.TYPES.find(([, items]) => items.some(([k]) => k === t)) || ['?'])[0];
  A.target = (p) => { const c = p.config || {}; if (p.type === 'hosted') { const tg = p.agent_target || {}; return tg.server_name || tg.server || '?'; } if (p.type === 'globalping') return `${c.target || '?'} · ${c.gp_locations || 'monde'}`; if (p.type === 'kafka' && c.brokers) return c.brokers; return c.url || (c.host ? `${c.host}${c.port || c.rcon_port ? ':' + (c.port || c.rcon_port) : ''}` : c.target || (['discord', 'node'].includes(p.type) ? 'WebSocket' : ['push', 'gameprobe'].includes(p.type) ? 'push' : '—')); };
  A.interval = (p) => (['discord', 'node'].includes(p.type) ? 'continu' : p.type === 'manual' ? '—' : `${p.interval_s} s`);

  // ---------- shell ----------
  function nav(route) {
    const open = A.counts || {};
    const items = [
      ['#/', 'Vue d’ensemble', '', 'probes.view'],
      ['#/probes', 'Sondes', `<span class="dim small">${A.probes.length || ''}</span>`, 'probes.view'],
      ['#/hosts', 'Hébergeurs', `<span class="dim small">${(A.hosts || []).length || ''}</span>`, () => A.canHosts && A.canHosts()],
      ['#/incidents', 'Incidents & maintenances', open.incidents ? `<span class="cnt" style="background:rgba(245,184,65,.15);color:var(--warn)">${open.incidents}</span>` : '', 'probes.view'],
      ['#/webhooks', 'Webhooks', '', 'webhooks.manage'],
      ['#/users', 'Utilisateurs', '', 'users.manage'],
      ['#/labels', 'Étiquettes & pages', '', () => can('probes.view') || can('status.edit') || can('users.manage')],
      ['#/settings', 'Paramètres', '', null],
      ['#/wiki', 'Wiki', '', null],
    ];
    document.getElementById('nav').innerHTML = items.filter((i) => !i[3] || (typeof i[3] === 'function' ? i[3]() : can(i[3]))).map(([h, n, extra]) => {
      const on = h === '#/' ? route === '' : route.startsWith(h.slice(2));
      return `<a href="${h}" class="${on ? 'on' : ''}">${n}${extra}</a>`;
    }).join('') + '<a href="/" target="_blank" rel="noopener">Page publique ↗</a>';
  }

  // Sidebar brand + tab icon, redrawn when the logo or the settings change.
  A.drawBrand = () => {
    const s = A.settings; const named = !s.logo_url || s.logo_show_name !== false;
    document.getElementById('brand').innerHTML = `${logoMark(s.logo_url, 26, named ? '' : s.site_name)}${named ? `<span style="font-weight:600;letter-spacing:-.02em">${esc(s.site_name)}</span>` : ''}`;
    PHX.applyFavicon(s.logo_url && s.logo_favicon !== false ? s.logo_url : null);
  };

  async function boot() {
    const s = await api('GET', '/api/auth/state');
    if (!s.user) { location.href = '/login'; return; }
    A.me = s.user; A.perms = s.permissions;
    const set = await api('GET', '/api/settings'); A.settings = set.settings; A.env = set.env;
    PHX.applyAccent(A.settings.accent);
    A.drawBrand();
    document.getElementById('credit').innerHTML = PHX.creditSide();
    document.getElementById('me').innerHTML = `<span style="width:30px;height:30px;border-radius:50%;background:var(--line-2);display:grid;place-items:center;font-size:12px;font-weight:600">${esc(A.me.username[0].toUpperCase())}</span>
      <div class="grow small"><div style="font-weight:500">${esc(A.me.username)}</div><div class="dim tiny">${{ superadmin: 'Super-admin', admin: 'Admin', user: 'Utilisateur' }[A.me.role]}</div></div>
      <button class="btn ghost sm" id="logout" aria-label="Se déconnecter">Sortir</button>`;
    document.getElementById('logout').onclick = async () => { await api('POST', '/api/auth/logout'); location.href = '/login'; };
    await A.refreshCommon();
    A.sock = PHX.ws('client', onWs);
    window.addEventListener('hashchange', route);
    route();
  }

  A.refreshCommon = async () => {
    const tasks = [api('GET', '/api/groups').then((g) => { A.groups = g; }), api('GET', '/api/agents').then((a) => { A.agents = a; })];
    if (can('probes.view')) tasks.push(api('GET', '/api/tags').then((t) => { A.tags = t; }));
    if (A.canHosts && A.canHosts()) tasks.push(api('GET', '/api/hosts').then((h) => { A.hosts = h; }));
    if (can('probes.view')) tasks.push(api('GET', '/api/probes').then((p) => { A.probes = p; }), api('GET', '/api/overview').then((o) => { A.counts = { incidents: o.incidents.length }; }));
    await Promise.all(tasks.map((t) => t.catch(() => {})));
  };

  let current = null;
  async function route() {
    const h = location.hash.replace(/^#\/?/, '');
    const parts = h.split('?')[0].split('/').filter(Boolean); // "probes/new?host=…": the form reads the query itself
    nav(h);
    if (current && current.leave) current.leave();
    const key = parts[0] || 'overview';
    let view = A.views[key];
    if (parts[0] === 'probes' && parts[1] === 'new') view = A.views.probeForm;
    else if (parts[0] === 'probes' && parts[2] === 'edit') view = A.views.probeForm;
    else if (parts[0] === 'probes' && parts[1]) view = A.views.probe;
    else if (parts[0] === 'incidents' && parts[1]) view = A.views.incident;
    else if (parts[0] === 'webhooks' && parts[1]) view = A.views.webhookForm;
    if (!view) view = A.views.overview;
    current = view; A.cur = view;
    window.scrollTo(0, 0);
    try { await view.render(parts); } catch (e) { $view().innerHTML = `<div class="empty">${esc(e.message)}</div>`; }
  }
  A.go = (h) => { if (location.hash === h) route(); else location.hash = h; };
  A.rerender = () => route();

  function onWs(m) {
    if (m.t === 'reload') { location.reload(); return; } // panel language changed
    if (m.t === 'probe') {
      const i = A.probes.findIndex((p) => p.id === m.probe.id);
      if (i >= 0) Object.assign(A.probes[i], m.probe);
      A.live[m.probe.id] = m.probe;
    }
    if (current && current.onWs) current.onWs(m);
  }

  // ---------- tags ----------
  // Colour chosen in Étiquettes & pages → Étiquettes, else a stable colour from the palette (same name = same colour).
  A.TAG_PALETTE = [['Orange', '#FF6A3D'], ['Rouge', '#F2555A'], ['Rose', '#F472B6'], ['Violet', '#A78BFA'], ['Bleu', '#5B9DFF'], ['Cyan', '#22D3EE'], ['Vert', '#3DD68C'], ['Jaune', '#F5B841'], ['Marron', '#B08968'], ['Gris', '#A1A1AA']];
  A.tags = [];
  A.tagColor = (name) => {
    const t = (A.tags || []).find((x) => x.name === name);
    if (t && t.color) return t.color;
    let h = 0; for (const ch of String(name)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return A.TAG_PALETTE[h % A.TAG_PALETTE.length][1];
  };
  A.tagChip = (name, extra = '') => `<span class="tagc"${extra}><span class="d" style="background:${esc(A.tagColor(name))}"></span>${esc(name)}</span>`;
  // Text colour that stays readable on a solid tag colour.
  A.onColor = (hex) => { const n = parseInt(String(hex).slice(1), 16); const l = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255; return l > 0.55 ? '#09090B' : '#FAFAFA'; };
  // Mute in force on a probe (see src/mute.js), or null.
  A.muted = (p) => { const m = p && p.notifications && p.notifications.mute; return m && m.on && (!m.until || m.until > Date.now()) ? m : null; };
  A.muteLabel = (m) => (m.until ? `Muet jusqu’au ${fmt.dayTime(m.until)}` : 'Muet jusqu’à réactivation');
  A.muteIcon = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true"><path d="M11 5L6 9H2v6h4l5 4V5z"/><path d="M23 9l-6 6M17 9l6 6"/></svg>';
  A.muteBadge = (p) => { const m = A.muted(p); return m ? `<span class="tag" title="${esc(A.muteLabel(m))}${m.reason ? ` · ${esc(m.reason)}` : ''}" style="gap:4px;align-items:center">${A.muteIcon}Muet</span>` : ''; };

  // ---------- shared bits ----------
  A.statusPill = (s) => `<span class="pill st-pill ${st(s)}">● ${STATUS[s] || s}</span>`;
  A.modal = (html, onMount) => {
    const bg = document.createElement('div'); bg.className = 'modal-bg';
    bg.innerHTML = `<div class="modal card pad stack" role="dialog" aria-modal="true">${html}</div>`;
    document.body.appendChild(bg);
    const close = () => bg.remove();
    bg.addEventListener('click', (e) => { if (e.target === bg || e.target.closest('[data-close]')) close(); });
    document.addEventListener('keydown', function k(e) { if (e.key === 'Escape') { close(); document.removeEventListener('keydown', k); } });
    if (onMount) onMount(bg.querySelector('.modal'), close);
    const f = bg.querySelector('input,textarea,select'); if (f) f.focus();
    return close;
  };
  A.confirm = (msg) => new Promise((res) => {
    A.modal(`<h2 style="margin:0;font-size:17px">Confirmer</h2><p class="muted" style="margin:0">${esc(msg)}</p><div class="row" style="justify-content:flex-end"><button class="btn" data-close>Annuler</button><button class="btn primary" data-ok>Confirmer</button></div>`,
      (m, close) => { m.querySelector('[data-ok]').onclick = () => { close(); res(true); }; m.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => res(false))); });
  });
  // Small dialogs of the bulk actions. Each resolves with the answer, or null if cancelled.
  const ask = (html, read) => new Promise((res) => {
    let done = false; const finish = (v) => { if (!done) { done = true; res(v); } };
    A.modal(`${html}<div class="row" style="justify-content:flex-end"><button class="btn" data-close>Annuler</button><button class="btn primary" data-go>Valider</button></div>`, (m, close) => {
      const go = () => { const v = read(m); if (v === undefined) return; close(); finish(v); };
      m.querySelector('[data-go]').onclick = go;
      m.addEventListener('click', (e) => { const c = e.target.closest('[data-pick]'); if (c) { const i = m.querySelector('[name=tag]'); i.value = c.dataset.pick; i.focus(); } });
      m.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target.tagName === 'INPUT') { e.preventDefault(); go(); } });
      m.closest('.modal-bg').addEventListener('click', (e) => { if (e.target.classList.contains('modal-bg') || e.target.closest('[data-close]')) finish(null); });
    });
  });
  A.askTag = (title, names, allowNew) => ask(`<h2 style="margin:0;font-size:17px">${esc(title)}</h2>
    <label class="field">Étiquette<input class="in" name="tag" maxlength="30" list="tagdl" placeholder="${allowNew ? 'ex. prod, client-x, interne' : 'Choisir ci-dessous'}" autocomplete="off"></label>
    <datalist id="tagdl">${names.map((t) => `<option value="${esc(t)}">`).join('')}</datalist>
    ${names.length ? `<div class="row" style="gap:6px">${names.map((t) => `<button type="button" class="tagf" data-pick="${esc(t)}"><span class="d" style="background:${esc(A.tagColor(t))}"></span>${esc(t)}</button>`).join('')}</div>` : ''}`,
  (m) => { const v = m.querySelector('[name=tag]').value.trim(); if (!v) { m.querySelector('[name=tag]').focus(); return undefined; } if (!allowNew && !names.includes(v)) { toast('Choisissez une étiquette de la liste', 'err'); return undefined; } return v; });
  A.MUTE_DURS = [['1h', '1 heure'], ['24h', '24 heures'], ['7j', '7 jours'], ['inf', 'Jusqu’à réactivation']];
  A.askMute = (n) => ask(`<h2 style="margin:0;font-size:17px">Rendre ${n} sonde(s) muette(s)</h2>
    <p class="hint" style="margin:0">Elles continuent de tester et d’enregistrer, mais n’envoient plus aucune alerte.</p>
    <label class="field">Durée<select class="in" name="dur">${A.MUTE_DURS.map(([k, l]) => `<option value="${k}">${l}</option>`).join('')}</select></label>
    <label class="field">Raison (facultatif, visible dans le panel)<input class="in" name="reason" maxlength="200" placeholder="ex. Migration du serveur en cours"></label>`,
  (m) => ({ dur: m.querySelector('[name=dur]').value, reason: m.querySelector('[name=reason]').value.trim() }));
  A.askMaint = (n) => ask(`<h2 style="margin:0;font-size:17px">Maintenance immédiate · ${n} sonde(s)</h2>
    <p class="hint" style="margin:0">Démarre tout de suite, sans annonce. Aucun incident n’est ouvert pendant la fenêtre.</p>
    <label class="field">Titre<input class="in" name="title" maxlength="255" value="Maintenance"></label>
    <label class="field">Durée<select class="in" name="minutes">${[[30, '30 minutes'], [60, '1 heure'], [120, '2 heures'], [240, '4 heures'], [1440, '24 heures']].map(([k, l]) => `<option value="${k}"${k === 60 ? ' selected' : ''}>${l}</option>`).join('')}</select></label>`,
  (m) => ({ title: m.querySelector('[name=title]').value.trim() || 'Maintenance', minutes: +m.querySelector('[name=minutes]').value }));
  // Create (no arg) or edit a group. Resolves with the group, or null if cancelled.
  A.groupModal = (g) => new Promise((res) => {
    let done = false; const finish = (v) => { if (!done) { done = true; res(v); } };
    A.modal(`<h2 style="margin:0;font-size:17px">${g ? 'Modifier le groupe' : 'Nouveau groupe'}</h2>
      <label class="field">Nom<input class="in" name="gname" maxlength="120" required value="${g ? esc(g.name) : ''}" placeholder="ex. Jeux, Bots Discord, Sites web…"></label>
      <label class="ck"><input type="checkbox" name="gpublic" ${!g || Number(g.public) !== 0 ? 'checked' : ''}><span>Visible sur la page publique<span class="hint" style="display:block">Décoché : groupe privé, ses sondes ne sont visibles que dans le panel et par les admins.</span></span></label>
      <label class="ck"><input type="checkbox" name="gcol" ${g && g.collapsed ? 'checked' : ''}><span>Replié par défaut sur la page publique</span></label>
      <div class="row" style="justify-content:flex-end"><button class="btn" data-close>Annuler</button><button class="btn primary" data-go>${g ? 'Enregistrer' : 'Créer le groupe'}</button></div>`, (m, close) => {
      const inp = m.querySelector('[name=gname]');
      const go = async () => {
        const name = inp.value.trim(); if (!name) { inp.focus(); return; }
        const body = { name, public: m.querySelector('[name=gpublic]').checked, collapsed: m.querySelector('[name=gcol]').checked };
        try {
          const out = g ? (await api('PUT', `/api/groups/${g.id}`, body), { ...g, ...body }) : await api('POST', '/api/groups', body);
          await A.refreshCommon(); close(); finish(out);
        } catch (x) { toast(x.message, 'err'); }
      };
      m.querySelector('[data-go]').onclick = go;
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); go(); } });
      m.closest('.modal-bg').addEventListener('click', (e) => { if (e.target.classList.contains('modal-bg') || e.target.closest('[data-close]')) finish(null); });
    });
  });
  A.copy = async (txt) => { try { await navigator.clipboard.writeText(txt); toast('Copié dans le presse-papiers', 'ok'); } catch { toast('Copie impossible', 'err'); } };

  // ======================= Overview =======================
  A.views.overview = {
    async render() {
      const o = await api('GET', '/api/overview');
      A.counts = { incidents: o.incidents.length }; nav('');
      const c = o.counts;
      const kpi = (l, v, col) => `<div class="card kpi"><div class="k">${l}</div><div class="v" style="color:${col || 'var(--text)'}">${v}</div></div>`;
      const top = A.probes.slice().sort((a, b) => ({ down: 0, degraded: 1, maintenance: 2 }[a.status] ?? 3) - ({ down: 0, degraded: 1, maintenance: 2 }[b.status] ?? 3)).slice(0, 8);
      $view().innerHTML = `
        <div class="page-h"><div><h1>Vue d'ensemble</h1><p class="small dim" style="margin:4px 0 0"><span style="color:var(--ok)">●</span> Temps réel connecté</p></div>
          <div class="row">${can('maintenance.manage') ? '<a class="btn" href="#/incidents">Planifier une maintenance</a>' : ''}${can('probes.manage') ? '<a class="btn primary" href="#/probes/new">+ Nouvelle sonde</a>' : ''}</div></div>
        <section class="grid" style="--min:170px">${kpi('Opérationnels', c.up, 'var(--ok)')}${kpi('Dégradés', c.degraded, 'var(--warn)')}${kpi('Hors ligne', c.down, 'var(--down)')}${kpi('Agents connectés', `${o.agents.online}/${o.agents.total}`)}${kpi('Uptime moyen 30 j', fmt.pct(o.uptime30))}</section>
        <section class="row" style="gap:12px;align-items:stretch">
          ${!o.incidents.length ? `<div class="card pad row" style="flex:1 1 340px;gap:12px"><span style="width:8px;height:8px;border-radius:50%;background:var(--ok)"></span><div class="grow"><div style="font-weight:500">Aucun incident en cours</div><div class="small dim" style="margin-top:2px">Une panne ouvre automatiquement un incident.</div></div>${can('incidents.manage') ? '<button class="btn sm" data-declare>Déclarer</button>' : ''}<a class="btn sm ghost" href="#/incidents">Historique</a></div>` : ''}
          ${!o.maintenances.length ? `<div class="card pad row" style="flex:1 1 340px;gap:12px"><span style="width:8px;height:8px;border-radius:50%;background:var(--maint)"></span><div class="grow"><div style="font-weight:500">Aucune maintenance planifiée</div><div class="small dim" style="margin-top:2px">Les maintenances en cours et à venir s'affichent ici.</div></div>${can('maintenance.manage') ? '<a class="btn sm" href="#/incidents">Planifier</a>' : ''}</div>` : ''}
          ${o.incidents.map((i) => `<a href="#/incidents/${i.id}" class="card pad" style="flex:1 1 340px;text-decoration:none;color:inherit;border-color:rgba(245,184,65,.3)">
            <div class="row"><span class="pill" style="background:rgba(245,184,65,.12);color:var(--warn)">${(STATES[i.state] || [i.state])[0]}</span><span class="small dim">${esc(i.ref)} · ${i.auto_opened ? 'ouvert auto' : 'déclaré'} · ${fmt.dur(Date.now() - i.started_at)}</span></div>
            <div style="margin-top:8px;font-weight:500">${esc(i.title)}</div><div class="small muted" style="margin-top:4px">${i.close_mode === 'auto' ? 'Clôture auto dès stabilité · message auto' : 'Clôture manuelle par un admin'}</div></a>`).join('')}
          ${o.maintenances.map((m) => { const done = m.steps.filter((x) => x.done).length; const pct = m.steps.length ? Math.round((done / m.steps.length) * 100) : null; return `<a href="#/incidents" class="card pad" style="flex:1 1 340px;text-decoration:none;color:inherit;border-color:rgba(91,157,255,.3)">
            <div class="row"><span class="pill" style="background:rgba(91,157,255,.12);color:var(--maint-2)">Maintenance ${m.status === 'active' ? 'en cours' : 'planifiée'}</span><span class="small dim">${fmt.dayTime(m.starts_at)} → ${fmt.time(m.ends_at)}</span></div>
            <div style="margin-top:8px;font-weight:500">${esc(m.title)}</div>${pct !== null ? `<div style="margin-top:10px;height:4px;border-radius:2px;background:var(--line-2)"><div style="width:${pct}%;height:100%;border-radius:2px;background:var(--maint)"></div></div>` : ''}</a>`; }).join('')}</section>
        <div class="cols"><section class="main card" style="overflow:hidden"><div class="row pad" style="border-bottom:1px solid var(--line);padding:14px 18px"><h2 style="margin:0;font-size:15px">Sondes</h2><span class="grow"></span><a href="#/probes" class="small">Tout voir →</a></div>
          ${top.length ? `<div class="tw"><table class="t" style="min-width:600px"><thead><tr><th scope="col" style="width:34%">Sonde</th><th scope="col" style="width:22%">Type</th><th scope="col" style="width:18%">Statut</th><th scope="col" style="width:12%">Latence</th><th scope="col" style="width:14%">24 h</th></tr></thead><tbody>
            ${top.map((p) => `<tr><th scope="row"><a href="#/probes/${p.id}">${esc(p.name)}</a></th><td class="muted">${esc(A.typeLabel(p.type))}</td><td class="${st(p.status)} st-text">● ${STATUS[p.status] || p.status}</td><td class="mono">${fmt.ms(p.last_latency)}</td><td class="mono">${fmt.pct(p.uptime_24h, 1)}</td></tr>`).join('')}</tbody></table></div>`
            : `<div class="empty" style="margin:16px">Aucune sonde. ${can('probes.manage') ? '<a href="#/probes/new">Créer la première</a>' : ''}</div>`}</section>
          <section class="aside card pad stack" style="gap:10px"><h2 style="margin:0;font-size:15px">Événements récents</h2>
            ${o.events.length ? o.events.map((e) => `<div class="row small" style="flex-wrap:nowrap;align-items:flex-start"><span class="mono dim">${fmt.time(e.ts)}</span><span style="color:${e.level === 'error' ? 'var(--down)' : e.level === 'warn' ? 'var(--warn)' : 'var(--text-2)'}">${esc(e.message)}</span></div>`).join('') : '<p class="dim small" style="margin:0">Rien pour l’instant.</p>'}</section></div>`;
    },
    onWs(m) { if (m.t === 'incident' || m.t === 'maintenance') { clearTimeout(this.t); this.t = setTimeout(() => { if (A.cur === this) A.rerender(); }, 800); } },
  };
  document.addEventListener('click', (e) => { if (A.cur === A.views.overview && e.target.closest('[data-declare]')) A.declareIncident(null); });

  // ======================= Probes list =======================
  A.views.probes = {
    f: 'all', q: '', tf: [], sel: new Set(),
    async render() {
      A.probes = await api('GET', '/api/probes');
      nav('probes'); this.draw();
    },
    closed: new Set(),
    draw() {
      const F = [['all', `Toutes · ${A.probes.length}`], ...A.groups.map((g) => [`g${g.id}`, g.name]), ['none', 'Sans groupe'], ['bad', 'En panne'], ['paused', 'En pause'], ...(A.probes.some((p) => A.muted(p)) ? [['muted', 'Muettes']] : [])];
      const q = this.q.toLowerCase();
      const known = (p) => A.groups.some((x) => x.id === p.group_id);
      // Tags: every tag clicked must be on the probe (prod + client-x = probes that have both).
      const tagsUsed = (A.tags || []).filter((t) => t.count > 0);
      this.tf = this.tf.filter((t) => tagsUsed.some((x) => x.name === t));
      const rows = A.probes.filter((p) => (this.f === 'all' || (this.f === 'bad' ? ['down', 'degraded'].includes(p.status) : this.f === 'paused' ? !p.active : this.f === 'none' ? !known(p) : this.f === 'muted' ? !!A.muted(p) : `g${p.group_id}` === this.f))
        && this.tf.every((t) => (p.tags || []).includes(t))
        && (!q || `${p.name} ${A.target(p)} ${(p.tags || []).join(' ')} ${p.type}`.toLowerCase().includes(q)));
      const showEmpty = this.f === 'all' && !q && !this.tf.length;
      const ids = new Set(A.probes.map((p) => p.id));
      [...this.sel].forEach((id) => { if (!ids.has(id)) this.sel.delete(id); });
      const groups = [...A.groups.map((g, i) => ({ ...g, idx: i })), { id: null, name: A.groups.length ? 'Sans groupe' : 'Sondes' }]
        .map((g) => ({ ...g, items: rows.filter((p) => (g.id === null ? !known(p) : p.group_id === g.id)) }))
        .filter((g) => g.items.length || (showEmpty && g.id !== null) || (this.f === `g${g.id}`));
      const c = (s) => A.probes.filter((p) => p.active && p.status === s).length;
      const m = can('probes.manage');
      const mg = m || can('status.edit');
      const moveSel = (p) => `<select class="in" style="padding:5px 8px;font-size:12px;width:auto;max-width:150px" data-move="${p.id}" aria-label="Déplacer ${esc(p.name)} dans un groupe"><option value="">Sans groupe</option>${A.groups.map((g) => `<option value="${g.id}" ${p.group_id === g.id ? 'selected' : ''}>${esc(g.name)}</option>`).join('')}</select>`;
      $view().innerHTML = `
        <div class="page-h"><div><h1>Sondes</h1><p class="small dim" style="margin:4px 0 0">${A.probes.length} sondes · ${A.groups.length} groupe${A.groups.length > 1 ? 's' : ''} · ${c('up')} opérationnelles · ${c('degraded')} dégradées · ${c('down')} hors ligne · ${c('maintenance')} en maintenance · ${A.probes.filter((p) => !p.active).length} en pause</p></div>
          <div class="row">${mg ? '<button class="btn" data-gnew>+ Nouveau groupe</button>' : ''}${m ? '<a class="btn primary" href="#/probes/new">+ Nouvelle sonde</a>' : ''}</div></div>
        <div class="row"><input class="in" style="flex:1 1 260px;max-width:420px" placeholder="Rechercher par nom, hôte, étiquette…" aria-label="Rechercher une sonde" value="${esc(this.q)}" id="pq">
          ${F.map(([k, n]) => `<button class="btn sm ${this.f === k ? '' : 'ghost'}" data-f="${k}" aria-pressed="${this.f === k}">${esc(n)}</button>`).join('')}</div>
        ${tagsUsed.length ? `<div class="row" style="gap:6px"><span class="k" style="margin-right:2px">Étiquettes</span>${tagsUsed.map((t) => { const on = this.tf.includes(t.name); return `<button class="tagf${on ? ' on' : ''}" data-tf="${esc(t.name)}" aria-pressed="${on}"><span class="d" style="background:${esc(A.tagColor(t.name))}"></span>${esc(t.name)}<span class="dim tiny">${t.count}</span></button>`; }).join('')}
          ${this.tf.length ? '<button class="btn sm ghost" data-tfclear>Effacer le filtre</button>' : ''}${can('probes.manage') ? '<a class="small" href="#/labels/tags" style="margin-left:4px">Couleurs…</a>' : ''}</div>` : ''}
        ${this.tf.length ? (() => { const ups = rows.map((p) => p.uptime_24h).filter((x) => x != null); const n = (s1) => rows.filter((p) => p.active && p.status === s1).length; return `<section class="grid" style="--min:150px">${[['Sondes affichées', rows.length, ''], ['En ligne', n('up'), 'var(--ok)'], ['Hors ligne', n('down'), 'var(--down)'], ['Uptime moyen 24 h', fmt.pct(ups.length ? ups.reduce((a, b) => a + b, 0) / ups.length : null), '']].map(([k, v, col]) => `<div class="card kpi" style="padding:12px 16px"><div class="k">${k}</div><div class="v" style="font-size:20px${col ? `;color:${col}` : ''}">${v}</div></div>`).join('')}</section>`; })() : ''}
        ${m && this.sel.size ? this.bulkBar() : ''}
        ${groups.length ? groups.map((g) => { const open = !this.closed.has(String(g.id)); const real = g.id !== null; return `<section class="card" style="overflow:hidden">
          <div class="row" style="padding:10px 12px 10px 8px;${open ? 'border-bottom:1px solid var(--line)' : ''}">
            <button class="btn ghost sm" data-gtoggle="${g.id}" aria-expanded="${open}" aria-label="${open ? 'Replier' : 'Déplier'} ${esc(g.name)}" style="padding:4px 8px">${open ? '▾' : '▸'}</button>
            <span style="font-weight:600">${esc(g.name)}</span><span class="k">${g.items.length} sonde${g.items.length > 1 ? 's' : ''}</span>
            ${real ? (Number(g.public) === 0 ? '<span class="pill" style="background:var(--surface-2);border:1px solid var(--line-2);color:var(--muted)">Privé · admin uniquement</span>' : '<span class="pill" style="background:rgba(61,214,140,.1);color:var(--ok)">Public</span>') : ''}
            <span class="grow"></span>
            ${real && mg ? `<button class="btn sm ghost" data-gpub="${g.id}">${Number(g.public) === 0 ? 'Rendre public' : 'Rendre privé'}</button><button class="btn sm ghost" data-gren="${g.id}">Renommer</button>
              <button class="btn sm ghost" data-gmove="${g.idx}:-1" ${g.idx === 0 ? 'disabled' : ''} aria-label="Monter ${esc(g.name)}">↑</button><button class="btn sm ghost" data-gmove="${g.idx}:1" ${g.idx === A.groups.length - 1 ? 'disabled' : ''} aria-label="Descendre ${esc(g.name)}">↓</button>
              <button class="btn sm ghost" data-gdel="${g.id}" aria-label="Supprimer ${esc(g.name)}" style="color:var(--down)">Supprimer</button>` : ''}
            ${m ? `<a class="btn sm" href="#/probes/new${real ? `?group=${g.id}` : ''}">+ Ajouter une sonde</a>` : ''}</div>
          ${open ? (g.items.length ? `<div class="tw"><table class="t" style="min-width:1010px"><thead><tr>${m ? `<th scope="col" style="width:3%"><input type="checkbox" class="cb" data-selall="${g.id}" ${g.items.every((p) => this.sel.has(p.id)) ? 'checked' : ''} aria-label="Tout sélectionner dans ${esc(g.name)}"></th>` : ''}<th scope="col" style="width:22%">Sonde</th><th scope="col" style="width:13%">Type</th><th scope="col" style="width:14%">Cible</th><th scope="col" style="width:7%">Intervalle</th><th scope="col" style="width:7%">Latence</th><th scope="col" style="width:7%">24 h</th><th scope="col" style="width:${m ? 27 : 30}%">Actions</th></tr></thead><tbody>
          ${g.items.map((p) => { const s = p.active ? p.status : 'paused'; return `<tr style="${p.active ? '' : 'opacity:.6'}${this.sel.has(p.id) ? ';background:rgba(255,106,61,.05)' : ''}">${m ? `<td><input type="checkbox" class="cb" data-sel="${p.id}" ${this.sel.has(p.id) ? 'checked' : ''} aria-label="Sélectionner ${esc(p.name)}"></td>` : ''}<th scope="row"><div class="row ${st(s)}" style="flex-wrap:nowrap"><span class="st-dot"></span><div><a href="#/probes/${p.id}">${esc(p.name)}</a><div class="small st-text">${STATUS[s] || s}${p.connected ? ' · connecté' : ''}</div>${(p.tags || []).length || A.muted(p) ? `<div class="row" style="gap:4px;margin-top:5px">${A.muteBadge(p)}${(p.tags || []).map((t) => A.tagChip(t)).join('')}</div>` : ''}</div></div></th>
            <td class="muted">${esc(A.typeLabel(p.type))}</td><td class="mono small muted" style="max-width:220px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(A.target(p))}</td><td class="mono" style="white-space:nowrap">${A.interval(p)}</td><td class="mono" style="white-space:nowrap">${fmt.ms(p.last_latency)}</td><td class="mono" style="white-space:nowrap">${fmt.pct(p.uptime_24h, 1)}</td>
            <td><div class="row" style="gap:6px;flex-wrap:nowrap">${m ? `<a class="btn sm" href="#/probes/${p.id}/edit">Modifier</a><button class="btn sm" data-pause="${p.id}">${p.active ? 'Pause' : 'Reprendre'}</button><button class="btn sm" data-dup="${p.id}" aria-label="Dupliquer ${esc(p.name)}">Dupliquer</button>${moveSel(p)}` : `<a class="btn sm" href="#/probes/${p.id}">Ouvrir</a>`}</div></td></tr>`; }).join('')}
          </tbody></table></div>` : `<div class="small dim" style="padding:16px 20px">Aucune sonde dans ce groupe. ${m ? `<a href="#/probes/new?group=${g.id}">Créer une sonde</a> ou déplacez-en une avec le menu « Groupe » d'une ligne.` : ''}</div>`) : ''}
          </section>`; }).join('') : `<div class="empty">Aucune sonde ne correspond. ${m ? '<a href="#/probes/new">Créer une sonde</a>' : ''}</div>`}`;
      const pq = document.getElementById('pq');
      pq.oninput = () => { this.q = pq.value; const pos = pq.selectionStart; this.draw(); const n = document.getElementById('pq'); n.focus(); n.setSelectionRange(pos, pos); };
      $view().onchange = async (e) => {
        if (e.target.dataset.sel) { const id = +e.target.dataset.sel; if (e.target.checked) this.sel.add(id); else this.sel.delete(id); return this.draw(); }
        if (e.target.dataset.selall !== undefined) { const gid = e.target.dataset.selall; const g = groups.find((x) => String(x.id) === gid); (g ? g.items : []).forEach((p) => (e.target.checked ? this.sel.add(p.id) : this.sel.delete(p.id))); return this.draw(); }
        const sel = e.target.closest('[data-move]'); if (!sel) return;
        const p = A.probes.find((x) => x.id === +sel.dataset.move);
        try { await api('PUT', `/api/probes/${p.id}`, { ...p, group_id: sel.value ? +sel.value : null }); p.group_id = sel.value ? +sel.value : null; toast('Sonde déplacée', 'ok'); this.draw(); } catch (x) { toast(x.message, 'err'); }
      };
      $view().onclick = async (e) => {
        const b = e.target.closest('button'); if (!b) return;
        try {
          if (b.dataset.f) { this.f = b.dataset.f; this.draw(); }
          if (b.dataset.tf !== undefined) { const t = b.dataset.tf; this.tf = this.tf.includes(t) ? this.tf.filter((x) => x !== t) : [...this.tf, t]; return this.draw(); }
          if (b.dataset.tfclear !== undefined) { this.tf = []; return this.draw(); }
          if (b.dataset.bulk) return this.bulk(b.dataset.bulk);
          if (b.dataset.gtoggle !== undefined) { const k = b.dataset.gtoggle === 'null' ? 'null' : b.dataset.gtoggle; this.closed.has(k) ? this.closed.delete(k) : this.closed.add(k); this.draw(); }
          if (b.dataset.gnew !== undefined) { const g = await A.groupModal(); if (g) { toast(`Groupe « ${g.name} » créé`, 'ok'); this.draw(); } }
          if (b.dataset.gren) { const g = await A.groupModal(A.groups.find((x) => x.id === +b.dataset.gren)); if (g) { toast('Groupe modifié', 'ok'); this.draw(); } }
          if (b.dataset.gpub) { const g = A.groups.find((x) => x.id === +b.dataset.gpub); await api('PUT', `/api/groups/${g.id}`, { public: Number(g.public) === 0 }); await A.refreshCommon(); toast(Number(g.public) === 0 ? 'Groupe visible sur la page publique' : 'Groupe masqué de la page publique', 'ok'); this.draw(); }
          if (b.dataset.gmove) { const [i, d] = b.dataset.gmove.split(':').map(Number); const ids = A.groups.map((g) => g.id); [ids[i], ids[i + d]] = [ids[i + d], ids[i]]; await api('POST', '/api/groups/order', { ids }); await A.refreshCommon(); this.draw(); }
          if (b.dataset.gdel) {
            const g = A.groups.find((x) => x.id === +b.dataset.gdel); const n = A.probes.filter((p) => p.group_id === g.id).length;
            if (!(await A.confirm(`Supprimer le groupe « ${g.name} » ?${n ? ` Ses ${n} sonde(s) ne sont pas supprimées : elles passent dans « Sans groupe ».` : ''}`))) return;
            await api('DELETE', `/api/groups/${g.id}`); await A.refreshCommon(); A.probes.forEach((p) => { if (p.group_id === g.id) p.group_id = null; }); if (this.f === `g${g.id}`) this.f = 'all'; toast('Groupe supprimé', 'ok'); this.draw();
          }
          if (b.dataset.pause) { const p = A.probes.find((x) => x.id === +b.dataset.pause); await api('POST', `/api/probes/${p.id}/pause`, { active: !p.active }); p.active = p.active ? 0 : 1; toast(p.active ? 'Sonde relancée' : 'Sonde en pause', 'ok'); this.draw(); }
          if (b.dataset.dup) { const r = await api('POST', `/api/probes/${b.dataset.dup}/duplicate`); toast('Sonde dupliquée', 'ok'); A.go(`#/probes/${r.id}/edit`); }
        } catch (x) { toast(x.message, 'err'); }
      };
    },
    bulkBar() {
      const n = this.sel.size;
      const B = (k, label, style = '') => `<button class="btn sm" data-bulk="${k}"${style ? ` style="${style}"` : ''}>${label}</button>`;
      return `<div class="card row" style="padding:10px 14px;gap:8px;border-color:var(--accent);background:rgba(255,106,61,.05);position:sticky;top:8px;z-index:5">
        <span style="font-weight:600;font-size:14px">${n} sélectionnée${n > 1 ? 's' : ''}</span><button class="btn sm ghost" data-bulk="none">Désélectionner</button><span class="grow"></span>
        ${B('tag_add', '+ Étiquette')}${B('tag_remove', '− Étiquette')}${B('pause', 'Pause')}${B('resume', 'Reprendre')}${B('mute', `${A.muteIcon} Rendre muettes`, 'gap:6px')}${B('unmute', 'Réactiver le son')}
        ${can('maintenance.manage') ? B('maintenance', 'Maintenance…', 'color:var(--maint-2)') : ''}${B('delete', 'Supprimer', 'color:var(--down)')}</div>`;
    },
    async bulk(action) {
      if (action === 'none') { this.sel.clear(); return this.draw(); }
      const ids = [...this.sel]; const n = ids.length;
      const body = { ids, action };
      if (action === 'tag_add' || action === 'tag_remove') {
        const names = action === 'tag_remove' ? [...new Set(A.probes.filter((p) => this.sel.has(p.id)).flatMap((p) => p.tags || []))] : (A.tags || []).map((t) => t.name);
        if (action === 'tag_remove' && !names.length) return toast('Les sondes sélectionnées n’ont aucune étiquette', 'err');
        const tag = await A.askTag(action === 'tag_add' ? `Ajouter une étiquette à ${n} sonde(s)` : `Retirer une étiquette de ${n} sonde(s)`, names, action === 'tag_add');
        if (!tag) return; body.tag = tag;
      }
      if (action === 'mute') { const r = await A.askMute(n); if (!r) return; Object.assign(body, r); }
      if (action === 'maintenance') {
        const r = await A.askMaint(n); if (!r) return; Object.assign(body, r);
      }
      if (action === 'delete' && !(await A.confirm(`Supprimer ${n} sonde(s) et tout leur historique ?`))) return;
      try {
        await api('POST', '/api/probes/bulk', body);
        const done = { tag_add: 'Étiquette ajoutée', tag_remove: 'Étiquette retirée', pause: 'Sondes en pause', resume: 'Sondes relancées', mute: 'Sondes rendues muettes', unmute: 'Son réactivé', maintenance: 'Maintenance démarrée', delete: 'Sondes supprimées' }[action];
        toast(`${done} · ${n}`, 'ok');
        if (action === 'delete') this.sel.clear();
        await A.refreshCommon(); this.draw();
      } catch (x) { toast(x.message, 'err'); }
    },
    onWs(m) { if (m.t === 'probe') { clearTimeout(this.t); this.t = setTimeout(() => { if (A.cur !== this) return; if (document.activeElement && document.activeElement.id === 'pq') return; this.draw(); }, 1500); } },
  };

  // ======================= Live console: ANSI colours =======================
  // Server lines keep their terminal colour codes in `entry.ansi`; they are turned into spans here.
  const ANSI16 = ['#52525B', '#F87171', '#A3E635', '#FACC15', '#60A5FA', '#E879F9', '#22D3EE', '#E4E4E7',
    '#71717A', '#FCA5A5', '#BEF264', '#FDE047', '#93C5FD', '#F0ABFC', '#67E8F9', '#FAFAFA'];
  const c256 = (n) => {
    n = Math.max(0, Math.min(255, n | 0));
    if (n < 16) return ANSI16[n];
    if (n < 232) { n -= 16; const v = [0, 95, 135, 175, 215, 255]; return `rgb(${v[Math.floor(n / 36)]},${v[Math.floor(n / 6) % 6]},${v[n % 6]})`; }
    const g = 8 + (n - 232) * 10; return `rgb(${g},${g},${g})`;
  };
  function ansiHtml(s) {
    const re = /\x1b\[([0-9;]*)m/g;
    const reset = () => ({ fg: null, bg: null, b: 0, d: 0, i: 0, u: 0, inv: 0 });
    let st = reset(), out = '', last = 0, m;
    const flush = (txt) => {
      if (!txt) return;
      const fg = st.inv ? (st.bg || '#0B0B0D') : st.fg, bg = st.inv ? (st.fg || '#E4E4E7') : st.bg;
      let css = '';
      if (fg) css += `color:${fg};`; if (bg) css += `background:${bg};`;
      if (st.b) css += 'font-weight:600;'; if (st.d) css += 'opacity:.65;'; if (st.i) css += 'font-style:italic;'; if (st.u) css += 'text-decoration:underline;';
      out += css ? `<span style="${css}">${esc(txt)}</span>` : esc(txt);
    };
    while ((m = re.exec(s))) {
      flush(s.slice(last, m.index)); last = re.lastIndex;
      const p = (m[1] || '0').split(';').map((x) => (x === '' ? 0 : +x));
      for (let k = 0; k < p.length; k++) {
        const c = p[k];
        if (c === 0) st = reset();
        else if (c === 1) st.b = 1; else if (c === 2) st.d = 1; else if (c === 3) st.i = 1; else if (c === 4) st.u = 1; else if (c === 7) st.inv = 1;
        else if (c === 22) { st.b = 0; st.d = 0; } else if (c === 23) st.i = 0; else if (c === 24) st.u = 0; else if (c === 27) st.inv = 0;
        else if (c >= 30 && c <= 37) st.fg = ANSI16[c - 30]; else if (c === 39) st.fg = null;
        else if (c >= 40 && c <= 47) st.bg = ANSI16[c - 40]; else if (c === 49) st.bg = null;
        else if (c >= 90 && c <= 97) st.fg = ANSI16[c - 82]; else if (c >= 100 && c <= 107) st.bg = ANSI16[c - 92];
        else if (c === 38 || c === 48) {
          const key = c === 38 ? 'fg' : 'bg';
          if (p[k + 1] === 5) { st[key] = c256(p[k + 2]); k += 2; }
          else if (p[k + 1] === 2) { st[key] = `rgb(${p[k + 2] | 0},${p[k + 3] | 0},${p[k + 4] | 0})`; k += 4; }
        }
      }
    }
    flush(s.slice(last));
    return out;
  }
  const CONSOLE_OPTS_KEY = 'phx.console';
  const consoleOpts = () => { try { return { colors: true, time: true, wrap: true, ...JSON.parse(localStorage.getItem(CONSOLE_OPTS_KEY) || '{}') }; } catch { return { colors: true, time: true, wrap: true }; } };
  function logRow(e, o) {
    const kind = e.src === 'panel' && /^› /.test(e.msg || '') ? 'cmd' : e.level === 'error' ? 'err' : e.level === 'warn' ? 'warn' : e.src === 'panel' ? 'sys' : '';
    // Server lines with colours are the game's own output; plain lines may be the panel's messages, in French.
    if (e.tr === undefined) e.tr = e.ansi || !window.PHXI18N || !PHXI18N.tr ? e.msg : PHXI18N.tr(e.msg);
    const body = o.colors && e.ansi ? ansiHtml(e.ansi) : esc(e.tr);
    return `<div class="ln${kind ? ' ' + kind : ''}">${o.time ? `<span class="t">${fmt.timeS(e.ts)}</span>` : ''}<span class="m">${body}</span></div>`;
  }

  // ======================= Probe detail =======================
  A.views.probe = {
    tab: 'console',
    async render(parts) {
      this.id = +parts[1];
      this.p = await api('GET', `/api/probes/${this.id}`);
      this.hs = null; this.hostLoaded = false;
      this.logs = [];
      if (!this.tabSet) this.tab = can('console.read') ? 'console' : 'incidents';
      this.tabSet = false;
      this.draw();
      if (can('console.read')) A.sock.send({ t: 'subscribe', probeId: this.id });
    },
    leave() { if (this.id) A.sock.send({ t: 'unsubscribe', probeId: this.id }); },
    draw() {
      const p = this.p; const s = p.active ? p.status : 'paused';
      const isHost = !!(p.agent_target && p.agent_target.manager === 'host');
      const hasAgent = !!p.agent_id || isHost;
      const tabs = [['console', 'Console'], ['incidents', 'Incidents'], ['metrics', 'Métriques'], ['settings', 'Réglages']].filter(([k]) => k !== 'console' || can('console.read'));
      $view().innerHTML = `<a href="#/probes" class="small" style="color:var(--muted);text-decoration:none">← Sondes</a>
        <header class="page-h"><div style="flex:1 1 360px"><div class="row"><h1>${esc(p.name)}</h1>${A.statusPill(s)}${A.muteBadge(p)}${(p.tags || []).map((t) => A.tagChip(t)).join('')}</div>
          ${A.muted(p) ? `<p class="small" style="margin:4px 0 0;color:var(--muted)">${A.muteIcon} ${esc(A.muteLabel(A.muted(p)))}${A.muted(p).reason ? ` · ${esc(A.muted(p).reason)}` : ''} · les tests continuent, aucune alerte n’est envoyée.</p>` : ''}
          <p class="small dim" style="margin:4px 0 0">${esc(A.typeLabel(p.type))} · ${esc(A.target(p))}${isHost ? ` · contrôlé par ${p.host && p.host.id ? `<a href="#/hosts">${esc(p.host.name)}</a>` : esc((p.host || {}).name || 'hébergeur')}${p.host && p.host.status === 'error' ? ` <span style="color:var(--down)">(${esc(p.host.error || 'erreur')})</span>` : ''}` : hasAgent ? ` · agent ${p.agent_online ? 'en ligne' : 'hors ligne'}` : ''}${['discord', 'node'].includes(p.type) ? (p.connected ? ' · probe.js connecté' : ' · probe.js non connecté') : ''}</p>
          <p class="small muted" style="margin:4px 0 0">${esc(p.last_msg || '')}${p.last_check ? ` · ${fmt.ago(p.last_check)}` : ''}</p></div>
          <div class="row" style="gap:6px">
            ${!['discord', 'node', 'push', 'gameprobe', 'manual', 'group'].includes(p.type) ? '<button class="btn" data-act="check">Vérifier maintenant</button>' : ''}
            ${p.type === 'manual' && can('probes.manage') ? '<button class="btn" data-manual="up">Marquer en ligne</button><button class="btn" data-manual="degraded">Dégradé</button><button class="btn danger" data-manual="down">Hors ligne</button>' : ''}
            ${hasAgent && can('service.restart') ? '<button class="btn" data-act="start">Démarrer</button><button class="btn primary" data-act="restart">Redémarrer</button>' : ''}
            ${hasAgent && can('service.stop') ? '<button class="btn danger" data-act="stop">Arrêter</button><button class="btn danger" data-act="kill">Kill</button>' : ''}
            ${can('probes.manage') ? `<a class="btn" href="#/probes/${p.id}/edit">Modifier</a>` : ''}</div></header>
        ${isHost ? '<section class="grid" style="--min:150px;margin-bottom:14px" id="hstats"></section>' : ''}
        <nav class="tabs">${tabs.map(([k, n]) => `<button data-tab="${k}" class="${this.tab === k ? 'on' : ''}">${n}</button>`).join('')}</nav>
        <div id="tab"></div>`;
      this.drawTab();
      $view().onclick = (e) => this.click(e);
      if (isHost) { this.paintHost(); if (!this.hostLoaded) { this.hostLoaded = true; api('GET', `/api/probes/${p.id}/host`).then((h) => { this.hs = h; if (A.cur === this) this.paintHost(); }).catch(() => {}); } }
    },
    paintHost() {
      const el = document.getElementById('hstats'); if (!el) return;
      const h = this.hs || {}; const lv = h.live || {}; const s = { ...h, ...Object.fromEntries(Object.entries(lv).filter(([, v]) => v != null)) };
      if (h.error) { el.innerHTML = `<div class="card pad small" style="grid-column:1/-1;color:var(--warn)">${PHX.esc(h.error)}</div>`; return; }
      const lim = h.limits || {}; const run = s.state === 'running';
      const tile = (k, v, sub) => `<div class="card kpi" style="padding:14px 16px"><div class="k">${k}</div><div class="v" style="font-size:20px">${v}${sub ? ` <span class="small dim" style="font-weight:400">${sub}</span>` : ''}</div></div>`;
      const m = this.p.meta || {};
      el.innerHTML = [
        `<div class="card kpi" style="padding:14px 16px"><div class="k">État (panel)</div><div class="v" style="font-size:16px;margin-top:10px">${s.state ? A.hostState(s.state) : '…'}</div></div>`,
        m.players !== undefined ? tile('Joueurs', m.players, m.max_players ? `/ ${m.max_players}` : '') : '',
        tile('CPU', run && s.cpu != null ? `${Math.round(s.cpu)} %` : '—', lim.cpu ? `/ ${lim.cpu} %` : ''),
        tile('RAM', run && s.mem != null ? A.bytes(s.mem) : '—', lim.memory ? `/ ${A.mb(lim.memory)}` : ''),
        tile('Disque', s.disk != null ? A.bytes(s.disk) : '—', lim.disk ? `/ ${(lim.disk / 1024).toFixed(0)} Go` : ''),
        tile('Uptime', run && s.uptime_ms ? fmt.dur(s.uptime_ms) : '—'),
      ].join('');
    },
    drawTab() {
      const el = document.getElementById('tab'); const p = this.p;
      if (this.tab === 'console') {
        el.innerHTML = `<div class="console"><div class="row" style="padding:10px 14px;border-bottom:1px solid var(--line)"><span style="color:${p.connected || p.agent_online || (p.agent_target && p.agent_target.manager === 'host' && p.host && p.host.status !== 'error') ? 'var(--ok)' : 'var(--dim)'}">●</span><span style="font-weight:500;font-size:13px">Console en direct</span>
          <span class="k">${['discord', 'node'].includes(p.type) ? 'stdout/stderr via probe.js' : p.agent_target && p.agent_target.manager === 'host' ? `console ${esc(((A.HOST_TYPES || []).find((x) => x[0] === (p.host && p.host.type)) || [0, 'Pterodactyl'])[1])} via l’API` : p.agent_id ? 'logs via agent' : p.type === 'rcon' ? 'RCON' : 'événements du panel'}</span><span class="grow"></span>
          ${(() => { const o = consoleOpts(); return [['colors', 'Couleurs'], ['time', 'Heure'], ['wrap', 'Retour à la ligne']].map(([k, n]) => `<button class="btn sm tog" data-copt="${k}" aria-pressed="${o[k] ? 'true' : 'false'}">${n}</button>`).join(''); })()}
          <button class="btn sm" data-pause-log>${this.paused ? 'Reprendre' : 'Pause'}</button><button class="btn sm" data-clear>Effacer</button><button class="btn sm" data-dl>Télécharger .log</button></div>
          <div class="out" id="out" aria-live="polite"></div>
          ${can('console.write') && (['discord', 'node', 'rcon'].includes(p.type) || (p.agent_target && p.agent_target.manager === 'host')) ? `<form class="row" style="padding:10px 12px;border-top:1px solid var(--line);flex-wrap:nowrap" id="cmdf"><span class="mono" style="color:var(--accent)">›</span><input class="in code" id="cmd" placeholder="${p.agent_target && p.agent_target.manager === 'host' ? 'Commande envoyée à la console du serveur (ex. say Bonjour, restart maressource)' : ['discord', 'node'].includes(p.type) ? 'Commande envoyée au bot (événement « command »)' : p.type === 'rcon' ? 'Commande RCON (ex. list, say …)' : 'Commande'}" aria-label="Commande console" autocomplete="off"><button class="btn">Envoyer</button></form>` : ''}</div>`;
        this.paintLogs();
        const f = document.getElementById('cmdf');
        if (f) f.onsubmit = (e) => { e.preventDefault(); const i = document.getElementById('cmd'); if (!i.value.trim()) return; A.sock.send({ t: 'console', probeId: p.id, cmd: i.value }); i.value = ''; };
      } else if (this.tab === 'incidents') {
        const cur = p.incidents[0];
        el.innerHTML = `<div class="cols"><section class="main">
          ${cur ? `<div class="card pad" style="border-color:${cur.status === 'open' ? 'rgba(242,85,90,.35)' : 'var(--line)'}"><div class="row"><span class="pill" style="background:${cur.status === 'open' ? 'rgba(242,85,90,.12)' : 'rgba(61,214,140,.12)'};color:${cur.status === 'open' ? 'var(--down)' : 'var(--ok)'}">${cur.status === 'open' ? 'En cours' : 'Résolu'}</span>
            <h2 style="margin:0;font-size:17px">${esc(cur.title)}</h2><a class="k" style="margin-left:auto" href="#/incidents/${cur.id}">${esc(cur.ref)} →</a></div><div style="margin-top:20px">${timeline(cur.updates)}</div></div>
            ${cur.status === 'open' && can('incidents.manage') ? A.composer(cur) : ''}` : '<div class="empty">Aucun incident pour cette sonde.</div>'}
          ${p.incidents.length > 1 ? `<div class="stack" style="gap:8px"><div style="font-weight:600">Incidents précédents</div>${p.incidents.slice(1).map((i) => `<a href="#/incidents/${i.id}" class="card row" style="padding:12px 16px;text-decoration:none;color:inherit;font-size:13px"><span class="mono dim">${esc(i.ref)}</span><span class="grow" style="font-weight:500">${esc(i.title)}</span><span class="tag">${i.updates[0] && i.updates[0].auto ? 'Clôturé auto' : i.status === 'open' ? 'Ouvert' : 'Résolu par l’équipe'}</span><span style="color:var(--ok)">${i.updates.length} ${i.updates.length > 1 ? 'mises' : 'mise'} à jour</span></a>`).join('')}</div>` : ''}
          </section><aside class="aside"><div class="card pad stack"><div style="font-weight:600">Gestion des incidents — cette sonde</div>
            <div><div class="k" style="margin-bottom:6px">Ouverture</div><div class="seg full">${[['auto', 'Automatique'], ['manual', 'Manuelle']].map(([k, n]) => `<button data-pol="incident_open:${k}" class="${p.incident_open === k ? 'on' : ''}" ${can('probes.manage') ? '' : 'disabled'}>${n}</button>`).join('')}</div></div>
            <div><div class="k" style="margin-bottom:6px">Clôture au rétablissement</div><div class="seg full">${[['auto', 'Auto + message'], ['manual', 'Par un admin']].map(([k, n]) => `<button data-pol="incident_close:${k}" class="${p.incident_close === k ? 'on' : ''}" ${can('probes.manage') ? '' : 'disabled'}>${n}</button>`).join('')}</div>
            <div class="hint" style="margin-top:6px">${p.incident_close === 'auto' ? `Clôturé seul après ${fmt.dur(A.settings.incident_stable_s * 1000)} stables, avec le message automatique.` : 'Un message « rétabli » est ajouté, l’incident reste ouvert jusqu’à clôture par un admin.'}</div></div>
            ${can('incidents.manage') ? '<button class="btn" data-declare>Déclarer un incident manuellement</button>' : ''}</div></aside></div>`;
      } else if (this.tab === 'metrics') {
        const lat = p.latency || []; const mx = Math.max(1, ...lat.map((x) => x.max || x.avg || 0)); const m = p.meta || {};
        const tiles = [['Uptime 24 h', fmt.pct(p.uptime['24h'])], ['Uptime 7 j', fmt.pct(p.uptime['7j'])], ['Uptime 30 j', fmt.pct(p.uptime['30j'])], ['Latence moy. 24 h', fmt.ms(p.uptime.avg24)]];
        if (m.guilds !== undefined) tiles.push(['Serveurs', fmt.num(m.guilds)]); if (m.members !== undefined) tiles.push(['Membres', fmt.num(m.members)]);
        if (m.players !== undefined) tiles.push(['Joueurs', `${m.players}${m.max_players ? ' / ' + m.max_players : ''}`]);
        if (m.cpu !== undefined) tiles.push(['CPU', `${m.cpu} %`]); if (m.mem !== undefined) tiles.push(['RAM', `${m.mem} Mo`]);
        if (m.cert) tiles.push(['Certificat', `${Math.floor((m.cert.valid_to - Date.now()) / 864e5)} j restants`]);
        if (m.domain_expires) tiles.push(['Domaine', `${Math.floor((m.domain_expires - Date.now()) / 864e5)} j restants`]);
        el.innerHTML = `<div class="stack"><section class="grid" style="--min:160px">${tiles.map(([l, v]) => `<div class="card kpi" style="padding:14px 16px"><div class="k">${l}</div><div class="v" style="font-size:20px">${esc(v)}</div></div>`).join('')}</section>
          <section class="card pad"><div class="row small" style="justify-content:space-between"><span class="dim">Latence · 24 h</span><span class="mono">${fmt.ms(p.last_latency)}</span></div>
          <div style="display:flex;align-items:flex-end;gap:2px;height:110px;margin-top:12px" role="img" aria-label="Latence sur 24 heures">${lat.map((x) => `<span title="${fmt.time(x.t)} · ${fmt.ms(x.avg)}" style="flex:1;height:${x.avg ? Math.max(4, Math.round((x.avg / mx) * 100)) : 2}%;background:${x.bad ? 'var(--warn)' : x.avg ? 'var(--ok)' : 'var(--line)'};border-radius:2px 2px 0 0;opacity:.85"></span>`).join('')}</div></section>
          <section class="card" style="overflow:hidden"><div style="padding:12px 16px;border-bottom:1px solid var(--line);font-weight:600">Dernières vérifications</div><div class="tw"><table class="t" style="min-width:600px"><thead><tr><th scope="col" style="width:20%">Heure</th><th scope="col" style="width:16%">Statut</th><th scope="col" style="width:14%">Latence</th><th scope="col" style="width:50%">Message</th></tr></thead><tbody>
          ${p.heartbeats.map((h) => `<tr><td class="mono small">${fmt.dayTime(h.ts)}</td><td class="${st(h.status)} st-text small">● ${STATUS[h.status] || h.status}</td><td class="mono small">${fmt.ms(h.latency)}</td><td class="small muted">${esc(h.msg || '')}</td></tr>`).join('') || '<tr><td colspan="4" class="dim">Aucune donnée.</td></tr>'}</tbody></table></div></section></div>`;
      } else {
        const ar = p.autorestart || {};
        el.innerHTML = `<div class="grid" style="--min:300px">
          <div class="card pad stack" style="gap:8px"><div style="font-weight:600">Fréquence</div><div class="small muted">Intervalle ${A.interval(p)} · hors ligne ${p.down_interval_s} s · ${p.retries} tentative(s) · délai ${p.timeout_s} s</div><div class="small muted">Prochaine vérification : ${p.next_at ? fmt.timeS(p.next_at) : '—'}</div></div>
          <div class="card pad stack" style="gap:8px"><div style="font-weight:600">Auto-restart</div><div class="small muted">${p.agent_id || (p.agent_target && p.agent_target.manager === 'host') ? (ar.enabled ? `Activé · après ${ar.after_s || 60} s · ${ar.max_attempts || 3} tentatives / 10 min` : 'Désactivé') : 'Ni agent ni hébergeur lié'}</div></div>
          <div class="card pad stack" style="gap:8px"><div style="font-weight:600">Redémarrages programmés</div>${(p.schedules || []).length ? p.schedules.map((s) => `<div class="row small"><span class="grow">${esc(s.label || 'Redémarrage')}</span><code class="dim">${esc(s.cron)}</code></div>`).join('') : '<div class="small muted">Aucun</div>'}</div>
          ${p.token && can('probes.manage') ? `<div class="card pad stack" style="gap:8px"><div style="font-weight:600">Token & intégration</div>${A.integration(p)}</div>` : ''}</div>`;
      }
    },
    paintLogs() {
      const out = document.getElementById('out'); if (!out) return;
      const o = consoleOpts();
      // Follow new lines only when already at the bottom, so reading older lines is not interrupted.
      const stick = out.scrollHeight - out.scrollTop - out.clientHeight < 40 || !out.childElementCount;
      out.classList.toggle('nowrap', !o.wrap);
      out.classList.toggle('mono', !o.colors);
      out.innerHTML = this.logs.map((e) => logRow(e, o)).join('') || '<div class="empty">En attente de logs… (les logs apparaissent ici en direct)</div>';
      if (stick) out.scrollTop = out.scrollHeight;
    },
    async click(e) {
      const b = e.target.closest('button'); if (!b) return;
      const p = this.p;
      if (b.dataset.tab) { this.tab = b.dataset.tab; this.draw(); return; }
      if (b.dataset.act === 'check') { await api('POST', `/api/probes/${p.id}/check`); toast('Vérification lancée', 'ok'); setTimeout(() => { if (A.cur === this) this.reload(); }, 1500); return; }
      if (b.dataset.act) {
        if (['stop', 'kill'].includes(b.dataset.act) && !(await A.confirm(`${b.dataset.act === 'kill' ? 'Tuer' : 'Arrêter'} « ${p.name} » ?`))) return;
        b.disabled = true;
        try { const r = await api('POST', `/api/probes/${p.id}/action`, { action: b.dataset.act }); toast(r.ok ? `${b.dataset.act} : OK` : `${b.dataset.act} : échec`, r.ok ? 'ok' : 'err'); } catch (x) { toast(x.message, 'err'); }
        b.disabled = false; return;
      }
      if (b.dataset.manual) { await api('POST', `/api/probes/${p.id}/manual`, { status: b.dataset.manual }); toast('Statut mis à jour', 'ok'); setTimeout(() => { if (A.cur === this) this.reload(); }, 600); return; }
      if (b.dataset.pol) { const [k, v] = b.dataset.pol.split(':'); await api('PUT', `/api/probes/${p.id}`, { ...p, [k]: v, config: p.config }); p[k] = v; toast('Réglage enregistré', 'ok'); this.drawTab(); return; }
      if (b.dataset.declare !== undefined) return A.declareIncident(p);
      if (b.dataset.copt) {
        const o = consoleOpts(); o[b.dataset.copt] = !o[b.dataset.copt];
        try { localStorage.setItem(CONSOLE_OPTS_KEY, JSON.stringify(o)); } catch {}
        b.setAttribute('aria-pressed', o[b.dataset.copt] ? 'true' : 'false');
        this.paintLogs(); return;
      }
      if (b.dataset.clear !== undefined) { this.logs = []; this.paintLogs(); return; }
      if (b.dataset.pauseLog !== undefined) { this.paused = !this.paused; b.textContent = this.paused ? 'Reprendre' : 'Pause'; return; }
      if (b.dataset.dl !== undefined) { const blob = new Blob([this.logs.map((x) => `${new Date(x.ts).toISOString()} ${x.level} ${x.msg}`).join('\n')], { type: 'text/plain' }); const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = `${p.slug || p.id}.log`; a.click(); return; }
      if (b.dataset.copy) A.copy(b.dataset.copy);
      if (A.composerClick(b, () => this.reload())) return;
    },
    async reload() { this.p = await api('GET', `/api/probes/${this.id}`); this.tabSet = true; this.draw(); },
    onWs(m) {
      if (m.t === '_open' && can('console.read')) A.sock.send({ t: 'subscribe', probeId: this.id });
      if (m.t === 'hoststats' && m.probeId === this.id) { this.hs = { ...(this.hs || {}), live: { ...((this.hs || {}).live || {}), ...m.stats } }; this.paintHost(); }
      if (m.t === 'logs' && m.probeId === this.id) { this.logs = m.entries; this.paintLogs(); }
      if (m.t === 'log' && m.probeId === this.id && !this.paused) { this.logs.push(m.entry); if (this.logs.length > 1000) this.logs.shift(); if (this.tab === 'console') this.paintLogs(); }
      if (m.t === 'probe' && m.probe.id === this.id) { Object.assign(this.p, m.probe); if (this.tab !== 'console') { clearTimeout(this.t); this.t = setTimeout(() => { if (A.cur === this) this.reload(); }, 1200); } else this.refreshHead(); }
      if (m.t === 'incident' && m.incident.probe_id === this.id && this.tab === 'incidents') { clearTimeout(this.t); this.t = setTimeout(() => { if (A.cur === this) this.reload(); }, 500); }
    },
    refreshHead() { const pill = $view().querySelector('header .pill'); if (pill) pill.outerHTML = A.statusPill(this.p.active ? this.p.status : 'paused'); },
  };

  A.integration = (p) => {
    const url = location.origin;
    if (['discord', 'node'].includes(p.type)) {
      const snip = `const probe = require('./probe');\nprobe.init({\n  url: '${url.replace(/^http/, 'ws')}',\n  token: '${p.token}',\n  client, // client discord.js (optionnel)\n});`;
      return `<div class="row" style="flex-wrap:nowrap"><code class="in" style="font-size:12px;color:var(--accent-soft);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(p.token)}</code><button class="btn sm" data-copy="${esc(p.token)}">Copier</button></div>
        <pre class="in code" style="margin:0;white-space:pre;overflow-x:auto;font-size:12px;line-height:1.6">${esc(snip)}</pre><button class="btn sm" data-copy="${esc(snip)}" style="align-self:flex-start">Copier le code</button>`;
    }
    const push = `${url}/api/probe/push?token=${p.token}`;
    return `<div class="hint">URL de push (GET ou POST) — paramètres optionnels : status, msg, ping, players, max_players, info</div>
      <div class="row" style="flex-wrap:nowrap"><code class="in" style="font-size:12px;color:var(--accent-soft);overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(push)}</code><button class="btn sm" data-copy="${esc(push)}">Copier</button></div>
      <pre class="in code" style="margin:0;white-space:pre;overflow-x:auto;font-size:12px">curl -fsS "${esc(push)}&amp;players=12&amp;max_players=64"</pre>`;
  };

  // ---------- incident composer (shared by probe & incident views) ----------
  A.composer = (inc) => `<form class="card pad stack" data-composer="${inc.id}"><div style="font-weight:600">Publier une mise à jour</div>
    <div class="row" style="gap:6px" role="group" aria-label="Statut">${['enquete', 'identifie', 'surveillance', 'resolu'].map((k, i) => `<button type="button" class="chip ${i === 0 ? 'on' : ''}" data-state="${k}">${STATES[k][0]}</button>`).join('')}</div>
    <label class="field">Message<textarea class="in" name="message" rows="3" required></textarea></label>
    <div class="row"><label class="ck"><input type="checkbox" name="public" checked>Visible sur la page publique</label><label class="ck"><input type="checkbox" name="notify" checked>Envoyer aux webhooks</label>
    <button class="btn primary" style="margin-left:auto">Publier</button></div></form>`;
  A.composerClick = (b, after) => {
    if (b.dataset.state) { const f = b.closest('form'); f.querySelectorAll('[data-state]').forEach((x) => x.classList.toggle('on', x === b)); return true; }
    return false;
  };
  document.addEventListener('submit', async (e) => {
    const f = e.target.closest('[data-composer]'); if (!f) return;
    e.preventDefault();
    const state = (f.querySelector('[data-state].on') || {}).dataset.state || 'info';
    try {
      await api('POST', `/api/incidents/${f.dataset.composer}/updates`, { state, message: f.message.value, public: f.public.checked, notify: f.notify.checked });
      toast('Mise à jour publiée', 'ok'); A.rerender();
    } catch (x) { toast(x.message, 'err'); }
  });

  A.declareIncident = (probe) => A.modal(`<h2 style="margin:0;font-size:17px">Déclarer un incident</h2>
    <label class="field">Sonde concernée<select class="in" name="probe_id"><option value="">Aucune (général)</option>${A.probes.map((p) => `<option value="${p.id}" ${probe && probe.id === p.id ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}</select></label>
    <label class="field">Titre<input class="in" name="title" required value="${probe ? esc(probe.name) + ' — ' : ''}"></label>
    <div class="f2"><label class="field">Statut<select class="in" name="state">${['enquete', 'identifie', 'surveillance'].map((k) => `<option value="${k}">${STATES[k][0]}</option>`).join('')}</select></label>
    <label class="field">Type<select class="in" name="kind"><option value="down">Panne</option><option value="degraded">Dégradation</option></select></label>
    <label class="field">Clôture<select class="in" name="close_mode"><option value="manual">Par un admin</option><option value="auto">Auto au rétablissement</option></select></label></div>
    <label class="field">Message<textarea class="in" name="message" rows="3"></textarea></label>
    <label class="ck"><input type="checkbox" name="public" checked>Visible sur la page publique</label>
    <div class="row" style="justify-content:flex-end"><button class="btn" data-close>Annuler</button><button class="btn primary" data-go>Déclarer</button></div>`, (m, close) => {
    m.querySelector('[data-go]').onclick = async () => {
      const v = (n) => m.querySelector(`[name=${n}]`);
      try { const inc = await api('POST', '/api/incidents', { probe_id: v('probe_id').value || null, title: v('title').value, state: v('state').value, kind: v('kind').value, close_mode: v('close_mode').value, message: v('message').value, public: v('public').checked });
        close(); toast('Incident déclaré', 'ok'); A.go(`#/incidents/${inc.id}`); } catch (x) { toast(x.message, 'err'); }
    };
  });

  // ======================= Incidents & maintenances =======================
  A.views.incidents = {
    f: 'all',
    async render() {
      const [list, maints] = await Promise.all([api('GET', '/api/incidents'), api('GET', '/api/maintenances')]);
      this.list = list; this.maints = maints; nav('incidents'); this.draw();
    },
    draw() {
      const S = { open: ['En cours', 'rgba(242,85,90,.12)', 'var(--down)'], resolved: ['Résolu', 'rgba(61,214,140,.12)', 'var(--ok)'], active: ['Maintenance', 'rgba(91,157,255,.12)', 'var(--maint-2)'], planned: ['Planifiée', 'rgba(91,157,255,.08)', 'var(--maint-2)'], done: ['Terminée', 'var(--surface-2)', 'var(--muted)'], cancelled: ['Annulée', 'var(--surface-2)', 'var(--dim)'] };
      const items = [
        ...this.list.map((i) => ({ k: i.status === 'open' ? 'open' : 'resolved', href: `#/incidents/${i.id}`, st: S[i.status === 'open' ? 'open' : 'resolved'], title: i.title, ref: i.ref, how: `${i.auto_opened ? '⚡ Ouvert auto' : 'Déclaré'} · ${i.close_mode === 'auto' ? 'clôture auto' : 'clôture manuelle'}`, svc: i.probe_name || 'Général', when: fmt.dayTime(i.started_at), n: i.n_updates, dur: fmt.dur((i.resolved_at || Date.now()) - i.started_at), ts: i.started_at })),
        ...this.maints.map((m) => ({ k: 'maint', href: null, mid: m.id, st: S[m.status], title: m.title, ref: m.ref, how: 'Maintenance', svc: (m.probe_ids || []).map((id) => (A.probes.find((p) => p.id === id) || {}).name).filter(Boolean).join(', ') || '—', when: `${fmt.dayTime(m.starts_at)} → ${fmt.time(m.ends_at)}`, n: m.timeline.length, dur: m.steps.length ? `${Math.round((m.steps.filter((x) => x.done).length / m.steps.length) * 100)} %` : fmt.dur(m.ends_at - m.starts_at), ts: m.starts_at, status: m.status })),
      ].filter((x) => this.f === 'all' || (this.f === 'open' ? x.k === 'open' : this.f === 'maint' ? x.k === 'maint' : x.k === 'resolved')).sort((a, b) => (a.k === 'open' ? -1 : 0) - (b.k === 'open' ? -1 : 0) || b.ts - a.ts);
      const active = this.maints.filter((m) => m.status === 'active' || m.status === 'planned');
      $view().innerHTML = `<div class="page-h"><div><h1>Incidents & maintenances</h1><p class="small dim" style="margin:4px 0 0">Chaque panne ouvre un incident ; chaque sonde choisit sa clôture (auto ou manuelle).</p></div>
        ${can('incidents.manage') ? '<button class="btn primary" data-declare>+ Déclarer un incident</button>' : ''}</div>
        <div class="cols"><section class="main" style="gap:10px"><div class="row" style="gap:6px">${[['all', 'Tout'], ['open', 'Ouverts'], ['maint', 'Maintenances'], ['resolved', 'Résolus']].map(([k, n]) => `<button class="btn sm ${this.f === k ? '' : 'ghost'}" data-f="${k}">${n}</button>`).join('')}</div>
          ${items.length ? items.map((i) => `<${i.href ? `a href="${i.href}"` : 'div'} class="card stack" style="padding:14px 18px;gap:8px;text-decoration:none;color:inherit">
            <div class="row"><span class="pill" style="background:${i.st[1]};color:${i.st[2]}">${i.st[0]}</span><span style="font-weight:500;flex:1 1 240px">${esc(i.title)}</span><span class="tag">${esc(i.how)}</span><span class="mono small dim">${esc(i.ref)}</span>
            ${i.mid && can('maintenance.manage') && ['planned', 'active'].includes(i.status) ? `<button class="btn sm" data-mend="${i.mid}">${i.status === 'planned' ? 'Démarrer' : 'Terminer'}</button>` : ''}${i.mid && can('maintenance.manage') ? `<button class="btn sm ghost" data-mdel="${i.mid}" aria-label="Supprimer">✕</button>` : ''}</div>
            <div class="row small dim" style="gap:14px"><span>${esc(i.svc)}</span><span>${esc(i.when)}</span><span>${i.n} ${i.n > 1 ? 'mises' : 'mise'} à jour</span><span>${esc(i.dur)}</span></div></${i.href ? 'a' : 'div'}>`).join('') : '<div class="empty">Rien à afficher.</div>'}</section>
        <aside class="aside">${active.map((m) => `<div class="card pad stack" style="border-color:rgba(91,157,255,.3)"><div class="row" style="justify-content:space-between"><span style="font-weight:600">Maintenance ${m.status === 'active' ? 'en cours' : 'planifiée'}</span>${m.steps.length ? `<span class="pill" style="background:rgba(91,157,255,.12);color:var(--maint-2)">${Math.round((m.steps.filter((x) => x.done).length / m.steps.length) * 100)} %</span>` : ''}</div>
          <div>${esc(m.title)}</div>${m.steps.length ? `<div style="height:6px;border-radius:3px;background:var(--line-2)"><div style="width:${Math.round((m.steps.filter((x) => x.done).length / m.steps.length) * 100)}%;height:100%;border-radius:3px;background:var(--maint)"></div></div>
          ${m.steps.map((s, i) => `<label class="ck" style="font-size:13px"><input type="checkbox" data-step="${m.id}:${i}" ${s.done ? 'checked' : ''} ${can('maintenance.manage') ? '' : 'disabled'}>${esc(s.name)}<span class="k" style="margin-left:auto">${s.ts ? fmt.time(s.ts) : '—'}</span></label>`).join('')}<div class="hint">Chaque étape cochée est ajoutée à la chronologie publique.</div>` : ''}
          ${m.timeline.length ? timeline(m.timeline.slice(0, 4)) : ''}</div>`).join('')}
          ${can('maintenance.manage') ? A.maintForm() : ''}</aside></div>`;
      $view().onclick = async (e) => {
        const b = e.target.closest('button'); if (!b) return;
        if (b.dataset.f) { this.f = b.dataset.f; this.draw(); }
        if (b.dataset.declare !== undefined) A.declareIncident(null);
        if (b.dataset.mend) { e.preventDefault(); const m = this.maints.find((x) => x.id === +b.dataset.mend); await api('PUT', `/api/maintenances/${m.id}`, { status: m.status === 'planned' ? 'active' : 'done' }); toast('Maintenance mise à jour', 'ok'); this.render(); }
        if (b.dataset.mdel) { e.preventDefault(); if (await A.confirm('Supprimer cette maintenance ?')) { await api('DELETE', `/api/maintenances/${b.dataset.mdel}`); this.render(); } }
        if (b.dataset.msvc) { b.classList.toggle('on'); }
      };
      $view().onchange = async (e) => {
        const c = e.target.closest('[data-step]'); if (!c) return;
        const [mid, i] = c.dataset.step.split(':').map(Number); const m = this.maints.find((x) => x.id === mid);
        m.steps[i].done = c.checked; await api('PUT', `/api/maintenances/${mid}`, { steps: m.steps }); this.render();
      };
      const mf = document.getElementById('mform');
      if (mf) mf.onsubmit = async (e) => {
        e.preventDefault();
        const v = Object.fromEntries(new FormData(mf));
        try {
          await api('POST', '/api/maintenances', { title: v.title, description: v.description, starts_at: new Date(v.starts_at).getTime(), ends_at: new Date(v.ends_at).getTime(),
            probe_ids: [...mf.querySelectorAll('[data-msvc].on')].map((x) => +x.dataset.msvc), steps: String(v.steps || '').split('\n').map((x) => x.trim()).filter(Boolean),
            announce: !!v.announce, auto_messages: !!v.auto_messages, suppress_incidents: !!v.suppress_incidents });
          toast('Maintenance planifiée', 'ok'); this.render();
        } catch (x) { toast(x.message, 'err'); }
      };
    },
    onWs(m) { if (m.t === 'incident' || m.t === 'maintenance') { clearTimeout(this.t); this.t = setTimeout(() => { if (A.cur === this) this.render(); }, 800); } },
  };
  A.maintForm = () => {
    const s = Date.now() + 3600e3; const e = s + 2 * 3600e3;
    return `<form class="card pad stack" id="mform"><div style="font-weight:600">Planifier une maintenance</div>
      <label class="field">Titre<input class="in" name="title" required placeholder="ex. Mise à jour du serveur"></label>
      <label class="field">Description (publique)<textarea class="in" name="description" rows="2"></textarea></label>
      <div class="field">Services concernés<div class="row" style="gap:6px">${A.probes.map((p) => `<button type="button" class="chip" data-msvc="${p.id}">${esc(p.name)}</button>`).join('') || '<span class="hint">Aucune sonde</span>'}</div></div>
      <div class="f2"><label class="field">Début<input class="in" type="datetime-local" name="starts_at" value="${fmt.localInput(s)}" required></label><label class="field">Fin prévue<input class="in" type="datetime-local" name="ends_at" value="${fmt.localInput(e)}" required></label></div>
      <label class="field">Étapes (une par ligne, optionnel)<textarea class="in" name="steps" rows="3" placeholder="Sauvegarde\nMise à jour\nTests\nRéouverture"></textarea></label>
      <label class="ck" style="font-size:13px"><input type="checkbox" name="announce" checked>Annoncer maintenant (page publique + webhooks)</label>
      <label class="ck" style="font-size:13px"><input type="checkbox" name="auto_messages" checked>Messages auto au début et à la fin</label>
      <label class="ck" style="font-size:13px"><input type="checkbox" name="suppress_incidents" checked>Ne pas ouvrir d'incident pendant la fenêtre</label>
      <button class="btn" style="background:var(--maint);border-color:var(--maint);color:#09090B;font-weight:600">Planifier</button></form>`;
  };

  // ======================= Incident detail =======================
  A.views.incident = {
    async render(parts) {
      this.inc = await api('GET', `/api/incidents/${parts[1]}`); nav('incidents');
      const i = this.inc; const p = A.probes.find((x) => x.id === i.probe_id);
      $view().innerHTML = `<a href="#/incidents" class="small" style="color:var(--muted);text-decoration:none">← Incidents</a>
        <div class="page-h"><div><div class="row"><h1>${esc(i.title)}</h1><span class="pill" style="background:${i.status === 'open' ? 'rgba(242,85,90,.12)' : 'rgba(61,214,140,.12)'};color:${i.status === 'open' ? 'var(--down)' : 'var(--ok)'}">${i.status === 'open' ? 'En cours' : 'Résolu'}</span></div>
          <p class="small dim" style="margin:4px 0 0">${esc(i.ref)} · ${p ? `<a href="#/probes/${p.id}">${esc(p.name)}</a>` : 'Général'} · ${i.auto_opened ? 'ouvert automatiquement' : 'déclaré'} le ${fmt.full(i.started_at)}${i.resolved_at ? ` · résolu après ${fmt.dur(i.resolved_at - i.started_at)}` : ''}</p></div>
          ${can('incidents.manage') ? `<div class="row"><button class="btn" data-pub>${i.public ? 'Masquer du public' : 'Rendre public'}</button><button class="btn" data-cm>${i.close_mode === 'auto' ? 'Passer en clôture manuelle' : 'Passer en clôture auto'}</button><button class="btn danger" data-del>Supprimer</button></div>` : ''}</div>
        <div class="cols"><section class="main"><div class="card pad">${timeline(i.updates)}</div></section><aside class="aside">${i.status === 'open' && can('incidents.manage') ? A.composer(i) : '<div class="card pad small muted">Incident clôturé. Vous pouvez encore ajouter une note via l’API ou le rouvrir en déclarant un nouvel incident.</div>'}</aside></div>`;
      $view().onclick = async (e) => {
        const b = e.target.closest('button'); if (!b) return;
        if (A.composerClick(b)) return;
        if (b.dataset.pub !== undefined) { await api('PUT', `/api/incidents/${i.id}`, { public: !i.public }); this.render(parts); }
        if (b.dataset.cm !== undefined) { await api('PUT', `/api/incidents/${i.id}`, { close_mode: i.close_mode === 'auto' ? 'manual' : 'auto' }); this.render(parts); }
        if (b.dataset.del !== undefined && await A.confirm('Supprimer définitivement cet incident et sa chronologie ?')) { await api('DELETE', `/api/incidents/${i.id}`); A.go('#/incidents'); }
      };
    },
  };

  // ======================= Users =======================
  A.views.users = {
    async render() {
      [this.users, this.ugroups] = await Promise.all([api('GET', '/api/users'), api('GET', '/api/user-groups').catch(() => [])]); nav('users');
      if (!this.sel || !this.users.find((u) => u.id === this.sel)) this.sel = (this.users.find((u) => !u.protected) || this.users[0]).id;
      this.draw();
    },
    draw() {
      const u = this.users.find((x) => x.id === this.sel);
      const groups = [['Sondes', ['probes.view', 'probes.manage']], ['Console', ['console.read', 'console.write']], ['Services', ['service.restart', 'service.stop', 'schedule.manage']],
        ['Incidents', ['incidents.manage', 'maintenance.manage']], ['Administration', ['hosts.manage', 'webhooks.manage', 'status.edit', 'users.manage', 'settings.manage']]];
      const roleL = { superadmin: 'Super-admin', admin: 'Admin', user: 'Utilisateur' };
      const full = u && (u.role === 'superadmin' || u.role === 'admin');
      $view().innerHTML = `<div class="page-h"><div><h1>Utilisateurs & permissions</h1><p class="small dim" style="margin:4px 0 0">Les admins ont tous les accès. Les utilisateurs n'ont que les permissions cochées.</p></div><button class="btn primary" data-new>+ Ajouter un utilisateur</button></div>
        <div class="cols"><section class="main card" style="overflow:hidden"><div class="tw"><table class="t" style="min-width:600px"><thead><tr><th scope="col" style="width:34%">Utilisateur</th><th scope="col" style="width:20%">Rôle</th><th scope="col" style="width:26%">Accès</th><th scope="col" style="width:20%">Dernière connexion</th></tr></thead><tbody>
          ${this.users.map((x) => `<tr data-sel="${x.id}" style="cursor:pointer;${x.id === this.sel ? 'background:var(--surface-2)' : ''}"><th scope="row"><button class="btn ghost" style="padding:0;color:var(--text);font-weight:500" data-sel="${x.id}">${esc(x.username)}</button><div class="small dim">${esc(x.note || x.email || '')}${x.protected ? ' · protégé' : ''}</div></th>
            <td><span class="pill" style="${x.role === 'user' ? 'background:var(--line-2);color:var(--text-2)' : 'background:rgba(255,106,61,.12);color:var(--accent-soft)'}">${roleL[x.role]}</span></td><td class="muted">${x.role === 'user' ? `${x.permissions.length} permissions` : 'Tous les accès'}</td><td class="muted">${x.last_login ? fmt.ago(x.last_login) : 'jamais'}</td></tr>`).join('')}</tbody></table></div></section>
        ${u ? `<section class="aside card pad stack"><div class="row" style="justify-content:space-between"><h2 style="margin:0;font-size:15px">${esc(u.username)}</h2><span class="k">${full ? 'Tous les accès' : `${u.permissions.length} / ${Object.keys(A.perms).length}`}</span></div>
          ${!u.protected && A.me.role === 'superadmin' ? `<div><div class="k" style="margin-bottom:6px">Rôle</div><div class="seg full"><button data-role="user" class="${u.role === 'user' ? 'on' : ''}">Utilisateur</button><button data-role="admin" class="${u.role === 'admin' ? 'on' : ''}">Admin</button></div></div>` : ''}
          ${groups.map(([n, ks]) => `<div class="stack" style="gap:2px"><div class="tiny dim" style="font-weight:500;letter-spacing:.06em;text-transform:uppercase;padding-bottom:4px">${n}</div>${ks.map((k) => { const on = full || u.permissions.includes(k); return `<button class="toggle ${on ? 'on' : ''}" data-perm="${k}" ${full || u.protected ? 'disabled' : ''} aria-pressed="${on}"><span class="tr"></span><span class="grow">${esc(A.perms[k])}</span><code class="tiny dim">${k}</code></button>`; }).join('')}</div>`).join('')}
          <div class="stack" style="gap:6px"><div class="tiny dim" style="font-weight:500;letter-spacing:.06em;text-transform:uppercase;padding-bottom:2px">Groupes d’accès</div>
            ${this.ugroups.length ? `<div class="row" style="gap:6px">${this.ugroups.map((g) => { const on = g.members.includes(u.id); return `<button class="chip ${on ? 'on' : ''}" data-ugm="${g.id}" aria-pressed="${on}">${esc(g.name)}</button>`; }).join('')}</div><span class="hint">Donnent accès aux pages de statut privées.${full ? ' Un admin voit déjà toutes les pages.' : ''}</span>` : '<span class="hint">Aucun groupe d’accès. Créez-en dans Étiquettes & pages → Groupes d’accès.</span>'}</div>
          <div class="row"><button class="btn" data-pw>Changer le mot de passe</button>${!u.protected && u.id !== A.me.id ? '<button class="btn danger" data-del>Supprimer</button>' : ''}</div>
          ${u.protected ? '<p class="hint" style="margin:0">Compte protégé (défini dans .env ou administrateur principal) : il garde tous les accès et ne peut pas être supprimé.</p>' : ''}</section>` : ''}</div>
        <p class="hint" style="margin:0">Les groupes d’accès aux pages de statut privées se créent dans <a href="#/labels/groups">Étiquettes & pages → Groupes d’accès</a>.</p>`;
      $view().onclick = async (e) => {
        const b = e.target.closest('[data-sel],button'); if (!b) return;
        if (b.dataset.sel) { this.sel = +b.dataset.sel; return this.draw(); }
        try {
          if (b.dataset.ugm) { const g = this.ugroups.find((x) => x.id === +b.dataset.ugm); const members = g.members.includes(u.id) ? g.members.filter((x) => x !== u.id) : [...g.members, u.id]; await api('PUT', `/api/user-groups/${g.id}`, { members }); this.ugroups = await api('GET', '/api/user-groups'); return this.draw(); }
        } catch (x) { return toast(x.message, 'err'); }
        if (b.dataset.new !== undefined) return this.create();
        if (b.dataset.perm) { const perms = u.permissions.includes(b.dataset.perm) ? u.permissions.filter((x) => x !== b.dataset.perm) : [...u.permissions, b.dataset.perm]; Object.assign(u, await api('PUT', `/api/users/${u.id}`, { permissions: perms })); return this.draw(); }
        if (b.dataset.role) { Object.assign(u, await api('PUT', `/api/users/${u.id}`, { role: b.dataset.role })); return this.draw(); }
        if (b.dataset.del !== undefined && await A.confirm(`Supprimer ${u.username} ?`)) { await api('DELETE', `/api/users/${u.id}`); this.sel = null; return this.render(); }
        if (b.dataset.pw !== undefined) A.modal(`<h2 style="margin:0;font-size:17px">Nouveau mot de passe pour ${esc(u.username)}</h2><label class="field">Mot de passe<input class="in" type="password" name="pw" minlength="8"></label><div class="row" style="justify-content:flex-end"><button class="btn" data-close>Annuler</button><button class="btn primary" data-go>Enregistrer</button></div>`,
          (m, close) => { m.querySelector('[data-go]').onclick = async () => { try { await api('PUT', `/api/users/${u.id}`, { password: m.querySelector('[name=pw]').value }); close(); toast('Mot de passe modifié', 'ok'); } catch (x) { toast(x.message, 'err'); } }; });
      };
    },
    create() {
      A.modal(`<h2 style="margin:0;font-size:17px">Ajouter un utilisateur</h2><div class="f2"><label class="field">Nom d'utilisateur<input class="in" name="username" required></label><label class="field">E-mail<input class="in" type="email" name="email"></label></div>
        <label class="field">Mot de passe<input class="in" type="password" name="password" minlength="8" required></label><label class="field">Note (ex. Modération)<input class="in" name="note"></label>
        <div class="hint">Les permissions se règlent ensuite dans le panneau de droite.</div><div class="row" style="justify-content:flex-end"><button class="btn" data-close>Annuler</button><button class="btn primary" data-go>Créer</button></div>`, (m, close) => {
        m.querySelector('[data-go]').onclick = async () => {
          const v = (n) => m.querySelector(`[name=${n}]`).value;
          try { const u = await api('POST', '/api/users', { username: v('username'), email: v('email'), password: v('password'), note: v('note'), permissions: ['probes.view', 'console.read'] }); close(); this.sel = u.id; toast('Utilisateur créé', 'ok'); this.render(); } catch (x) { toast(x.message, 'err'); }
        };
      });
    },
  };

  document.addEventListener('DOMContentLoaded', () => boot().catch((e) => { $view().innerHTML = `<div class="empty">${esc(e.message)}</div>`; }));
})();
