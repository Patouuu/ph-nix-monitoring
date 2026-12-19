'use strict';
// Active checks. Each returns { status: 'up'|'down'|'degraded', latency, msg, meta?, retryAfter?, cert? }.
const http = require('http');
const https = require('https');
const net = require('net');
const tls = require('tls');
const dgram = require('dgram');
const dns = require('dns');
const { execFile } = require('child_process');
const settings = require('../settings');

const HOST_RE = /^[A-Za-z0-9.\-:_[\]]+$/;
const now = () => Number(process.hrtime.bigint() / 1000000n);
const up = (latency, msg, extra) => ({ status: 'up', latency, msg, ...extra });
const down = (msg, extra) => ({ status: 'down', latency: null, msg, ...extra });

function inRanges(code, ranges) {
  const list = (ranges && ranges.length ? ranges : ['200-299']);
  return list.some((r) => {
    const [a, b] = String(r).split('-').map((x) => parseInt(x, 10));
    return b ? code >= a && code <= b : code === a;
  });
}

function getPath(obj, path) {
  return String(path || '').split('.').filter(Boolean).reduce((o, k) => {
    if (o === undefined || o === null) return undefined;
    const m = k.match(/^(\w+)\[(\d+)\]$/);
    return m ? (o[m[1]] || [])[+m[2]] : o[k];
  }, obj);
}

// ---------- HTTP(S) ----------
// Optional HTTP(S) proxy: http://user:pass@proxy:3128 — plain HTTP is forwarded, HTTPS goes through a CONNECT tunnel.
function proxyAuth(pu) {
  return pu.username ? 'Basic ' + Buffer.from(`${decodeURIComponent(pu.username)}:${decodeURIComponent(pu.password)}`).toString('base64') : null;
}
function proxyTunnel(pu, host, port, timeoutMs) {
  return new Promise((resolve, reject) => {
    const lib = pu.protocol === 'https:' ? https : http;
    const headers = { Host: `${host}:${port}` };
    const a = proxyAuth(pu); if (a) headers['Proxy-Authorization'] = a;
    const req = lib.request({ host: pu.hostname, port: +pu.port || (pu.protocol === 'https:' ? 443 : 80), method: 'CONNECT', path: `${host}:${port}`, headers, timeout: timeoutMs, agent: false });
    req.on('connect', (res, socket) => { if (res.statusCode === 200) resolve(socket); else { socket.destroy(); reject(new Error(`Proxy : CONNECT refusé (HTTP ${res.statusCode})`)); } });
    req.on('timeout', () => req.destroy(new Error('Proxy : délai dépassé')));
    req.on('error', (e) => reject(new Error(`Proxy : ${e.code || e.message}`)));
    req.end();
  });
}

