// Outreach: personalised one-to-one emails to companies that could use us, with automatic follow-ups.
// Rules built in: you approve every first email; follow-ups stop the moment a lead is replied/won/lost, bounces or unsubscribes;
// there is a daily cap, sends happen in UK working hours only, and every email carries who we are and a one-click unsubscribe.
import crypto from "node:crypto";
import { db } from "./db.js";
import * as leads from "./leads.js";
import * as mail from "./email.js";
import * as assist from "./assist.js";

const FREE_MAIL = /@(gmail|googlemail|hotmail|outlook|live|yahoo|icloud|me|aol|btinternet|sky|talktalk|virginmedia|protonmail|proton)\./i;
const cfg = () => ({
  from: process.env.OUTREACH_FROM || process.env.FROM_EMAIL || "",
  replyTo: process.env.OUTREACH_REPLY_TO || (process.env.NOTIFY_TO || "").split(",")[0]?.trim() || "",
  baseUrl: (process.env.PUBLIC_URL || process.env.BASE_URL || "").replace(/\/$/, ""),
  perDay: Math.max(1, Math.min(200, Number(process.env.OUTREACH_DAILY_LIMIT || 20))),
  gapDays: [Number(process.env.OUTREACH_GAP_1 || 4), Number(process.env.OUTREACH_GAP_2 || 7)],     // days after email 1, then after email 2
  followups: process.env.OUTREACH_FOLLOWUPS !== "off",
  address: process.env.OUTREACH_ADDRESS || "",
});
export const MAX_STEPS = 3;                                                                          // the first email plus two follow-ups

export function status() {
  const c = cfg();
  const sentToday = db.prepare("SELECT COUNT(*) n FROM outreach_emails WHERE status='sent' AND date(sent_at) = date('now')").get().n;
  const due = db.prepare("SELECT COUNT(*) n FROM leads WHERE o_state='active' AND o_next != '' AND o_next <= datetime('now')").get().n;
  return { ready: !!(process.env.RESEND_API_KEY && c.from && c.baseUrl && c.replyTo), sender: c.from, reply_to: c.replyTo, per_day: c.perDay, sent_today: sentToday, due, followups: c.followups, ai: assist.available(), gaps: c.gapDays };
}

const norm = (e) => String(e || "").trim().toLowerCase();
export const isSuppressed = (email) => !!db.prepare("SELECT 1 FROM suppressed WHERE email = ?").get(norm(email));
const hello = (l) => (l.name ? l.name.trim().split(/\s+/)[0] : "there");

/* ---------- 1. add prospects ---------- */
/** Adds several companies at once. Skips anyone without a work email, on a free-mail address, already in the list, or unsubscribed. */
export function addProspects(rows, fail) {
  if (!Array.isArray(rows) || !rows.length) fail("Add at least one company");
  if (rows.length > 300) fail("Add up to 300 at a time");
  const added = [], skipped = [];
  for (const r of rows) {
    const email = norm(r.email), label = r.company || r.name || email || "(blank)";
    if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email)) { skipped.push([label, "no valid email"]); continue; }
    if (FREE_MAIL.test(email)) { skipped.push([label, "personal email address (we only write to businesses)"]); continue; }
    if (isSuppressed(email)) { skipped.push([label, "asked not to be contacted"]); continue; }
    if (db.prepare("SELECT 1 FROM leads WHERE lower(email) = ? AND kind = 'outreach'").get(email)) { skipped.push([label, "already in your list"]); continue; }
    try {
      const { id } = leads.create({ kind: "outreach", source: "other", company: r.company, name: r.name, email, website: r.website, phone: r.phone, address: r.address, service: r.service, note: r.note }, (m) => { throw new Error(m); });
      added.push(id);
    } catch (e) { skipped.push([label, e.message]); }
  }
  return { added: added.length, skipped };
}

