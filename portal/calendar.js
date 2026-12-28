// Calendar feeds (iCalendar). Each approved contractor gets a secret link to subscribe to in Google, Apple or Outlook
// Calendar, showing the jobs assigned to them; the admin gets one with every job. The link is the permission, so it is
// long, random, stored only as a hash, and can be replaced (which stops the old one working).
import crypto from "node:crypto";
import { db } from "./db.js";
import "./portals.js"; // makes portal_accounts

const cols = db.prepare("PRAGMA table_info(portal_accounts)").all().map((c) => c.name);
if (!cols.includes("cal_hash")) db.exec("ALTER TABLE portal_accounts ADD COLUMN cal_hash TEXT");
db.exec("CREATE TABLE IF NOT EXISTS calendar_keys (name TEXT PRIMARY KEY, hash TEXT NOT NULL)");
const sha = (v) => crypto.createHash("sha256").update(v).digest("hex");
const fresh = () => crypto.randomBytes(24).toString("base64url");

/** A new link for a contractor (the old one stops working). Returns the token: show it once, it isn't stored. */
export function resetContractor(accountId) {
  const t = fresh();
  db.prepare("UPDATE portal_accounts SET cal_hash = ? WHERE id = ?").run(sha(t), accountId);
  return `k${accountId}.${t}`;
}
export function resetAdmin() {
  const t = fresh();
  db.prepare("INSERT INTO calendar_keys (name, hash) VALUES ('admin', ?) ON CONFLICT(name) DO UPDATE SET hash = excluded.hash").run(sha(t));
  return `a.${t}`;
}
export const hasLink = (accountId) => !!db.prepare("SELECT cal_hash FROM portal_accounts WHERE id = ?").get(accountId)?.cal_hash;
export const adminHasLink = () => !!db.prepare("SELECT 1 FROM calendar_keys WHERE name = 'admin'").get();

const same = (a, b) => a && b && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
/** Which jobs a feed token may see: { contractor: id } or { admin: true }, or null. */
function owner(token) {
  let m = /^k(\d+)\.([\w-]{30,40})$/.exec(token);
  if (m) {
    const a = db.prepare("SELECT id, cal_hash FROM portal_accounts WHERE id = ? AND role = 'contractor' AND approved = 1").get(Number(m[1]));
    return a && same(a.cal_hash, sha(m[2])) ? { contractor: a.id } : null;
  }
  m = /^a\.([\w-]{30,40})$/.exec(token);
  if (m) return same(db.prepare("SELECT hash FROM calendar_keys WHERE name = 'admin'").get()?.hash, sha(m[1])) ? { admin: true } : null;
  return null;
}

/* ---------- iCalendar text ---------- */
const text = (s) => String(s ?? "").replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n").replace(/[\u0000-\u001f\u007f]/g, " ");
// Lines may be at most 75 bytes; longer ones continue on the next line after a space.
function fold(line) {
  const out = []; let cur = "", bytes = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch);
    if (bytes + n > (out.length ? 74 : 75)) { out.push(cur); cur = ""; bytes = 0; }
    cur += ch; bytes += n;
  }
  out.push(cur);
  return out.join("\r\n ");
}
const ymd = (iso) => iso.replace(/-/g, "");
const nextDay = (iso) => new Date(Date.parse(iso + "T00:00:00Z") + 864e5).toISOString().slice(0, 10);
// SQLite's "2026-12-28 16:29:28" (UTC) → "20261228T162928Z".
const stamp = (sqlTime) => { const m = /^(\d{4})-(\d\d)-(\d\d)[ T](\d\d):(\d\d):(\d\d)/.exec(sqlTime || ""); return m ? `${m[1]}${m[2]}${m[3]}T${m[4]}${m[5]}${m[6]}Z` : "19700101T000000Z"; };
const LABEL = { new: "New", quoted: "Quoted", booked: "Booked", in_progress: "In progress", done: "Done" };

/** The feed for a token, or null if the token isn't valid. Jobs need a due date to appear. */
export function feed(token, { calName, portalLink, host }) {
  const who = owner(String(token || ""));
  if (!who) return null;
  const since = new Date(Date.now() - 90 * 864e5).toISOString().slice(0, 10); // keep three months of history
  const jobs = who.admin
    ? db.prepare("SELECT j.*, a.name AS contractor_name FROM jobs j LEFT JOIN portal_accounts a ON a.id = j.contractor_id WHERE j.due_date != '' AND j.due_date >= ? ORDER BY j.due_date").all(since)
    : db.prepare("SELECT * FROM jobs WHERE contractor_id = ? AND due_date != '' AND due_date >= ? ORDER BY due_date").all(who.contractor, since);
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Property Inspections UK//Jobs//EN", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    `X-WR-CALNAME:${text(calName)}`, "X-WR-TIMEZONE:Europe/London", "REFRESH-INTERVAL;VALUE=DURATION:PT1H", "X-PUBLISHED-TTL:PT1H"];
  for (const j of jobs) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(j.due_date)) continue;
    const done = j.status === "done";
    const details = [
      `Status: ${LABEL[j.status] || j.status}`,
      who.admin && j.customer_name && `Customer: ${j.customer_name}`, who.admin && j.customer_phone && `Phone: ${j.customer_phone}`, // contractors never get customer details
      who.admin && (j.contractor_name ? `Contractor: ${j.contractor_name}` : "Contractor: not assigned"),
      j.description && `\n${j.description}`, portalLink && `\n${portalLink}`,
    ].filter(Boolean).join("\n");
    lines.push("BEGIN:VEVENT", `UID:job-${j.id}@${host}`, `DTSTAMP:${stamp(j.updated_at)}`, `LAST-MODIFIED:${stamp(j.updated_at)}`,
      `DTSTART;VALUE=DATE:${ymd(j.due_date)}`, `DTEND;VALUE=DATE:${ymd(nextDay(j.due_date))}`,
      `SUMMARY:${text(`${done ? "✓ " : ""}${j.title}${j.address ? ` – ${j.address.split(",")[0]}` : ""}`)}`,
      ...(j.address ? [`LOCATION:${text(j.address)}`] : []), `DESCRIPTION:${text(details)}`,
      ...(portalLink ? [`URL:${text(portalLink)}`] : []), "STATUS:CONFIRMED", "TRANSP:TRANSPARENT", "END:VEVENT");
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
