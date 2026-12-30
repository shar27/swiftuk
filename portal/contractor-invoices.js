// Contractors' profiles, and their invoices to us. A contractor fills in their business and bank details once. We set the pay
// on a job, they accept it, and when they press Job done their invoice to us is made automatically as a PDF.
// The PDF is stored as made, so editing the profile later never changes an invoice already sent.
import * as portals from "./portals.js";
import PDFDocument from "pdfkit";
import { db, getJob } from "./db.js";
import * as acc from "./accounting.js";
import { invoicePdf } from "./pdf.js";
import { notify } from "./email.js";
import "./portals.js"; // makes portal_accounts

db.exec(`
CREATE TABLE IF NOT EXISTS contractor_profiles (
  account_id     INTEGER PRIMARY KEY REFERENCES portal_accounts(id) ON DELETE CASCADE,
  business_name  TEXT NOT NULL DEFAULT '',
  address        TEXT NOT NULL DEFAULT '',
  email          TEXT NOT NULL DEFAULT '',
  phone          TEXT NOT NULL DEFAULT '',
  company_number TEXT NOT NULL DEFAULT '',
  vat_number     TEXT NOT NULL DEFAULT '',
  bank_name      TEXT NOT NULL DEFAULT '',
  sort_code      TEXT NOT NULL DEFAULT '',
  account_number TEXT NOT NULL DEFAULT '',
  logo           BLOB
);
-- No foreign key: these are our records, and stay if the contractor's account is removed.
CREATE TABLE IF NOT EXISTS contractor_invoices (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id  INTEGER NOT NULL,
  job_id      INTEGER NOT NULL,
  number      TEXT NOT NULL COLLATE NOCASE,
  from_name   TEXT NOT NULL,
  address     TEXT NOT NULL DEFAULT '',
  issue_date  TEXT NOT NULL,
  total_pence INTEGER NOT NULL,
  paid_at     TEXT NOT NULL DEFAULT '',
  pdf         BLOB NOT NULL,
  UNIQUE (account_id, number),
  UNIQUE (account_id, job_id)
);
`);
// What's on the invoice, for showing it on screen. Saved with the PDF, so both always say the same.
if (!db.prepare("PRAGMA table_info(contractor_invoices)").all().some((c) => c.name === "data")) db.exec("ALTER TABLE contractor_invoices ADD COLUMN data TEXT NOT NULL DEFAULT ''");
if (!db.prepare("PRAGMA table_info(contractor_invoices)").all().some((c) => c.name === "paid_by")) db.exec("ALTER TABLE contractor_invoices ADD COLUMN paid_by TEXT NOT NULL DEFAULT ''"); // 'office' or 'contractor'

const FIELDS = { business_name: 120, address: 300, email: 200, phone: 40, company_number: 20, vat_number: 20, bank_name: 100, sort_code: 8, account_number: 8 };
const NEEDED = ["business_name", "address", "bank_name", "sort_code", "account_number"];
const VAT_RATE = 20, DUE_DAYS = 14, LOGO_MAX = 1_000_000;

const row = (id) => db.prepare("SELECT * FROM contractor_profiles WHERE account_id = ?").get(id);
const approved = (a, fail) => { if (!a.approved) fail("Your account is waiting for approval", 403); };

// How far through their details they are. Only what's needed counts, so optional things (logo, VAT, documents) never hold it below 100.
const SHOWN = [["name", "your name"], ["phone", "phone number"], ["business_name", "business name"], ["address", "address"], ["bank_name", "name on the bank account"], ["sort_code", "sort code"], ["account_number", "account number"]];
function completion(a, filled) {
  const have = { ...filled, name: a.name, phone: a.phone || filled.phone };
  const missing = SHOWN.filter(([k]) => !have[k]).map(([, label]) => label);
  return { percent: Math.floor(((SHOWN.length - missing.length) / SHOWN.length) * 100), missing };
}

export function profile(a) {
  const p = row(a.id) || {};
  const out = Object.fromEntries(Object.keys(FIELDS).map((k) => [k, p[k] || ""]));
  return { ...out, has_logo: !!p.logo, complete: NEEDED.every((k) => out[k]), ...completion(a, out) };
}

export function saveProfile(a, b, fail) {
  approved(a, fail);
  const v = {};
  for (const [k, max] of Object.entries(FIELDS)) {
    const s = String(b[k] ?? "").replace(/\r\n/g, "\n").replace(k === "address" ? /[\u0000-\u0009\u000b-\u001f]/g : /[\u0000-\u001f]/g, " ").trim();
    if (s.length > max) fail(`${k.replace(/_/g, " ")} is too long`);
    v[k] = s;
  }
  if (v.sort_code) {
    const d = v.sort_code.replace(/[\s-]/g, "");
    if (!/^\d{6}$/.test(d)) fail("A sort code is 6 digits");
    v.sort_code = d.replace(/(\d\d)(\d\d)(\d\d)/, "$1-$2-$3");
  }
  if (v.account_number && !/^\d{8}$/.test(v.account_number)) fail("An account number is 8 digits");
  const keys = Object.keys(FIELDS);
  db.prepare(`INSERT INTO contractor_profiles (account_id, ${keys.join(", ")}) VALUES (?, ${keys.map(() => "?").join(", ")})
    ON CONFLICT(account_id) DO UPDATE SET ${keys.map((k) => `${k} = excluded.${k}`).join(", ")}`).run(a.id, ...keys.map((k) => v[k]));
  return profile(a);
}