/* ---------- 2. draft a personalised first email (needs your OK before it sends) ---------- */
export async function draft(id, fail) {
  const l = leads.get(id); if (!l || l.kind !== "outreach") fail("Prospect not found", 404);
  if (!["none", "drafted"].includes(l.o_state)) fail("This prospect has already been emailed");
  if (!assist.available()) fail("The AI helper isn’t switched on, so write the email yourself");
  const out = await assist.draftOutreach(l);
  db.prepare("UPDATE leads SET o_subject = ?, o_body = ?, o_state = 'drafted', updated_at = datetime('now') WHERE id = ?").run(out.subject, out.body, id);
  return leads.get(id);
}
export function saveDraft(id, { subject, body }, fail) {
  const l = leads.get(id); if (!l || l.kind !== "outreach") fail("Prospect not found", 404);
  if (!["none", "drafted"].includes(l.o_state)) fail("This prospect has already been emailed");
  const s = String(subject ?? "").replace(/[\u0000-\u001f]+/g, " ").trim().slice(0, 150), b = String(body ?? "").replace(/\r\n?/g, "\n").trim().slice(0, 4000);
  if (!s || !b) fail("Add a subject and a message");
  db.prepare("UPDATE leads SET o_subject = ?, o_body = ?, o_state = 'drafted', updated_at = datetime('now') WHERE id = ?").run(s, b, id);
  return leads.get(id);
}

/* ---------- 3. the follow-up wording (fixed templates: short, polite, no pressure) ---------- */
export function followupText(l, step) {
  const first = hello(l), co = l.company || "your team";
  if (step === 2) return {
    subject: `Re: ${l.o_subject || "Property inspection reports"}`,
    body: `Hi ${first},\n\nJust a quick nudge in case my last note got buried. If ${co} ever needs a photo-led inspection report, whether periodic, mid-tenancy, vacant or for a client matter, I'd be glad to send a sample so you can see exactly what you'd get.\n\nWould that be useful?`,
  };
  return {
    subject: `Re: ${l.o_subject || "Property inspection reports"}`,
    body: `Hi ${first},\n\nI'll leave it there so I don't clog your inbox. If property inspection reports or maintenance cover is ever something ${co} needs, just reply to this email or call and we'll sort it quickly.\n\nAll the best`,
  };
}

/* ---------- 4. sending ---------- */
const SIGN = `\n\nKind regards\nProperty Inspections UK\n`;
function footer(l, c, url) {
  const id = "Swift UK Property Investments Ltd (company number 15244665), trading as Property Inspections UK" + (c.address ? `, ${c.address}` : "");
  return { text: `\n--\n${id}\nTel 0333 360 6113 · hello@propertyinspectionsuk.co.uk\nYou are receiving this because we think our services may be relevant to ${l.company || "your business"}. We won't email again if you opt out: ${url}`,
    html: `<hr style="border:none;border-top:1px solid #ddd;margin:20px 0"><p style="font-size:12px;color:#667">${esc(id)}<br>Tel 0333 360 6113 · hello@propertyinspectionsuk.co.uk<br>You are receiving this because we think our services may be relevant to ${esc(l.company || "your business")}. <a href="${esc(url)}">Opt out</a> and we won't email again.</p>` };
}
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

