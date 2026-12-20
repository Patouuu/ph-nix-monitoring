'use strict';
// Minimal async DB layer: SQLite (built into Node, zero config) or MySQL/MariaDB (mysql2).
// Same API for both: all(), get(), run(). Tables are created automatically on first start.
const fs = require('fs');
const path = require('path');
const cfg = require('./config');

let impl = null;

const clean = (params) => (params || []).map((v) => {
  if (v === undefined) return null;
  if (typeof v === 'boolean') return v ? 1 : 0;
  if (v !== null && typeof v === 'object' && !(v instanceof Buffer)) return JSON.stringify(v);
  return v;
});

async function connect() {
  if (cfg.DB_TYPE === 'mysql' || cfg.DB_TYPE === 'mariadb') {
    if (!cfg.DB_HOST) throw new Error('DB_TYPE=mysql mais DB_HOST est vide dans panel/.env');
    const mysql = require('mysql2/promise');
    const pool = mysql.createPool({
      host: cfg.DB_HOST, port: cfg.DB_PORT, user: cfg.DB_USER, password: cfg.DB_PASSWORD,
      database: cfg.DB_NAME, waitForConnections: true, connectionLimit: 10, charset: 'utf8mb4',
      supportBigNumbers: true, bigNumberStrings: false,
    });
    await pool.query('SELECT 1');
    impl = {
      dialect: 'mysql',
      async all(sql, p) { const [rows] = await pool.query(sql, clean(p)); return rows; },
      async run(sql, p) { const [r] = await pool.query(sql, clean(p)); return { id: r.insertId, changes: r.affectedRows }; },
      async close() { await pool.end(); },
    };
    console.log(`[db] MySQL connecté (${cfg.DB_HOST}:${cfg.DB_PORT}/${cfg.DB_NAME})`);
  } else {
    const { DatabaseSync } = require('node:sqlite');
    fs.mkdirSync(path.dirname(cfg.SQLITE_PATH), { recursive: true });
    const db = new DatabaseSync(cfg.SQLITE_PATH);
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
    const cache = new Map();
    const stmt = (sql) => { let s = cache.get(sql); if (!s) { s = db.prepare(sql); cache.set(sql, s); } return s; };
    impl = {
      dialect: 'sqlite',
      async all(sql, p) { return stmt(sql).all(...clean(p)).map((r) => ({ ...r })); },
      async run(sql, p) { const r = stmt(sql).run(...clean(p)); return { id: Number(r.lastInsertRowid), changes: r.changes }; },
      async close() { db.close(); },
      exec(sql) { db.exec(sql); },
    };
    console.log(`[db] SQLite : ${cfg.SQLITE_PATH}`);
  }
}

// ---- Schema -------------------------------------------------------------
const T = () => impl.dialect === 'mysql'
  ? { id: 'INT AUTO_INCREMENT PRIMARY KEY', str: (n) => `VARCHAR(${n})`, text: 'MEDIUMTEXT', int: 'INT', big: 'BIGINT', end: ') ENGINE=InnoDB DEFAULT CHARSET=utf8mb4' }
  : { id: 'INTEGER PRIMARY KEY AUTOINCREMENT', str: () => 'TEXT', text: 'TEXT', int: 'INTEGER', big: 'INTEGER', end: ')' };