// The portal page redraws whatever picture was chosen as a small PNG before sending it, so only PNG is accepted here.
export function saveLogo(a, buf, fail) {
  approved(a, fail);
  if (!buf?.length || buf.length > LOGO_MAX || !buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) fail("Choose a picture for your logo");
  try { const img = new PDFDocument().openImage(buf); if (img.width > 2000 || img.height > 2000) throw new Error("too big"); }
  catch { fail("We couldn't read that picture. Try another one."); }
  db.prepare("INSERT INTO contractor_profiles (account_id, logo) VALUES (?,?) ON CONFLICT(account_id) DO UPDATE SET logo = excluded.logo").run(a.id, buf);
  return profile(a);
}
export const logoOf = (a) => row(a.id)?.logo || null;
export function removeLogo(a) { db.prepare("UPDATE contractor_profiles SET logo = NULL WHERE account_id = ?").run(a.id); return profile(a); }

const COLS = "id, job_id, number, from_name, address, issue_date, total_pence, paid_at, paid_by";
export const invoicesOf = (a) => db.prepare(`SELECT ${COLS} FROM contractor_invoices WHERE account_id = ? ORDER BY id DESC`).all(a.id).map((r) => ({ ...r }));

/** The next number to suggest: one more than the last one's trailing digits, keeping its style. */
export function nextNumber(a) {
  const last = db.prepare("SELECT number FROM contractor_invoices WHERE account_id = ? ORDER BY id DESC").get(a.id)?.number;
  const m = /^(.*?)(\d+)$/.exec(last || "");
  return m ? m[1] + String(Number(m[2]) + 1).padStart(m[2].length, "0") : "INV-001";
}

