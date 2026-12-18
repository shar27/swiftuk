import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
const { db } = await import("../db.js");
const { writeZip } = await import("../zip.js");
const acc = await import("../accounting.js");
const { readXlsx, importFreeAgent } = await import("../freeagent-import.js");

// Made-up workbook in FreeAgent's export shape (no real data). Dates are Excel serials: 46000 = 2025-12-09.
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;");
const col = (i) => String.fromCharCode(65 + i);
const sheet = (rows) => `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows.map((r, y) =>
  `<row r="${y + 1}">${r.map((v, x) => (typeof v === "number" ? `<c r="${col(x)}${y + 1}"><v>${v}</v></c>` : `<c r="${col(x)}${y + 1}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`)).join("")}</row>`).join("")}</sheetData></worksheet>`;
const book = (sheets) => writeZip([
  ["xl/workbook.xml", Buffer.from(`<workbook xmlns="x" xmlns:r="r"><sheets>${sheets.map(([n], i) => `<sheet name="${esc(n)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`).join("")}</sheets></workbook>`)],
  ["xl/_rels/workbook.xml.rels", Buffer.from(`<Relationships>${sheets.map((_, i) => `<Relationship Id="rId${i + 1}" Target="worksheets/s${i + 1}.xml"/>`).join("")}</Relationships>`)],
  ...sheets.map(([, rows], i) => [`xl/worksheets/s${i + 1}.xml`, Buffer.from(sheet(rows))]),
]);
const IH = ["Contact Organisation", "Contact Name", "Reference", "Date", "Payment Terms In Days", "Status", "Comments", "Quantity", "Price", "Description", "Sent from Company Name", "Sent from Company Address 1", "Sent Bank Account Sort Code", "Sent Bank Account Number"];
const inv = [IH,
  ["Acme Lettings", "", "041", 46000, 0, "Sent", "", "", "", "", "Test Co Ltd", "1 Test Street", "00-00-00", "12345678"],
  ["", "", "", "", "", "", "", 1, 140, "Property inspection report", "", "", "", ""],
  ["", "A Person", "042", 46001, 0, "Sent", "", "", "", "", "Test Co Ltd", "1 Test Street", "00-00-00", "12345678"],
  ["", "", "", "", "", "", "", 2, 50, "Gutter clean", "", "", "", ""],
  ["", "", "043", 46002, 0, "Draft", "", "", "", "", "", "", "", ""],
];
const BH = ["Bank Account Name", "Description", "Date", "Type", "Gross Value", "Paid Invoice Reference"];
const bank = [BH,
  ["Main", "Acme payment", 46003, "Invoice Receipt", 140, "041"],
  ["Main", "Gutter guy", 46003, "Subcontractor Costs", -30.5, ""],
  ["Main", "Same again", 46004, "Computer Software", -9.99, ""],
  ["Main", "Same again", 46004, "Computer Software", -9.99, ""],
  ["Main", "Mystery", 46005, "Something New", -1, ""],
];
const file = () => book([["Invoices", inv], ["Bank Account Entries", bank], ["Company", [["Name", "Registration Number", "VAT Registration Number"], ["Test Co Ltd", "01234567", ""]]]]);

test("dry run counts things and writes nothing", () => {
  const s = importFreeAgent(readXlsx(file()), { dryRun: true });
  assert.equal(s.invoices.issued, 2); assert.equal(s.invoices.skippedEmpty, 1); assert.equal(s.bank.found, 5);
  assert.deepEqual(s.unmappedTypes, ["Something New"]);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM invoices").get().n, 0);
});

test("imports invoices with their numbers, lines, payments and settings", () => {
  const s = importFreeAgent(readXlsx(file()));
  assert.equal(s.invoices.issued, 2); assert.equal(s.bank.imported, 5); assert.equal(s.bank.linkedToInvoices, 1);
  const list = acc.listInvoices(), a = list.find((i) => i.number === "041"), b = list.find((i) => i.number === "042");
  assert.equal(a.customer_name, "Acme Lettings"); assert.equal(a.total_pence, 14000); assert.equal(a.state, "paid"); assert.equal(a.issue_date, "2025-12-09");
  assert.equal(b.customer_name, "A Person"); assert.equal(b.total_pence, 10000); assert.equal(b.paid_pence, 0);
  const st = acc.getSettings();
  assert.equal(st.next_number, "43"); assert.equal(st.invoice_prefix, ""); assert.equal(st.number_pad, "3"); assert.equal(st.business_name, "Test Co Ltd");
  assert.match(st.payment_details, /12345678/);
});

test("two identical bank lines on one day are both kept, and an unknown type is left uncategorised", () => {
  assert.equal(db.prepare("SELECT COUNT(*) n FROM transactions WHERE description='Same again'").get().n, 2);
  assert.equal(db.prepare("SELECT category c FROM transactions WHERE description='Mystery'").get().c, "");
});

test("running it again changes nothing", () => {
  const s = importFreeAgent(readXlsx(file()));
  assert.equal(s.invoices.alreadyThere, 2); assert.equal(s.bank.imported, 0); assert.equal(s.bank.alreadyThere, 5);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM invoices").get().n, 2);
});

test("the next invoice you issue continues the numbering and uses the same style", () => {
  const d = acc.createInvoice({ customer_name: "New Customer", lines: [{ description: "Property inspection report", qty: 1, unit_pence: 14000 }] }, (m) => { throw new Error(m); });
  assert.equal(acc.issueInvoice(d.id, (m) => { throw new Error(m); }).number, "043");
});

test("a file that isn't a FreeAgent export is refused", () => {
  assert.throws(() => importFreeAgent(readXlsx(book([["Other", [["a"], ["b"]]]]))), /FreeAgent/);
});
