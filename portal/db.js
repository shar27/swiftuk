import { DatabaseSync } from "node:sqlite";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const file = process.env.DB_PATH || path.join(here, "data", "portal.db");
if (file !== ":memory:") fs.mkdirSync(path.dirname(file), { recursive: true });

export const db = new DatabaseSync(file);
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
CREATE TABLE IF NOT EXISTS jobs (
  id             INTEGER PRIMARY KEY AUTOINCREMENT,
  title          TEXT NOT NULL,
  customer_name  TEXT NOT NULL DEFAULT '',
  customer_phone TEXT NOT NULL DEFAULT '',
  customer_email TEXT NOT NULL DEFAULT '',
  address        TEXT NOT NULL DEFAULT '',
  description    TEXT NOT NULL DEFAULT '',
  status         TEXT NOT NULL DEFAULT 'new',
  priority       TEXT NOT NULL DEFAULT 'normal',
  due_date       TEXT NOT NULL DEFAULT '',
  position       INTEGER NOT NULL DEFAULT 0,
  created_at     TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at     TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS tasks (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id     INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  title      TEXT NOT NULL,
  done       INTEGER NOT NULL DEFAULT 0,
  due_date   TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS emails (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id     INTEGER REFERENCES jobs(id) ON DELETE CASCADE,
  kind       TEXT NOT NULL,
  to_addr    TEXT NOT NULL,
  subject    TEXT NOT NULL,
  status     TEXT NOT NULL,
  detail     TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS users (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
  email         TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  created_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS challenges (
  id         TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  otp_hash   TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0,
  sends      INTEGER NOT NULL DEFAULT 1,
  last_sent  INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id    INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_jobs_status ON jobs(status, position);
CREATE INDEX IF NOT EXISTS idx_tasks_job ON tasks(job_id);
CREATE INDEX IF NOT EXISTS idx_emails_job ON emails(job_id);
`);

// Added after the first release: where a job came from (e.g. an imported Trello card), so imports never duplicate.
if (!db.prepare("PRAGMA table_info(jobs)").all().some((c) => c.name === "source_ref")) db.exec("ALTER TABLE jobs ADD COLUMN source_ref TEXT");
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_jobs_source ON jobs(source_ref) WHERE source_ref IS NOT NULL");

export const STATUSES = ["new", "quoted", "booked", "in_progress", "done"];
export const STATUS_LABELS = { new: "New enquiry", quoted: "Quoted", booked: "Booked", in_progress: "In progress", done: "Done" };

export function tx(fn) {
  db.exec("BEGIN");
  try { const r = fn(); db.exec("COMMIT"); return r; }
  catch (e) { db.exec("ROLLBACK"); throw e; }
}

/** Put job `id` into column `status` at position `index`, resequencing that column. */
export function moveJob(id, status, index) {
  tx(() => {
    const ids = db.prepare("SELECT id FROM jobs WHERE status = ? AND id != ? ORDER BY position, id").all(status, id).map((r) => r.id);
    const at = Math.max(0, Math.min(Number.isInteger(index) ? index : ids.length, ids.length));
    ids.splice(at, 0, id);
    db.prepare("UPDATE jobs SET status = ?, updated_at = datetime('now') WHERE id = ?").run(status, id);
    const upd = db.prepare("UPDATE jobs SET position = ? WHERE id = ?");
    ids.forEach((jid, i) => upd.run(i, jid));
  });
}

export function board() {
  const jobs = db.prepare("SELECT * FROM jobs ORDER BY position, id").all();
  const tasks = db.prepare("SELECT * FROM tasks ORDER BY done, id").all();
  const byJob = new Map();
  for (const t of tasks) { (byJob.get(t.job_id) || byJob.set(t.job_id, []).get(t.job_id)).push({ ...t, done: !!t.done }); }
  const reports = new Map();
  try { for (const r of db.prepare("SELECT id, job_id, iteration, date_text, filename FROM inspection_reports WHERE job_id IS NOT NULL ORDER BY iteration DESC").all()) (reports.get(r.job_id) || reports.set(r.job_id, []).get(r.job_id)).push({ ...r }); } catch { /* reports table not created yet */ }
  return jobs.map((j) => ({ ...j, tasks: byJob.get(j.id) || [], reports: reports.get(j.id) || [] }));
}
export function getJob(id) {
  const j = db.prepare("SELECT * FROM jobs WHERE id = ?").get(id);
  if (!j) return null;
  return { ...j, tasks: db.prepare("SELECT * FROM tasks WHERE job_id = ? ORDER BY done, id").all(id).map((t) => ({ ...t, done: !!t.done })), reports: [] };
}
