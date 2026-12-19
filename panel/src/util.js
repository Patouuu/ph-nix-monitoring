'use strict';
const crypto = require('crypto');
const { EventEmitter } = require('events');

const bus = new EventEmitter();
bus.setMaxListeners(100);

const token = (prefix) => `${prefix}_${crypto.randomBytes(24).toString('base64url')}`;

const slugify = (s) => String(s || '')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80) || 'service';

function fmtDuration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60), r = m % 60;
  if (h < 24) return r ? `${h} h ${String(r).padStart(2, '0')}` : `${h} h`;
  const d = Math.floor(h / 24);
  return `${d} ${require("./i18n").getLang() === "fr" ? "j" : "d"} ${h % 24} h`;
}

// Message templates: {service}, {raison}/{reason}, {latence}/{latency}, {durée}/{duration}.
const TPL_ALIAS = { reason: 'raison', latency: 'latence', duration: 'durée' };
const tpl = (str, vars) => String(str || '').replace(/\{(\w+|durée|latence|raison)\}/g, (m, k) => (vars[k] !== undefined ? vars[k] : vars[TPL_ALIAS[k]] !== undefined ? vars[TPL_ALIAS[k]] : m));

// Ring buffer of console lines per probe, in memory (live console).
const logs = new Map();
// Terminal escape sequences: colour/style codes (SGR, ending in "m") are kept in `ansi` for the console,
// everything else (cursor moves, clears, titles) is dropped. `msg` is always the plain text.
const ESC_ANY = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;
const ESC_NOT_SGR = /\x1b\[[0-9;?]*[ -/]*[@-ln-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;
const stripAnsi = (s) => String(s).replace(ESC_ANY, '');
function pushLog(probeId, entry) {
  let arr = logs.get(probeId);
  if (!arr) { arr = []; logs.set(probeId, arr); }
  let raw = String(entry.msg ?? '').replace(/\r/g, '');
  let ansi = null;
  if (raw.includes('\x1b')) { ansi = raw.replace(ESC_NOT_SGR, '').slice(0, 8000); raw = stripAnsi(raw); if (!/\x1b\[[0-9;]*m/.test(ansi)) ansi = null; }
  const e = { ts: entry.ts || Date.now(), level: entry.level || 'info', msg: raw.slice(0, 4000), src: entry.src || 'app' };
  if (ansi) e.ansi = ansi;
  arr.push(e);
  if (arr.length > 500) arr.splice(0, arr.length - 500);
  bus.emit('log', probeId, e);
  return e;
}

module.exports = { bus, token, slugify, fmtDuration, tpl, logs, pushLog, stripAnsi };