function httpRequest(urlStr, opts, redirectsLeft, started) {
  return new Promise(async (resolve) => {
    let url;
    try { url = new URL(urlStr); } catch { return resolve(down('URL invalide')); }
    if (!['http:', 'https:'].includes(url.protocol)) return resolve(down('Seuls http:// et https:// sont acceptés'));
    let lib = url.protocol === 'https:' ? https : http;
    const headers = { 'User-Agent': settings.get('user_agent'), Accept: '*/*', ...opts.headers };
    const ro = { method: opts.method, headers, timeout: opts.timeoutMs, family: opts.family || undefined, rejectUnauthorized: !opts.ignoreTls, agent: false };
    let target = url;
    if (opts.proxy) {
      let pu;
      try { pu = new URL(opts.proxy); } catch { return resolve(down('Proxy : URL invalide')); }
      if (!['http:', 'https:'].includes(pu.protocol)) return resolve(down('Proxy : seuls http:// et https:// sont pris en charge'));
      if (url.protocol === 'http:') {
        lib = pu.protocol === 'https:' ? https : http;
        target = null;
        Object.assign(ro, { host: pu.hostname, port: +pu.port || (pu.protocol === 'https:' ? 443 : 80), path: url.href, family: undefined });
        headers.Host = url.host;
        const a = proxyAuth(pu); if (a) headers['Proxy-Authorization'] = a;
      } else {
        let sock;
        try { sock = await proxyTunnel(pu, url.hostname, +url.port || 443, opts.timeoutMs); } catch (e) { return resolve(down(e.message)); }
        delete ro.agent;
        ro.createConnection = () => tls.connect({ socket: sock, servername: url.hostname, rejectUnauthorized: !opts.ignoreTls });
      }
    }
    const onRes = (res) => {
      let cert = null;
      if (res.socket && res.socket.getPeerCertificate) {
        const c = res.socket.getPeerCertificate();
        if (c && c.valid_to) cert = { valid_to: new Date(c.valid_to).getTime(), issuer: c.issuer && (c.issuer.O || c.issuer.CN), subject: c.subject && c.subject.CN };
      }
      const loc = res.headers.location;
      if ([301, 302, 303, 307, 308].includes(res.statusCode) && loc && redirectsLeft > 0) {
        res.resume();
        const next = new URL(loc, url).toString();
        const o = res.statusCode === 303 ? { ...opts, method: 'GET', body: undefined } : opts;
        return resolve(httpRequest(next, o, redirectsLeft - 1, started));
      }
      const chunks = []; let size = 0;
      res.on('data', (d) => { size += d.length; if (size <= opts.maxBody) chunks.push(d); });
      res.on('end', () => resolve({ code: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8'), latency: now() - started, cert }));
      res.on('error', (e) => resolve(down(e.message)));
    };
    const req = target ? lib.request(target, ro, onRes) : lib.request(ro, onRes);
    req.on('timeout', () => req.destroy(new Error(`Délai dépassé (${Math.round(opts.timeoutMs / 1000)} s)`)));
    req.on('error', (e) => resolve(down(e.code ? `${e.code} ${e.message}` : e.message)));
    if (opts.body) req.write(opts.body);
    req.end();
  });
}

async function checkHttp(p, c) {
  let target = c.url;
  if (!target) return down('URL manquante');
  if (c.cachebuster) target += (target.includes('?') ? '&' : '?') + 'phx_cb=' + Math.random().toString(36).slice(2);
  let headers = {};
  if (c.headers) { try { headers = typeof c.headers === 'string' ? JSON.parse(c.headers) : c.headers; } catch { return down('En-têtes JSON invalides'); } }
  let body = c.body || undefined;
  if (body && c.body_encoding === 'json') headers['Content-Type'] = headers['Content-Type'] || 'application/json';
  if (body && c.body_encoding === 'form') headers['Content-Type'] = 'application/x-www-form-urlencoded';
  if (body && c.body_encoding === 'xml') headers['Content-Type'] = 'application/xml';
  const a = c.auth || {};
  if (a.type === 'basic') headers.Authorization = 'Basic ' + Buffer.from(`${a.user || ''}:${a.pass || ''}`).toString('base64');
  if (a.type === 'bearer') headers.Authorization = `Bearer ${a.token || ''}`;
  const started = now();
  const r = await httpRequest(target, {
    method: (c.method || 'GET').toUpperCase(), headers, body, timeoutMs: (p.timeout_s || 48) * 1000,
    ignoreTls: !!c.ignore_tls, family: c.ip_family ? +c.ip_family : 0, proxy: c.proxy || null, maxBody: c.max_body === 0 ? 5e6 : (c.max_body || 1024 * 64),
  }, c.max_redirects ?? 10, started);
  if (r.status === 'down') return r;
  const extra = { cert: r.cert, code: r.code };
  if (r.code === 429) {
    const ra = parseInt(r.headers['retry-after'], 10);
    return { status: 'degraded', latency: r.latency, msg: 'HTTP 429 — limité par le serveur', retryAfter: Number.isFinite(ra) ? ra : 300, ...extra };
  }
  let ok = inRanges(r.code, c.accepted_codes);
  let msg = `HTTP ${r.code}`;
  if (ok && c.keyword) {
    const found = c.keyword_case ? r.body.includes(c.keyword) : r.body.toLowerCase().includes(String(c.keyword).toLowerCase());
    ok = c.keyword_invert ? !found : found;
    msg += ok ? ' · mot-clé trouvé' : ` · mot-clé « ${c.keyword} » ${c.keyword_invert ? 'présent' : 'absent'}`;
  }
  if (ok && c.json_path) {
    let val;
    try { val = getPath(JSON.parse(r.body), c.json_path); } catch { return { ...down('Réponse non JSON'), ...extra }; }
    const exp = c.json_expected;
    ok = exp === undefined || exp === '' ? val !== undefined && val !== null : String(val) === String(exp);
    msg += ` · ${c.json_path} = ${JSON.stringify(val)}`;
  }
  if (c.invert) ok = !ok;
  const keepBody = (!ok && c.store_error) || (ok && c.store_success);
  if (keepBody) extra.body = r.body.slice(0, c.max_body || 1024);
  return ok ? up(r.latency, msg, extra) : { ...down(msg), latency: r.latency, ...extra };
}

// ---------- TCP family ----------
function tcpProbe(host, port, timeoutMs, { send, expect, useTls, servername } = {}) {
  return new Promise((resolve) => {
    if (!host || !HOST_RE.test(host)) return resolve(down('Hôte invalide'));
    if (!port) return resolve(down('Port manquant'));
    const started = now();
    let done = false; let buf = '';
    const finish = (r) => { if (done) return; done = true; try { sock.destroy(); } catch {} resolve(r); };
    const sock = useTls ? tls.connect({ host, port: +port, servername: servername || host, rejectUnauthorized: false })
      : net.connect({ host, port: +port });
    sock.setTimeout(timeoutMs);
    sock.on(useTls ? 'secureConnect' : 'connect', () => {
      if (send) sock.write(send);
      if (!expect) finish(up(now() - started, `Port ${port} ouvert`));
    });
    sock.on('data', (d) => {
      buf += d.toString('latin1');
      if (expect) {
        const ok = typeof expect === 'function' ? expect(buf, d) : buf.startsWith(expect);
        if (ok === true) finish(up(now() - started, buf.split(/\r?\n/)[0].slice(0, 120) || 'OK'));
        else if (ok === false || buf.length > 4096) finish(down(`Réponse inattendue : ${buf.slice(0, 80)}`));
      }
    });
    sock.on('timeout', () => finish(down(`Délai dépassé (${Math.round(timeoutMs / 1000)} s)`)));
    sock.on('error', (e) => finish(down(e.code || e.message)));
    sock.on('close', () => finish(expect ? down('Connexion fermée sans réponse') : down('Connexion fermée')));
  });
}

const tcpTypes = {
  tcp: (p, c, t) => tcpProbe(c.host, c.port, t),
  smtp: (p, c, t) => tcpProbe(c.host, c.port || 25, t, { expect: (b) => (/^220/.test(b) ? true : b.includes('\n') ? false : undefined) }),
  sftp: (p, c, t) => tcpProbe(c.host, c.port || 22, t, { expect: (b) => (/^SSH-/.test(b) ? true : b.includes('\n') ? false : undefined) }),
  redis: (p, c, t) => tcpProbe(c.host, c.port || 6379, t, {
    send: c.password ? `AUTH ${c.password}\r\nPING\r\n` : 'PING\r\n',
    expect: (b) => (/\+PONG/.test(b) || /NOAUTH/.test(b) ? true : /^-ERR|WRONGPASS/.test(b) ? false : undefined),
  }),
  rabbitmq: (p, c, t) => tcpProbe(c.host, c.port || 5672, t, { send: Buffer.from('AMQP\x00\x00\x09\x01', 'latin1'), expect: (b, d) => (d[0] === 1 ? true : b.startsWith('AMQP') ? false : undefined) }),
  mqtt: (p, c, t) => {
    const id = 'phx' + Math.random().toString(36).slice(2, 8);
    const payload = Buffer.concat([Buffer.from([0, 4]), Buffer.from('MQTT'), Buffer.from([4, 2, 0, 30, 0, id.length]), Buffer.from(id)]);
    const pkt = Buffer.concat([Buffer.from([0x10, payload.length]), payload]);
    return tcpProbe(c.host, c.port || 1883, t, { send: pkt, expect: (b, d) => (d[0] === 0x20 ? (d[3] === 0 ? true : false) : undefined) });
  },
};
// Port-level fallbacks, used when no credentials are given or the driver is not installed.
const portOnly = {
  kafka: (c, t) => tcpProbe(c.host, c.port || 9092, t),
  mssql: (c, t) => tcpProbe(c.host, c.port || 1433, t),
  oracle: (c, t) => tcpProbe(c.host, c.port || 1521, t),
  mongodb: (c, t) => tcpProbe(c.host, c.port || 27017, t),
  postgres: (c, t) => tcpProbe(c.host, c.port || 5432, t, { send: Buffer.from([0, 0, 0, 8, 4, 0xd2, 0x16, 0x2f]), expect: (b) => (b[0] === 'S' || b[0] === 'N' ? true : undefined) }),
};

// ---------- Real database connections (optional drivers) ----------
const withTimeout = (pr, ms, label) => Promise.race([pr, new Promise((_, rej) => setTimeout(() => rej(new Error(`${label} : délai dépassé`)), ms))]);
const optional = (name) => { try { return require(name); } catch { return null; } };
const hasCreds = (c) => !!(c.connection_string || c.user);

async function viaPort(type, c, t, why) {
  const r = await portOnly[type](c, t);
  return r.status === 'up' ? { ...r, msg: `${r.msg} · ${why}` } : r;
}

async function checkMongo(p, c, t) {
  const m = optional('mongodb');
  if (!m || !(c.connection_string || c.host)) return viaPort('mongodb', c, t, m ? 'port seulement' : 'pilote mongodb absent : port seulement');
  const uri = c.connection_string || `mongodb://${c.user ? `${encodeURIComponent(c.user)}:${encodeURIComponent(c.password || '')}@` : ''}${c.host}:${c.port || 27017}/${c.database || ''}${c.user ? '?authSource=' + encodeURIComponent(c.auth_source || 'admin') : ''}`;
  const client = new m.MongoClient(uri, { serverSelectionTimeoutMS: t, connectTimeoutMS: t, tls: c.ssl ? true : undefined, tlsAllowInvalidCertificates: c.ssl ? true : undefined });
  const started = now();
  try {
    await withTimeout(client.connect(), t, 'MongoDB');
    await client.db(c.database || 'admin').command({ ping: 1 });
    return up(now() - started, 'MongoDB : ping OK');
  } catch (e) { return down(`MongoDB : ${e.message}`); } finally { client.close().catch(() => {}); }
}

async function checkPostgres(p, c, t) {
  const pg = optional('pg');
  if (!pg || !hasCreds(c)) return viaPort('postgres', c, t, pg ? 'port seulement (renseignez un utilisateur pour une vraie connexion)' : 'pilote pg absent : port seulement');
  const client = new pg.Client(c.connection_string ? { connectionString: c.connection_string, connectionTimeoutMillis: t }
    : { host: c.host, port: +(c.port || 5432), user: c.user, password: c.password, database: c.database || 'postgres', connectionTimeoutMillis: t, ssl: c.ssl ? { rejectUnauthorized: false } : undefined });
  const started = now();
  try {
    await client.connect();
    await withTimeout(client.query(c.query || 'SELECT 1'), t, 'PostgreSQL');
    return up(now() - started, 'PostgreSQL : requête OK');
  } catch (e) { return down(`PostgreSQL : ${e.message}`); } finally { client.end().catch(() => {}); }
}

async function checkMssql(p, c, t) {
  const sql = optional('mssql');
  if (!sql || !hasCreds(c)) return viaPort('mssql', c, t, sql ? 'port seulement (renseignez un utilisateur pour une vraie connexion)' : 'pilote mssql absent : port seulement');
  const pool = new sql.ConnectionPool(c.connection_string || { server: c.host, port: +(c.port || 1433), user: c.user, password: c.password, database: c.database || undefined,
    connectionTimeout: t, requestTimeout: t, options: { encrypt: !!c.ssl, trustServerCertificate: true } });
  const started = now();
  try {
    await withTimeout(pool.connect(), t, 'SQL Server');
    await pool.request().query(c.query || 'SELECT 1');
    return up(now() - started, 'SQL Server : requête OK');
  } catch (e) { return down(`SQL Server : ${e.message}`); } finally { pool.close().catch(() => {}); }
}

async function checkOracle(p, c, t) {
  const ora = optional('oracledb');
  if (!ora || !hasCreds(c)) return viaPort('oracle', c, t, ora ? 'port seulement (renseignez un utilisateur pour une vraie connexion)' : 'pilote oracledb absent : port seulement');
  const started = now(); let conn;
  try {
    conn = await withTimeout(ora.getConnection({ user: c.user, password: c.password, connectString: c.connection_string || `${c.host}:${c.port || 1521}/${c.database || 'XEPDB1'}`, connectTimeout: Math.ceil(t / 1000) }), t, 'Oracle');
    await withTimeout(conn.execute(c.query || 'SELECT 1 FROM DUAL'), t, 'Oracle');
    return up(now() - started, 'Oracle : requête OK');
  } catch (e) { return down(`Oracle : ${e.message}`); } finally { if (conn) conn.close().catch(() => {}); }
}

async function checkKafka(p, c, t) {
  const k = optional('kafkajs');
  if (!k) return viaPort('kafka', c, t, 'pilote kafkajs absent : port seulement');
  const brokers = String(c.brokers || `${c.host}:${c.port || 9092}`).split(',').map((x) => x.trim()).filter(Boolean);
  const kafka = new k.Kafka({ clientId: 'phenix-monitor', brokers, connectionTimeout: t, requestTimeout: t, retry: { retries: 0 }, logLevel: k.logLevel.NOTHING,
    ssl: !!c.ssl, sasl: c.user ? { mechanism: c.sasl_mechanism || 'plain', username: c.user, password: c.password || '' } : undefined });
  const admin = kafka.admin();
  const started = now();
  try {
    await withTimeout(admin.connect(), t, 'Kafka');
    const d = await withTimeout(admin.describeCluster(), t, 'Kafka');
    return up(now() - started, `Kafka : ${d.brokers.length} broker(s) · contrôleur ${d.controller}`, { meta: { brokers: d.brokers.length } });
  } catch (e) { return down(`Kafka : ${e.message}`); } finally { admin.disconnect().catch(() => {}); }
}

// ---------- gRPC health check (grpc.health.v1.Health/Check over HTTP/2) ----------
const varint = (n) => { const b = []; do { let x = n & 0x7f; n >>>= 7; if (n) x |= 0x80; b.push(x); } while (n); return Buffer.from(b); };
const GRPC_SERVING = ['UNKNOWN', 'SERVING', 'NOT_SERVING', 'SERVICE_UNKNOWN'];
function checkGrpc(p, c) {
  return new Promise((resolve) => {
    let u;
    try { u = new URL(String(c.url || '').includes('://') ? c.url : `grpc://${c.url}`); } catch { return resolve(down('gRPC : adresse invalide')); }
    const secure = ['grpcs:', 'https:'].includes(u.protocol);
    const port = u.port || (secure ? 443 : 80);
    const started = now(); let done = false; let headers = {}; let trailers = {}; let data = Buffer.alloc(0);
    const http2 = require('http2');
    const client = http2.connect(`${secure ? 'https' : 'http'}://${u.hostname}:${port}`, { rejectUnauthorized: !c.ignore_tls, servername: u.hostname });
    const finish = (r) => { if (done) return; done = true; clearTimeout(timer); try { client.destroy(); } catch {} resolve(r); };
    const timer = setTimeout(() => finish(down(`gRPC : délai dépassé (${p.timeout_s || 10} s)`)), (p.timeout_s || 10) * 1000);
    client.on('error', (e) => finish(down(`gRPC : ${e.code || e.message}`)));
    let meta = {};
    if (c.grpc_metadata) { try { meta = typeof c.grpc_metadata === 'string' ? JSON.parse(c.grpc_metadata) : c.grpc_metadata; } catch { return finish(down('gRPC : métadonnées JSON invalides')); } }
    const svc = Buffer.from(String(c.grpc_service || ''), 'utf8');
    const msg = svc.length ? Buffer.concat([Buffer.from([0x0a]), varint(svc.length), svc]) : Buffer.alloc(0);
    const frame = Buffer.alloc(5); frame.writeUInt32BE(msg.length, 1);
    const lower = Object.fromEntries(Object.entries(meta).map(([k, v]) => [String(k).toLowerCase(), String(v)]));
    const req = client.request({ ':method': 'POST', ':path': '/grpc.health.v1.Health/Check', 'content-type': 'application/grpc', te: 'trailers', 'user-agent': settings.get('user_agent'), ...lower });
    req.setTimeout((p.timeout_s || 10) * 1000);
    req.on('response', (h) => { headers = h; });
    req.on('data', (d) => { data = Buffer.concat([data, d]); });
    req.on('trailers', (h) => { trailers = h; });
    req.on('error', (e) => setTimeout(() => finish(down(`gRPC : ${e.code === 'ERR_HTTP2_STREAM_CANCEL' ? 'connexion impossible' : e.code || e.message}`)), 30)); // lets the session error (ECONNREFUSED…) win
    req.on('end', () => {
      const code = trailers['grpc-status'] ?? headers['grpc-status'];
      const gmsg = trailers['grpc-message'] ?? headers['grpc-message'];
      if (headers[':status'] && +headers[':status'] !== 200) return finish(down(`gRPC : HTTP ${headers[':status']}`));
      if (code !== undefined && String(code) !== '0') {
        return finish(down(`gRPC : statut ${code}${String(code) === '12' ? ' (service Health non implémenté sur ce serveur)' : ''}${gmsg ? ' · ' + decodeURIComponent(gmsg) : ''}`));
      }
      let status = 0;
      if (data.length >= 5) { const body = data.slice(5, 5 + data.readUInt32BE(1)); if (body[0] === 0x08) status = body[1]; }
      const name = GRPC_SERVING[status] || String(status);
      finish(status === 1 ? up(now() - started, `gRPC : ${name}${svc.length ? ` · ${svc}` : ''}`) : down(`gRPC : ${name}`));
    });
    req.end(Buffer.concat([frame, msg]));
  });
}

// ---------- RADIUS Access-Request (RFC 2865, with Message-Authenticator) ----------
function checkRadius(p, c) {
  return new Promise((resolve) => {
    const crypto = require('crypto');
    if (!c.host || !HOST_RE.test(c.host)) return resolve(down('Hôte invalide'));
    if (!c.radius_secret) return resolve(down('Secret RADIUS manquant'));
    const secret = Buffer.from(String(c.radius_secret), 'utf8');
    const id = crypto.randomInt(256); const reqAuth = crypto.randomBytes(16);
    const attr = (type, val) => Buffer.concat([Buffer.from([type, val.length + 2]), val]);
    const pw = Buffer.from(String(c.radius_password || ''), 'utf8').slice(0, 128);
    const padded = Buffer.alloc(Math.max(16, Math.ceil(pw.length / 16) * 16)); pw.copy(padded);
    const enc = []; let prev = reqAuth;
    for (let i = 0; i < padded.length; i += 16) {
      const b = crypto.createHash('md5').update(Buffer.concat([secret, prev])).digest();
      const ch = Buffer.alloc(16); for (let j = 0; j < 16; j++) ch[j] = padded[i + j] ^ b[j];
      enc.push(ch); prev = ch;
    }
    const attrs = [attr(80, Buffer.alloc(16)), attr(1, Buffer.from(String(c.radius_user || ''), 'utf8')), attr(2, Buffer.concat(enc)), attr(32, Buffer.from(String(c.radius_nas_id || 'phenix-monitor'), 'utf8'))];
    if (c.radius_called) attrs.push(attr(30, Buffer.from(String(c.radius_called))));
    if (c.radius_calling) attrs.push(attr(31, Buffer.from(String(c.radius_calling))));
    const body = Buffer.concat(attrs);
    const len = 20 + body.length;
    const pkt = Buffer.concat([Buffer.from([1, id, len >> 8, len & 255]), reqAuth, body]);
    crypto.createHmac('md5', secret).update(pkt).digest().copy(pkt, 22); // Message-Authenticator value (first attribute)
    const sock = dgram.createSocket(c.host.includes(':') ? 'udp6' : 'udp4');
    const started = now();
    const done = (r) => { clearTimeout(timer); try { sock.close(); } catch {} resolve(r); };
    const timer = setTimeout(() => done(down('RADIUS : pas de réponse (hôte, port ou secret ?)')), (p.timeout_s || 10) * 1000);
    sock.on('error', (e) => done(down(`RADIUS : ${e.message}`)));
    sock.on('message', (m) => {
      if (m.length < 20 || m[1] !== id) return;
      const rlen = m.readUInt16BE(2);
      const check = crypto.createHash('md5').update(Buffer.concat([m.slice(0, 4), reqAuth, m.slice(20, rlen), secret])).digest();
      if (!check.equals(m.slice(4, 20))) return done(down('RADIUS : réponse non authentifiée (secret partagé incorrect ?)'));
      let reply = ''; for (let i = 20; i + 2 <= rlen;) { const tp = m[i]; const l = m[i + 1]; if (l < 2) break; if (tp === 18) reply = m.slice(i + 2, i + l).toString('utf8'); i += l; }
      const lat = now() - started;
      if (m[0] === 2) return done(up(lat, `RADIUS : Access-Accept${reply ? ' · ' + reply : ''}`));
      if (m[0] === 11) return done(up(lat, 'RADIUS : Access-Challenge'));
      if (m[0] === 3) return done(c.radius_reject_ok ? up(lat, `RADIUS : Access-Reject (serveur joignable)${reply ? ' · ' + reply : ''}`) : { ...down(`RADIUS : Access-Reject${reply ? ' · ' + reply : ''}`), latency: lat });
      done(down(`RADIUS : code ${m[0]} inattendu`));
    });
    sock.send(pkt, +(c.port || 1812), c.host);
  });
}

// ---------- Globalping (multi-region checks via api.globalping.io) ----------
async function checkGlobalping(p, c) {
  const type = ['ping', 'http', 'dns'].includes(c.gp_type) ? c.gp_type : 'ping';
  const timeoutMs = Math.max(15, p.timeout_s || 30) * 1000;
  let target = String(c.target || '').trim(); const mo = {};
  if (type === 'http') {
    let u; try { u = new URL(target.includes('://') ? target : `https://${target}`); } catch { return down('Globalping : URL invalide'); }
    target = u.hostname;
    mo.protocol = u.protocol === 'http:' ? 'HTTP' : 'HTTPS';
    if (u.port) mo.port = +u.port;
    mo.request = { path: u.pathname || '/', query: u.search ? u.search.slice(1) : undefined, method: c.method === 'GET' ? 'GET' : 'HEAD' };
  } else if (type === 'dns') mo.query = { type: c.record || 'A' };
  else mo.packets = 3;
  if (!target || !/^[A-Za-z0-9.\-:]+$/.test(target)) return down('Globalping : cible invalide');
  const locations = String(c.gp_locations || '').split(',').map((x) => x.trim()).filter(Boolean).slice(0, 10).map((magic) => ({ magic }));
  const limit = Math.min(5, Math.max(1, +c.gp_limit || 1));
  const token = c.gp_token || settings.get('globalping_token');
  const headers = { 'Content-Type': 'application/json', 'User-Agent': settings.get('user_agent'), 'Accept-Encoding': 'gzip' };
  if (token) headers.Authorization = `Bearer ${token}`;
  const started = now();
  let res;
  try {
    res = await fetch('https://api.globalping.io/v1/measurements', { method: 'POST', headers, body: JSON.stringify({ type, target, limit, locations: locations.length ? locations : undefined, measurementOptions: mo }), signal: AbortSignal.timeout(timeoutMs) });
  } catch (e) { return down(`Globalping : ${e.message}`); }
  if (res.status === 429) {
    const ra = parseInt(res.headers.get('retry-after') || res.headers.get('x-ratelimit-reset') || '', 10);
    return { status: 'degraded', latency: null, msg: 'Globalping : quota atteint (ajoutez un token Globalping pour plus de crédits)', retryAfter: Number.isFinite(ra) ? ra : 900 };
  }
  const created = await res.json().catch(() => ({}));
  if (!res.ok || !created.id) return down(`Globalping : ${(created.error && created.error.message) || `HTTP ${res.status}`}`);
  let m = null;
  while (now() - started < timeoutMs) {
    await new Promise((r) => setTimeout(r, 700));
    try {
      const g = await fetch(`https://api.globalping.io/v1/measurements/${encodeURIComponent(created.id)}`, { headers: { 'User-Agent': headers['User-Agent'] }, signal: AbortSignal.timeout(10000) });
      m = await g.json();
      if (m.status !== 'in-progress') break;
    } catch { /* retry until timeout */ }
  }
  if (!m || !Array.isArray(m.results)) return down('Globalping : pas de résultat');
  const rows = m.results.map((x) => {
    const r = x.result || {}; const pr = x.probe || {};
    const loc = [pr.city, pr.country].filter(Boolean).join(', ') || pr.continent || '?';
    let ok = r.status === 'finished'; let ms = null;
    if (type === 'ping') { ms = r.stats && r.stats.avg != null ? Math.round(r.stats.avg) : null; ok = ok && r.stats && r.stats.loss < 100; }
    if (type === 'http') { ms = r.timings && r.timings.total != null ? Math.round(r.timings.total) : null; ok = ok && inRanges(r.statusCode, c.accepted_codes); }
    if (type === 'dns') { ms = r.timings && r.timings.total != null ? Math.round(r.timings.total) : null; ok = ok && (!r.statusCodeName || r.statusCodeName === 'NOERROR'); }
    return { loc, ok, ms, code: r.statusCode };
  });
  const good = rows.filter((x) => x.ok);
  const lats = good.map((x) => x.ms).filter((x) => x != null);
  const latency = lats.length ? Math.round(lats.reduce((a, b) => a + b, 0) / lats.length) : null;
  const msg = `Globalping ${type} · ${good.length}/${rows.length} OK · ${rows.map((x) => `${x.loc} ${x.ok ? (x.ms != null ? x.ms + ' ms' : 'OK') : 'échec'}`).join(' | ')}`.slice(0, 280);
  const meta = { globalping: rows };
  if (!rows.length) return down('Globalping : aucune sonde disponible pour ces emplacements');
  if (good.length === rows.length) return up(latency, msg, { meta });
  if (good.length) return { status: 'degraded', latency, msg, meta };
  return { ...down(msg), meta };
}

// ---------- Ping ----------
function checkPing(p, c) {
  return new Promise((resolve) => {
    const host = c.host;
    if (!host || !/^[A-Za-z0-9.\-:]+$/.test(host)) return resolve(down('Hôte invalide'));
    const win = process.platform === 'win32';
    const t = Math.max(1, Math.min(30, p.timeout_s || 10));
    const args = win ? ['-n', '1', '-w', String(t * 1000), host] : ['-c', '1', '-W', String(t), host];
    const started = now();
    execFile('ping', args, { timeout: (t + 2) * 1000, windowsHide: true }, (err, stdout) => {
      const out = String(stdout || '');
      const m = out.match(/(?:time|temps)[=<]\s*([\d.,]+)\s*ms/i);
      if (!err && m) return resolve(up(Math.round(parseFloat(m[1].replace(',', '.'))), 'Réponse ICMP'));
      if (!err && /TTL=/i.test(out)) return resolve(up(now() - started, 'Réponse ICMP'));
      resolve(down('Aucune réponse ICMP'));
    });
  });
}

// ---------- DNS ----------
async function checkDns(p, c) {
  const r = new dns.promises.Resolver({ timeout: (p.timeout_s || 10) * 1000, tries: 1 });
  if (c.resolver) r.setServers(String(c.resolver).split(',').map((s) => s.trim()).filter(Boolean));
  const started = now();
  try {
    const recs = await r.resolve(c.host, c.record || 'A');
    const flat = recs.map((x) => (typeof x === 'string' ? x : Array.isArray(x) ? x.join('') : x.exchange || x.value || JSON.stringify(x)));
    if (c.expected && !flat.some((v) => String(v).includes(c.expected))) return { ...down(`Attendu ${c.expected}, obtenu ${flat.join(', ')}`), latency: now() - started };
    return up(now() - started, `${c.record || 'A'} : ${flat.slice(0, 4).join(', ')}`);
  } catch (e) { return down(`DNS : ${e.code || e.message}`); }
}

// ---------- NTP (UDP) ----------
function checkNtp(p, c) {
  return new Promise((resolve) => {
    const sock = dgram.createSocket('udp4');
    const pkt = Buffer.alloc(48); pkt[0] = 0x1b;
    const started = now();
    const timer = setTimeout(() => { sock.close(); resolve(down('NTP : pas de réponse')); }, (p.timeout_s || 10) * 1000);
    sock.on('message', (msg) => {
      clearTimeout(timer); sock.close();
      const secs = msg.readUInt32BE(40) - 2208988800;
      const offset = Math.round((secs * 1000 - Date.now()) / 1000);
      resolve(up(now() - started, `Stratum ${msg[1]} · décalage ${offset} s`));
    });
    sock.on('error', (e) => { clearTimeout(timer); try { sock.close(); } catch {} resolve(down(e.message)); });
    sock.send(pkt, 0, 48, +(c.port || 123), c.host);
  });
}

// ---------- SNMP v2c GET sysUpTime ----------
function berLen(n) { return n < 128 ? Buffer.from([n]) : Buffer.from([0x81, n]); }
function tlv(tag, val) { return Buffer.concat([Buffer.from([tag]), berLen(val.length), val]); }
function encodeOid(str) {
  const a = String(str).trim().replace(/^\./, '').split('.').map(Number);
  if (a.length < 2 || a.some((n) => !Number.isInteger(n) || n < 0)) return null;
  const out = [40 * a[0] + a[1]];
  for (const n of a.slice(2)) { const b = [n & 0x7f]; let v = Math.floor(n / 128); while (v > 0) { b.unshift((v & 0x7f) | 0x80); v = Math.floor(v / 128); } out.push(...b); }
  return Buffer.from(out);
}
function checkSnmp(p, c) {
  return new Promise((resolve) => {
    const oid = encodeOid(c.oid || '1.3.6.1.2.1.1.3.0');
    if (!oid) return resolve(down('SNMP : OID invalide'));
    const varbind = tlv(0x30, Buffer.concat([tlv(0x06, oid), Buffer.from([0x05, 0])]));
    const pdu = tlv(0xa0, Buffer.concat([tlv(0x02, Buffer.from([1])), tlv(0x02, Buffer.from([0])), tlv(0x02, Buffer.from([0])), tlv(0x30, varbind)]));
    const msg = tlv(0x30, Buffer.concat([tlv(0x02, Buffer.from([1])), tlv(0x04, Buffer.from(c.community || 'public')), pdu]));
    const sock = dgram.createSocket('udp4');
    const started = now();
    const timer = setTimeout(() => { sock.close(); resolve(down('SNMP : pas de réponse')); }, (p.timeout_s || 10) * 1000);
    sock.on('message', (m) => { clearTimeout(timer); sock.close(); const noSuch = m.length >= 2 && m[m.length - 1] === 0 && [0x80, 0x81, 0x82].includes(m[m.length - 2]); resolve(noSuch ? down(`SNMP : OID ${c.oid || '1.3.6.1.2.1.1.3.0'} introuvable`) : up(now() - started, `SNMP : ${c.oid || 'sysUpTime'} OK`)); });
    sock.on('error', (e) => { clearTimeout(timer); try { sock.close(); } catch {} resolve(down(e.message)); });
    sock.send(msg, +(c.port || 161), c.host);
  });
}

// ---------- WebSocket upgrade ----------
function checkWs(p, c) {
  return new Promise((resolve) => {
    const WebSocket = require('ws');
    const started = now();
    let done = false;
    const finish = (r) => { if (!done) { done = true; try { ws.terminate(); } catch {} resolve(r); } };
    const ws = new WebSocket(c.url, { handshakeTimeout: (p.timeout_s || 10) * 1000, rejectUnauthorized: !c.ignore_tls });
    ws.on('open', () => finish(up(now() - started, 'Upgrade WebSocket accepté')));
    ws.on('unexpected-response', (_q, res) => finish(down(`HTTP ${res.statusCode} (pas d'upgrade)`)));
    ws.on('error', (e) => finish(down(e.message)));
  });
}

// ---------- MySQL / MariaDB ----------
async function checkMysql(p, c) {
  const mysql = require('mysql2/promise');
  const started = now();
  let conn;
  try {
    conn = c.connection_string
      ? await mysql.createConnection({ uri: c.connection_string, connectTimeout: (p.timeout_s || 10) * 1000 })
      : await mysql.createConnection({ host: c.host, port: +(c.port || 3306), user: c.user, password: c.password, database: c.database || undefined, connectTimeout: (p.timeout_s || 10) * 1000 });
    await conn.query(c.query || 'SELECT 1');
    return up(now() - started, 'Requête OK');
  } catch (e) { return down(`MySQL : ${e.code || e.message}`); } finally { if (conn) conn.end().catch(() => {}); }
}

// ---------- Source RCON (Minecraft, Rust, CS, ARK...) ----------
function rconExec(c, command, timeoutMs = 8000) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: c.host, port: +(c.rcon_port || c.port || 25575) });
    const started = now();
    let buf = Buffer.alloc(0); let authed = false; let out = '';
    const pkt = (id, type, body) => { const b = Buffer.from(body, 'utf8'); const len = 4 + 4 + b.length + 2; const p = Buffer.alloc(4 + len); p.writeInt32LE(len, 0); p.writeInt32LE(id, 4); p.writeInt32LE(type, 8); b.copy(p, 12); return p; };
    const timer = setTimeout(() => { sock.destroy(); reject(new Error('RCON : délai dépassé')); }, timeoutMs);
    const end = (fn) => { clearTimeout(timer); sock.destroy(); fn(); };
    sock.on('connect', () => sock.write(pkt(1, 3, c.rcon_password || '')));
    sock.on('data', (d) => {
      buf = Buffer.concat([buf, d]);
      while (buf.length >= 4) {
        const len = buf.readInt32LE(0);
        if (buf.length < 4 + len) break;
        const id = buf.readInt32LE(4); const type = buf.readInt32LE(8);
        const body = buf.slice(12, 4 + len - 2).toString('utf8');
        buf = buf.slice(4 + len);
        if (!authed) {
          if (type === 2) { if (id === -1) return end(() => reject(new Error('RCON : mot de passe refusé'))); authed = true; if (!command) return end(() => resolve({ latency: now() - started, out: '' })); sock.write(pkt(2, 2, command)); }
        } else if (id === 2) { out += body; return end(() => resolve({ latency: now() - started, out })); }
      }
    });
    sock.on('error', (e) => end(() => reject(e)));
  });
}

