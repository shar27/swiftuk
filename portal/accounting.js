// Accounting: invoices, payments, bank transactions, expenses and reports.
// Money is always whole pence (integers), never floats, so totals can't drift.
import crypto from "node:crypto";
import { db } from "./db.js";
import { send } from "./email.js";

db.exec(`
CREATE TABLE IF NOT EXISTS acc_settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS invoices (
  id               INTEGER PRIMARY KEY AUTOINCREMENT,
  number           TEXT UNIQUE,                       -- assigned when issued, never reused, never deleted
  token            TEXT NOT NULL UNIQUE,              -- secret for the customer's view link
  job_id           INTEGER REFERENCES jobs(id) ON DELETE SET NULL,
  customer_name    TEXT NOT NULL DEFAULT '',
  customer_email   TEXT NOT NULL DEFAULT '',
  customer_address TEXT NOT NULL DEFAULT '',
  issue_date       TEXT NOT NULL DEFAULT '',
  due_date         TEXT NOT NULL DEFAULT '',
  vat_rate         INTEGER NOT NULL DEFAULT 0,
  status           TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','issued','void')),
  notes            TEXT NOT NULL DEFAULT '',
  created_at       TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS invoice_lines (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  invoice_id  INTEGER NOT NULL REFERENCES invoices(id) ON DELETE CASCADE,
  position    INTEGER NOT NULL DEFAULT 0,
  description TEXT NOT NULL,
  qty         REAL NOT NULL DEFAULT 1,
  unit_pence  INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS transactions (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  date         TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  amount_pence INTEGER NOT NULL,                      -- + money in, - money out
  category     TEXT NOT NULL DEFAULT '',              -- '' = not categorised yet
  vat_pence    INTEGER NOT NULL DEFAULT 0,            -- VAT included in the amount (VAT-registered only)
  invoice_id   INTEGER REFERENCES invoices(id) ON DELETE SET NULL,
  note         TEXT NOT NULL DEFAULT '',
  fingerprint  TEXT UNIQUE,                           -- stops re-importing the same bank line twice
  created_at   TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_tx_date ON transactions(date);
CREATE INDEX IF NOT EXISTS idx_tx_invoice ON transactions(invoice_id);
`);

/* ---------- categories ---------- */
// kind: income | expense | other (money movements that are NOT profit or loss: tax, drawings, loans, transfers)
export const CATEGORIES = [
  ["sales", "Sales (customer payments)", "income"], ["other_income", "Other income", "income"],
  ["materials", "Materials & supplies", "expense"], ["subcontractors", "Subcontractors", "expense"],
  ["vehicle", "Vehicle & fuel", "expense"], ["tools", "Tools & equipment", "expense"],
  ["insurance", "Insurance", "expense"], ["advertising", "Advertising & marketing", "expense"],
  ["software", "Software & subscriptions", "expense"], ["phone", "Phone & internet", "expense"],
  ["office", "Office & admin", "expense"], ["professional", "Accountancy & professional fees", "expense"],
  ["bank_charges", "Bank charges & interest", "expense"], ["travel", "Travel & parking", "expense"],
  ["rent", "Rent & premises", "expense"], ["wages", "Wages & salaries", "expense"], ["other_expense", "Other expenses", "expense"],
  ["drawings", "Director’s drawings / dividends", "other"], ["tax_ct", "Corporation tax paid", "other"],
  ["tax_vat", "VAT paid to / from HMRC", "other"], ["loan", "Loans in / out", "other"], ["transfer", "Transfer between accounts", "other"],
].map(([id, label, kind]) => ({ id, label, kind }));
const CAT = Object.fromEntries(CATEGORIES.map((c) => [c.id, c]));