function schema() {
  const t = T();
  return [
    ['settings', `k ${t.str(64)} PRIMARY KEY, v ${t.text}`, []],
    ['users', `id ${t.id}, username ${t.str(64)} NOT NULL UNIQUE, email ${t.str(190)}, password_hash ${t.str(100)} NOT NULL,
      role ${t.str(20)} NOT NULL DEFAULT 'user', permissions ${t.text}, protected ${t.int} NOT NULL DEFAULT 0, note ${t.str(190)},
      created_at ${t.big}, last_login ${t.big}`, []],
    ['status_groups', `id ${t.id}, name ${t.str(120)} NOT NULL, sort ${t.int} NOT NULL DEFAULT 0, collapsed ${t.int} NOT NULL DEFAULT 0, public ${t.int} NOT NULL DEFAULT 1`, []],
    ['hosts', `id ${t.id}, name ${t.str(120)} NOT NULL, type ${t.str(20)} NOT NULL DEFAULT 'pterodactyl', url ${t.str(255)} NOT NULL,
      api_key ${t.text}, key_hint ${t.str(40)}, verify_tls ${t.int} NOT NULL DEFAULT 1, admin_all ${t.int} NOT NULL DEFAULT 0, stop_timeout_s ${t.int} NOT NULL DEFAULT 45,
      status ${t.str(12)}, last_error ${t.text}, last_check ${t.big}, server_count ${t.int}, created_at ${t.big}`, []],
    ['agents', `id ${t.id}, name ${t.str(120)} NOT NULL, token ${t.str(80)} NOT NULL UNIQUE, last_seen ${t.big}, info ${t.text}, created_at ${t.big}`, []],
    ['probes', `id ${t.id}, name ${t.str(160)} NOT NULL, slug ${t.str(180)}, type ${t.str(40)} NOT NULL, group_id ${t.int},
      config ${t.text}, interval_s ${t.int} NOT NULL DEFAULT 60, down_interval_s ${t.int} NOT NULL DEFAULT 30,
      retries ${t.int} NOT NULL DEFAULT 1, retry_interval_s ${t.int} NOT NULL DEFAULT 20, timeout_s ${t.int} NOT NULL DEFAULT 48,
      resend_every ${t.int} NOT NULL DEFAULT 0, active ${t.int} NOT NULL DEFAULT 1, public ${t.int} NOT NULL DEFAULT 1,
      public_opts ${t.text}, incident_open ${t.str(10)} NOT NULL DEFAULT 'auto', incident_close ${t.str(10)} NOT NULL DEFAULT 'auto',
      token ${t.str(80)}, agent_id ${t.int}, agent_target ${t.text}, autorestart ${t.text}, schedules ${t.text},
      notifications ${t.text}, tags ${t.text}, description ${t.text}, sort ${t.int} NOT NULL DEFAULT 0, parent_id ${t.int},
      status ${t.str(16)} NOT NULL DEFAULT 'pending', status_since ${t.big}, last_check ${t.big}, last_latency ${t.int},
      last_msg ${t.text}, meta ${t.text}, created_at ${t.big}`, [['token'], ['group_id']]],
    ['heartbeats', `id ${t.id}, probe_id ${t.int} NOT NULL, ts ${t.big} NOT NULL, status ${t.str(16)} NOT NULL, latency ${t.int}, msg ${t.text}`,
      [['probe_id', 'ts']]],
    ['stats_hourly', `probe_id ${t.int} NOT NULL, hour_ts ${t.big} NOT NULL, up_s ${t.int} NOT NULL DEFAULT 0, down_s ${t.int} NOT NULL DEFAULT 0,
      degraded_s ${t.int} NOT NULL DEFAULT 0, maint_s ${t.int} NOT NULL DEFAULT 0, lat_sum ${t.big} NOT NULL DEFAULT 0,
      lat_n ${t.int} NOT NULL DEFAULT 0, lat_max ${t.int} NOT NULL DEFAULT 0, PRIMARY KEY (probe_id, hour_ts)`, []],
    ['incidents', `id ${t.id}, ref ${t.str(20)}, probe_id ${t.int}, title ${t.str(255)} NOT NULL, status ${t.str(12)} NOT NULL DEFAULT 'open',
      state ${t.str(20)} NOT NULL DEFAULT 'detecte', auto_opened ${t.int} NOT NULL DEFAULT 0, close_mode ${t.str(10)} NOT NULL DEFAULT 'auto',
      kind ${t.str(12)} NOT NULL DEFAULT 'down', public ${t.int} NOT NULL DEFAULT 1, started_at ${t.big}, resolved_at ${t.big}`,
      [['probe_id', 'status'], ['started_at']]],
    ['incident_updates', `id ${t.id}, incident_id ${t.int} NOT NULL, ts ${t.big} NOT NULL, state ${t.str(20)} NOT NULL, message ${t.text},
      author ${t.str(64)}, auto ${t.int} NOT NULL DEFAULT 0, public ${t.int} NOT NULL DEFAULT 1`, [['incident_id']]],
    ['maintenances', `id ${t.id}, ref ${t.str(20)}, title ${t.str(255)} NOT NULL, description ${t.text}, probe_ids ${t.text},
      starts_at ${t.big}, ends_at ${t.big}, status ${t.str(12)} NOT NULL DEFAULT 'planned', steps ${t.text}, timeline ${t.text},
      announce ${t.int} NOT NULL DEFAULT 1, auto_messages ${t.int} NOT NULL DEFAULT 1, suppress_incidents ${t.int} NOT NULL DEFAULT 1,
      public ${t.int} NOT NULL DEFAULT 1, created_by ${t.str(64)}, created_at ${t.big}`, [['status']]],
    ['webhooks', `id ${t.id}, name ${t.str(120)} NOT NULL, kind ${t.str(12)} NOT NULL DEFAULT 'discord', url ${t.text} NOT NULL,
      username ${t.str(80)}, avatar_url ${t.text}, events ${t.text}, fields ${t.text}, link_url ${t.text}, min_delay_s ${t.int} NOT NULL DEFAULT 60,
      group_threshold ${t.int} NOT NULL DEFAULT 5, is_default ${t.int} NOT NULL DEFAULT 1, active ${t.int} NOT NULL DEFAULT 1, created_at ${t.big}`, []],
    ['events_log', `id ${t.id}, ts ${t.big} NOT NULL, level ${t.str(10)}, probe_id ${t.int}, message ${t.text}`, [['ts']]],
    // Extra status pages (/status/<slug>): their probes come from tags and/or a hand-picked list.
    // private = 1: only admins and members of the listed user groups can open them, after logging in.
    // hide_main = 1 (public pages): open to anyone with the link, but its probes leave the main page.
    ['status_pages', `id ${t.id}, name ${t.str(120)} NOT NULL, slug ${t.str(120)} NOT NULL, tags ${t.text}, probe_ids ${t.text},
      private ${t.int} NOT NULL DEFAULT 0, hide_main ${t.int} NOT NULL DEFAULT 0, user_groups ${t.text}, group_by ${t.str(10)} NOT NULL DEFAULT 'groups', sort ${t.int} NOT NULL DEFAULT 0, created_at ${t.big}`, [['slug']]],
    // User groups (teams): used to open private status pages. members = JSON list of user ids.
    ['user_groups', `id ${t.id}, name ${t.str(120)} NOT NULL, description ${t.str(190)}, members ${t.text}, created_at ${t.big}`, []],
  ];
}

