// Brings a FreeAgent "company export" (.xlsx) into the accounting section: invoices, payments, bank lines and settings.
// Safe to run twice (invoices are matched by number, bank lines by a fingerprint). Never sends any email.
import crypto from "node:crypto";
import { db } from "./db.js";
import { readZip } from "./zip.js";
import { getSettings } from "./accounting.js";

/* ---------- reading the .xlsx (no libraries) ---------- */
const unesc = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, "&");
const text = (xml) => unesc([...xml.matchAll(/<t(?: [^>]*)?>([^<]*)<\/t>/g)].map((m) => m[1]).join(""));
/** @returns {Object<string, Object[]>} sheet name -> rows as {column title: value} (numbers stay as text; dates are Excel serials) */
export function readXlsx(buf) {
  const z = readZip(buf), get = (n) => { const b = z.get(n); if (!b) throw new Error(`That doesn’t look like a FreeAgent export (missing ${n}).`); return b.toString("utf8"); };
  const shared = z.has("xl/sharedStrings.xml") ? [...get("xl/sharedStrings.xml").matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) => text(m[1])) : [];
  const rels = new Map([...get("xl/_rels/workbook.xml.rels").matchAll(/<Relationship [^>]*>/g)].map((m) => [/Id="([^"]+)"/.exec(m[0])?.[1], /Target="([^"]+)"/.exec(m[0])?.[1]]));
  const out = {};
  for (const m of get("xl/workbook.xml").matchAll(/<sheet [^>]*>/g)) {
    const name = unesc(/name="([^"]*)"/.exec(m[0])[1]), target = rels.get(/r:id="([^"]+)"/.exec(m[0])[1]);
    const rows = [];
    for (const r of get("xl/" + target.replace(/^\/?(xl\/)?/, "")).matchAll(/<row [^>]*>([\s\S]*?)<\/row>/g)) {
      const row = {};
      for (const c of r[1].matchAll(/<c ([^>]*?)(?:\/>|>([\s\S]*?)<\/c>)/g)) {
        const col = /r="([A-Z]+)\d+"/.exec(c[1])[1], t = /t="(\w+)"/.exec(c[1])?.[1], body = c[2] || "";
        const v = /<v>([^<]*)<\/v>/.exec(body)?.[1];
        row[col] = t === "inlineStr" ? text(body) : v === undefined ? "" : t === "s" ? shared[Number(v)] ?? "" : t === "str" || t === "b" ? unesc(v) : v;
      }
      rows.push(row);
    }
    const head = rows[0] || {};
    out[name] = rows.slice(1).map((r) => Object.fromEntries(Object.keys(head).map((c) => [String(head[c]).trim(), r[c] ?? ""])));
  }
  return out;
}

