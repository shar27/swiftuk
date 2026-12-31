// Leads: every enquiry in one place (website form, marketplaces like Checkatrade/Bark, phone calls, forwarded emails),
// with a simple pipeline. A won lead becomes a job on the board with one click.
import { db, moveJob, getJob } from "./db.js";

db.exec(`
CREATE TABLE IF NOT EXISTS leads (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  source       TEXT NOT NULL DEFAULT 'other',
  status       TEXT NOT NULL DEFAULT 'lead',
  name         TEXT NOT NULL DEFAULT '',
  email        TEXT NOT NULL DEFAULT '',
  phone        TEXT NOT NULL DEFAULT '',
  address      TEXT NOT NULL DEFAULT '',
  service      TEXT NOT NULL DEFAULT '',
  message      TEXT NOT NULL DEFAULT '',
  value_pence  INTEGER NOT NULL DEFAULT 0,          -- rough value, for your own tracking
  follow_up    TEXT NOT NULL DEFAULT '',            -- YYYY-MM-DD: when to chase
  note         TEXT NOT NULL DEFAULT '',
  lost_reason  TEXT NOT NULL DEFAULT '',
  job_id       INTEGER REFERENCES jobs(id) ON DELETE SET NULL,
  created_at   TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_leads_status ON leads(status);
CREATE TABLE IF NOT EXISTS lead_notes (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id    INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  text       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS suppressed (email TEXT PRIMARY KEY, reason TEXT NOT NULL DEFAULT 'unsubscribed', created_at TEXT NOT NULL DEFAULT (datetime('now')));
CREATE TABLE IF NOT EXISTS outreach_emails (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id    INTEGER NOT NULL REFERENCES leads(id) ON DELETE CASCADE,
  step       INTEGER NOT NULL,
  subject    TEXT NOT NULL,
  body       TEXT NOT NULL,
  status     TEXT NOT NULL DEFAULT 'sent',           -- sent | failed
  detail     TEXT NOT NULL DEFAULT '',
  sent_at    TEXT NOT NULL DEFAULT (datetime('now'))
);
`);
// Outreach columns on leads (added in place so existing databases keep working).
{
  const have = new Set(db.prepare("PRAGMA table_info(leads)").all().map((c) => c.name));
  const add = (name, ddl) => { if (!have.has(name)) db.exec(`ALTER TABLE leads ADD COLUMN ${name} ${ddl}`); };
  add("company", "TEXT NOT NULL DEFAULT ''");
  add("website", "TEXT NOT NULL DEFAULT ''");
  add("found_via", "TEXT NOT NULL DEFAULT ''");             // how a website visitor found us (ad, search, link)
  add("kind", "TEXT NOT NULL DEFAULT 'inbound'");               // inbound | outreach
  add("o_state", "TEXT NOT NULL DEFAULT 'none'");               // none | drafted | active | replied | stopped | unsubscribed | bounced
  add("o_step", "INTEGER NOT NULL DEFAULT 0");                  // emails sent so far
  add("o_next", "TEXT NOT NULL DEFAULT ''");                    // when the next follow-up is due (UTC, "YYYY-MM-DD HH:MM:SS")
  add("o_subject", "TEXT NOT NULL DEFAULT ''");                 // the draft of the first email, waiting for your OK
  add("o_body", "TEXT NOT NULL DEFAULT ''");
  add("unsub_token", "TEXT NOT NULL DEFAULT ''");
}

// Pipeline: lead (emailed, no reply yet) -> warm (replied or enquired) -> qualified (real need, can pay) -> customer. Or lost.
export const STATUSES = ["lead", "warm", "awaiting_quote", "qualified", "customer", "lost"];
{ // older databases used new/contacted/quoted/won
  const old = db.prepare("SELECT COUNT(*) n FROM leads WHERE status IN ('new','contacted','quoted','won')").get().n;
  if (old) db.exec(`UPDATE leads SET status = CASE status
    WHEN 'new' THEN CASE WHEN kind = 'outreach' THEN 'lead' ELSE 'warm' END
    WHEN 'contacted' THEN CASE WHEN kind = 'outreach' AND o_state IN ('active','drafted','none') THEN 'lead' ELSE 'warm' END
    WHEN 'quoted' THEN 'qualified' WHEN 'won' THEN 'customer' ELSE status END`);
}
export const SOURCES = ["website", "checkatrade", "bark", "mybuilder", "ratedpeople", "phone", "email", "referral", "other"];

