'use strict';
// Panel language. The code is written in French; other languages come from src/locales/<lang>.json
// (French text → translation). Used here for what leaves the panel (Discord, generic webhooks) and served
// to the browser, which translates the pages as they render (public/assets/i18n.js).
const path = require('path');
const { createTranslator } = require('../public/assets/i18n.js');

const LANGS = { fr: 'Français', en: 'English' };
const dicts = { en: require(path.join(__dirname, 'locales', 'en.json')) };
const translators = {};
let lang = 'en';

const locale = (l = lang) => (l === 'fr' ? 'fr-FR' : 'en-US');
// Decimal number in the panel language: "1,5" in French, "1.5" in English.
const dec = (n, digits = 1) => { const s = Number(n).toFixed(digits); return lang === 'fr' ? s.replace('.', ',') : s; };
const unit = (fr) => (lang === 'fr' ? fr : ({ Go: 'GB', Mo: 'MB', Ko: 'KB' })[fr] || fr);
const pct = (n, digits = 2) => (lang === 'fr' ? `${dec(n, digits)} %` : `${dec(n, digits)}%`);
const setLang = (l) => { lang = LANGS[l] ? l : 'en'; };
const getLang = () => lang;
function tr(text, l = lang) {
  if (l === 'fr' || !dicts[l]) return text;
  if (!translators[l]) translators[l] = createTranslator(dicts[l]);
  return translators[l].tr(text);
}
// Script served before the page scripts: language + dictionary for the browser.
const clientData = () => `window.PHX_I18N=${JSON.stringify({ lang, dict: lang === 'fr' ? {} : dicts[lang] || {} }).replace(/</g, '\\u003c')};`;

module.exports = { LANGS, setLang, getLang, tr, clientData, locale, dec, unit, pct };
