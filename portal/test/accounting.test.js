import { test, before, after } from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
process.env.RESEND_API_KEY = "";
process.env.TRUST_PROXY = "1";
process.env.BASE_URL = "https://example.test/admin";

const { server } = await import("../server.js");
const auth = await import("../auth.js");
const acc = await import("../accounting.js");
let base, cookie = "", ip = 0, lastCode = "";
const realLog = console.log;
console.log = (...a) => { const m = String(a[0]).match(/sign-in code for "[^"]+": (\d{6})/); if (m) lastCode = m[1]; else realLog(...a); };

before(async () => {
  await auth.createUser({ username: "boss", email: "b@example.com", password: "correct horse battery" });
  await new Promise((r) => server.listen(0, () => { base = `http://localhost:${server.address().port}`; r(); }));
  const s1 = await raw("POST", "/api/login", { username: "boss", password: "correct horse battery" });
  const s2 = await raw("POST", "/api/login/verify", { challenge: (await s1.json()).challenge, code: lastCode });
  cookie = s2.headers.get("set-cookie").split(";")[0];
});
after(() => { console.log = realLog; server.close(); });

const raw = (method, url, body, headers = {}) => fetch(base + url, { method, redirect: "manual", headers: { "Content-Type": "application/json", "X-Forwarded-For": `10.9.0.${++ip}`, ...headers }, body: body && method !== "GET" ? JSON.stringify(body) : undefined });
async function call(method, url, body, { signedIn = true } = {}) {
  const r = await raw(method, url, body, signedIn ? { Cookie: cookie } : {});
  return { status: r.status, data: await r.json().catch(() => ({})), headers: r.headers };
}
const line = (description, qty, unit_pence) => ({ description, qty, unit_pence });
const draft = (extra = {}) => call("POST", "/api/acc/invoices", { customer_name: "Mrs Patel", customer_email: "patel@example.com", lines: [line("Fix tap", 1, 8000)], ...extra });

test("accounting is locked behind sign-in", async () => {
  assert.equal((await call("GET", "/api/acc/invoices", null, { signedIn: false })).status, 401);
  assert.equal((await call("GET", "/api/acc/export/invoices", null, { signedIn: false })).status, 401);
  const r = await raw("GET", "/accounting"); assert.equal(r.status, 302);
});

test("can't issue an invoice until your business details are set; then numbers run in sequence and never repeat", async () => {
  const d = (await draft()).data.invoice;
  assert.equal((await call("POST", `/api/acc/invoices/${d.id}/issue`)).status, 400);        // no business name/address yet
  await call("PUT", "/api/acc/settings", { business_name: "Example Ltd", business_address: "1 High St\nHigh Wycombe", payment_details: "Sort 00-00-00" });
  const a = (await call("POST", `/api/acc/invoices/${d.id}/issue`)).data.invoice;
  assert.equal(a.number, "INV-0001"); assert.equal(a.status, "issued"); assert.ok(a.due_date > a.issue_date);
  const b = (await call("POST", `/api/acc/invoices/${(await draft()).data.invoice.id}/issue`)).data.invoice;
  assert.equal(b.number, "INV-0002");
  assert.equal((await call("POST", `/api/acc/invoices/${a.id}/issue`)).data.invoice.number, "INV-0001"); // re-issuing doesn't consume a number
  assert.equal((await call("PUT", "/api/acc/settings", { next_number: 1 })).status, 400);    // can't go backwards
});

test("issued invoices are locked; drafts can be edited and deleted; issued can't be deleted", async () => {
  const d = (await draft()).data.invoice;
  assert.equal((await call("PATCH", `/api/acc/invoices/${d.id}`, { customer_name: "Changed" })).data.invoice.customer_name, "Changed");
  const iss = (await call("POST", `/api/acc/invoices/${d.id}/issue`)).data.invoice;
  assert.equal((await call("PATCH", `/api/acc/invoices/${iss.id}`, { customer_name: "Sneaky" })).status, 400);
  assert.equal((await call("DELETE", `/api/acc/invoices/${iss.id}`)).status, 400);
  const d2 = (await draft()).data.invoice;
  assert.equal((await call("DELETE", `/api/acc/invoices/${d2.id}`)).status, 200);
});

test("totals are exact pence, VAT only when registered", async () => {
  assert.equal((await draft({ vat_rate: 20 })).status, 400);                                  // not VAT registered yet
  await call("PUT", "/api/acc/settings", { vat_registered: true, vat_number: "GB123456789" });
  const r = (await draft({ vat_rate: 20, lines: [line("Boiler service", 1, 9999), line("Parts", 3, 333)] })).data.invoice;
  assert.equal(r.net_pence, 9999 + 999); assert.equal(r.vat_pence, 2200); assert.equal(r.total_pence, 10998 + 2200);   // 20% of 109.98 = 21.996 -> £22.00
  assert.equal(acc.totals([line("x", 0.5, 333)], 0).net_pence, 167);                          // 166.5 rounds to 167
  assert.equal((await call("POST", `/api/acc/invoices/${(await draft({ vat_rate: 5 })).data.invoice.id}/issue`)).data.invoice.vat_rate, 5);
  await call("PUT", "/api/acc/settings", { vat_registered: false });
  await call("PUT", "/api/acc/settings", { vat_registered: false });
});

test("payments: partial, full, over-payment refused; void only when unpaid", async () => {
  const i = (await call("POST", `/api/acc/invoices/${(await draft({ lines: [line("Job", 1, 10000)] })).data.invoice.id}/issue`)).data.invoice;
  const p1 = (await call("POST", `/api/acc/invoices/${i.id}/payments`, { amount_pence: 4000 })).data.invoice;
  assert.equal(p1.paid_pence, 4000); assert.equal(p1.balance_pence, 6000); assert.equal(p1.state, "part_paid");
  assert.equal((await call("POST", `/api/acc/invoices/${i.id}/payments`, { amount_pence: 6001 })).status, 400);
  assert.equal((await call("POST", `/api/acc/invoices/${i.id}/payments`, { amount_pence: -5 })).status, 400);
  assert.equal((await call("POST", `/api/acc/invoices/${i.id}/void`)).status, 400);           // has a payment
  assert.equal((await call("POST", `/api/acc/invoices/${i.id}/payments`, { amount_pence: 6000 })).data.invoice.state, "paid");
  const j = (await call("POST", `/api/acc/invoices/${(await draft()).data.invoice.id}/issue`)).data.invoice;
  const v = (await call("POST", `/api/acc/invoices/${j.id}/void`)).data.invoice;
  assert.equal(v.state, "void"); assert.equal(v.number, j.number);
  assert.equal((await call("POST", `/api/acc/invoices/${v.id}/payments`, { amount_pence: 100 })).status, 400);
});

test("overdue invoices are flagged", async () => {
  const i = (await call("POST", `/api/acc/invoices/${(await draft({ issue_date: "2020-01-01", due_date: "2020-01-15" })).data.invoice.id}/issue`)).data.invoice;
  assert.equal(i.state, "overdue");
});

test("bank import skips lines you already imported, but keeps genuine same-day duplicates", async () => {
  const rows = [{ date: "2031-05-01", description: "Costa", amount_pence: -350 }, { date: "2031-05-01", description: "Costa", amount_pence: -350 }, { date: "2031-05-02", description: "Customer pays", amount_pence: 12000 }];
  assert.deepEqual((await call("POST", "/api/acc/transactions/import", { rows })).data, { added: 3, matched: 0, skipped: 0 });
  assert.deepEqual((await call("POST", "/api/acc/transactions/import", { rows })).data, { added: 0, matched: 0, skipped: 3 });
  assert.equal((await call("POST", "/api/acc/transactions/import", { rows: [{ date: "2031-13-45", description: "x", amount_pence: 1 }] })).status, 400);
  assert.equal((await call("POST", "/api/acc/transactions/import", { rows: [{ date: "2031-05-01", description: "x", amount_pence: 1.5 }] })).status, 400);
});

test("CSV import matches a payment whose reference names one invoice, and keeps the reference", async () => {
  const mk = async (qty) => (await call("POST", `/api/acc/invoices/${(await draft({ lines: [line("Job", 1, qty)] })).data.invoice.id}/issue`)).data.invoice;
  const a = await mk(30000), b = await mk(40000);
  const rows = [
    { date: "2032-01-05", description: "From MRS A", reference: `payment ${a.number.toLowerCase()}`, amount_pence: 30000 },   // names a, fits
    { date: "2032-01-05", description: "From MR B", reference: `${a.number} and ${b.number}`, amount_pence: 40000 },       // names two: leave alone
    { date: "2032-01-06", description: "From MR C", reference: b.number, amount_pence: 99999 },                           // more than owed: leave alone
    { date: "2032-01-06", description: "Fuel", reference: a.number, amount_pence: -2000 },                                // money out: never matched
  ];
  assert.deepEqual((await call("POST", "/api/acc/transactions/import", { rows })).data, { added: 4, matched: 1, skipped: 0 });
  const got = (await call("GET", "/api/acc/transactions?from=2032-01-01&to=2032-01-31")).data.transactions;
  const mrsA = got.find((t) => t.description.startsWith("From MRS A"));
  assert.equal(mrsA.invoice_id, a.id); assert.equal(mrsA.category, "sales"); assert.match(mrsA.description, /payment inv/i);
  assert.equal(got.filter((t) => t.invoice_id).length, 1);
  assert.equal((await call("GET", `/api/acc/invoices/${a.id}`)).data.invoice.state, "paid");
  // the same file again, with or without the reference column, adds nothing
  assert.equal((await call("POST", "/api/acc/transactions/import", { rows })).data.added, 0);
  assert.equal((await call("POST", "/api/acc/transactions/import", { rows: rows.map(({ reference, ...r }) => r) })).data.added, 0);
});

test("matching a bank line to an invoice pays it; unmatching reopens it; can't over-match", async () => {
  const inv = (await call("POST", `/api/acc/invoices/${(await draft({ lines: [line("Roof", 1, 12000)] })).data.invoice.id}/issue`)).data.invoice;
  await call("POST", "/api/acc/transactions", { date: "2031-06-01", description: "BACS Patel", amount_pence: 12000 });
  const t = (await call("GET", "/api/acc/transactions?from=2031-06-01&to=2031-06-01")).data.transactions[0];
  assert.equal((await call("PATCH", `/api/acc/transactions/${t.id}`, { invoice_id: inv.id })).status, 200);
  assert.equal((await call("GET", `/api/acc/invoices/${inv.id}`)).data.invoice.state, "paid");
  assert.equal((await call("PATCH", `/api/acc/transactions/${t.id}`, { category: "materials" })).status, 400);   // matched ones keep category 'sales'
  await call("PATCH", `/api/acc/transactions/${t.id}`, { invoice_id: null });
  assert.equal((await call("GET", `/api/acc/invoices/${inv.id}`)).data.invoice.state, "due");
  await call("POST", "/api/acc/transactions", { date: "2031-06-02", description: "too much", amount_pence: 99999 });
  const big = (await call("GET", "/api/acc/transactions?from=2031-06-02&to=2031-06-02")).data.transactions[0];
  assert.equal((await call("PATCH", `/api/acc/transactions/${big.id}`, { invoice_id: inv.id })).status, 400);
});

test("report: invoices + expenses give the right profit, VAT boxes and tax estimate", async () => {
  await call("PUT", "/api/acc/settings", { vat_registered: true });
  const iv = (await call("POST", "/api/acc/invoices", { customer_name: "Rpt Co", vat_rate: 20, issue_date: "2040-03-10", lines: [line("Work", 1, 100000)] })).data.invoice;
  await call("POST", `/api/acc/invoices/${iv.id}/issue`);
  await call("POST", "/api/acc/transactions", { date: "2040-03-12", description: "Wholesaler", amount_pence: -24000, vat_pence: 4000, category: "materials" });
  await call("POST", "/api/acc/transactions", { date: "2040-03-13", description: "Mystery", amount_pence: -999 });
  await call("POST", "/api/acc/transactions", { date: "2040-03-14", description: "Pay myself", amount_pence: -50000, category: "drawings" });
  const r = (await call("GET", "/api/acc/report?from=2040-03-01&to=2040-03-31")).data.report;
  assert.equal(r.income.total, 100000); assert.equal(r.expenses.total, 20000); assert.equal(r.profit, 80000);   // drawings and the uncategorised line are not expenses
  assert.equal(r.vat.box1_output, 20000); assert.equal(r.vat.box4_input, 4000); assert.equal(r.vat.box5_net_due, 16000);
  assert.deepEqual(r.uncategorised, { count: 1, pence: -999 });
  assert.equal(r.corporation_tax_estimate, 15200);                                           // 19% of £800
  assert.equal((await call("GET", "/api/acc/report?from=2040-04-01&to=2040-03-01")).status, 400);
  assert.equal(acc.corporationTaxEstimate(15_000_000), 3_600_000);                           // £150k: 25% less marginal relief
  assert.equal(acc.corporationTaxEstimate(30_000_000), 7_500_000);                           // £300k: 25%
  assert.equal(acc.corporationTaxEstimate(-100), 0);
  await call("PUT", "/api/acc/settings", { vat_registered: false });
});

test("customer link works without signing in, escapes content, and hides drafts", async () => {
  const i = (await call("POST", `/api/acc/invoices/${(await draft({ customer_name: "<script>alert(1)</script> & Co" })).data.invoice.id}/issue`)).data.invoice;
  const page = await fetch(`${base}/i/${i.token}`);
  assert.equal(page.status, 200); const html = await page.text();
  assert.ok(!html.includes("<script>alert(1)"), "customer name must be escaped"); assert.ok(html.includes("&lt;script&gt;"));
  assert.ok(html.includes(i.number)); assert.ok(/noindex/.test(html));
  assert.equal((await fetch(`${base}/i/not-a-real-token-not-a-real-token`)).status, 404);
  const d = (await draft()).data.invoice;
  assert.equal((await fetch(`${base}/i/${d.token}`)).status, 404);                           // customers can't see drafts
  assert.equal((await fetch(`${base}/i/${d.token}`, { headers: { Cookie: cookie } })).status, 200);   // you can preview them
});

test("emailing: refuses a draft-less address, reports 'skipped' without a Resend key, logs it", async () => {
  const noMail = (await call("POST", "/api/acc/invoices", { customer_name: "No Email", lines: [line("x", 1, 100)] })).data.invoice;
  assert.equal((await call("POST", `/api/acc/invoices/${noMail.id}/send`)).status, 400);
  const withMail = (await draft()).data.invoice;
  const r = await call("POST", `/api/acc/invoices/${withMail.id}/send`);
  assert.equal(r.status, 200); assert.equal(r.data.email.status, "skipped"); assert.equal(r.data.invoice.status, "issued");
  assert.ok(r.data.invoice.link.startsWith("https://example.test/admin/i/"));
});

test("CSV export neutralises spreadsheet formulas", async () => {
  await call("POST", "/api/acc/transactions", { date: "2050-01-01", description: "=HYPERLINK(\"http://evil\")", amount_pence: -100, category: "other_expense" });
  const csv = await (await fetch(`${base}/api/acc/export/transactions?from=2050-01-01&to=2050-01-01`, { headers: { Cookie: cookie } })).text();
  assert.ok(csv.includes("\"'=HYPERLINK"), csv);
});

test("re-importing a bank file matches payments that came in without their reference the first time", async () => {
  const acc = await import("../accounting.js"), fail = (m) => { throw new Error(m); };
  acc.saveSettings({ business_name: "Test Co", business_address: "1 Road" }, fail);
  const inv = acc.issueInvoice(acc.createInvoice({ customer_name: "Re Import", lines: [{ description: "Visit", qty: 1, unit_pence: 77700 }] }, fail).id, fail);
  const rows = [{ date: "2026-12-01", description: "Money added from RE IMPORT", amount_pence: 615 }, { date: "2026-12-01", description: "Money added from RE IMPORT", amount_pence: 77700 }];
  assert.equal(acc.importTransactions(rows, fail).added, 2);
  assert.equal(acc.loadInvoice(inv.id).state === "paid", false);
  const again = acc.importTransactions(rows.map((r) => ({ ...r, reference: inv.number })), fail);
  assert.deepEqual([again.added, again.matched], [0, 1]);
  assert.equal(acc.loadInvoice(inv.id).balance_pence, 0);
});