/* ---------- mapping ---------- */
const CATEGORY = {
  "Sales": "sales", "Invoice Receipt": "sales", "Subcontractor Costs": "subcontractors",
  "Computer Software": "software", "Web Hosting": "software", "Subscriptions": "software", "Computer Hardware": "tools",
  "Bank/Finance Charges": "bank_charges", "Internet & Telephone": "phone", "Mobile Phone": "phone",
  "Accommodation and Meals": "travel", "Travel": "travel", "Motor Expenses": "vehicle",
  "Legal and Professional Fees": "professional", "Accountancy Fees": "professional", "Consultancy Fees": "professional",
  "Advertising and Promotion": "advertising", "Office Costs": "office", "Postage": "office", "Insurance": "insurance", "Rent": "rent",
  "Materials": "materials", "Cost of Sales": "materials", "Net Salary Expense": "wages", "Corporation Tax": "tax_ct",
  "Dividend": "drawings", "Payment from Director Loan Account": "loan", "Payment to Director Loan Account": "loan",
  "Transfer from Another Account": "transfer", "Transfer to Another Account": "transfer", "Receipt into Contra Account": "transfer", "Payment from Contra Account": "transfer",
  "Staff Training": "other_expense", "Charitable Donations": "other_expense", "Business Entertaining": "other_expense",
};
const iso = (serial) => (serial === "" || serial == null || Number.isNaN(Number(serial)) ? "" : new Date(Date.UTC(1899, 11, 30) + Math.floor(Number(serial)) * 86400000).toISOString().slice(0, 10));
const pence = (x) => Math.round(Number(x || 0) * 100);
const addDays = (d, n) => { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const clean = (s) => String(s ?? "").replace(/\s+/g, " ").trim();

/** @param sheets from readXlsx  @param opts { dryRun } */
export function importFreeAgent(sheets, { dryRun = false } = {}) {
  for (const need of ["Invoices", "Bank Account Entries", "Company"]) if (!Array.isArray(sheets[need])) throw new Error(`That doesn’t look like a FreeAgent company export (no “${need}” sheet).`);
  const sum = { invoices: { found: 0, issued: 0, drafts: 0, skippedEmpty: 0, alreadyThere: 0 }, bank: { found: 0, imported: 0, alreadyThere: 0, linkedToInvoices: 0, unlinkedPayments: 0 }, unmappedTypes: [], settings: "unchanged" };
  const rows = sheets["Invoices"];
  const contacts = sheets["Contacts"] || [];
  const emailOf = (org, name) => { const c = contacts.find((x) => (org && clean(x["Organisation"]).toLowerCase() === org.toLowerCase()) || (name && clean(`${x["First Name"]} ${x["Last Name"]}`).toLowerCase() === name.toLowerCase())); return clean(c?.["Billing Email"] || c?.["Email"]); };

  // An invoice is a header row (it has a Reference) followed by its line rows.
  const invoices = [];
  for (const r of rows) {
    if (clean(r["Reference"])) invoices.push({ head: r, lines: [] });
    else if (invoices.length && clean(r["Quantity"]) !== "") invoices.at(-1).lines.push(r);
  }
  sum.invoices.found = invoices.length;
  const have = new Set(db.prepare("SELECT number FROM invoices WHERE number IS NOT NULL").all().map((r) => r.number));
  const plan = [];
  for (const { head: h, lines } of invoices) {
    const number = clean(h["Reference"]), status = clean(h["Status"]).toLowerCase();
    const items = lines.map((l) => ({ description: clean(l["Description"]) || "Services", qty: Number(l["Quantity"]) || 1, unit_pence: pence(l["Price"]) }));
    const total = items.reduce((a, l) => a + Math.round(l.qty * l.unit_pence), 0);
    if (status === "draft" && total <= 0) { sum.invoices.skippedEmpty++; continue; }
    if (status !== "draft" && have.has(number)) { sum.invoices.alreadyThere++; continue; }
    const org = clean(h["Contact Organisation"]), person = clean(h["Contact Name"]) || clean(`${h["Sent to Contact First Name"]} ${h["Sent to Contact Last Name"]}`);
    const issue = iso(h["Date"]), terms = Number(h["Payment Terms In Days"]) || 0;
    const addr = ["Address 1", "Address 2", "Address 3", "Town", "Region", "Postcode"].map((k) => clean(h[`Sent to Contact ${k}`])).filter(Boolean).join("\n");
    plan.push({ number, draft: status === "draft", name: org || person || "Customer", email: emailOf(org, person), address: addr, issue, due: issue ? addDays(issue, terms) : "", notes: clean(h["Comments"]), items });
    sum.invoices[status === "draft" ? "drafts" : "issued"]++;
  }

  // Bank lines
  const lineKey = new Map(), bankPlan = [], unmapped = new Set();
  for (const b of sheets["Bank Account Entries"]) {
    sum.bank.found++;
    const date = iso(b["Date"]), amount = pence(b["Gross Value"]), type = clean(b["Type"]), desc = clean(b["Description"]);
    if (!date) continue;
    const category = CATEGORY[type]; if (!category) unmapped.add(type);
    const base = [date, amount, type, desc, clean(b["Bank Account Name"]), clean(b["Paid Invoice Reference"])].join("|");
    const n = (lineKey.get(base) || 0) + 1; lineKey.set(base, n);
    bankPlan.push({ date, desc: desc || type, amount, category: category || "", ref: clean(b["Paid Invoice Reference"]), type, fp: "fa:" + crypto.createHash("sha256").update(`${base}|${n}`).digest("hex").slice(0, 32) });
  }
  sum.unmappedTypes = [...unmapped];
  if (dryRun) { sum.bank.imported = bankPlan.length; return sum; }

  const s = getSettings(), setIns = db.prepare("INSERT INTO acc_settings (key, value) VALUES (?,?) ON CONFLICT(key) DO UPDATE SET value = excluded.value");
  db.exec("BEGIN IMMEDIATE");
  try {
    if (!s.business_name.trim()) {                                                                 // only fill in settings that are still blank
      const last = invoices.filter((i) => clean(i.head["Status"]).toLowerCase() !== "draft").at(-1)?.head || {}, co = sheets["Company"][0] || {};
      const nums = invoices.filter((i) => clean(i.head["Status"]).toLowerCase() !== "draft").map((i) => Number(clean(i.head["Reference"]))).filter(Number.isFinite);
      const addr = ["Address 1", "Address 2", "Address 3", "Town", "Region", "Postcode"].map((k) => clean(last[`Sent from Company ${k}`])).filter(Boolean).join("\n");
      const pay = [clean(last["Sent Bank Name"]), clean(last["Sent Bank Account Sort Code"]) && `Sort code: ${clean(last["Sent Bank Account Sort Code"])}`, clean(last["Sent Bank Account Number"]) && `Account number: ${clean(last["Sent Bank Account Number"])}`, "Use the invoice number as the payment reference"].filter(Boolean).join("\n");
      const vals = { business_name: clean(last["Sent from Company Name"]) || clean(co["Name"]), business_address: addr, business_email: clean(last["Sent from Company Contact Email"]), business_phone: clean(last["Sent from Company Contact Phone"]),
        company_number: clean(co["Registration Number"]), vat_registered: clean(co["VAT Registration Number"]) ? "1" : "0", vat_number: clean(co["VAT Registration Number"]), payment_details: pay,
        invoice_prefix: "", number_pad: "3", next_number: String((nums.length ? Math.max(...nums) : 0) + 1), payment_terms_days: String(Number(last["Payment Terms In Days"]) || 0), year_end: "11-01" };
      for (const [k, v] of Object.entries(vals)) setIns.run(k, v);
      sum.settings = "filled in from FreeAgent";
    }
    const insInv = db.prepare("INSERT INTO invoices (number, token, customer_name, customer_email, customer_address, issue_date, due_date, vat_rate, status, notes) VALUES (?,?,?,?,?,?,?,0,?,?)");
    const insLine = db.prepare("INSERT INTO invoice_lines (invoice_id, position, description, qty, unit_pence) VALUES (?,?,?,?,?)");
    const idOf = new Map();
    for (const p of plan) {
      const id = Number(insInv.run(p.draft ? null : p.number, crypto.randomBytes(24).toString("base64url"), p.name, p.email, p.address, p.issue, p.due, p.draft ? "draft" : "issued", p.draft ? `FreeAgent draft ${p.number}. ${p.notes}`.trim() : p.notes).lastInsertRowid);
      p.items.forEach((l, i) => insLine.run(id, i, l.description, l.qty, l.unit_pence)); idOf.set(p.number, id);
    }
    for (const r of db.prepare("SELECT id, number FROM invoices WHERE number IS NOT NULL").all()) idOf.set(r.number, r.id);
    const insTx = db.prepare("INSERT OR IGNORE INTO transactions (date, description, amount_pence, category, invoice_id, note, fingerprint) VALUES (?,?,?,?,?,?,?)");
    for (const b of bankPlan) {
      const inv = b.ref ? idOf.get(b.ref) : null;
      if (b.ref && !inv) sum.bank.unlinkedPayments++;
      const r = insTx.run(b.date, b.desc.slice(0, 300), b.amount, b.category, inv ?? null, b.category ? "" : `FreeAgent category: ${b.type}`, b.fp);
      if (r.changes) { sum.bank.imported++; if (inv) sum.bank.linkedToInvoices++; } else sum.bank.alreadyThere++;
    }
    db.exec("COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
  return sum;
}
