#!/usr/bin/env node
/*
 * Phénix game-probe (Node.js, zéro dépendance).
 * À déposer dans le dossier d'un serveur de jeu loué (pas besoin de root ni de PM2).
 * Toutes les N secondes : vérifie le serveur local et envoie un heartbeat au panel.
 *
 *   PHX_URL=https://status.exemple.fr PHX_TOKEN=phx_pr_… GAME=minecraft PORT=25565 node push.js
 *
 * Variables (ou fichier push.env à côté du script, format CLE=valeur) :
 *   PHX_URL     URL du panel (http/https)                         — requis
 *   PHX_TOKEN   token de la sonde Push / game-probe               — requis
 *   INTERVAL    secondes entre deux envois (défaut 30, min 10)
 *   GAME        minecraft | source | tcp | none  (défaut tcp)
 *               source = jeux Valve/Steam (CS2, Rust, ARK, Garry's Mod…) via A2S_INFO
 *   HOST/PORT   adresse du serveur de jeu à interroger (défaut 127.0.0.1)
 *   INFO        texte libre affiché sur la page publique (ex. « Survie 1.21 »)
 */
'use strict';
const fs = require('fs');
const path = require('path');
const net = require('net');
const dgram = require('dgram');

const envFile = path.join(__dirname, 'push.env');
if (fs.existsSync(envFile)) for (const l of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) { const m = l.match(/^\s*([A-Z_]+)\s*=\s*(.*?)\s*$/); if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, ''); }

const URL_ = (process.env.PHX_URL || '').replace(/\/+$/, '');
const TOKEN = process.env.PHX_TOKEN;
const INTERVAL = Math.max(10, +process.env.INTERVAL || 30);
const GAME = (process.env.GAME || 'tcp').toLowerCase();
const HOST = process.env.HOST || '127.0.0.1';
const PORT = +process.env.PORT || (GAME === 'minecraft' ? 25565 : GAME === 'source' ? 27015 : 0);
const INFO = process.env.INFO || '';
if (!URL_ || !TOKEN) { console.error('PHX_URL et PHX_TOKEN sont requis'); process.exit(1); }

// ---- checks ----
function tcp(host, port, timeout = 5000) {
  return new Promise((resolve) => {
    const t0 = Date.now(); const s = net.connect({ host, port });
    const end = (ok, msg) => { s.destroy(); resolve({ ok, ping: Date.now() - t0, msg }); };
    s.setTimeout(timeout, () => end(false, 'délai dépassé'));
    s.on('connect', () => end(true, `port ${port} ouvert`));
    s.on('error', (e) => end(false, e.code || e.message));
  });
}

const varint = (n) => { const b = []; do { let x = n & 0x7f; n >>>= 7; if (n) x |= 0x80; b.push(x); } while (n); return Buffer.from(b); };
function minecraft(host, port, timeout = 5000) {
  return new Promise((resolve) => {
    const t0 = Date.now(); const s = net.connect({ host, port }); let buf = Buffer.alloc(0);
    const end = (r) => { s.destroy(); resolve(r); };
    s.setTimeout(timeout, () => end({ ok: false, msg: 'délai dépassé' }));
    s.on('error', (e) => end({ ok: false, msg: e.code || e.message }));
    s.on('connect', () => {
      const h = Buffer.from(host, 'utf8');
      const data = Buffer.concat([varint(0), varint(767), varint(h.length), h, Buffer.from([port >> 8, port & 255]), varint(1)]);
      s.write(Buffer.concat([varint(data.length), data, Buffer.from([1, 0])]));
    });
    s.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      try {
        let i = 0; const rv = () => { let n = 0, k = 0, b; do { b = buf[i++]; if (b === undefined) throw new Error('more'); n |= (b & 0x7f) << (7 * k++); } while (b & 0x80); return n; };
        const len = rv(); if (buf.length < i + len) return;
        rv(); const sl = rv(); const json = JSON.parse(buf.slice(i, i + sl).toString('utf8'));
        end({ ok: true, ping: Date.now() - t0, players: json.players && json.players.online, max: json.players && json.players.max, msg: json.version && json.version.name });
      } catch (e) { if (e.message !== 'more') end({ ok: false, msg: 'réponse illisible' }); }
    });
  });
}

function source(host, port, timeout = 5000) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4'); const t0 = Date.now();
    const req = Buffer.concat([Buffer.from([0xff, 0xff, 0xff, 0xff, 0x54]), Buffer.from('Source Engine Query\0', 'latin1')]);
    const done = (r) => { clearTimeout(t); try { sock.close(); } catch {} resolve(r); };
    const t = setTimeout(() => done({ ok: false, msg: 'pas de réponse A2S' }), timeout);
    sock.on('error', (e) => done({ ok: false, msg: e.message }));
    sock.on('message', (m) => {
      if (m[4] === 0x41) return sock.send(Buffer.concat([req, m.slice(5, 9)]), port, host); // challenge
      if (m[4] !== 0x49) return;
      let i = 6; const str = () => { const e = m.indexOf(0, i); const s = m.slice(i, e).toString('utf8'); i = e + 1; return s; };
      const name = str(); const map = str(); str(); str(); i += 2;
      done({ ok: true, ping: Date.now() - t0, players: m[i], max: m[i + 1], msg: `${name} · ${map}` });
    });
    sock.send(req, port, host);
  });
}

async function check() {
  if (GAME === 'none' || !PORT) return { ok: true, msg: 'en vie' };
  if (GAME === 'minecraft') return minecraft(HOST, PORT);
  if (GAME === 'source') return source(HOST, PORT);
  return tcp(HOST, PORT);
}

// ---- push ----
async function push() {
  const r = await check().catch((e) => ({ ok: false, msg: e.message }));
  const q = new URLSearchParams({ token: TOKEN, status: r.ok ? 'up' : 'down', msg: String(r.msg || '').slice(0, 200) });
  if (r.ping != null) q.set('ping', String(r.ping));
  if (r.players != null) q.set('players', String(r.players));
  if (r.max != null) q.set('max_players', String(r.max));
  if (INFO) q.set('info', INFO);
  try {
    const res = await fetch(`${URL_}/api/probe/push?${q}`, { signal: AbortSignal.timeout(10000) });
    if (!res.ok) console.error(new Date().toISOString(), 'panel :', res.status, await res.text());
  } catch (e) { console.error(new Date().toISOString(), 'envoi impossible :', e.message); }
}

console.log(`Phénix game-probe · ${GAME}${PORT ? ` ${HOST}:${PORT}` : ''} · toutes les ${INTERVAL} s → ${URL_}`);
push();
setInterval(push, INTERVAL * 1000);
