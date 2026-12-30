// Repeat visits: a job that comes round every few weeks. The next one is dated from the day the last report was
// emailed to the customer (or finished, if it hasn't been emailed), not from when it was first booked.
import { db, moveJob } from "./db.js";
import "./inspections.js"; // creates inspection_reports
import * as portals from "./portals.js";
import "./history.js"; // reports emailed before the portal

const has = (t, c) => db.prepare(`PRAGMA table_info(${t})`).all().some((x) => x.name === c);
if (!has("jobs", "repeat_weeks")) db.exec("ALTER TABLE jobs ADD COLUMN repeat_weeks INTEGER NOT NULL DEFAULT 0");
if (!has("inspection_reports", "sent_at")) db.exec("ALTER TABLE inspection_reports ADD COLUMN sent_at TEXT NOT NULL DEFAULT ''");

const key = (a) => String(a || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
const today = () => new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
const later = (day, weeks) => new Date(Date.parse(day + "T00:00:00Z") + weeks * 7 * 864e5).toISOString().slice(0, 10);
const job = (id) => db.prepare("SELECT * FROM jobs WHERE id = ?").get(id);
const openRepeats = (address) => db.prepare("SELECT * FROM jobs WHERE repeat_weeks > 0 AND status != 'done'").all().filter((j) => key(j.address) === key(address));

/** The day the last report for this address went out (or is dated, if never emailed), or "". */
export function lastReportDay(address) {
  const days = db.prepare("SELECT address, sent_at, date_text FROM inspection_reports").all().filter((r) => key(r.address) === key(address)).map((r) => {
    const m = /^(\d{2})\/(\d{2})\/(\d{2})$/.exec(r.date_text);
    return r.sent_at || (m ? `20${m[3]}-${m[2]}-${m[1]}` : "");
  });
  for (const h of db.prepare("SELECT address, sent_on FROM history_files WHERE kind = 'sent_report'").all()) if (key(h.address) === key(address)) days.push(h.sent_on);
  return days.sort().at(-1) || "";
}

/** A repeating job has been finished: put the next one on the board. The finished one stops repeating. */
export function rollOver(id, from = today()) {
  const j = job(id);
  if (!j || !j.repeat_weeks || j.status !== "done") return null;
  db.prepare("UPDATE jobs SET repeat_weeks = 0 WHERE id = ?").run(id);
  if (j.address && openRepeats(j.address).length) return null; // the next one is already there
  const r = db.prepare(`INSERT INTO jobs (title, customer_name, customer_phone, customer_email, address, description, due_date, priority, contractor_id, price_pence, pay_pence, access, repeat_weeks)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(j.title, j.customer_name, j.customer_phone, j.customer_email, j.address, j.description, later(from, j.repeat_weeks), j.priority,
    j.contractor_id, j.price_pence, j.pay_pence, j.access, j.repeat_weeks);
  const next = Number(r.lastInsertRowid);
  moveJob(next, "booked");
  portals.emailAssigned(next);
  return next;
}

/** "Repeats" was just set on a job: date it from the last report, or if it's already done, add the next one. */
export function applyRepeat(id) {
  const j = job(id);
  if (!j?.repeat_weeks) return;
  const last = lastReportDay(j.address);
  if (j.status === "done") rollOver(id, last || j.due_date || today());
  else if (last && !j.photos_done_at) db.prepare("UPDATE jobs SET due_date = ?, updated_at = datetime('now') WHERE id = ?").run(later(last, j.repeat_weeks), id);
}

/** A report has just been emailed to the customer. */
export function reportSent(reportId, day = today()) {
  const r = db.prepare("SELECT id, address, iteration FROM inspection_reports WHERE id = ?").get(reportId);
  if (!r) return;
  db.prepare("UPDATE inspection_reports SET sent_at = ? WHERE id = ?").run(day, r.id);
  const newer = db.prepare("SELECT address, iteration FROM inspection_reports WHERE iteration > ?").all(r.iteration).some((x) => key(x.address) === key(r.address));
  if (newer) return; // an old report sent again doesn't move anything
  for (const j of openRepeats(r.address)) {
    if (j.photos_done_at) { moveJob(j.id, "done"); rollOver(j.id, day); }   // that visit is over
    else db.prepare("UPDATE jobs SET due_date = ?, updated_at = datetime('now') WHERE id = ?").run(later(day, j.repeat_weeks), j.id);
  }
}