/* ---------- settings ---------- */
const DEFAULTS = {
  business_name: "", business_address: "", business_email: "", business_phone: "", company_number: "",
  vat_registered: "0", vat_number: "", payment_details: "", invoice_prefix: "INV-", next_number: "1", number_pad: "4",
  payment_terms_days: "14", year_end: "03-31", invoice_footer: "",
};
export function getSettings() {
  const out = { ...DEFAULTS };
  for (const r of db.prepare("SELECT key, value FROM acc_settings").all()) if (r.key in DEFAULTS) out[r.key] = r.value;
  return out;
}
export function saveSettings(b, fail) {
  const s = getSettings(), next = {};
  const txt = (k, max) => { if (k in b) { const v = String(b[k] ?? "").trim(); if (v.length > max) fail(`${k.replaceAll("_", " ")} is too long`); next[k] = v; } };
  ["business_name", "business_email", "business_phone", "company_number", "vat_number", "invoice_prefix"].forEach((k) => txt(k, 120));
  ["business_address", "payment_details", "invoice_footer"].forEach((k) => txt(k, 1000));
  if ("vat_registered" in b) next.vat_registered = b.vat_registered ? "1" : "0";
  if ("payment_terms_days" in b) { const n = Number(b.payment_terms_days); if (!Number.isInteger(n) || n < 0 || n > 365) fail("Payment terms must be 0 to 365 days"); next.payment_terms_days = String(n); }
  if ("year_end" in b) { const m = /^(\d{2})-(\d{2})$/.exec(String(b.year_end)); const d = m && new Date(Date.UTC(2024, +m[1] - 1, +m[2])); if (!m || d.getUTCMonth() !== +m[1] - 1 || d.getUTCDate() !== +m[2]) fail("Year end must be a real date, like 31 March"); next.year_end = b.year_end; }
  if ("number_pad" in b) { const n = Number(b.number_pad); if (!Number.isInteger(n) || n < 1 || n > 8) fail("Invoice number digits must be 1 to 8"); next.number_pad = String(n); }
  if ("next_number" in b) { const n = Number(b.next_number); if (!Number.isInteger(n) || n < Number(s.next_number)) fail("The next invoice number can’t go backwards (invoice numbers must never repeat)"); next.next_number = String(n); }
  if (next.business_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(next.business_email)) fail("Business email looks invalid");
  const up = db.prepare("INSERT INTO acc_settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  for (const [k, v] of Object.entries(next)) up.run(k, v);
  return getSettings();
}

/* ---------- helpers ---------- */
const tx = (fn) => { db.exec("BEGIN IMMEDIATE"); try { const r = fn(); db.exec("COMMIT"); return r; } catch (e) { db.exec("ROLLBACK"); throw e; } };
const today = () => new Date().toISOString().slice(0, 10);
const addDays = (iso, n) => { const d = new Date(iso + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
const isDate = (s) => /^\d{4}-\d{2}-\d{2}$/.test(s) && !Number.isNaN(Date.parse(s + "T00:00:00Z"));
const isPence = (n) => Number.isInteger(n) && Math.abs(n) <= 100_000_000_000;
export const gbp = (p) => (p < 0 ? "-" : "") + "£" + (Math.abs(p) / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");

export function totals(lines, vatRate) {
  const net = lines.reduce((a, l) => a + Math.round(l.qty * l.unit_pence), 0);
  const vat = Math.round((net * vatRate) / 100);
  return { net_pence: net, vat_pence: vat, total_pence: net + vat };
}
function stateOf(inv) {
  if (inv.status === "draft") return "draft";
  if (inv.status === "void") return "void";
  if (inv.balance_pence <= 0) return "paid";
  if (inv.due_date && inv.due_date < today()) return "overdue";
  return inv.paid_pence > 0 ? "part_paid" : "due";
}
export function loadInvoice(id) {
  const inv = db.prepare("SELECT * FROM invoices WHERE id = ?").get(id);
  if (!inv) return null;
  const out = { ...inv };
  out.lines = db.prepare("SELECT id, description, qty, unit_pence FROM invoice_lines WHERE invoice_id = ? ORDER BY position, id").all(id).map((l) => ({ ...l }));
  Object.assign(out, totals(out.lines, out.vat_rate));
  out.paid_pence = db.prepare("SELECT COALESCE(SUM(amount_pence),0) AS n FROM transactions WHERE invoice_id = ?").get(id).n;
  out.balance_pence = out.total_pence - out.paid_pence;
  out.state = stateOf(out);
  return out;
}
export const loadInvoiceByToken = (t) => { const r = db.prepare("SELECT id FROM invoices WHERE token = ?").get(String(t)); return r ? loadInvoice(r.id) : null; };
export const listInvoices = () => db.prepare("SELECT id FROM invoices ORDER BY COALESCE(NULLIF(issue_date,''), created_at) DESC, id DESC").all().map((r) => loadInvoice(r.id));
const paymentsOf = (id) => db.prepare("SELECT id, date, description, amount_pence FROM transactions WHERE invoice_id = ? ORDER BY date, id").all(id).map((r) => ({ ...r }));

/* ---------- invoices ---------- */
function cleanInvoice(b, fail, partial) {
  const s = getSettings(), out = {};
  const has = (k) => !partial || k in b;
  const txt = (k, max, label, req) => { if (!has(k)) return; const v = String(b[k] ?? "").trim(); if (req && !v) fail(`${label} is required`); if (v.length > max) fail(`${label} is too long`); out[k] = v; };
  txt("customer_name", 150, "Customer name", true); txt("customer_address", 400, "Customer address"); txt("notes", 1000, "Notes");
  if (has("customer_email")) { const v = String(b.customer_email ?? "").trim(); if (v && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) fail("Customer email looks invalid"); out.customer_email = v; }
  for (const k of ["issue_date", "due_date"]) if (has(k)) { const v = String(b[k] ?? "").trim(); if (v && !isDate(v)) fail(`${k.replace("_", " ")} must be a real date`); out[k] = v; }
  if (has("vat_rate")) { const n = Number(b.vat_rate); if (![0, 5, 20].includes(n)) fail("VAT rate must be 0%, 5% or 20%"); if (n && s.vat_registered !== "1") fail("Turn on “VAT registered” in Settings before charging VAT"); out.vat_rate = n; }
  if (has("job_id")) { if (b.job_id == null || b.job_id === "") out.job_id = null; else { const id = Number(b.job_id); if (!db.prepare("SELECT 1 FROM jobs WHERE id = ?").get(id)) fail("That job doesn’t exist"); out.job_id = id; } }
  if ("lines" in b) {
    if (!Array.isArray(b.lines) || b.lines.length > 60) fail("An invoice can have 1 to 60 lines");
    out.lines = b.lines.map((l, i) => {
      const description = String(l?.description ?? "").trim(), qty = Number(l?.qty), unit = l?.unit_pence;
      if (!description) fail(`Line ${i + 1} needs a description`);
      if (description.length > 300) fail(`Line ${i + 1}: description is too long`);
      if (!(qty > 0 && qty <= 100000)) fail(`Line ${i + 1}: quantity must be more than 0`);
      if (!isPence(unit)) fail(`Line ${i + 1}: price looks wrong`);
      return { description, qty, unit_pence: unit };
    });
  }
  return out;
}
const writeLines = (id, lines) => {
  db.prepare("DELETE FROM invoice_lines WHERE invoice_id = ?").run(id);
  const ins = db.prepare("INSERT INTO invoice_lines (invoice_id, position, description, qty, unit_pence) VALUES (?,?,?,?,?)");
  lines.forEach((l, i) => ins.run(id, i, l.description, l.qty, l.unit_pence));
};
export function createInvoice(b, fail) {
  const f = cleanInvoice({ vat_rate: 0, lines: [], ...b }, fail, false);
  return tx(() => {
    const token = crypto.randomBytes(24).toString("base64url");
    const id = Number(db.prepare("INSERT INTO invoices (token, job_id, customer_name, customer_email, customer_address, issue_date, due_date, vat_rate, notes) VALUES (?,?,?,?,?,?,?,?,?)")
      .run(token, f.job_id ?? null, f.customer_name, f.customer_email || "", f.customer_address || "", f.issue_date || "", f.due_date || "", f.vat_rate, f.notes || "").lastInsertRowid);
    writeLines(id, f.lines);
    return loadInvoice(id);
  });
}
export function updateInvoice(id, b, fail) {
  const inv = loadInvoice(id); if (!inv) fail("Invoice not found", 404);
  if (inv.status !== "draft") fail("Issued invoices can’t be edited, because the customer has already seen them. Void it and create a new one if something is wrong.");
  const f = cleanInvoice(b, fail, true);
  return tx(() => {
    const cols = Object.keys(f).filter((k) => k !== "lines");
    if (cols.length) db.prepare(`UPDATE invoices SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`).run(...cols.map((c) => f[c]), id);
    if (f.lines) writeLines(id, f.lines);
    return loadInvoice(id);
  });
}
export function issueInvoice(id, fail) {
  return tx(() => {
    const inv = loadInvoice(id); if (!inv) fail("Invoice not found", 404);
    if (inv.status !== "draft") return inv;               // already issued: nothing to do
    const s = getSettings();
    if (!s.business_name.trim() || !s.business_address.trim()) fail("Add your business name and address in Settings first. They must appear on every invoice.");
    if (s.vat_registered === "1" && !s.vat_number.trim()) fail("Add your VAT number in Settings. VAT invoices must show it.");
    if (!inv.lines.length) fail("Add at least one line before issuing");
    if (inv.total_pence <= 0) fail("The total must be more than £0");
    const issue = inv.issue_date || today();
    const due = inv.due_date || addDays(issue, Number(s.payment_terms_days));
    if (due < issue) fail("The due date can’t be before the invoice date");
    const n = Number(s.next_number), number = `${s.invoice_prefix}${String(n).padStart(Number(s.number_pad) || 4, "0")}`;
    if (db.prepare("SELECT 1 FROM invoices WHERE number = ?").get(number)) fail(`Invoice number ${number} is already used. Raise the next number in Settings.`);
    db.prepare("UPDATE invoices SET status = 'issued', number = ?, issue_date = ?, due_date = ? WHERE id = ?").run(number, issue, due, id);
    db.prepare("INSERT INTO acc_settings (key, value) VALUES ('next_number', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(String(n + 1));
    return loadInvoice(id);
  });
}
export function voidInvoice(id, fail) {
  const inv = loadInvoice(id); if (!inv) fail("Invoice not found", 404);
  if (inv.status !== "issued") fail("Only issued invoices can be voided. Drafts can simply be deleted.");
  if (inv.paid_pence !== 0) fail("This invoice has payments recorded against it. Unmatch them in Transactions first.");
  db.prepare("UPDATE invoices SET status = 'void' WHERE id = ?").run(id);
  return loadInvoice(id);
}
export function deleteDraft(id, fail) {
  const inv = loadInvoice(id); if (!inv) fail("Invoice not found", 404);
  if (inv.status !== "draft") fail("Only drafts can be deleted. Issued invoice numbers must be kept, so void it instead.");
  db.prepare("DELETE FROM invoices WHERE id = ?").run(id);
}
export function recordPayment(id, b, fail) {
  const inv = loadInvoice(id); if (!inv) fail("Invoice not found", 404);
  if (inv.status !== "issued") fail("Payments can only be recorded against an issued invoice");
  const date = String(b.date || today());
  if (!isDate(date)) fail("Payment date must be a real date");
  if (!isPence(b.amount_pence) || b.amount_pence <= 0) fail("Enter an amount greater than £0");
  if (b.amount_pence > inv.balance_pence) fail(`That’s more than the ${gbp(inv.balance_pence)} still owed`);
  const method = String(b.method || "").trim().slice(0, 40);
  db.prepare("INSERT INTO transactions (date, description, amount_pence, category, vat_pence, invoice_id) VALUES (?,?,?,?,?,?)")
    .run(date, `Payment for ${inv.number} (${inv.customer_name})${method ? ", " + method : ""}`.slice(0, 300), b.amount_pence, "sales", 0, id);
  return loadInvoice(id);
}

/* ---------- emailing / public view ---------- */
/** Every attempt to email each invoice, newest first, by invoice number. Read from the email log, so it covers past sends. */
export function emailLog() {
  const out = new Map();
  for (const r of db.prepare("SELECT kind, to_addr, subject, status, detail, created_at FROM emails WHERE kind IN ('invoice','invoice_report') ORDER BY id DESC").all()) {
    const number = /^Invoice (.+?) (?:from|and inspection report from) /.exec(r.subject)?.[1];
    if (!number) continue;
    if (!out.has(number)) out.set(number, []);
    out.get(number).push({ at: r.created_at, to: r.to_addr, status: r.status, error: r.status === "sent" ? "" : r.detail, withReport: r.kind === "invoice_report" });
  }
  return out;
}
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmtDate = (iso) => (iso ? new Date(iso + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) : "");
export const invoiceUrl = (inv, base) => `${base || ""}/i/${inv.token}`;

export async function emailInvoice(id, baseUrl, fail) {
  const inv = loadInvoice(id); if (!inv) fail("Invoice not found", 404);
  if (inv.status !== "issued") fail("Issue the invoice before emailing it");
  if (!inv.customer_email) fail("Add the customer’s email address first");
  const s = getSettings(), link = invoiceUrl(inv, baseUrl);
  const text = `Hello ${inv.customer_name},\n\nInvoice ${inv.number} for ${gbp(inv.total_pence)} is ready. It is due on ${fmtDate(inv.due_date)}.\n\nView or print it here:\n${link}\n\n${s.payment_details ? "How to pay:\n" + s.payment_details + "\n\n" : ""}Thank you,\n${s.business_name}`;
  const html = `<div style="font-family:system-ui,Segoe UI,Arial,sans-serif;max-width:560px;margin:auto;color:#1b2421">
<p>Hello ${esc(inv.customer_name)},</p><p>Invoice <strong>${esc(inv.number)}</strong> for <strong>${esc(gbp(inv.total_pence))}</strong> is ready. It is due on <strong>${esc(fmtDate(inv.due_date))}</strong>.</p>
<p><a href="${esc(link)}" style="background:#173f35;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;display:inline-block">View invoice</a></p>
${s.payment_details ? `<p><strong>How to pay</strong><br>${esc(s.payment_details).replace(/\n/g, "<br>")}</p>` : ""}<p>Thank you,<br>${esc(s.business_name)}</p></div>`;
  return send({ jobId: inv.job_id, kind: "invoice", to: inv.customer_email, subject: `Invoice ${inv.number} from ${s.business_name}`, text, html, replyTo: s.business_email || undefined });
}

export function renderInvoicePage(inv, base, { preview = false, card = null } = {}) {
  const s = getSettings(), vat = s.vat_registered === "1";
  const stamp = inv.state === "paid" ? "PAID" : inv.state === "void" ? "VOID" : inv.state === "draft" ? "DRAFT" : "";
  const rows = inv.lines.map((l) => `<tr><td>${esc(l.description)}</td><td class="n">${esc(+l.qty)}</td><td class="n">${esc(gbp(l.unit_pence))}</td><td class="n">${esc(gbp(Math.round(l.qty * l.unit_pence)))}</td></tr>`).join("");
  return `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="robots" content="noindex,nofollow"><title>${esc(inv.number || "Draft invoice")} | ${esc(s.business_name || "Invoice")}</title>
<link rel="stylesheet" href="${esc(base)}/invoice.css"></head><body>
<div class="bar"><button type="button" id="print">Print or save as PDF</button>${preview ? "<span>Preview. The customer can’t see drafts.</span>" : ""}</div>
<main class="sheet">${stamp ? `<div class="stamp">${stamp}</div>` : ""}
<header><div><h1>${vat ? "VAT invoice" : "Invoice"}</h1><p class="num">${esc(inv.number || "Not yet issued")}</p></div>
<div class="from"><strong>${esc(s.business_name)}</strong><br>${esc(s.business_address).replace(/\n/g, "<br>")}
${s.company_number ? `<br>Company no. ${esc(s.company_number)}` : ""}${vat && s.vat_number ? `<br>VAT no. ${esc(s.vat_number)}` : ""}
${s.business_email ? `<br>${esc(s.business_email)}` : ""}${s.business_phone ? `<br>${esc(s.business_phone)}` : ""}</div></header>
<section class="meta"><div><h2>Bill to</h2><p>${esc(inv.customer_name)}<br>${esc(inv.customer_address).replace(/\n/g, "<br>")}</p></div>
<div><h2>Details</h2><p>Invoice date: ${esc(fmtDate(inv.issue_date) || "-")}<br>Due date: ${esc(fmtDate(inv.due_date) || "-")}<br>Tax point: ${esc(fmtDate(inv.issue_date) || "-")}</p></div></section>
<table><thead><tr><th>Description</th><th class="n">Qty</th><th class="n">Price</th><th class="n">Amount</th></tr></thead><tbody>${rows}</tbody></table>
<dl class="sum"><div><dt>Subtotal</dt><dd>${esc(gbp(inv.net_pence))}</dd></div>${vat ? `<div><dt>VAT at ${inv.vat_rate}%</dt><dd>${esc(gbp(inv.vat_pence))}</dd></div>` : ""}
<div class="tot"><dt>Total</dt><dd>${esc(gbp(inv.total_pence))}</dd></div>${inv.paid_pence ? `<div><dt>Paid</dt><dd>-${esc(gbp(inv.paid_pence))}</dd></div><div class="tot"><dt>Balance due</dt><dd>${esc(gbp(inv.balance_pence))}</dd></div>` : ""}</dl>
${card ? `<section class="card-pay" id="pay-card" data-app="${esc(card.applicationId)}" data-location="${esc(card.locationId)}" data-amount="${(inv.balance_pence / 100).toFixed(2)}" data-token="${esc(inv.token)}" data-base="${esc(base)}"><h2>Pay by card</h2><div id="card-container"></div><button type="button" id="pay-button" disabled>Pay ${esc(gbp(inv.balance_pence))}</button><p id="pay-message" role="alert"></p></section>` : ""}
${s.payment_details ? `<section class="pay"><h2>How to pay</h2><p>${esc(s.payment_details).replace(/\n/g, "<br>")}</p></section>` : ""}
${inv.notes ? `<section><h2>Notes</h2><p>${esc(inv.notes).replace(/\n/g, "<br>")}</p></section>` : ""}
${s.invoice_footer ? `<footer>${esc(s.invoice_footer).replace(/\n/g, "<br>")}</footer>` : ""}</main>
<script src="${esc(base)}/invoice.js" type="module"></script>${card ? `<script src="https://${card.production ? "" : "sandbox."}web.squarecdn.com/v1/square.js"></script><script src="${esc(base)}/invoice-pay.js" type="module"></script>` : ""}</body></html>`;
}

/* ---------- transactions ---------- */
export function listTransactions({ from, to, uncategorised }) {
  const w = [], a = [];
  if (from) { w.push("date >= ?"); a.push(from); } if (to) { w.push("date <= ?"); a.push(to); }
  if (uncategorised) w.push("category = '' AND invoice_id IS NULL");
  return db.prepare(`SELECT id, date, description, amount_pence, category, vat_pence, invoice_id, note, source FROM transactions ${w.length ? "WHERE " + w.join(" AND ") : ""} ORDER BY date DESC, id DESC LIMIT 2000`).all(...a).map((r) => ({ ...r }));
}
function cleanTx(b, fail, partial, current) {
  const out = {}, has = (k) => !partial || k in b;
  if (has("date")) { const v = String(b.date ?? ""); if (!isDate(v)) fail("Date must be a real date"); out.date = v; }
  if (has("description")) { const v = String(b.description ?? "").trim(); if (v.length > 300) fail("Description is too long"); out.description = v; }
  if (has("amount_pence")) { if (!isPence(b.amount_pence) || b.amount_pence === 0) fail("Enter an amount (not zero)"); out.amount_pence = b.amount_pence; }
  if ("category" in b) { const c = String(b.category ?? ""); if (c && !CAT[c]) fail("Unknown category"); out.category = c; }
  if ("vat_pence" in b) {
    const v = b.vat_pence ?? 0, amt = Math.abs(out.amount_pence ?? current?.amount_pence ?? 0);
    if (!isPence(v) || v < 0 || v > amt) fail("VAT can’t be negative or more than the amount");
    if (v && getSettings().vat_registered !== "1") fail("Turn on “VAT registered” in Settings to record VAT");
    out.vat_pence = v;
  }
  if ("note" in b) out.note = String(b.note ?? "").trim().slice(0, 500);
  if ("invoice_id" in b) {
    if (b.invoice_id == null || b.invoice_id === "") out.invoice_id = null;
    else {
      const inv = loadInvoice(Number(b.invoice_id));
      if (!inv || inv.status !== "issued") fail("Pick an issued invoice");
      const amt = out.amount_pence ?? current?.amount_pence ?? 0;
      if (amt <= 0) fail("Only money coming in can be matched to an invoice");
      const already = current?.invoice_id === inv.id ? current.amount_pence : 0;
      if (amt > inv.balance_pence + already) fail(`That’s more than the ${gbp(inv.balance_pence + already)} still owed on ${inv.number}`);
      out.invoice_id = inv.id; out.category = "sales";
    }
  }
  return out;
}
export function createTransaction(b, fail) {
  const f = cleanTx(b, fail, false, null);
  const r = db.prepare("INSERT INTO transactions (date, description, amount_pence, category, vat_pence, invoice_id, note) VALUES (?,?,?,?,?,?,?)")
    .run(f.date, f.description || "", f.amount_pence, f.category || "", f.vat_pence || 0, f.invoice_id ?? null, f.note || "");
  return Number(r.lastInsertRowid);
}
export function updateTransaction(id, b, fail) {
  const cur = db.prepare("SELECT * FROM transactions WHERE id = ?").get(id); if (!cur) fail("Transaction not found", 404);
  if (cur.source && ("amount_pence" in b || "date" in b || "description" in b)) fail("This line came from your bank, so its date, amount and description can’t be changed. You can categorise it or match it to an invoice.");
  const f = cleanTx(b, fail, true, cur);
  if (f.invoice_id === null && cur.invoice_id && !("category" in f)) f.category = "";   // unmatched: needs re-categorising
  if (f.category && f.category !== "sales" && (f.invoice_id ?? cur.invoice_id)) fail("Unmatch it from the invoice before changing its category");
  const cols = Object.keys(f);
  if (cols.length) db.prepare(`UPDATE transactions SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE id = ?`).run(...cols.map((c) => f[c]), id);
}
/** Set the category on several bank lines at once. Only lines that still have no category and no invoice are touched. */
export function categoriseMany(items, fail) {
  if (!Array.isArray(items) || !items.length) fail("Nothing to apply");
  if (items.length > 500) fail("Apply 500 or fewer at a time");
  return tx(() => {
    let done = 0;
    for (const it of items) {
      const cat = String(it?.category ?? ""), id = Number(it?.id);
      if (!CAT[cat]) fail("Unknown category");
      const cur = db.prepare("SELECT amount_pence, category, invoice_id FROM transactions WHERE id = ?").get(id);
      if (!cur || cur.category || cur.invoice_id) continue;
      if (cur.amount_pence > 0 ? CAT[cat].kind === "expense" : CAT[cat].kind === "income") continue;
      done += db.prepare("UPDATE transactions SET category = ? WHERE id = ?").run(cat, id).changes;
    }
    return { applied: done, skipped: items.length - done };
  });
}
export function deleteTransaction(id, fail) {
  const cur = db.prepare("SELECT source FROM transactions WHERE id = ?").get(id);
  if (cur?.source && fail) fail("This line came from your bank feed, so it can’t be deleted (it would just sync back). Categorise it instead.");
  return db.prepare("DELETE FROM transactions WHERE id = ?").run(id).changes;
}

/** Which issued invoice does this bank text mention? Only returns one if it's unambiguous. */
function invoiceMentioned(text, issued) {
  const hits = new Set();
  for (const inv of issued) {
    const core = String(inv.number || "").replace(/[^A-Za-z0-9]/g, ""); if (!core) continue;
    // "INV-0001", "inv0001" and "INV 0001" all count; "INV-00012" and "XINV-0001" don't.
    const pattern = core.replace(/[A-Za-z]\d/g, (m) => `${m[0]}[\\s._-]*${m[1]}`).replace(/\d[A-Za-z]/g, (m) => `${m[0]}[\\s._-]*${m[1]}`);
    if (new RegExp(`(?<![A-Za-z0-9])${pattern}(?!\\d)`, "i").test(text)) hits.add(inv.id);
  }
  return hits.size === 1 ? [...hits][0] : null;
}

/** The one issued invoice this bank text names, if the money is a payment that fits what's still owed; else null. */
export function matchInvoice(text, amountPence) {
  if (!(amountPence > 0)) return null;
  const issued = listInvoices().filter((i) => i.status === "issued");   // judge "which invoice" among all, so a mention of a paid one stays ambiguous
  const inv = issued.find((i) => i.id === invoiceMentioned(text, issued));
  return inv && amountPence <= inv.balance_pence ? inv.id : null;
}

export function importTransactions(rows, fail) {
  if (!Array.isArray(rows) || !rows.length) fail("No rows to import");
  if (rows.length > 5000) fail("Please import 5,000 rows or fewer at a time");
  const seen = new Map(), ins = db.prepare("INSERT OR IGNORE INTO transactions (date, description, amount_pence, category, invoice_id, fingerprint) VALUES (?,?,?,?,?,?)");
  return tx(() => {
    let added = 0, matched = 0;
    const lines = rows.map((r, i) => {
      const date = String(r?.date ?? ""), desc = String(r?.description ?? "").trim().slice(0, 300), amt = r?.amount_pence;
      const ref = String(r?.reference ?? "").trim().slice(0, 140);
      if (!isDate(date)) fail(`Row ${i + 1}: the date isn’t valid`);
      if (!isPence(amt) || amt === 0) fail(`Row ${i + 1}: the amount isn’t valid`);
      const base = `${date}|${amt}|${desc.toLowerCase()}`, n = (seen.get(base) || 0) + 1; seen.set(base, n);   // two identical coffees on one day are two rows
      const fp = crypto.createHash("sha1").update(`${base}#${n}`).digest("hex");   // the reference isn't part of it, so files with and without a reference column still de-duplicate
      return { date, desc, ref, amt, fp };
    });
    // Payments of exactly what's owed go first, so a small extra payment quoting the same invoice can't take its place.
    const owed = new Set(listInvoices().filter((i) => i.status === "issued" && i.balance_pence > 0).map((i) => i.balance_pence));
    for (const { date, desc, ref, amt, fp } of [...lines].sort((x, y) => owed.has(y.amt) - owed.has(x.amt))) {
      const inv = matchInvoice(`${desc} ${ref}`, amt), text = [desc, ref].filter(Boolean).join(" · ").slice(0, 300);
      const had = db.prepare("SELECT id, invoice_id, category FROM transactions WHERE fingerprint = ?").get(fp);
      if (had) {   // imported before: still match it if it wasn't, e.g. the first file had no reference column
        if (inv && !had.invoice_id && (!had.category || had.category === "sales")) { db.prepare("UPDATE transactions SET invoice_id = ?, category = 'sales', description = ? WHERE id = ?").run(inv, text, had.id); matched++; }
        continue;
      }
      if (ins.run(date, text, amt, inv ? "sales" : "", inv, fp).changes) { added++; if (inv) matched++; }
    }
    return { added, matched, skipped: rows.length - added };
  });
}

/* ---------- reports ---------- */
/** Corporation tax main rates for a standalone company: 19% up to £50k, 25% over £250k, marginal relief between. */
export function corporationTaxEstimate(profitPence) {
  const p = profitPence / 100;
  if (p <= 0) return 0;
  const tax = p <= 50000 ? p * 0.19 : p >= 250000 ? p * 0.25 : p * 0.25 - (3 / 200) * (250000 - p);
  return Math.round(tax * 100);
}
export function report(from, to, fail) {
  if (!isDate(from) || !isDate(to) || from > to) fail("Choose a valid date range");
  const s = getSettings(), vatOn = s.vat_registered === "1";
  const inv = db.prepare("SELECT id FROM invoices WHERE status = 'issued' AND issue_date >= ? AND issue_date <= ?").all(from, to).map((r) => loadInvoice(r.id));
  const invoiced = { net: 0, vat: 0, gross: 0, count: inv.length };
  for (const i of inv) { invoiced.net += i.net_pence; invoiced.vat += i.vat_pence; invoiced.gross += i.total_pence; }
  const txs = db.prepare("SELECT category, amount_pence, vat_pence, invoice_id FROM transactions WHERE date >= ? AND date <= ?").all(from, to);
  const exp = {}, extra = { cashSales: 0, otherIncome: 0, inputVat: 0, in: 0, out: 0, uncategorised: 0, uncategorisedCount: 0, cashSalesVat: 0 };
  for (const t of txs) {
    if (t.category !== "transfer") { if (t.amount_pence > 0) extra.in += t.amount_pence; else extra.out += -t.amount_pence; }   // moving your own money isn’t cash in or out
    const c = CAT[t.category], net = Math.abs(t.amount_pence) - t.vat_pence;
    if (!t.category && !t.invoice_id) { extra.uncategorisedCount++; extra.uncategorised += t.amount_pence; continue; }
    if (t.invoice_id || !c) continue;                                                // invoice payments are counted via the invoice itself
    if (t.category === "sales") { const sign = t.amount_pence < 0 ? -1 : 1; extra.cashSales += sign * net; extra.cashSalesVat += sign * t.vat_pence; }   // a refund takes it off
    else if (t.category === "other_income") extra.otherIncome += net;
    else if (c.kind === "expense" && t.amount_pence < 0) { exp[t.category] = (exp[t.category] || 0) + net; extra.inputVat += t.vat_pence; }
  }
  const income = invoiced.net + extra.cashSales + extra.otherIncome, expenses = Object.values(exp).reduce((a, b) => a + b, 0), profit = income - expenses;
  const all = db.prepare("SELECT id FROM invoices WHERE status = 'issued'").all().map((r) => loadInvoice(r.id));
  const open = all.filter((i) => i.balance_pence > 0);
  return {
    from, to, vat_registered: vatOn,
    income: { invoiced_net: invoiced.net, invoice_count: invoiced.count, cash_sales: extra.cashSales, other: extra.otherIncome, total: income },
    expenses: { total: expenses, by_category: CATEGORIES.filter((c) => exp[c.id]).map((c) => ({ id: c.id, label: c.label, pence: exp[c.id] })) },
    profit, corporation_tax_estimate: corporationTaxEstimate(profit),
    cash: { in: extra.in, out: extra.out },
    uncategorised: { count: extra.uncategorisedCount, pence: extra.uncategorised },
    vat: vatOn ? { box1_output: invoiced.vat + extra.cashSalesVat, box4_input: extra.inputVat, box5_net_due: invoiced.vat + extra.cashSalesVat - extra.inputVat, box6_sales_ex_vat: invoiced.net + extra.cashSales, box7_purchases_ex_vat: expenses } : null,
    owed: { total: open.reduce((a, i) => a + i.balance_pence, 0), overdue: open.filter((i) => i.state === "overdue").reduce((a, i) => a + i.balance_pence, 0), count: open.length },
  };
}

/* ---------- CSV export ---------- */
const csvCell = (v) => {
  let s = String(v ?? "");
  if (/^[=+\-@\t\r]/.test(s) && Number.isNaN(Number(s))) s = "'" + s;                // stop spreadsheet formula injection
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const pounds = (p) => (p / 100).toFixed(2);
export function transactionsCsv(from, to) {
  const rows = [["Date", "Description", "Money in", "Money out", "VAT", "Category", "Invoice", "Note"]];
  for (const t of listTransactions({ from, to }).reverse()) {
    const inv = t.invoice_id ? db.prepare("SELECT number FROM invoices WHERE id = ?").get(t.invoice_id)?.number : "";
    rows.push([t.date, t.description, t.amount_pence > 0 ? pounds(t.amount_pence) : "", t.amount_pence < 0 ? pounds(-t.amount_pence) : "", t.vat_pence ? pounds(t.vat_pence) : "", CAT[t.category]?.label || "", inv, t.note]);
  }
  return rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
export function invoicesCsv() {
  const rows = [["Number", "Status", "Customer", "Issue date", "Due date", "Net", "VAT", "Total", "Paid", "Balance"]];
  for (const i of listInvoices().filter((x) => x.status !== "draft")) rows.push([i.number, i.state, i.customer_name, i.issue_date, i.due_date, pounds(i.net_pence), pounds(i.vat_pence), pounds(i.total_pence), pounds(i.paid_pence), pounds(i.balance_pence)]);
  return rows.map((r) => r.map(csvCell).join(",")).join("\r\n") + "\r\n";
}
export { paymentsOf };
