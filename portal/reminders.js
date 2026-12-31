// Twice-a-day chasing: one email to you listing every enquiry still open and every job with no contractor.
// An enquiry stays on it until it's marked Lost or turned into a job ("Follow up on" a later date pauses it until then).
// A job stays on it until a contractor is assigned or it's Done.
import { db } from "./db.js";
import { send } from "./email.js";
import "./portals.js"; // adds jobs.contractor_id

db.exec("CREATE TABLE IF NOT EXISTS reminder_log (slot TEXT PRIMARY KEY, at TEXT NOT NULL DEFAULT (datetime('now')))");

export const HOURS = [9, 16]; // UK time
const LAST_HOUR = 21;         // a restart late at night doesn't email you then

const london = (now) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", hourCycle: "h23" }).formatToParts(now).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hour: Number(p.hour) };
};

export function due(now = new Date()) {
  const today = london(now).date;
  return {
    leads: db.prepare(`SELECT l.*, (SELECT text FROM lead_notes n WHERE n.lead_id = l.id ORDER BY n.id DESC LIMIT 1) AS last_note
      FROM leads l WHERE l.job_id IS NULL AND l.status NOT IN ('customer','lost')
        AND (l.kind = 'inbound' OR l.status IN ('warm','awaiting_quote','qualified'))
        AND (l.follow_up = '' OR l.follow_up <= ?) ORDER BY l.created_at, l.id`).all(today),
    jobs: db.prepare("SELECT * FROM jobs WHERE status != 'done' AND contractor_id IS NULL ORDER BY due_date = '', due_date, id").all(),
  };
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const many = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function message({ leads, jobs }, baseUrl = "") {
  const sections = [
    ["Chase these enquiries", leads.map((l) => [[l.name || l.company || l.email || l.phone || "Lead", l.service, l.phone].filter(Boolean).join(" · "),
      l.last_note ? `Last note: ${l.last_note.replace(/\s+/g, " ").slice(0, 200)}` : "No notes yet"])],
    ["Book in a contractor", jobs.map((j) => [j.title, [j.address, j.due_date && `due ${j.due_date}`].filter(Boolean).join(" · ")])],
  ].filter(([, items]) => items.length);
  const subject = "Reminder: " + [leads.length && `${many(leads.length, "enquiry").replace("enquirys", "enquiries")} to chase`, jobs.length && `${many(jobs.length, "job")} to book in`].filter(Boolean).join(", ");
  const text = sections.map(([h, items]) => `${h}\n${items.map(([a, b]) => `- ${a}${b ? `\n  ${b}` : ""}`).join("\n")}`).join("\n\n") + (baseUrl ? `\n\n${baseUrl}` : "");
  const html = `<div style="font-family:system-ui,Segoe UI,Arial,sans-serif;max-width:560px;margin:auto;color:#1b2421">${sections.map(([h, items]) =>
    `<h2 style="margin:16px 0 8px;font-size:18px">${esc(h)}</h2>${items.map(([a, b]) => `<p style="margin:8px 0"><strong>${esc(a)}</strong>${b ? `<br>${esc(b)}` : ""}</p>`).join("")}`).join("")}${baseUrl ? `<p style="margin-top:18px"><a href="${esc(baseUrl)}">Open the portal</a></p>` : ""}</div>`;
  return { subject, text, html };
}

/** Send the reminder if a new morning or afternoon slot has started. Safe to call as often as you like. */
export async function runDue(now = new Date(), deliver = send) {
  const { date, hour } = london(now);
  if (hour < HOURS[0] || hour >= LAST_HOUR) return false;
  const slot = `${date} ${hour < HOURS[1] ? "am" : "pm"}`;
  if (!db.prepare("INSERT OR IGNORE INTO reminder_log (slot) VALUES (?)").run(slot).changes) return false;
  const items = due(now);
  if (!items.leads.length && !items.jobs.length) return false;
  const to = (process.env.NOTIFY_TO || "").split(",").map((s) => s.trim()).filter(Boolean);
  const r = await deliver({ kind: "reminder", to, ...message(items, process.env.BASE_URL || "") });
  if (r.status === "failed") db.prepare("DELETE FROM reminder_log WHERE slot = ?").run(slot); // try again shortly
  return r.ok;
}

export function startSchedule() {
  const run = () => runDue().catch((e) => console.error("reminders:", e.message));
  setInterval(run, 10 * 60 * 1000).unref();
  run();
}