async function checkRcon(p, c) {
  try {
    const r = await rconExec(c, c.rcon_command || 'list', (p.timeout_s || 10) * 1000);
    const meta = {};
    const m = r.out.match(/(\d+)\s*(?:of a max of|\/|out of maximum)\s*(\d+)/i);
    if (m) { meta.players = +m[1]; meta.max_players = +m[2]; }
    return up(r.latency, r.out ? r.out.slice(0, 120) : 'RCON OK', { meta });
  } catch (e) { return down(e.message); }
}

// ---------- GameDig / Steam ----------
async function checkGamedig(p, c) {
  let Gamedig;
  try { Gamedig = require('gamedig'); } catch { return down('Module gamedig non installé (npm i gamedig)'); }
  const started = now();
  try {
    const st = await Gamedig.query({ type: c.game || 'minecraft', host: c.host, port: c.port ? +c.port : undefined, maxAttempts: 1, socketTimeout: (p.timeout_s || 10) * 1000 });
    const players = Array.isArray(st.players) ? st.players.length : 0;
    return up(st.ping || now() - started, `${st.name || 'Serveur'} · ${players}/${st.maxplayers}`, { meta: { players, max_players: st.maxplayers, map: st.map, server_name: st.name } });
  } catch (e) { return down(`GameDig : ${e.message || e}`); }
}

