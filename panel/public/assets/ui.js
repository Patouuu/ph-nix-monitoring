/* Phénix Monitoring — shared front-end helpers (no framework, no build). */
(function () {
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  async function api(method, url, body) {
    const opt = { method, headers: {}, credentials: 'same-origin' };
    if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
    const res = await fetch(url, opt);
    let data = null; try { data = await res.json(); } catch {}
    if (!res.ok) { const e = new Error((data && data.error) || `Erreur ${res.status}`); e.status = res.status; throw e; }
    return data;
  }

  function toast(msg, type = '') {
    let w = document.querySelector('.toast-wrap');
    if (!w) { w = document.createElement('div'); w.className = 'toast-wrap'; w.setAttribute('role', 'status'); document.body.appendChild(w); }
    const t = document.createElement('div'); t.className = `toast ${type}`; t.textContent = msg; w.appendChild(t);
    setTimeout(() => t.remove(), type === 'err' ? 6000 : 3500);
  }

  const pad = (n) => String(n).padStart(2, '0');
  // Panel language (set by i18n.js): dates, numbers and units follow it.
  const LANG = (window.PHXI18N && window.PHXI18N.lang) || 'fr';
  const FR = LANG === 'fr';
  const LOCALE = FR ? 'fr-FR' : 'en-US';
  const fmt = {
    lang: LANG,
    time: (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; },
    timeS: (t) => { const d = new Date(t); return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; },
    day: (t) => new Date(t).toLocaleDateString(LOCALE, { day: 'numeric', month: 'short' }),
    dayTime: (t) => `${fmt.day(t)} ${fmt.time(t)}`,
    full: (t) => new Date(t).toLocaleString(LOCALE, { dateStyle: 'medium', timeStyle: 'short' }),
    dur(ms) {
      const s = Math.max(0, Math.round(ms / 1000)); if (s < 60) return `${s} s`;
      const m = Math.round(s / 60); if (m < 60) return `${m} min`;
      const h = Math.floor(m / 60); if (h < 24) return m % 60 ? `${h} h ${pad(m % 60)}` : `${h} h`;
      return `${Math.floor(h / 24)} ${FR ? 'j' : 'd'} ${h % 24} h`;
    },
    ago(t) { if (!t) return '—'; const s = (Date.now() - t) / 1000; if (s < 10) return FR ? 'à l’instant' : 'just now'; const d = s < 60 ? `${Math.round(s)} s` : fmt.dur(Date.now() - t); return FR ? `il y a ${d}` : `${d} ago`; },
    pct: (v, d = 2) => (v === null || v === undefined ? '—' : (FR ? `${(v >= 99.995 && d > 0 ? 100 : v).toFixed(v >= 99.995 ? 0 : d).replace('.', ',')} %` : `${(v >= 99.995 && d > 0 ? 100 : v).toFixed(v >= 99.995 ? 0 : d)}%`)),
    num: (n) => (n === null || n === undefined ? '—' : Number(n).toLocaleString(LOCALE)),
    ms: (n) => (n === null || n === undefined ? '—' : `${n} ms`),
    localInput(t) { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`; },
  };

  const STATUS = { up: 'Opérationnel', down: 'Hors ligne', degraded: 'Dégradé', maintenance: 'Maintenance', pending: 'En attente', paused: 'En pause' };
  const STATES = { detecte: ['Détecté', 'var(--down)'], enquete: ['Enquête', 'var(--warn)'], identifie: ['Identifié', 'var(--warn)'], surveillance: ['Surveillance', 'var(--maint)'],
    retabli: ['Rétabli', 'var(--maint)'], resolu: ['Résolu', 'var(--ok)'], redemarrage: ['Redémarrage', 'var(--accent-soft)'], info: ['Info', 'var(--muted)'],
    planned: ['Planifiée', 'var(--maint)'], active: ['En cours', 'var(--maint)'], step: ['Étape', 'var(--maint)'], done: ['Terminée', 'var(--ok)'] };
  const st = (s) => `s-${s || 'pending'}`;
  const T = (s) => (window.PHXI18N && window.PHXI18N.tr ? window.PHXI18N.tr(s) : s);

  const LOGO = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="#09090B" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 22c4.4 0 7-3 7-7 0-3-2-5.5-3.5-7-.4 2-1.5 3-2.5 3 0-3-1-6-4-9 0 4-5 7-5 13 0 4 3.6 7 8 7z"/></svg>';
  const logoMark = (url, size = 30, alt = '') => `<span class="logo-mark${url ? ' custom' : ''}" style="width:${size}px;height:${size}px">${url ? `<img src="${esc(url)}" alt="${esc(alt)}">` : LOGO}</span>`;
  // Author credit: fixed, not a setting (see LICENSE). Shown at the bottom of the status page and of the admin menu.
  const CREDIT_URL = 'https://discord.gg/BpPWaQq';
  const CHAT = '<svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12Z"/></svg>';
  const credit = () => `<a class="credit" href="${CREDIT_URL}" target="_blank" rel="noopener"><span class="logo-mark" style="width:16px;height:16px;border-radius:5px">${LOGO.replace(/width="17" height="17"/, 'width="10" height="10"')}</span><span>Fait avec <b>Phénix Monitoring</b></span><span class="sep" aria-hidden="true"></span><span class="join">${CHAT}Rejoindre le Discord</span></a>`;
  const creditSide = () => `<a class="credit-side" href="${CREDIT_URL}" target="_blank" rel="noopener">Phénix Monitoring · <span>Support Discord</span></a>`;
  // Branding (served with /i18n-data.js): tab icon, and the logo on the login / setup pages.
  const BRAND = window.PHX_BRAND || {};
  function applyFavicon(url) {
    let l = document.querySelector('link[rel="icon"]');
    if (!l) { l = document.createElement('link'); l.rel = 'icon'; document.head.appendChild(l); }
    l.href = url || '/assets/favicon.svg';
  }
  applyFavicon(BRAND.favicon && BRAND.logo ? BRAND.logo : null);
  if (BRAND.login && BRAND.logo) document.querySelectorAll('[data-brand-mark]').forEach((m) => { m.classList.add('custom'); m.innerHTML = `<img src="${esc(BRAND.logo)}" alt="${esc(BRAND.name || '')}">`; });

  function timeline(updates) {
    if (!updates || !updates.length) return '<p class="dim small">Aucune mise à jour.</p>';
    return `<ol class="tl">${updates.map((u) => {
      const [lbl, c] = STATES[u.state] || [u.label || u.state, 'var(--muted)'];
      const who = u.auto ? '⚡ Automatique' : esc(u.author || 'admin');
      return `<li style="--c:${c}"><div class="h"><b>${esc(u.label || lbl)}</b><span class="mono small dim">${fmt.dayTime(u.ts)}</span><span class="tag">${who}</span>${u.public === 0 ? '<span class="tag">privé</span>' : ''}</div><p>${esc(u.message || '')}</p></li>`;
    }).join('')}</ol>`;
  }

  // ---- History bars with hover tooltip ----
  const BAR_LBL = { ok: 'Opérationnel', warn: 'Dégradé', down: 'Panne', maint: 'Maintenance', none: 'Pas de données' };
  const BAR_COL = { ok: 'var(--ok)', warn: 'var(--warn)', down: 'var(--down)', maint: 'var(--maint)', none: 'var(--dim)' };
  let tipEl = null;
  function bucketLabel(b) { const step = b.t1 - b.t0; return step >= 864e5 ? fmt.day(b.t0) : `${fmt.day(b.t0)} · ${fmt.time(b.t0)} → ${fmt.time(b.t1)}`; }
  function barsHtml(bars, { modern = false, href = '#' } = {}) {
    return `<div class="bars${modern ? ' modern' : ''}" data-bars>${(bars || []).map((b, i) =>
      `<a href="${esc(href)}" class="b-${b.st}" data-i="${i}" aria-label="${esc(bucketLabel(b))}${FR ? ' : ' : ': '}${T(BAR_LBL[b.st])}${b.up !== null ? ', ' + fmt.pct(b.up) : ''}"></a>`).join('')}</div>`;
  }
  function tipHtml(b) {
    const evs = (b.events || []).map((e) => `<div class="ev"><span class="mono" style="color:${BAR_COL[e.kind] || 'var(--muted)'}">${fmt.time(e.from)} → ${e.to ? fmt.time(e.to) : 'en cours'}</span> <span style="color:var(--text-2)">${esc(e.title)}${e.ref ? ' · ' + esc(e.ref) : ''}${e.auto ? ', clôturé auto' : ''}</span></div>`).join('');
    const down = b.st === 'none' ? 'Aucune donnée sur cette période.' : b.down_s > 0 ? `Hors service ${fmt.dur(b.down_s * 1000)} sur la période` : b.maint_s > 0 ? `Maintenance ${fmt.dur(b.maint_s * 1000)}` : 'Aucune interruption';
    return `<div style="font-weight:600">${esc(bucketLabel(b))}</div>
      <div class="row" style="justify-content:space-between"><span style="color:${BAR_COL[b.st]}">● ${BAR_LBL[b.st]}</span><span class="mono">${b.up !== null ? fmt.pct(b.up) : '—'}</span></div>
      <div class="small muted">${down}</div>${evs}
      <div class="small dim">Latence moy. <span style="color:var(--text-2)">${fmt.ms(b.avg)}</span> · max <span style="color:var(--text-2)">${fmt.ms(b.max)}</span></div>
      ${(b.events || []).some((e) => e.id) ? '<div class="tiny" style="color:var(--accent-soft)">Cliquer pour ouvrir l’incident →</div>' : ''}`;
  }
  function bindBars(root, getBars) {
    root.addEventListener('mouseover', (e) => {
      const a = e.target.closest('[data-bars] a'); if (!a) return;
      const bars = getBars(a); if (!bars) return;
      const b = bars[+a.dataset.i]; if (!b) return;
      if (!tipEl) { tipEl = document.createElement('div'); tipEl.className = 'tip'; tipEl.setAttribute('role', 'tooltip'); document.body.appendChild(tipEl); }
      tipEl.innerHTML = tipHtml(b); tipEl.hidden = false;
      const r = a.getBoundingClientRect(); const w = 290;
      let left = r.left + r.width / 2 - w / 2; left = Math.max(8, Math.min(window.innerWidth - w - 8, left));
      let top = r.bottom + 10; const h = tipEl.offsetHeight; if (top + h > window.innerHeight - 8) top = r.top - h - 10;
      tipEl.style.left = `${left}px`; tipEl.style.top = `${top}px`;
    });
    root.addEventListener('mouseout', (e) => { if (e.target.closest('[data-bars] a') && tipEl) tipEl.hidden = true; });
    root.addEventListener('focusin', (e) => { const a = e.target.closest('[data-bars] a'); if (a) a.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })); });
    root.addEventListener('focusout', () => { if (tipEl) tipEl.hidden = true; });
  }

  function ws(role, onMsg) {
    let sock; let retry = 1000; let closed = false;
    const connect = () => {
      sock = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws?role=${role}`);
      sock.onopen = () => { retry = 1000; onMsg({ t: '_open' }); };
      sock.onmessage = (e) => { try { onMsg(JSON.parse(e.data)); } catch {} };
      sock.onclose = () => { onMsg({ t: '_close' }); if (!closed) setTimeout(connect, retry = Math.min(retry * 2, 15000)); };
    };
    connect();
    return { send: (o) => sock && sock.readyState === 1 && sock.send(JSON.stringify(o)), close: () => { closed = true; sock.close(); } };
  }

  function applyAccent(c) {
    if (!/^#[0-9a-f]{6}$/i.test(c || '')) return;
    document.documentElement.style.setProperty('--accent', c);
    document.documentElement.style.setProperty('--accent-soft', c);
  }

  window.PHX = { esc, api, toast, fmt, STATUS, STATES, st, LOGO, logoMark, applyFavicon, BRAND, credit, creditSide, timeline, barsHtml, bindBars, ws, applyAccent, BAR_LBL };
})();