const line = (v, max) => String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max);
const text = (v, max) => String(v ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "").trim().slice(0, max);
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + "T00:00:00Z"));

function clean(b, fail, partial) {
  const out = {}, has = (k) => !partial || k in b;
  if (has("name")) { out.name = line(b.name, 120); }
  if (has("email")) { const v = line(b.email, 200); if (v && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(v)) fail("That email address looks wrong"); out.email = v; }
  if (has("phone")) out.phone = line(b.phone, 40);
  if (has("address")) out.address = line(b.address, 300);
  if (has("service")) out.service = line(b.service, 120);
  if (has("message")) out.message = text(b.message, 4000);
  if (has("note")) out.note = text(b.note, 2000);
  if (has("found_via")) out.found_via = line(b.found_via, 300);
  if (has("company")) out.company = line(b.company, 160);
  if (has("website")) { const v = line(b.website, 200); if (v && !/^https?:\/\/[^\s]+\.[^\s]+$/i.test(v) && !/^[\w.-]+\.[a-z]{2,}(\/\S*)?$/i.test(v)) fail("That website address looks wrong"); out.website = v; }
  if ("kind" in b) { if (!["inbound", "outreach"].includes(b.kind)) fail("Unknown kind"); out.kind = b.kind; }
  if (has("lost_reason")) out.lost_reason = line(b.lost_reason, 200);
  if (has("source")) { const v = line(b.source || "other", 20); if (!SOURCES.includes(v)) fail("Unknown source"); out.source = v; }
  if ("status" in b) { const v = line(b.status, 20); if (!STATUSES.includes(v)) fail("Unknown status"); out.status = v; }
  if ("value_pence" in b) { const v = b.value_pence ?? 0; if (!Number.isInteger(v) || v < 0 || v > 100_000_000) fail("Enter a value of £0 or more"); out.value_pence = v; }
  if ("follow_up" in b) { const v = line(b.follow_up, 10); if (v && !isDate(v)) fail("Follow-up date must be a real date"); out.follow_up = v; }
  return out;
}

const row = (r) => (r ? { ...r } : null);
export function list({ status, q, kind } = {}) {
  const w = [], a = [];
  if (kind === "inbound" || kind === "outreach") { w.push("kind = ?"); a.push(kind); }
  if (status && STATUSES.includes(status)) { w.push("status = ?"); a.push(status); }
  if (q) { w.push("(name LIKE ? OR company LIKE ? OR email LIKE ? OR phone LIKE ? OR address LIKE ? OR service LIKE ? OR message LIKE ?)"); const like = `%${String(q).slice(0, 60)}%`; a.push(like, like, like, like, like, like, like); }
  const leads = db.prepare(`SELECT * FROM leads ${w.length ? "WHERE " + w.join(" AND ") : ""} ORDER BY (status IN ('customer','lost')), created_at DESC, id DESC LIMIT 1000`).all(...a).map(row);
  const counts = Object.fromEntries(STATUSES.map((s) => [s, 0]));
  for (const r of db.prepare(`SELECT status, COUNT(*) n FROM leads ${kind === "inbound" || kind === "outreach" ? "WHERE kind = ?" : ""} GROUP BY status`).all(...(kind === "inbound" || kind === "outreach" ? [kind] : []))) counts[r.status] = r.n;
  let drafts = new Map();
  try { drafts = new Map(db.prepare("SELECT lead_id, body, flag FROM lead_drafts").all().map((d) => [d.lead_id, d.flag ? "you" : d.body ? "ready" : ""])); } catch { /* table not created yet */ }
  return { leads: leads.map((l) => ({ ...l, draft: drafts.get(l.id) || "" })), counts };
}
export const get = (id) => row(db.prepare("SELECT * FROM leads WHERE id = ?").get(id));