async function deliver(l, step, subject, body) {
  const c = cfg();
  const token = l.unsub_token || crypto.randomBytes(18).toString("base64url");
  if (!l.unsub_token) db.prepare("UPDATE leads SET unsub_token = ? WHERE id = ?").run(token, l.id);
  const url = `${c.baseUrl}/u/${token}`, f = footer(l, c, url), text = body + SIGN + f.text;
  const html = `<div style="font-family:system-ui,Segoe UI,Arial,sans-serif;font-size:15px;color:#1b2421;max-width:600px;white-space:pre-wrap">${esc(body + SIGN)}</div>${f.html}`;
  const r = await mail.send({ kind: "outreach", to: l.email, subject, text, html, replyTo: c.replyTo, from: c.from,
    headers: { "List-Unsubscribe": `<${url}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } });
  db.prepare("INSERT INTO outreach_emails (lead_id, step, subject, body, status, detail) VALUES (?,?,?,?,?,?)").run(l.id, step, subject, body, r.ok ? "sent" : "failed", r.ok ? "" : String(r.detail || "").slice(0, 300));
  return r;
}
const dayLeft = () => cfg().perDay - db.prepare("SELECT COUNT(*) n FROM outreach_emails WHERE status='sent' AND date(sent_at) = date('now')").get().n;
const addDays = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 19).replace("T", " ");

/** You press Send on an approved first email. */
export async function sendFirst(id, fail) {
  const st = status(); if (!st.ready) fail("Email isn’t set up for outreach yet (needs RESEND_API_KEY, OUTREACH_FROM, BASE_URL and a reply-to address)");
  const l = leads.get(id); if (!l || l.kind !== "outreach") fail("Prospect not found", 404);
  if (l.o_state !== "drafted" || !l.o_subject || !l.o_body) fail("Write or generate the email first");
  if (isSuppressed(l.email)) fail("This address asked not to be contacted");
  if (dayLeft() <= 0) fail(`You've reached today's limit of ${st.per_day} outreach emails. It resets tomorrow.`);
  const r = await deliver(l, 1, l.o_subject, l.o_body);
  if (!r.ok) fail(`The email didn’t send: ${r.detail || "unknown error"}`, 502);
  const c = cfg();
  db.prepare("UPDATE leads SET o_state='active', o_step=1, o_next=?, status = CASE WHEN status='new' THEN 'contacted' ELSE status END, updated_at=datetime('now') WHERE id=?").run(c.followups ? addDays(c.gapDays[0]) : "", id);
  return leads.get(id);
}

/** UK working hours only (Mon-Fri 09:00-17:00 London time). */
export function workingHours(d = new Date()) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/London", weekday: "short", hour: "2-digit", hour12: false }).formatToParts(d).map((x) => [x.type, x.value]));
  return !["Sat", "Sun"].includes(p.weekday) && Number(p.hour) >= 9 && Number(p.hour) < 17;
}

let running = false;
/** Sends any follow-ups that are due. Safe to call often. */
export async function runFollowups({ now = new Date() } = {}) {
  if (running || !cfg().followups || !status().ready || !workingHours(now)) return { sent: 0 };
  running = true; let sent = 0;
  try {
    const due = db.prepare("SELECT * FROM leads WHERE o_state='active' AND o_next != '' AND o_next <= datetime('now') ORDER BY o_next LIMIT 50").all();
    for (const l of due) {
      if (dayLeft() <= 0) break;
      if (isSuppressed(l.email)) { db.prepare("UPDATE leads SET o_state='unsubscribed', o_next='' WHERE id=?").run(l.id); continue; }
      const step = l.o_step + 1;
      if (step > MAX_STEPS) { db.prepare("UPDATE leads SET o_state='stopped', o_next='' WHERE id=?").run(l.id); continue; }
      const t = followupText(l, step), r = await deliver(l, step, t.subject, t.body);
      if (!r.ok) { db.prepare("UPDATE leads SET o_next=? WHERE id=?").run(addDays(0.25), l.id); continue; }   // try again in 6 hours
      sent++;
      db.prepare("UPDATE leads SET o_step=?, o_next=?, o_state=?, updated_at=datetime('now') WHERE id=?").run(step, step >= MAX_STEPS ? "" : addDays(cfg().gapDays[1]), step >= MAX_STEPS ? "stopped" : "active", l.id);
    }
  } finally { running = false; }
  return { sent };
}
export function startSchedule() { if (process.env.NODE_ENV === "test") return; setInterval(() => runFollowups().catch((e) => console.error("outreach:", e.message)), 10 * 60_000).unref(); }

/* ---------- 5. stopping ---------- */
export function stop(id, how, fail) {
  const l = leads.get(id); if (!l || l.kind !== "outreach") fail("Prospect not found", 404);
  const state = how === "replied" ? "replied" : "stopped";
  db.prepare("UPDATE leads SET o_state=?, o_next='', status=CASE WHEN ?='replied' AND status IN ('new','contacted') THEN 'contacted' ELSE status END, updated_at=datetime('now') WHERE id=?").run(state, state, id);
  return leads.get(id);
}
/** Public one-click unsubscribe (by the secret in the email). Returns the lead or null. */
export function unsubscribe(token) {
  if (!/^[A-Za-z0-9_-]{20,40}$/.test(token || "")) return null;
  const l = db.prepare("SELECT * FROM leads WHERE unsub_token = ?").get(token); if (!l) return null;
  db.prepare("INSERT OR IGNORE INTO suppressed (email, reason) VALUES (?, 'unsubscribed')").run(norm(l.email));
  db.prepare("UPDATE leads SET o_state='unsubscribed', o_next='', status='lost', lost_reason='Asked not to be contacted', updated_at=datetime('now') WHERE lower(email) = ?").run(norm(l.email));
  return l;
}
export const history = (id) => db.prepare("SELECT step, subject, body, status, detail, sent_at FROM outreach_emails WHERE lead_id = ? ORDER BY id").all(id);
