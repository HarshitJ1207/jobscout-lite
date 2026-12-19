// SQLite storage (Node's built-in node:sqlite). One table holds every job plus its filter result, Jev score and
// the user's mark. Everything runs in one process, so one connection is shared.
import { mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { DATA, DB } from "./paths.js";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS jobs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,      -- short id used by the CLI and UI
  company TEXT NOT NULL, ats TEXT NOT NULL, job_id TEXT NOT NULL,
  title TEXT, location TEXT, country TEXT, countries TEXT, remote INTEGER DEFAULT 0,
  department TEXT, url TEXT, posted_at TEXT, description TEXT DEFAULT '', desc_tries INTEGER DEFAULT 0,
  first_seen TEXT, last_seen TEXT, status TEXT DEFAULT 'open',   -- open | closed (gone from the feed)
  f_pass INTEGER, f_reason TEXT,                                 -- static filter
  score REAL, answers TEXT, scored_hash TEXT, scored_at TEXT,    -- Jev
  mark TEXT, marked_at TEXT, note TEXT,                          -- user: applied | hidden | NULL
  UNIQUE (company, ats, job_id)
);
CREATE INDEX IF NOT EXISTS idx_jobs_list ON jobs(status, f_pass, mark, score);
CREATE TABLE IF NOT EXISTS fetch_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT, company TEXT, ats TEXT, started TEXT, ok INTEGER,
  n_jobs INTEGER, n_new INTEGER, n_closed INTEGER, error TEXT
);
CREATE TABLE IF NOT EXISTS runs (id INTEGER PRIMARY KEY AUTOINCREMENT, started TEXT, finished TEXT, summary TEXT);
CREATE TABLE IF NOT EXISTS jev_cache (key TEXT PRIMARY KEY, response TEXT, input_tokens INT, created_at TEXT);
CREATE TABLE IF NOT EXISTS spend (day TEXT, provider TEXT, input_tokens INT, output_tokens INT, usd REAL,
  PRIMARY KEY (day, provider));
`;

export const now = () => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

let conn = null;
export function db() {
  if (conn) return conn;
  mkdirSync(DATA, { recursive: true });
  conn = new DatabaseSync(DB, { timeout: 30_000 });
  conn.exec("PRAGMA journal_mode=WAL");
  conn.exec(SCHEMA);
  return conn;
}

// Pass only the :named parameters a statement uses (node:sqlite rejects extra keys), with undefined -> null and
// booleans -> 0/1. A missing key throws, instead of silently binding NULL.
const stmts = new Map();
function prep(sql) {
  let s = stmts.get(sql);
  if (!s) {
    const names = [...new Set([...sql.matchAll(/(?<![:\w]):([A-Za-z_]\w*)/g)].map((m) => m[1]))];
    s = { stmt: db().prepare(sql), names };
    stmts.set(sql, s);
  }
  return s;
}
function bind(names, params) {
  const out = {};
  for (const n of names) {
    if (!(n in params)) throw new Error(`SQL parameter :${n} missing`);
    const v = params[n];
    out[n] = v === undefined ? null : typeof v === "boolean" ? Number(v) : v;
  }
  return out;
}
export const all = (sql, params = {}) => { const s = prep(sql); return s.stmt.all(bind(s.names, params)); };
export const get = (sql, params = {}) => { const s = prep(sql); return s.stmt.get(bind(s.names, params)); };
export const run = (sql, params = {}) => { const s = prep(sql); return s.stmt.run(bind(s.names, params)); };

export function tx(fn) {
  const d = db();
  d.exec("BEGIN");
  try {
    const r = fn();
    d.exec("COMMIT");
    return r;
  } catch (e) {
    d.exec("ROLLBACK");
    throw e;
  }
}
