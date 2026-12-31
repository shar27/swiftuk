// Inspection bookings from the website: card payment for the first visit, then an emailed invoice for each repeat visit.
import crypto from "node:crypto";
import { db } from "./db.js";
import { send, notify } from "./email.js";
import * as acc from "./accounting.js";
import * as leads from "./leads.js";
import * as square from "./square.js";

export const PRICE_PENCE = 14000;
export const SERVICE = "Property inspection visit";
export const FREQUENCIES = { once: "One-off", weekly: "Every week", fortnightly: "Every 2 weeks", monthly: "Every month" };
export const KEY_METHODS = { collect: "We collect the keys from you", deliver: "You deliver the keys to us", lockbox: "Keys are in a key lock box" };
export const NOTICE_DAYS = 2;
export const INVOICE_DAYS_AHEAD = 7;
// Greater Manchester postcode districts.
const AREA = /^(M\d|BL\d|OL\d|SK\d|WN\d|WA1[345])/;

db.exec(`
CREATE TABLE IF NOT EXISTS bookings (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  key         TEXT NOT NULL UNIQUE,          -- the browser's one-off key, so a retry can't book or charge twice
  token       TEXT NOT NULL UNIQUE,          -- secret for the customer's cancel link
  status      TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','cancelled')),
  name        TEXT NOT NULL,
  email       TEXT NOT NULL,
  phone       TEXT NOT NULL,
  address     TEXT NOT NULL,
  postcode    TEXT NOT NULL,
  frequency   TEXT NOT NULL,
  first_date  TEXT NOT NULL,
  visits      INTEGER NOT NULL DEFAULT 1,    -- visits invoiced so far
  key_method  TEXT NOT NULL,
  key_details TEXT NOT NULL DEFAULT '',
  payment_id  TEXT NOT NULL DEFAULT '',
  site        TEXT NOT NULL DEFAULT '',
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS booking_invoices (
  booking_id INTEGER NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  visit_date TEXT NOT NULL,
  invoice_id INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  PRIMARY KEY (booking_id, visit_date)
);
`);

export const enabled = () => {
  const s = acc.getSettings();
  // Without a business name and address no invoice can be issued, so don't take money.
  return square.enabled() && !!process.env.RESEND_API_KEY && !!s.business_name.trim() && !!s.business_address.trim();
};

const todayLondon = () => new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
const addDays = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * 864e5).toISOString().slice(0, 10);
const niceDate = (iso) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });

/** Date of visit number n (0 = the first). Monthly keeps the day of the month, or the month's last day if shorter. */
export function visitDate(first, frequency, n) {
  if (frequency === "weekly") return addDays(first, 7 * n);
  if (frequency === "fortnightly") return addDays(first, 14 * n);
  const [y, m, d] = first.split("-").map(Number);
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
}

const one = (v, max) => String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max);

function clean(b, fail) {
  const f = { name: one(b.name, 100), email: one(b.email, 200), phone: one(b.phone, 40), address: one(b.address, 250),
    postcode: one(b.postcode, 10).toUpperCase().replace(/\s+/g, ""), frequency: String(b.frequency || ""), first_date: String(b.first_date || ""),
    key_method: String(b.key_method || ""), key_details: one(b.key_details, 400), site: /^[\w.-]{3,100}$/.test(String(b.site || "")) ? String(b.site) : "" };
  if (f.name.length < 2) fail("Enter your name");
  if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(f.email)) fail("Enter a valid email address");
  if (f.phone.replace(/\D/g, "").length < 7) fail("Enter a valid phone number");
  if (f.address.length < 5) fail("Enter the address of the property");
  if (!/^[A-Z]{1,2}\d[A-Z\d]?\d[A-Z]{2}$/.test(f.postcode)) fail("Enter the full postcode");
  f.postcode = `${f.postcode.slice(0, -3)} ${f.postcode.slice(-3)}`;
  if (!AREA.test(f.postcode)) fail("We only take online bookings for Greater Manchester postcodes");
  if (!Object.hasOwn(FREQUENCIES, f.frequency)) fail("Choose how often");
  const d = Date.parse(f.first_date + "T00:00:00Z");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.first_date) || Number.isNaN(d) || new Date(d).toISOString().slice(0, 10) !== f.first_date) fail("Choose a date");
  if (f.first_date < addDays(todayLondon(), NOTICE_DAYS)) fail(`Choose a date at least ${NOTICE_DAYS} days ahead`);
  if (f.first_date > addDays(todayLondon(), 365)) fail("Choose a date within the next year");
  if (!Object.hasOwn(KEY_METHODS, f.key_method)) fail("Tell us how we get the keys");
  if (f.key_method === "lockbox" && f.key_details.length < 3) fail("Tell us where the lock box is and its code");
  if (f.key_method === "collect" && f.key_details.length < 3) fail("Tell us where to collect the keys");
  return f;
}