const longDate = (iso) => new Date(iso + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" });
const invoiced = (jobId) => db.prepare("SELECT 1 FROM contractor_invoices WHERE job_id = ?").get(jobId);
// Finished jobs with agreed pay and no invoice yet.
const DUE = "SELECT j.id FROM jobs j WHERE j.photos_done_at != '' AND j.pay_pence > 0 AND j.contractor_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM contractor_invoices i WHERE i.job_id = j.id)";

/** Makes the contractor's invoice for a finished job, if everything needed is there and there isn't one. Returns true if it made one.
 *  Never throws: finishing a job or saving a form mustn't fail because of this. */
export async function autoInvoice(jobId) {
  try {
    const j = db.prepare(`SELECT * FROM jobs WHERE id = ? AND id IN (${DUE})`).get(jobId);
    if (!j) return false;
    const a = db.prepare("SELECT id, email, approved FROM portal_accounts WHERE id = ? AND role = 'contractor'").get(j.contractor_id);
    if (!a?.approved) return false;
    const p = row(a.id), me = profile(a);
    if (!me.complete) return false; // made when they save their profile
    const net = j.pay_pence, us = acc.getSettings(), vatOn = !!me.vat_number, vat = vatOn ? Math.round((net * VAT_RATE) / 100) : 0;
    const issue = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
    const due = new Date(Date.parse(issue + "T00:00:00Z") + DUE_DAYS * 864e5).toISOString().slice(0, 10);
    const number = nextNumber(a);
    const inv = { number, customer_name: us.business_name, customer_address: us.business_address, issue_date: issue, due_date: due, vat_rate: VAT_RATE,
      lines: [{ description: `${j.title}${j.address ? `, ${j.address}` : ""}`.slice(0, 300), qty: 1, unit_pence: net }], net_pence: net, vat_pence: vat, total_pence: net + vat, paid_pence: 0, notes: "" };
    const from = { business_name: me.business_name, business_address: me.address, business_email: me.email || a.email, business_phone: me.phone,
      company_number: me.company_number, vat_registered: vatOn ? "1" : "0", vat_number: me.vat_number,
      payment_details: `Account name: ${me.bank_name}\nSort code: ${me.sort_code}\nAccount number: ${me.account_number}`, invoice_footer: "" };
    const logo = p.logo ? Buffer.from(p.logo) : null;
    const pdf = await invoicePdf(inv, { ...from, logo }, { gbp: acc.gbp, date: longDate });
    // Checked again: something else may have made one, or taken the number, while the PDF was being drawn.
    if (invoiced(j.id)) return false;
    if (nextNumber(a) !== number) return autoInvoice(jobId);
    db.prepare("INSERT INTO contractor_invoices (account_id, job_id, number, from_name, address, issue_date, total_pence, pdf, data) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(a.id, j.id, number, me.business_name, j.address || j.title, issue, net + vat, pdf, JSON.stringify({ inv, from, logo: logo?.toString("base64") || "" }));
    notify("contractor_invoice", getJob(j.id), { by: me.business_name, number, amount: acc.gbp(net + vat) });
    return true;
  } catch (e) { console.error(`contractor invoice for job ${jobId}:`, e.message); return false; }
}
/** After a profile is saved: make any invoices that were waiting for it. */
export async function invoiceWaiting(a) {
  for (const { id } of db.prepare(`${DUE} AND j.contractor_id = ? ORDER BY j.photos_done_at`).all(a.id)) await autoInvoice(id);
}
/** Finished jobs we owe for but can't show an invoice for yet, because the contractor's profile is incomplete. */
export const waiting = () => db.prepare(`SELECT j.id AS job_id, j.address, j.title, j.pay_pence, a.name AS contractor FROM jobs j JOIN portal_accounts a ON a.id = j.contractor_id WHERE j.id IN (${DUE}) ORDER BY j.photos_done_at`).all().map((r) => ({ ...r }));

/** The stored PDF: a contractor may only have their own; the office (no account) any. */
export function pdfOf(id, a) {
  const r = db.prepare("SELECT account_id, number, pdf FROM contractor_invoices WHERE id = ?").get(id);
  return r && (!a || r.account_id === a.id) ? { filename: `invoice-${r.number.replace(/[^\w.-]/g, "-")}.pdf`, data: Buffer.from(r.pdf) } : null;
}
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const lines = (list) => list.filter(Boolean).map(esc).join("\n");
/** The invoice as a page, to show inside the portal and the admin. Same access rule as the PDF. */
export function viewOf(id, a, css) {
  const r = db.prepare("SELECT account_id, data FROM contractor_invoices WHERE id = ?").get(id);
  if (!r || (a && r.account_id !== a.id)) return null;
  const page = (body) => `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Invoice</title><link rel="stylesheet" href="${css}"></head><body>${body}</body></html>`;
  if (!r.data) return page("<p>No preview for this invoice. Use Download.</p>");
  const { inv, from: f, logo } = JSON.parse(r.data), vat = f.vat_registered === "1";
  return page(`${logo ? `<img class="logo" src="data:image/png;base64,${logo}" alt="">` : ""}
<h1>${vat ? "VAT invoice" : "Invoice"}</h1><p>${esc(inv.number)}</p>
<div class="parties"><div><b>${esc(f.business_name)}</b><p>${lines([f.business_address, f.company_number && `Company no. ${f.company_number}`, vat && `VAT no. ${f.vat_number}`, f.business_email, f.business_phone])}</p></div>
<div class="to"><b>Bill to</b><p>${lines([inv.customer_name, inv.customer_address])}</p></div></div>
<p>Invoice date: ${esc(longDate(inv.issue_date))}\nDue date: ${esc(longDate(inv.due_date))}</p>
<table><tr><th>Description</th><th>Amount</th></tr>${inv.lines.map((l) => `<tr><td>${esc(l.description)}</td><td>${acc.gbp(l.unit_pence)}</td></tr>`).join("")}</table>
<table class="sums"><tr><td>Subtotal</td><td>${acc.gbp(inv.net_pence)}</td></tr>${vat ? `<tr><td>VAT at ${inv.vat_rate}%</td><td>${acc.gbp(inv.vat_pence)}</td></tr>` : ""}<tr class="total"><td>Total</td><td>${acc.gbp(inv.total_pence)}</td></tr></table>
<b>How to pay</b><p>${esc(f.payment_details)}</p>`);
}
export const allInvoices = () => db.prepare(`SELECT ${COLS} FROM contractor_invoices ORDER BY (paid_at != ''), id DESC`).all().map((r) => ({ ...r }));
const mark = (id, paid, by) => db.prepare("UPDATE contractor_invoices SET paid_at = CASE WHEN ? THEN datetime('now') ELSE '' END, paid_by = ? WHERE id = ?").run(paid ? 1 : 0, paid ? by : "", id).changes > 0;
/** The office marks it paid (or unpaid). Returns false if there's no such invoice; emails the contractor the first time it's paid. */
export function setPaid(id, paid) {
  const r = db.prepare("SELECT account_id, number, total_pence, paid_at, job_id FROM contractor_invoices WHERE id = ?").get(id);
  if (!r) return false;
  mark(id, paid, "office");
  if (paid && !r.paid_at) portals.emailPaid(r);
  return true;
}
/** A contractor says they've been paid (or takes that back). They can't undo a payment the office recorded. */
export function contractorPaid(a, id, paid, fail) {
  const r = db.prepare("SELECT account_id, paid_at, paid_by FROM contractor_invoices WHERE id = ?").get(id);
  if (!r || r.account_id !== a.id) fail("Invoice not found", 404);
  if (r.paid_at && r.paid_by !== "contractor") fail("We've already recorded this as paid");
  mark(id, paid, "contractor");
  return invoicesOf(a);
}
export const deleteInvoice = (id) => db.prepare("DELETE FROM contractor_invoices WHERE id = ?").run(id).changes > 0;