async function run(p, ctx) {
  const c = p.config || {};
  const t = (p.timeout_s || 48) * 1000;
  switch (p.type) {
    case 'http': case 'keyword': case 'json': return checkHttp(p, c);
    case 'ping': return checkPing(p, c);
    case 'dns': return checkDns(p, c);
    case 'websocket': return checkWs(p, c);
    case 'ntp': return checkNtp(p, c);
    case 'snmp': return checkSnmp(p, c);
    case 'mysql': return checkMysql(p, c);
    case 'rcon': return checkRcon(p, c);
    case 'gamedig': case 'steam': return checkGamedig(p, { ...c, game: p.type === 'steam' ? (c.game || 'protocol-valve') : c.game });
    case 'grpc': return checkGrpc(p, c);
    case 'radius': return checkRadius(p, c);
    case 'globalping': return checkGlobalping(p, c);
    case 'mongodb': return checkMongo(p, c, t);
    case 'postgres': return checkPostgres(p, c, t);
    case 'mssql': return checkMssql(p, c, t);
    case 'oracle': return checkOracle(p, c, t);
    case 'kafka': return checkKafka(p, c, t);
    case 'docker': case 'pm2': case 'systemd': case 'custom': return ctx.agentCheck(p);
    case 'hosted': return ctx.hostCheck(p);
    default:
      if (tcpTypes[p.type]) return tcpTypes[p.type](p, c, t);
      return down(`Type « ${p.type} » non pris en charge`);
  }
}

module.exports = { run, rconExec, PASSIVE: ['discord', 'node', 'push', 'gameprobe', 'manual', 'group'] };