/** Raise and issue the invoice for one visit. */
function invoiceFor(booking, date, fail) {
  const draft = acc.createInvoice({ customer_name: booking.name, customer_email: booking.email, customer_address: `${booking.address}\n${booking.postcode}`,
    due_date: date < todayLondon() ? todayLondon() : date,
    lines: [{ description: `${SERVICE}, ${niceDate(date)}, ${booking.address}, ${booking.postcode}`.slice(0, 300), qty: 1, unit_pence: PRICE_PENCE }] }, fail);
  const inv = acc.issueInvoice(draft.id, fail);
  db.prepare("INSERT INTO booking_invoices (booking_id, visit_date, invoice_id) VALUES (?,?,?)").run(booking.id, date, inv.id);
  return inv;
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

function customerEmail(booking, { kind, subject, lines, button, link }) {
  const s = acc.getSettings(), base = process.env.BASE_URL || "";
  const cancel = booking.frequency === "once" ? "" : `${base}/b/${booking.token}`;
  const text = `Hello ${booking.name},\n\n${lines.join("\n")}\n\n${button}: ${link}\n${cancel ? `\nStop future visits: ${cancel}\n` : ""}\nThank you,\n${s.business_name}`;
  const html = `<div style="font-family:system-ui,Segoe UI,Arial,sans-serif;max-width:560px;margin:auto;color:#1b2421"><p>Hello ${esc(booking.name)},</p>${lines.map((l) => `<p>${esc(l)}</p>`).join("")}
<p><a href="${esc(link)}" style="background:#173f35;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;display:inline-block">${esc(button)}</a></p>
${cancel ? `<p style="font-size:13px"><a href="${esc(cancel)}">Stop future visits</a></p>` : ""}<p>Thank you,<br>${esc(s.business_name)}</p></div>`;
  return send({ kind, to: booking.email, subject, text, html, replyTo: s.business_email || undefined });
}

const reference = (b) => `INS-${String(b.id).padStart(5, "0")}`;
const summary = (b) => [`Reference: ${reference(b)}`, `Property: ${b.address}, ${b.postcode}`, `First visit: ${niceDate(b.first_date)}`,
  `How often: ${FREQUENCIES[b.frequency]}`, `Keys: ${KEY_METHODS[b.key_method]}`, `Price per visit: ${acc.gbp(PRICE_PENCE)}`];

const running = new Set(); // keys being charged right now

/** Book and pay for the first visit. */
export async function create(body, fail) {
  if (!enabled()) fail("Online booking isn’t available just now", 503);
  const key = String(body.key || ""), sourceId = String(body.source_id || "");
  if (!/^[\w-]{16,45}$/.test(key) || !sourceId || sourceId.length > 500) fail("Please reload the page and try again");
  if (running.has(key)) fail("This booking is already being processed", 409);
  let b = db.prepare("SELECT * FROM bookings WHERE key = ?").get(key);
  if (b && b.status !== "pending") return { ok: true, reference: reference(b) }; // a retry of one that already worked
  const f = clean(body, fail);
  running.add(key);
  try {
    if (!b) {
      const cols = Object.keys(f);
      db.prepare(`INSERT INTO bookings (key, token, ${cols.join(", ")}) VALUES (?,?,${cols.map(() => "?").join(",")})`)
        .run(key, crypto.randomBytes(24).toString("base64url"), ...cols.map((c) => f[c]));
      b = db.prepare("SELECT * FROM bookings WHERE key = ?").get(key);
    }
    const paid = await square.charge({ sourceId, amountPence: PRICE_PENCE, idempotencyKey: key, email: b.email, reference: reference(b) });
    if (!paid.ok) {
      // A clear refusal: forget the attempt. Otherwise keep it, so a retry with the same key can't charge twice.
      if (paid.declined) db.prepare("DELETE FROM bookings WHERE id = ?").run(b.id);
      fail(paid.declined ? "Your card was declined. No money has been taken." : "We couldn’t confirm the payment. Please try again, or call us before paying another way.", paid.declined ? 402 : 502);
    }
    db.prepare("UPDATE bookings SET status = 'active', payment_id = ? WHERE id = ?").run(paid.id, b.id);
    await afterPayment({ ...b, status: "active", payment_id: paid.id }, fail, body.found_via);
    return { ok: true, reference: reference(b) };
  } finally {
    running.delete(key);
  }
}

// The money has been taken, so nothing here may make the booking look failed.
async function afterPayment(b, fail, foundVia) {
  try {
    const inv = invoiceFor(b, b.first_date, fail);
    acc.recordPayment(inv.id, { amount_pence: PRICE_PENCE, method: `Square ${b.payment_id}` }, fail);
    const link = acc.invoiceUrl(inv, process.env.BASE_URL);
    await customerEmail(b, { kind: "booking_confirmation", subject: `Booking confirmed: ${reference(b)}`, button: "View your booking invoice", link,
      lines: ["Your inspection is booked.", ...summary(b), ...(b.frequency === "once" ? [] : [`We'll email an invoice ${INVOICE_DAYS_AHEAD} days before each later visit.`])] });
    await customerEmail(b, { kind: "booking_receipt", subject: `Receipt for invoice ${inv.number}`, button: "View receipt", link,
      lines: [`We received ${acc.gbp(PRICE_PENCE)} by card for invoice ${inv.number}. Thank you.`] });
  } catch (e) {
    console.error(`booking ${reference(b)}: paid, but the invoice or email step failed:`, e.message);
  }
  try {
    // Shows up in Leads, behind the portal login. Lock box codes stay here and are never emailed.
    const r = leads.create({ source: "website", name: b.name, email: b.email, phone: b.phone, address: `${b.address}, ${b.postcode}`, service: SERVICE, found_via: foundVia,
      message: summary(b).join("\n") + (b.key_details ? `\nKey details: ${b.key_details}` : ""), note: `Paid booking ${reference(b)}${b.site ? ` via ${b.site}` : ""}` }, fail);
    const lead = leads.get(r.id);
    notify("lead_created", { ...lead, message: summary(b).join("\n") });
  } catch (e) {
    console.error(`booking ${reference(b)}: could not add the lead:`, e.message);
  }
}

/** Invoice every repeat visit that is now within INVOICE_DAYS_AHEAD days. Safe to run as often as you like. */
export async function runDue(fail, today = todayLondon()) {
  let sent = 0;
  for (const b of db.prepare("SELECT * FROM bookings WHERE status = 'active' AND frequency != 'once'").all()) {
    const date = visitDate(b.first_date, b.frequency, b.visits);
    if (date > addDays(today, INVOICE_DAYS_AHEAD)) continue;
    try {
      const inv = invoiceFor(b, date, fail);
      db.prepare("UPDATE bookings SET visits = visits + 1 WHERE id = ?").run(b.id);
      await customerEmail(b, { kind: "booking_invoice", subject: `Invoice ${inv.number} for your visit on ${niceDate(date)}`, button: "View and pay by card",
        link: acc.invoiceUrl(inv, process.env.BASE_URL), lines: [`Your next inspection is on ${niceDate(date)} at ${b.address}, ${b.postcode}.`, `Invoice ${inv.number}: ${acc.gbp(PRICE_PENCE)}.`] });
      sent++;
    } catch (e) { console.error(`booking ${reference(b)}: could not invoice ${date}:`, e.message); }
  }
  return sent;
}
export function startSchedule() {
  const stop = (msg) => { throw new Error(msg); };
  const run = () => enabled() && runDue(stop).catch((e) => console.error("bookings:", e.message));
  setInterval(run, 60 * 60 * 1000).unref();
  run();
}

export const byToken = (t) => db.prepare("SELECT * FROM bookings WHERE token = ? AND status != 'pending'").get(String(t));
export const cancel = (t) => db.prepare("UPDATE bookings SET status = 'cancelled' WHERE token = ? AND status = 'active'").run(String(t)).changes > 0;

/** Pay an unpaid booking or job invoice from its public page. */
// Booking invoices, and invoices raised for a job (such as the one issued when a contractor uploads the report).
export const payable = (inv) => square.enabled() && inv.status === "issued" && inv.balance_pence > 0 && (inv.job_id != null || !!db.prepare("SELECT 1 FROM booking_invoices WHERE invoice_id = ?").get(inv.id));
export async function payInvoice(token, body, fail) {
  const inv = acc.loadInvoiceByToken(token);
  if (!inv || !payable(inv)) fail("There is nothing to pay on this invoice", 404);
  const key = String(body.key || ""), sourceId = String(body.source_id || "");
  if (!/^[\w-]{16,45}$/.test(key) || !sourceId || sourceId.length > 500) fail("Please reload the page and try again");
  if (running.has(`inv${inv.id}`)) fail("This payment is already being processed", 409);
  running.add(`inv${inv.id}`);
  try {
    const paid = await square.charge({ sourceId, amountPence: inv.balance_pence, idempotencyKey: key, email: inv.customer_email, reference: inv.number });
    if (!paid.ok) fail(paid.declined ? "Your card was declined. No money has been taken." : "We couldn’t confirm the payment. Please contact us before trying again.", paid.declined ? 402 : 502);
    acc.recordPayment(inv.id, { amount_pence: inv.balance_pence, method: `Square ${paid.id}` }, fail);
    const s = acc.getSettings(), link = acc.invoiceUrl(inv, process.env.BASE_URL);
    await send({ kind: "booking_receipt", to: inv.customer_email, subject: `Receipt for invoice ${inv.number}`, replyTo: s.business_email || undefined,
      text: `Hello ${inv.customer_name},\n\nWe received ${acc.gbp(inv.balance_pence)} by card for invoice ${inv.number}.\n\n${link}\n\nThank you,\n${s.business_name}` });
    return { ok: true };
  } finally {
    running.delete(`inv${inv.id}`);
  }
}
