/* Public status page */
(function () {
  const { esc, api, fmt, STATUS, st, logoMark, barsHtml, bindBars, ws, applyAccent, toast } = PHX;
  let data = null;
  let period = new URLSearchParams(location.search).get('period') || null;
  let viewAs = 'admin';
  let panelOpen = false;
  const closed = JSON.parse(localStorage.getItem('phx_closed') || '{}');
  const barIndex = new Map();
  let lastAt = null; let nextAt = null; let loading = false;
  // /status/<slug> served by this script = one of the extra status pages (the others are service detail pages).
  const pageSlug = (location.pathname.match(/^\/status\/([a-z0-9-]+)\/?$/) || [])[1] || null;

  const OVERALL = {
    up: ['Tous les systèmes sont opérationnels', 'var(--ok)'], degraded: ['Services partiellement dégradés', 'var(--warn)'],
    down: ['Panne en cours sur certains services', 'var(--down)'], maintenance: ['Maintenance en cours', 'var(--maint)'],
  };

  async function load() {
    try {
      const qs = new URLSearchParams();
      if (period) qs.set('period', period);
      if (pageSlug) qs.set('page', pageSlug);
      data = await api('GET', `/api/public/status${qs.toString() ? `?${qs}` : ''}`);
      period = data.period;
      lastAt = Date.now(); nextAt = lastAt + Math.max(30, +data.site.refresh_s || 300) * 1000;
      render(); paintRefresh();
    } catch (e) {
      // Private page: not logged in → login, then back here. Logged in without access → a clear refusal.
      if (e.status === 401 && pageSlug) { location.href = `/login?next=${encodeURIComponent(location.pathname)}`; return; }
      if (e.status === 403 || e.status === 404) {
        nextAt = null; data = null;
        document.getElementById('main').innerHTML = `<div class="card pad stack" style="max-width:520px;margin:40px auto;text-align:center;align-items:center;gap:12px">
          <svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true" style="color:var(--down)"><rect x="4" y="11" width="16" height="10" rx="2"/><path d="M8 11V7a4 4 0 0 1 8 0v4"/></svg>
          <h1 style="margin:0;font-size:20px">${e.status === 403 ? 'Accès refusé' : 'Page introuvable'}</h1><p class="muted" style="margin:0">${esc(e.message)}</p>
          <a class="btn" href="/">← Page de statut principale</a></div>`;
        return;
      }
      nextAt = Date.now() + 30000; if (data) return; document.getElementById('main').innerHTML = `<div class="empty">Impossible de charger le statut : ${esc(e.message)}</div>`;
    }
  }

  const isAdmin = () => data && data.admin && viewAs === 'admin';
  const blockOn = (k) => data.blocks[k] !== false;
  const showBlock = (k) => blockOn(k) || isAdmin();
  const wrapBlock = (k, html) => {
    if (!showBlock(k)) return '';
    return blockOn(k) ? html : `<div class="stack hidden-block" style="gap:8px"><span class="ao">Masqué au public · visible admin</span>${html}</div>`;
  };

  function render() {
    const s = data.site;
    applyAccent(s.accent);
    document.title = data.page ? `${data.page.name} · ${s.name}` : `Statut · ${s.name}`;
    document.getElementById('brand').innerHTML = `${logoMark(s.logo_url, 30, s.show_name === false ? s.name : '')}${s.show_name !== false ? `<span style="font-size:16px;font-weight:600;letter-spacing:-.02em">${esc(s.name)}</span>` : ''}<span class="small dim">Statut</span>`;
    document.getElementById('nav').innerHTML = `${data.admin ? `<span class="k">Voir comme</span><div class="seg" role="group" aria-label="Voir comme"><button data-view="visitor" class="${viewAs === 'visitor' ? 'on' : ''}">Visiteur</button><button data-view="admin" class="${viewAs === 'admin' ? 'on' : ''}">Admin</button></div>` : ''}
      ${s.discord_url ? `<a class="btn" href="${esc(s.discord_url)}" target="_blank" rel="noopener">Discord</a>` : ''}
      <a class="btn primary" href="${data.user ? '/admin' : '/login'}">${data.user ? 'Panel' : 'Admin'}</a>`;
    document.getElementById('foot').innerHTML = `${s.footer ? `<div>${esc(s.footer)}</div>` : ''}${s.show_refresh ? '<div id="refresh" class="stack" style="gap:2px;margin-top:12px"></div>' : ''}<div style="margin-top:14px">${PHX.credit()}</div>`;
    renderAdminBar();

    const [title, color] = OVERALL[data.overall] || OVERALL.up;
    const bits = [];
    if (data.counts.incidents) bits.push(`${data.counts.incidents} incident${data.counts.incidents > 1 ? 's' : ''} en cours`);
    if (data.counts.maintenances) bits.push(`${data.counts.maintenances} maintenance${data.counts.maintenances > 1 ? 's' : ''}`);
    let html = `<section class="stack" style="gap:10px">
      <div class="pill" style="align-self:flex-start;background:color-mix(in srgb, ${color} 10%, transparent);border:1px solid color-mix(in srgb, ${color} 25%, transparent);color:${color};font-size:13px;padding:5px 12px 5px 8px">
        <span class="dot" style="background:${color};box-shadow:0 0 0 4px color-mix(in srgb, ${color} 20%, transparent)"></span>${bits.length ? esc(bits.join(' · ')) : 'Aucun incident'}</div>
      <h1 style="margin:0;font-size:clamp(30px,5vw,44px);font-weight:600;letter-spacing:-.035em;line-height:1.05">${title}</h1>
      <p class="muted" style="margin:0;font-size:15px">Mis à jour en temps réel · ${fmt.full(Date.now())}</p></section>`;
    if (data.page) html = `<div class="row" style="gap:10px;margin-bottom:-12px"><span style="font-size:13px;font-weight:500;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)">${esc(data.page.name)}</span>
      ${data.page.private ? '<span class="pill" style="background:var(--surface-2);border:1px solid var(--line-2);color:var(--muted)">Page privée</span>' : ''}<span class="grow"></span><a class="small" href="/">Page principale →</a></div>` + html;

    html += wrapBlock('incident', data.incidents.map((i) => {
      const last = i.updates[0] || {};
      const lbl = (PHX.STATES[i.state] || [i.state])[0];
      return `<a href="${i.probe_slug ? `/status/${esc(i.probe_slug)}` : '#'}" class="card" style="display:block;padding:20px 22px;text-decoration:none;color:inherit;border-color:rgba(245,184,65,.3)">
        <div class="row"><span class="pill" style="background:rgba(245,184,65,.12);color:var(--warn)">Incident · ${esc(lbl)}</span>
        <span style="font-size:16px;font-weight:600">${esc(i.title)}</span><span class="small dim" style="margin-left:auto">ouvert ${fmt.ago(i.started_at)}</span></div>
        <p style="margin:12px 0 0;color:var(--text-2);line-height:1.55"><b style="color:var(--text)">${last.ts ? fmt.time(last.ts) : ''} —</b> ${esc(last.message || '')}</p>
        <div style="margin-top:12px;font-size:13px;color:var(--accent-soft);font-weight:500">Voir la chronologie complète →</div></a>`;
    }).join(''));

    html += wrapBlock('maint', data.maintenances.map((m) => {
      const active = m.status === 'active';
      const steps = m.steps || [];
      const firstTodo = steps.findIndex((x) => !x.done);
      return `<div class="card" style="padding:20px 22px;border-color:rgba(91,157,255,.3)">
        <div class="row"><span class="pill" style="background:rgba(91,157,255,.12);color:var(--maint-2)">Maintenance · ${active ? 'En cours' : 'Planifiée'}</span>
        <span style="font-size:16px;font-weight:600">${esc(m.title)}</span><span class="small dim" style="margin-left:auto">${active ? '' : fmt.day(m.starts_at) + ' '}${fmt.time(m.starts_at)} → ${fmt.time(m.ends_at)}</span></div>
        ${m.description ? `<p style="margin:10px 0 0;color:var(--text-2)">${esc(m.description)}</p>` : ''}
        ${m.probes.length ? `<p class="small dim" style="margin:6px 0 0">Services concernés : ${esc(m.probes.join(', '))}</p>` : ''}
        ${steps.length ? `<div class="row" style="margin-top:14px;gap:6px;flex-wrap:nowrap">${steps.map((x, i) => `<div style="flex:1;min-width:0"><div style="height:4px;border-radius:2px;background:${x.done ? 'var(--maint)' : i === firstTodo && active ? 'linear-gradient(90deg,var(--maint) 40%,var(--line-2) 40%)' : 'var(--line-2)'}"></div><div class="small" style="margin-top:6px;color:${x.done ? 'var(--text-2)' : i === firstTodo && active ? 'var(--maint-2)' : 'var(--dim)'};white-space:nowrap;overflow:hidden;text-overflow:ellipsis">${esc(x.name)}</div></div>`).join('')}</div>` : ''}
      </div>`;
    }).join(''));

    html += wrapBlock('stats', `<section class="grid" style="--min:200px">${data.stats.map((x) => `<div class="card kpi"><div class="k">${esc(x.label)}</div><div class="v">${esc(x.value)}</div></div>`).join('')}</section>`);

    const modern = data.site.layout === 'modern';
    html += `<div class="row" style="justify-content:space-between"><h2 style="margin:0;font-size:18px;font-weight:600">Services</h2>
      <div class="row"><span class="k">${esc(data.periodLabel)}</span><div class="seg" role="group" aria-label="Période">${['24h', '7j', '30j', '90j'].map((p) => `<button data-period="${p}" class="${p === period ? 'on' : ''}">${fmt.lang === 'fr' ? p : p.replace('j', 'd')}</button>`).join('')}</div></div></div>`;
    barIndex.clear();
    // Probes kept off the public pages (private group, hidden tag) stay visible to admins only, with a badge.
    const shown = data.groups.filter((g) => !g.private || isAdmin()).map((g) => ({ ...g, items: g.items.filter((p) => !p.private || isAdmin()) })).filter((g) => g.items.length);
    html += `<div class="stack" style="gap:${modern ? 40 : 14}px" id="groups">${shown.map((g) => (modern ? groupModern(g) : groupClassic(g))).join('') || '<div class="empty">Aucun service public pour le moment.</div>'}</div>`;
    if (!modern) html += `<div class="row legend small dim" style="gap:16px;margin-top:-12px"><span><i style="background:var(--ok)"></i>Opérationnel</span><span><i style="background:var(--warn)"></i>Dégradé</span><span><i style="background:var(--down)"></i>Panne</span><span><i style="background:var(--maint)"></i>Maintenance</span><span><i style="background:var(--line-2)"></i>Pas de données</span></div>`;

    html += wrapBlock('past', `<section class="stack" style="gap:12px"><h2 style="margin:0;font-size:15px;font-weight:600">Incidents passés</h2>
      ${data.past.length ? data.past.map((i) => `<a href="${i.probe_slug ? `/status/${esc(i.probe_slug)}` : '#'}" class="card row" style="padding:14px 18px;text-decoration:none;color:inherit;gap:12px">
        <span class="mono small dim" style="min-width:64px">${fmt.day(i.started_at)}</span><span style="font-weight:500;flex:1 1 260px">${esc(i.title)}</span>
        <span class="pill" style="background:var(--surface-2);border:1px solid var(--line-2);color:var(--muted)">${i.auto_closed ? 'Clôturé automatiquement' : 'Résolu par l’équipe'}</span>
        <span class="small" style="color:var(--ok)">Résolu · ${fmt.dur((i.resolved_at || Date.now()) - i.started_at)}</span></a>`).join('') : '<p class="dim small" style="margin:0">Aucun incident sur les 30 derniers jours.</p>'}</section>`);

    const main = document.getElementById('main');
    main.innerHTML = html;
  }

  const ck = (g) => (pageSlug ? `${pageSlug}:${g.id}` : String(g.id));
  const isOpen = (g) => (closed[ck(g)] !== undefined ? !closed[ck(g)] : !g.collapsed);
  function groupSummary(g) {
    const rank = { up: 0, paused: 0, pending: 0, maintenance: 1, degraded: 2, down: 3 };
    const worst = g.items.reduce((a, p) => (rank[p.status] > rank[a] ? p.status : a), 'up');
    return { worst, text: worst === 'up' ? 'Tout est opérationnel' : worst === 'maintenance' ? 'Maintenance en cours' : STATUS[worst] };
  }
  function groupClassic(g) {
    const open = isOpen(g); const sm = groupSummary(g);
    return `<section class="card grp${open ? '' : ' closed'}"><button class="grp-head" data-grp="${esc(g.id)}" aria-expanded="${open}">
      <span class="dim" style="width:12px">${open ? '▾' : '▸'}</span>${g.color ? `<span class="dot" style="width:8px;height:8px;background:${esc(g.color)}"></span>` : ''}<span style="font-size:15px;font-weight:600">${esc(g.name)}</span><span class="k">${g.items.length} service${g.items.length > 1 ? 's' : ''}</span>${g.private ? '<span class="ao">Groupe privé · visible admin</span>' : ''}
      <span class="grow"></span><span class="small ${st(sm.worst)} st-text">● ${esc(sm.text)}</span></button>
      ${open ? g.items.map((p) => { barIndex.set(String(p.id), p.bars); return `<div class="svc ${st(p.status)}">
        <div class="row"><span class="st-dot"></span><a href="/status/${esc(p.slug)}" style="font-size:15px;font-weight:500;color:var(--text);text-decoration:none">${esc(p.name)}</a>
        ${p.private && !g.private ? '<span class="ao">Masqué au public · visible admin</span>' : ''}<span class="small dim">${esc(p.info || '')}</span><span class="grow"></span><span class="small st-text">${STATUS[p.status] || p.status}</span>
        <span class="mono small muted" style="min-width:70px;text-align:right">${fmt.pct(p.uptime)}</span></div>
        ${showBlock('history') ? `<div data-probe="${p.id}" class="${blockOn('history') ? '' : 'hidden-block'}">${barsHtml(p.bars, { href: `/status/${p.slug}` })}</div>` : ''}</div>`; }).join('') : ''}
    </section>`;
  }
  function groupModern(g) {
    const open = isOpen(g); const sm = groupSummary(g);
    return `<section class="stack" style="gap:16px"><button class="row" data-grp="${esc(g.id)}" aria-expanded="${open}" style="background:none;border:0;color:var(--text);cursor:pointer;padding:0;text-align:left;align-items:baseline;gap:12px;flex-wrap:nowrap">
      ${g.color ? `<span class="dot" style="width:8px;height:8px;background:${esc(g.color)};align-self:center"></span>` : ''}<span style="font-size:13px;font-weight:500;letter-spacing:.08em;text-transform:uppercase;color:var(--muted)">${esc(g.name)}</span><span class="k">${g.items.length} service${g.items.length > 1 ? 's' : ''}</span>${g.private ? '<span class="ao">Groupe privé · visible admin</span>' : ''}
      <span style="flex:1;height:1px;background:var(--line);align-self:center"></span><span class="small ${st(sm.worst)} st-text">${esc(sm.text)} ${open ? '▾' : '▸'}</span></button>
      ${open ? `<div class="grid" style="--min:300px;gap:16px">${g.items.map((p) => { barIndex.set(String(p.id), p.bars); return `<div class="card mcard ${st(p.status)}">
        <div class="row" style="flex-wrap:nowrap"><a href="/status/${esc(p.slug)}" style="font-size:16px;font-weight:500;color:var(--text);text-decoration:none">${esc(p.name)}</a>${p.private && !g.private ? '<span class="ao">Masqué au public</span>' : ''}<span class="grow"></span>
        <span class="row small st-text" style="gap:6px;flex-wrap:nowrap"><span class="dot" style="width:6px;height:6px;background:var(--c)"></span>${STATUS[p.status] || p.status}</span></div>
        <div><div style="font-size:34px;font-weight:600;letter-spacing:-.04em;line-height:1">${fmt.pct(p.uptime)}</div><div class="k" style="margin-top:6px">uptime · ${({ '24h': '24 h', '7j': '7 jours', '30j': '30 jours', '90j': '90 jours' })[period]}</div></div>
        ${showBlock('history') ? `<div data-probe="${p.id}" class="${blockOn('history') ? '' : 'hidden-block'}">${barsHtml(p.bars, { modern: true, href: `/status/${p.slug}` })}</div>` : ''}
        <div class="k row" style="justify-content:space-between"><span>${esc(p.info || '')}</span><span class="mono">${p.latency !== null && p.latency !== undefined ? p.latency + ' ms' : ''}</span></div></div>`; }).join('')}</div>` : ''}
    </section>`;
  }

  function renderAdminBar() {
    const bar = document.getElementById('adminbar');
    if (!isAdmin()) { bar.hidden = true; return; }
    bar.hidden = false;
    const B = [['incident', 'Incident en cours'], ['maint', 'Maintenances'], ['stats', 'Statistiques'], ['history', 'Historique (cases)'], ['past', 'Incidents passés']];
    bar.innerHTML = `<div style="border-top:1px solid var(--line);background:rgba(255,106,61,.05)"><div class="wrap row" style="padding-top:10px;padding-bottom:10px">
      <span class="small" style="color:var(--accent-soft);font-weight:500">Connecté en admin</span><span class="k grow">Les blocs désactivés restent visibles pour vous seulement.</span>
      <button class="btn sm" data-panel aria-expanded="${panelOpen}">Personnaliser la page ${panelOpen ? '▴' : '▾'}</button></div>
      ${panelOpen ? `<div class="wrap row" style="padding-bottom:16px;gap:24px;align-items:flex-start">
        <div class="row" style="flex:2 1 420px;gap:8px 18px">${B.map(([k, n]) => `<button class="toggle ${data.blocks[k] !== false ? 'on' : ''}" data-block="${k}" aria-pressed="${data.blocks[k] !== false}"><span class="tr"></span>${n}</button>`).join('')}</div>
        <div class="stack" style="flex:1 1 220px;gap:6px"><span class="k">Style des services</span><div class="seg full"><button data-layout="classic" class="${data.site.layout !== 'modern' ? 'on' : ''}">Classique</button><button data-layout="modern" class="${data.site.layout === 'modern' ? 'on' : ''}">Moderne</button></div></div>
      </div>` : ''}</div>`;
  }

  async function saveSetting(patch) {
    try { await api('PUT', '/api/settings', patch); await load(); } catch (e) { toast(e.message, 'err'); }
  }

  document.addEventListener('click', (e) => {
    const t = e.target.closest('button'); if (!t) return;
    if (t.dataset.period) { period = t.dataset.period; history.replaceState(null, '', `${location.pathname}?period=${period}`); load(); }
    else if (t.dataset.grp !== undefined) { const g = data.groups.find((x) => String(x.id) === t.dataset.grp); closed[ck(g)] = isOpen(g); localStorage.setItem('phx_closed', JSON.stringify(closed)); render(); }
    else if (t.dataset.view) { viewAs = t.dataset.view; render(); }
    else if (t.dataset.panel !== undefined) { panelOpen = !panelOpen; renderAdminBar(); }
    else if (t.dataset.block) { saveSetting({ blocks: { ...data.blocks, [t.dataset.block]: data.blocks[t.dataset.block] === false } }); }
    else if (t.dataset.layout) { saveSetting({ layout: t.dataset.layout }); }
  });
  bindBars(document.body, (a) => barIndex.get(a.closest('[data-probe]').dataset.probe));

  let pending = null;
  const soon = () => { if (!pending) pending = setTimeout(() => { pending = null; load(); }, 4000); };
  ws('public', (m) => { if (m.t === 'reload') return location.reload(); if (m.t === 'status' || m.t === 'refresh') soon(); });
  // « Dernière mise à jour / Actualisation dans » — full refresh on top of the live WebSocket updates.
  const pad = (n) => String(n).padStart(2, '0');
  const stamp = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; };
  function paintRefresh() {
    const el = document.getElementById('refresh'); if (!el || !lastAt) return;
    const left = Math.max(0, Math.round((nextAt - Date.now()) / 1000));
    el.innerHTML = `<span>Dernière mise à jour : <span class="mono">${stamp(lastAt)}</span></span><span>Actualisation dans : <span class="mono">${pad(Math.floor(left / 60))}:${pad(left % 60)}</span></span>`;
  }
  setInterval(async () => {
    if (nextAt && Date.now() >= nextAt && !loading) { loading = true; try { await load(); } finally { loading = false; } }
    paintRefresh();
  }, 1000);
  load();
})();