async function migrate() {
  const mysql = impl.dialect === 'mysql';
  for (const [name, cols, indexes] of schema()) {
    let ddl = `CREATE TABLE IF NOT EXISTS ${name} (${cols}`;
    if (mysql) indexes.forEach((ix) => { ddl += `, INDEX ix_${name}_${ix.join('_')} (${ix.join(', ')})`; });
    ddl += T().end;
    await impl.run(ddl.replace(/\s+/g, ' '));
    if (!mysql) for (const ix of indexes) await impl.run(`CREATE INDEX IF NOT EXISTS ix_${name}_${ix.join('_')} ON ${name} (${ix.join(', ')})`);
  }
  // Columns added after the first release: added in place on existing databases.
  const added = [['status_groups', 'public', `${T().int} NOT NULL DEFAULT 1`], ['hosts', 'stop_timeout_s', `${T().int} NOT NULL DEFAULT 45`], ['status_pages', 'hide_main', `${T().int} NOT NULL DEFAULT 0`]];
  for (const [table, col, def] of added) {
    const cols = mysql
      ? (await impl.all('SELECT COLUMN_NAME AS name FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?', [table])).map((r) => r.name)
      : (await impl.all(`PRAGMA table_info(${table})`)).map((r) => r.name);
    if (!cols.includes(col)) await impl.run(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  }
}

// ---- Helpers ------------------------------------------------------------
const db = {
  get dialect() { return impl.dialect; },
  async init() { await connect(); await migrate(); },
  all: (sql, p) => impl.all(sql, p),
  async get(sql, p) { const r = await impl.all(sql, p); return r[0] || null; },
  run: (sql, p) => impl.run(sql, p),
  close: () => impl && impl.close(),
  json(v, d = null) { if (v === null || v === undefined || v === '') return d; if (typeof v === 'object') return v; try { return JSON.parse(v); } catch { return d; } },
  async insert(table, obj) {
    const keys = Object.keys(obj);
    return impl.run(`INSERT INTO ${table} (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`, keys.map((k) => obj[k]));
  },
  async update(table, id, obj) {
    const keys = Object.keys(obj);
    if (!keys.length) return { changes: 0 };
    return impl.run(`UPDATE ${table} SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`, [...keys.map((k) => obj[k]), id]);
  },
  // Adds durations to the hourly aggregate row (upsert works on both engines).
  async addStat(probeId, hourTs, s) {
    const vals = [probeId, hourTs, s.up_s || 0, s.down_s || 0, s.degraded_s || 0, s.maint_s || 0, s.lat || 0, s.lat ? 1 : 0, s.lat || 0];
    if (impl.dialect === 'mysql') {
      return impl.run(`INSERT INTO stats_hourly (probe_id, hour_ts, up_s, down_s, degraded_s, maint_s, lat_sum, lat_n, lat_max)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE up_s = up_s + VALUES(up_s), down_s = down_s + VALUES(down_s),
        degraded_s = degraded_s + VALUES(degraded_s), maint_s = maint_s + VALUES(maint_s), lat_sum = lat_sum + VALUES(lat_sum),
        lat_n = lat_n + VALUES(lat_n), lat_max = GREATEST(lat_max, VALUES(lat_max))`, vals);
    }
    return impl.run(`INSERT INTO stats_hourly (probe_id, hour_ts, up_s, down_s, degraded_s, maint_s, lat_sum, lat_n, lat_max)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(probe_id, hour_ts) DO UPDATE SET up_s = up_s + excluded.up_s,
      down_s = down_s + excluded.down_s, degraded_s = degraded_s + excluded.degraded_s, maint_s = maint_s + excluded.maint_s,
      lat_sum = lat_sum + excluded.lat_sum, lat_n = lat_n + excluded.lat_n, lat_max = MAX(lat_max, excluded.lat_max)`, vals);
  },
};

module.exports = db;
