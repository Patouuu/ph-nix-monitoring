/* Phénix admin SPA — hosting panels (Pterodactyl, Pelican, Pyrodactyl) */
(function () {
  const { esc, api, toast, fmt } = PHX;
  const A = window.A;
  const $view = () => document.getElementById('view');
  const can = (p) => A.can(p);

  A.HOST_TYPES = [['pterodactyl', 'Pterodactyl'], ['pelican', 'Pelican'], ['pyrodactyl', 'Pyrodactyl']];
  A.canHosts = () => can('hosts.manage') || can('probes.manage');
  const STATE = { running: ['En ligne', 'var(--ok)'], starting: ['Démarrage…', 'var(--warn)'], stopping: ['Arrêt…', 'var(--warn)'], offline: ['Arrêté', 'var(--faint)'], unknown: ['Inconnu', 'var(--faint)'] };
  A.hostState = (s) => { const [n, c] = STATE[s] || [s || '—', 'var(--faint)']; return `<span class="row" style="gap:6px;flex-wrap:nowrap;color:${c === 'var(--faint)' ? 'var(--muted)' : c}"><span style="width:7px;height:7px;border-radius:50%;background:${c};flex:none"></span>${esc(n)}</span>`; };
  // Sizes in the panel language: "1,5 Go" in French, "1.5 GB" in English.
  const FRL = PHX.fmt.lang === 'fr';
  const U = FRL ? { G: 'Go', M: 'Mo', K: 'Ko' } : { G: 'GB', M: 'MB', K: 'KB' };
  const decS = (n, d) => { const s = n.toFixed(d); return FRL ? s.replace('.', ',') : s; };
  A.bytes = (b) => (b == null ? '—' : b >= 1073741824 ? `${decS(b / 1073741824, 1)} ${U.G}` : b >= 1048576 ? `${Math.round(b / 1048576)} ${U.M}` : `${Math.round(b / 1024)} ${U.K}`);
  A.mb = (mb) => (!mb ? '∞' : mb >= 1024 ? `${decS(mb / 1024, mb % 1024 ? 1 : 0)} ${U.G}` : `${mb} ${U.M}`);
  const limitMb = A.mb;
  const hostIcon = (ok) => `<span style="width:40px;height:40px;border-radius:10px;background:var(--surface-2);border:1px solid var(--line-2);display:grid;place-items:center;flex:none"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="${ok ? 'var(--maint)' : 'var(--muted)'}" stroke-width="2" aria-hidden="true"><rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.5h.01M7 16.5h.01"/></svg></span>`;
  const statusLine = (h) => h.status === 'ok' ? '<span class="small" style="color:var(--ok)">● Connecté</span>'
    : h.status === 'error' ? `<span class="small" style="color:var(--down)">● ${esc(h.last_error || 'Erreur')}</span>` : '<span class="small dim">● Non vérifié</span>';

  // ======================= Hébergeurs page =======================
  A.views.hosts = {
    async render() {
      if (!A.canHosts()) { $view().innerHTML = '<div class="empty">Permission « Gérer les hébergeurs » requise.</div>'; return; }
      this.list = await api('GET', '/api/hosts');
      this.servers = this.servers || {};
      this.draw();
      this.list.forEach((h) => this.loadServers(h.id));
    },
    async loadServers(id) {
      this.servers[id] = { loading: true, list: (this.servers[id] || {}).list };
      this.paintServers(id);
      try { this.servers[id] = { list: await api('GET', `/api/hosts/${id}/servers?stats=1`) }; }
      catch (x) { this.servers[id] = { error: x.message }; }
      const h = this.list.find((x) => x.id === id);
      if (h) { if (this.servers[id].error) { h.status = 'error'; h.last_error = this.servers[id].error; } else { h.status = 'ok'; h.server_count = this.servers[id].list.length; } }
      if (A.cur === this) { this.paintHead(id); this.paintServers(id); }
    },
    draw() {
      const manage = can('hosts.manage');
      $view().innerHTML = `<div class="page-h"><div><h1>Hébergeurs</h1><p class="small dim" style="margin:4px 0 0;max-width:680px">Connectez vos panels d’hébergement (Pterodactyl, Pelican, Pyrodactyl) avec une clé API client pour démarrer, arrêter, redémarrer vos serveurs et voir leur console, même s’ils ont planté.</p></div>
        ${manage ? '<button class="btn accent" data-add>+ Ajouter un hébergeur</button>' : ''}</div>
        <div class="stack" style="gap:18px">${this.list.map((h) => `<section class="card" style="overflow:hidden" id="host-${h.id}"><div id="hh-${h.id}">${this.head(h)}</div><div id="hs-${h.id}"></div></section>`).join('')
          || `<div class="empty">Aucun hébergeur.${manage ? ' Cliquez sur « + Ajouter un hébergeur » et collez une clé API client (<code>ptlc_…</code>).' : ''}</div>`}
        <div class="grid" style="--min:260px">
          <div class="card pad stack" style="gap:4px"><span style="font-weight:600;font-size:13px">Une clé pour tous vos serveurs</span><span class="small muted">Une clé client donne accès à tous les serveurs du compte : chaque sonde choisit ensuite le sien. Une clé propre à une sonde reste possible dans son formulaire.</span></div>
          <div class="card pad stack" style="gap:4px"><span style="font-weight:600;font-size:13px">Clé jamais affichée</span><span class="small muted">Chiffrée en base (AES-256-GCM), masquée après l’enregistrement, jamais envoyée au navigateur ni à la page publique.</span></div>
          <div class="card pad stack" style="gap:4px"><span style="font-weight:600;font-size:13px">Permissions</span><span class="small muted">« Gérer les hébergeurs » pour les clés ; « Démarrer / redémarrer », « Arrêter / kill » et « Console » pour les actions sur les serveurs.</span></div>
        </div></div>`;
      this.list.forEach((h) => this.paintServers(h.id));
      $view().onclick = (e) => this.click(e);
    },
    head(h) {
      const manage = can('hosts.manage');
      return `<div class="row" style="padding:18px 20px;gap:14px;border-bottom:1px solid var(--line)">${hostIcon(h.status === 'ok')}
        <div class="grow" style="min-width:220px"><div class="row" style="gap:10px"><span style="font-weight:600;font-size:15px">${esc(h.name)}</span><span class="tag">${esc(h.type_label)}</span>${statusLine(h)}</div>
          <div class="small dim mono" style="margin-top:2px;overflow-wrap:anywhere">${esc(h.url)} · clé ${esc(h.key_hint || '••••')}${h.last_check ? ` · vérifié ${fmt.ago(h.last_check)}` : ''}${h.admin_all ? ' · tous les serveurs (admin)' : ''}</div></div>
        <div class="row" style="gap:18px;padding-right:6px"><div><div style="font-size:18px;font-weight:600">${h.server_count ?? '—'}</div><div class="tiny dim">serveurs</div></div><div><div style="font-size:18px;font-weight:600">${h.probes.length}</div><div class="tiny dim">sondes liées</div></div></div>
        <div class="row" style="gap:6px"><button class="btn sm" data-refresh="${h.id}">Actualiser</button>${manage ? `<button class="btn sm" data-edit="${h.id}">Modifier</button><button class="btn sm danger" data-del="${h.id}">Supprimer</button>` : ''}</div></div>`;
    },
    paintHead(id) { const h = this.list.find((x) => x.id === id); const el = document.getElementById(`hh-${id}`); if (h && el) el.innerHTML = this.head(h); },
    paintServers(id) {
      const el = document.getElementById(`hs-${id}`); if (!el) return;
      const s = this.servers[id] || {};
      if (s.error) { el.innerHTML = `<div class="pad small" style="color:var(--warn)">${esc(s.error)}. Les sondes liées restent surveillées, mais le contrôle (démarrer / arrêter / console) est indisponible tant que la connexion échoue.</div>`; return; }
      if (!s.list) { el.innerHTML = '<div class="pad small dim"><span class="spin"></span> Chargement des serveurs…</div>'; return; }
      if (!s.list.length) { el.innerHTML = '<div class="pad small dim">Aucun serveur visible avec cette clé. Pour un compte admin qui ne possède pas les serveurs, cochez « Inclure tous les serveurs du panel » dans Modifier.</div>'; return; }
      const canProbe = can('probes.manage');
      el.innerHTML = `<div class="tw"><table class="t" style="min-width:860px"><thead><tr><th scope="col" style="width:27%">Serveur</th><th scope="col" style="width:11%">Identifiant</th><th scope="col" style="width:12%">État</th><th scope="col" style="width:9%">CPU</th><th scope="col" style="width:14%">RAM</th><th scope="col" style="width:13%">Sonde liée</th><th scope="col" style="width:14%"><span class="sr">Actions</span></th></tr></thead><tbody>
        ${s.list.map((v) => `<tr><th scope="row"><div style="font-weight:500">${esc(v.name)}</div><div class="small dim">${v.ip ? `<span class="mono">${esc(v.ip)}:${esc(v.port)}</span>` : ''}${v.node ? ` · ${esc(v.node)}` : ''}${v.suspended ? ' · <span style="color:var(--down)">suspendu</span>' : ''}${v.installing ? ' · installation…' : ''}</div></th>
          <td class="mono small">${esc(v.id)}</td><td class="small">${A.hostState(v.state)}</td>
          <td class="small mono">${v.cpu != null && v.state === 'running' ? `${Math.round(v.cpu)} %` : '—'}</td>
          <td class="small mono">${v.mem != null && v.state === 'running' ? `${A.bytes(v.mem)} / ${limitMb(v.limits && v.limits.memory)}` : '—'}</td>
          <td class="small">${v.probes && v.probes.length ? v.probes.map((p) => `<a href="#/probes/${p.id}">${esc(p.name)}</a>`).join(', ') : '<span class="dim">Aucune</span>'}</td>
          <td style="text-align:right">${v.probes && v.probes.length ? `<a class="small" href="#/probes/${v.probes[0].id}">Ouvrir →</a>` : canProbe ? `<a class="small" style="color:var(--accent-soft)" href="#/probes/new?host=${id}&server=${encodeURIComponent(v.id)}&sname=${encodeURIComponent(v.name)}${v.ip ? `&ip=${encodeURIComponent(v.ip)}&port=${v.port}` : ''}">+ Créer une sonde</a>` : ''}</td></tr>`).join('')}</tbody></table></div>
        ${s.loading ? '<div class="small dim" style="padding:8px 16px">Actualisation…</div>' : ''}`;
    },
    async click(e) {
      const b = e.target.closest('button'); if (!b) return;
      if (b.dataset.add !== undefined) { const h = await A.hostModal(); if (h) this.render(); return; }
      if (b.dataset.refresh) return this.loadServers(+b.dataset.refresh);
      if (b.dataset.edit) { const h = await A.hostModal(this.list.find((x) => x.id === +b.dataset.edit)); if (h) this.render(); return; }
      if (b.dataset.del) {
        const h = this.list.find((x) => x.id === +b.dataset.del);
        if (!(await A.confirm(`Supprimer « ${h.name} » ?${h.probes.length ? ` ${h.probes.length} sonde(s) perdront le contrôle à distance (la surveillance continue).` : ''}`))) return;
        await api('DELETE', `/api/hosts/${h.id}`); toast('Hébergeur supprimé', 'ok'); await A.refreshCommon(); this.render();
      }
    },
  };

  // Test result block, shared by the host modal and the probe form.
  A.hostTestHtml = (t) => t.ok
    ? `<div class="card" style="border-color:var(--ok-dim);background:rgba(61,214,140,.06);padding:12px 14px"><div class="small" style="color:var(--ok);font-weight:500">✓ Connexion réussie · ${t.servers.length} serveur(s) trouvé(s) · ${t.ms} ms</div>
       ${t.servers.length ? `<div class="row" style="gap:6px;margin-top:8px">${t.servers.slice(0, 30).map((s) => `<span class="tag">${esc(s.name)}</span>`).join('')}</div>` : '<div class="small muted" style="margin-top:6px">Aucun serveur visible avec cette clé. Compte admin ? Cochez « Inclure tous les serveurs du panel ».</div>'}</div>`
    : `<div class="card" style="border-color:rgba(242,85,90,.4);background:rgba(242,85,90,.06);padding:12px 14px;color:var(--down);font-size:13px">✕ ${esc(t.error || 'Échec')}</div>`;

  // Create (no arg) or edit a saved connection. Resolves with the saved host, or null.
  A.hostModal = (h) => new Promise((res) => {
    let done = false; const finish = (v) => { if (!done) { done = true; res(v); } };
    let type = h ? h.type : 'pterodactyl';
    const seg = () => A.HOST_TYPES.map(([k, n]) => `<button type="button" data-ht="${k}" class="${type === k ? 'on' : ''}" aria-pressed="${type === k}">${n}</button>`).join('');
    A.modal(`<h2 style="margin:0;font-size:17px">${h ? 'Modifier l’hébergeur' : 'Ajouter un hébergeur'}</h2>
      <div class="field">Type de panel<div class="seg full" id="hts">${seg()}</div></div>
      <div class="f2"><label class="field">Nom<input class="in" name="hname" maxlength="120" value="${h ? esc(h.name) : ''}" placeholder="ex. Pterodactyl maison"></label>
        <label class="field">URL du panel<input class="in code" name="hurl" value="${h ? esc(h.url) : ''}" placeholder="https://panel.exemple.fr"></label></div>
      <label class="field">Clé API client<input class="in code" type="password" name="hkey" autocomplete="off" placeholder="${h ? `${esc(h.key_hint)} (laisser vide pour garder)` : 'ptlc_…'}">
        <span class="hint">Sur le panel : avatar en haut à droite → <b>API Credentials</b> → Create. Elle commence par <code>ptlc_</code> (pas la clé <code>ptla_</code> de l’admin). « Allowed IPs » : l’IP de la machine Phénix, ou vide.</span></label>
      <label class="ck"><input type="checkbox" name="htls" ${!h || h.verify_tls ? 'checked' : ''}><span>Vérifier le certificat HTTPS<span class="hint" style="display:block">Décochez pour un panel local avec certificat auto-signé.</span></span></label>
      <label class="ck"><input type="checkbox" name="hall" ${h && h.admin_all ? 'checked' : ''}><span>Inclure tous les serveurs du panel<span class="hint" style="display:block">Pour un compte administrateur qui n’est pas propriétaire des serveurs.</span></span></label>
      <label class="field">Kill automatique si l’arrêt bloque (s)<input class="in" type="number" name="hstop" min="10" max="600" value="${h ? h.stop_timeout_s : 45}">
        <span class="hint">Redémarrer et Arrêter passent par la commande d’arrêt du jeu. S’il est encore « en arrêt » après ce délai, Phénix le tue (puis le relance pour un redémarrage), au lieu d’attendre les 10 min de Wings.</span></label>
      <div id="htres"></div>
      <div class="row" style="justify-content:space-between"><button class="btn" data-htest>Tester la connexion</button><div class="row"><button class="btn" data-close>Annuler</button><button class="btn primary" data-go>${h ? 'Enregistrer' : 'Ajouter'}</button></div></div>`, (m, close) => {
      m.style.maxWidth = '640px';
      const v = (n) => m.querySelector(`[name=${n}]`);
      const body = () => ({ name: v('hname').value.trim(), type, url: v('hurl').value.trim(), key: v('hkey').value.trim(), verify_tls: v('htls').checked, admin_all: v('hall').checked, stop_timeout_s: Number(v('hstop').value) || 45 });
      m.querySelector('#hts').onclick = (e) => { const b = e.target.closest('[data-ht]'); if (!b) return; type = b.dataset.ht; m.querySelector('#hts').innerHTML = seg(); };
      m.querySelector('[data-htest]').onclick = async (e) => {
        const b = e.currentTarget; b.disabled = true; const out = m.querySelector('#htres'); out.innerHTML = '<span class="small dim"><span class="spin"></span> Test en cours…</span>';
        try { out.innerHTML = A.hostTestHtml(await api('POST', '/api/hosts/test', { ...body(), id: h ? h.id : undefined })); } catch (x) { out.innerHTML = A.hostTestHtml({ ok: false, error: x.message }); }
        b.disabled = false;
      };
      m.querySelector('[data-go]').onclick = async (e) => {
        const d = body();
        if (!d.name) return v('hname').focus();
        if (!d.url) return v('hurl').focus();
        if (!h && !d.key) return v('hkey').focus();
        const b = e.currentTarget; b.disabled = true;
        try {
          const out = h ? await api('PUT', `/api/hosts/${h.id}`, d) : await api('POST', '/api/hosts', d);
          if (out.test && !out.test.ok) toast(`Enregistré, mais la connexion échoue : ${out.test.error}`, 'err'); else toast(h ? 'Hébergeur enregistré' : `Hébergeur ajouté · ${out.test ? out.test.servers.length : 0} serveur(s)`, 'ok');
          await A.refreshCommon(); close(); finish(out);
        } catch (x) { toast(x.message, 'err'); b.disabled = false; }
      };
      m.closest('.modal-bg').addEventListener('click', (e) => { if (e.target.classList.contains('modal-bg') || e.target.closest('[data-close]')) finish(null); });
    });
  });
})();
