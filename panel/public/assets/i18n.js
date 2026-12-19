/* Phénix Monitoring — translation (French source text → chosen language).
 * The UI is written in French; a dictionary maps each French text to its translation.
 * Entries may hold placeholders ({0}, {name}…) for the variable parts: "**{0}** ne répond plus." matches any probe name.
 * Same file on both sides: the server requires it (Discord messages), the browser translates the page as it renders. */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PHXI18N = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  const norm = (s) => String(s).replace(/\s+/g, ' ').trim();
  const reEsc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  function createTranslator(dict) {
    const exact = new Map();
    const patterns = [];
    for (const [k, v] of Object.entries(dict || {})) {
      const nk = norm(k);
      // Plain text, or a key that is only a placeholder name ("{durée}" → "{duration}"): exact match.
      if (!/\{[^}\s]+\}/.test(nk) || /^\{[^}\s]+\}$/.test(nk)) { exact.set(nk, v); continue; }
      const names = [];
      const parts = nk.split(/(\{[^}\s]+\})/);
      const statics = parts.filter((p, i) => i % 2 === 0);
      // Skip patterns that are almost only placeholders ("{0}", "{0} · {1}"): they would match anything.
      if (statics.join('').replace(/[^A-Za-zÀ-ÿ]/g, '').length < 3) continue;
      const src = parts.map((p, i) => (i % 2 ? (names.push(p), '([\\s\\S]*?)') : reEsc(p))).join('');
      const longest = statics.reduce((a, b) => (b.length > a.length ? b : a), '');
      patterns.push({ re: new RegExp(`^${src}$`), names, v, hint: longest, weight: statics.join('').length });
    }
    // Most specific first: the pattern with the most fixed text wins ("… le {0} · résolu après {1}" before "… le {0}").
    patterns.sort((a, b) => b.weight - a.weight);

    // Translates one text. Unknown text is returned unchanged. Captured parts are translated too (one level).
    function tr(text, depth = 0) {
      if (text == null) return text;
      const s = String(text);
      const n = norm(s);
      if (!n) return s;
      const lead = s.match(/^\s*/)[0], trail = s.match(/\s*$/)[0];
      if (exact.has(n)) return lead + exact.get(n) + trail;
      if (depth > 1) return s;
      for (const p of patterns) {
        if (p.hint && !n.includes(p.hint)) continue;
        const m = p.re.exec(n);
        if (!m) continue;
        let out = p.v;
        // Placeholders are matched by name; a translation may rename one ({latence} → {latency}): then by position.
        const vNames = [...new Set(p.v.match(/\{[^}\s]+\}/g) || [])];
        p.names.forEach((name, i) => { const target = p.v.includes(name) ? name : vNames[i]; if (target) out = out.split(target).join(tr(m[i + 1], depth + 1)); });
        return lead + out + trail;
      }
      return s;
    }
    return { tr, size: exact.size + patterns.length };
  }

  // ---------- browser: translate the page as it renders ----------
  function startDom(lang, dict) {
    const T = createTranslator(dict);
    document.documentElement.lang = lang;
    const SKIP = 'script,style,textarea,code,pre,[data-noi18n],.console .out';
    const SKIP_ATTR = 'script,style,code,pre,[data-noi18n],.console .out'; // textarea: its placeholder is translated, never its value
    const ATTRS = ['placeholder', 'title', 'aria-label', 'alt'];
    const skip = (el) => !el || (el.closest && el.closest(SKIP));
    function doText(node) {
      const v = node.nodeValue;
      if (!v || !/[A-Za-zÀ-ÿ]/.test(v)) return;
      if (skip(node.parentElement)) return;
      const t = T.tr(v);
      if (t !== v) node.nodeValue = t;
    }
    function doAttrs(el) {
      if (!el || (el.closest && el.closest(SKIP_ATTR))) return;
      for (const a of ATTRS) { const v = el.getAttribute(a); if (v) { const t = T.tr(v); if (t !== v) el.setAttribute(a, t); } }
      if (el.tagName === 'INPUT' && (el.type === 'button' || el.type === 'submit') && el.value) { const t = T.tr(el.value); if (t !== el.value) el.value = t; }
      if (el.tagName === 'TEXTAREA' && el.placeholder) { const t = T.tr(el.placeholder); if (t !== el.placeholder) el.placeholder = t; }
    }
    function walk(rootNode) {
      if (rootNode.nodeType === 3) return doText(rootNode);
      if (rootNode.nodeType !== 1 || (rootNode.closest && rootNode.closest(SKIP_ATTR))) return;
      doAttrs(rootNode);
      const it = document.createTreeWalker(rootNode, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
        acceptNode: (n) => (n.nodeType === 1 && n.matches(SKIP_ATTR) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
      });
      let n; while ((n = it.nextNode())) { if (n.nodeType === 3) doText(n); else doAttrs(n); }
    }
    const obs = new MutationObserver((list) => {
      for (const m of list) {
        if (m.type === 'childList') m.addedNodes.forEach(walk);
        else if (m.type === 'characterData') doText(m.target);
        else if (m.type === 'attributes') doAttrs(m.target);
      }
    });
    // Loaded in <head>: observing right away also catches the page's static HTML as the browser parses it.
    obs.observe(document.documentElement, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ATTRS });
    walk(document.documentElement);
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', () => walk(document.documentElement));
    return T;
  }

  const api = { createTranslator };
  if (typeof window !== 'undefined' && window.PHX_I18N) {
    const { lang, dict } = window.PHX_I18N;
    api.lang = lang || 'fr';
    const T = api.lang !== 'fr' ? startDom(api.lang, dict) : null;
    api.tr = T ? T.tr : (s) => s;
  }
  return api;
});