export function create(b, fail, { dedupe = false } = {}) {
  const f = clean(b, fail, false);
  if (!f.name && !f.email && !f.phone && !f.message && !f.company) fail("Add at least a name, contact detail or message");
  if (dedupe && f.message) {                                           // a form double-submitted, or a retried webhook: keep one
    const dup = db.prepare("SELECT id FROM leads WHERE message = ? AND email = ? AND created_at > datetime('now', '-1 day')").get(f.message, f.email || "");
    if (dup) return { id: Number(dup.id), duplicate: true };
  }
  const r = db.prepare("INSERT INTO leads (status, source, name, email, phone, address, service, message, value_pence, follow_up, note, company, website, kind, found_via) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)")
    .run(f.status || (f.kind === "outreach" ? "lead" : "warm"), f.source || "other", f.name || "", f.email || "", f.phone || "", f.address || "", f.service || "", f.message || "", f.value_pence || 0, f.follow_up || "", f.note || "", f.company || "", f.website || "", f.kind || "inbound", f.found_via || "");
  return { id: Number(r.lastInsertRowid), duplicate: false };
}
export function update(id, b, fail) {
  if (!get(id)) fail("Lead not found", 404);
  const f = clean(b, fail, true);
  if (f.status && f.status !== "lost") f.lost_reason = "";
  if (f.status && f.status !== "lead") {                                  // you've dealt with them: any automatic follow-ups stop
    const cur = get(id);
    if (["active", "drafted"].includes(cur.o_state)) { f.o_state = f.status === "warm" ? "replied" : "stopped"; f.o_next = ""; }
  }
  const cols = Object.keys(f);
  if (cols.length) db.prepare(`UPDATE leads SET ${cols.map((c) => `${c} = ?`).join(", ")}, updated_at = datetime('now') WHERE id = ?`).run(...cols.map((c) => f[c]), id);
  return get(id);
}
export const remove = (id) => db.prepare("DELETE FROM leads WHERE id = ?").run(id).changes;

export const notes = (id) => db.prepare("SELECT id, text, created_at FROM lead_notes WHERE lead_id = ? ORDER BY id DESC LIMIT 200").all(id).map(row);
export function addNote(id, value, fail) {
  if (!get(id)) fail("Lead not found", 404);
  const v = text(value, 2000);
  if (!v) fail("Write the note first");
  db.prepare("INSERT INTO lead_notes (lead_id, text) VALUES (?, ?)").run(id, v);
  return notes(id);
}

/** Turn a lead into a job on the board (once), and mark the lead won. */
export function convertToJob(id, fail) {
  const l = get(id); if (!l) fail("Lead not found", 404);
  if (l.job_id && getJob(l.job_id)) fail("This lead already has a job", 409);
  const title = (l.service || "Enquiry") + (l.name ? `: ${l.name}` : "");
  const r = db.prepare("INSERT INTO jobs (title, customer_name, customer_phone, customer_email, address, description) VALUES (?,?,?,?,?,?)")
    .run(title.slice(0, 140), l.name, l.phone, l.email, l.address, [l.message, l.note && `Notes: ${l.note}`, ...notes(id).reverse().map((n) => `${n.created_at.slice(0, 10)}: ${n.text}`)].filter(Boolean).join("\n\n").slice(0, 4000));
  const jobId = Number(r.lastInsertRowid);
  moveJob(jobId, "new", 0);
  db.prepare("UPDATE leads SET job_id = ?, status = 'customer', lost_reason = '', updated_at = datetime('now') WHERE id = ?").run(jobId, id);
  return { lead: get(id), job_id: jobId };
}
