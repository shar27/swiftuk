import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

process.env.DB_PATH = ":memory:";
process.env.RESEND_API_KEY = "";
process.env.TRUST_PROXY = "1";
process.env.BASE_URL = "https://example.test/admin";

// A stand-in for Revolut's Business API: records the calls it gets and serves whatever `fake` holds.
const calls = [];
const fake = { accounts: [], txs: [], status: 200 };
const revolut = http.createServer((req, res) => {
  const u = new URL(req.url, "http://x");
  calls.push({ path: u.pathname, q: Object.fromEntries(u.searchParams), auth: req.headers.authorization });
  if (fake.status !== 200) { res.writeHead(fake.status); return res.end("{}"); }
  res.setHeader("Content-Type", "application/json");
  if (u.pathname === "/accounts") return res.end(JSON.stringify(fake.accounts));
  if (u.pathname === "/transactions") {
    const to = u.searchParams.get("to"), n = Number(u.searchParams.get("count"));
    const list = fake.txs.filter((t) => !to || t.created_at < to).sort((a, b) => b.created_at.localeCompare(a.created_at)).slice(0, n);
    return res.end(JSON.stringify(list));
  }
  res.writeHead(404); res.end("{}");
});
await new Promise((r) => revolut.listen(0, r));
process.env.REVOLUT_API_BASE = `http://localhost:${revolut.address().port}`;
process.env.REVOLUT_API_KEY = "test-key-123";
process.env.REVOLUT_SYNC_MINUTES = "0";

const { server } = await import("../server.js");
const auth = await import("../auth.js");
const acc = await import("../accounting.js");
const bank = await import("../revolut.js");
let base, cookie = "", lastCode = "";
const realLog = console.log;
console.log = (...a) => { const m = String(a[0]).match(/sign-in code for "[^"]+": (\d{6})/); if (m) lastCode = m[1]; else realLog(...a); };
const raw = (method, url, body, headers = {}) => fetch(base + url, { method, redirect: "manual", headers: { "Content-Type": "application/json", "X-Forwarded-For": "10.7.0.1", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
const call = async (method, url, body) => { const r = await raw(method, url, body, { Cookie: cookie }); return { status: r.status, data: await r.json().catch(() => ({})) }; };
const fail = (m) => { throw new Error(m); };

before(async () => {
  await auth.createUser({ username: "boss", email: "b@example.com", password: "correct horse battery" });
  await new Promise((r) => server.listen(0, () => { base = `http://localhost:${server.address().port}`; r(); }));
  const s1 = await raw("POST", "/api/login", { username: "boss", password: "correct horse battery" });
  const s2 = await raw("POST", "/api/login/verify", { challenge: (await s1.json()).challenge, code: lastCode });
  cookie = s2.headers.get("set-cookie").split(";")[0];
  acc.saveSettings({ business_name: "Swift UK", business_address: "1 Test St" }, fail);
});
after(() => { console.log = realLog; server.close(); revolut.close(); });

const GBP = "11111111-1111-1111-1111-111111111111", EUR = "22222222-2222-2222-2222-222222222222", POT = "33333333-3333-3333-3333-333333333333";
const tx = (id, created_at, amount, extra = {}, legExtra = {}) => ({ id, type: "transfer", state: "completed", created_at, completed_at: created_at, legs: [{ leg_id: id + "-leg", account_id: GBP, amount, currency: "GBP", ...legExtra }], ...extra });

test("needs sign-in, and never reveals the key", async () => {
  const r = await raw("GET", "/api/bank"); assert.equal(r.status, 401);
  const s = await call("GET", "/api/bank"); assert.equal(s.status, 200);
  assert.equal(s.data.bank.configured, true);
  assert.ok(!JSON.stringify(s.data).includes("test-key-123"));
});

test("syncs completed GBP lines, matches an invoice by number, skips the rest", async () => {
  const inv = acc.issueInvoice(acc.createInvoice({ customer_name: "Mrs Patel", lines: [{ description: "Tap", qty: 1, unit_pence: 16000 }] }, fail).id, fail);
  const other = acc.issueInvoice(acc.createInvoice({ customer_name: "Mr Khan", lines: [{ description: "Boiler", qty: 1, unit_pence: 50000 }] }, fail).id, fail);
  fake.accounts = [{ id: GBP, name: "Main", balance: 1234.56, currency: "GBP", state: "active" }, { id: EUR, name: "Euro", balance: 5, currency: "EUR", state: "active" }];
  fake.txs = [
    tx("t1", "2026-12-10T09:00:00.000Z", 160, { reference: `Payment ${inv.number.toLowerCase()} thanks` }, { description: "From MRS PATEL" }),
    tx("t2", "2026-12-11T10:00:00.000Z", -45.1, { type: "card_payment", merchant: { name: "Screwfix" } }, { description: "Screwfix", fee: -0.5 }),
    tx("t3", "2026-12-11T11:00:00.000Z", 99, { reference: "no invoice mentioned" }, { description: "From SOMEONE" }),
    tx("t4", "2026-12-12T08:00:00.000Z", 10, { state: "pending" }),                                  // not settled yet
    tx("t5", "2026-12-12T09:00:00.000Z", -200, {}, { counterparty: { account_type: "self" } }),      // move to our own pot
    { id: "t6", type: "exchange", state: "completed", created_at: "2026-12-12T10:00:00.000Z", legs: [{ leg_id: "a", account_id: GBP, amount: -50, currency: "GBP" }, { leg_id: "b", account_id: EUR, amount: 58, currency: "EUR" }] },
    tx("t7", "2026-12-13T08:00:00.000Z", 499, { reference: `${inv.number} ${other.number}` }),    // names two invoices: ambiguous, leave for a human
    tx("t8", "2026-12-13T09:00:00.000Z", 700, { reference: other.number }),                        // more than the 500 owed: don't match
  ];
  const r = await call("POST", "/api/bank/sync", {});
  assert.equal(r.status, 200, JSON.stringify(r.data));
  assert.equal(calls.find((c) => c.path === "/transactions").auth, "Bearer test-key-123");
  assert.deepEqual({ added: r.data.result.added, matched: r.data.result.matched }, { added: 6, matched: 1 });   // t1, t2 (+ its fee), t3, t7, t8

  const rows = acc.listTransactions({}).reverse();
  const by = (d) => rows.find((x) => x.description.includes(d));
  assert.equal(by("MRS PATEL").amount_pence, 16000);
  assert.equal(by("MRS PATEL").invoice_id, inv.id);
  assert.equal(by("MRS PATEL").category, "sales");
  assert.equal(by("Screwfix").amount_pence, -4510);
  assert.equal(rows.find((x) => x.description.startsWith("Revolut fee")).category, "bank_charges");
  assert.equal(by("SOMEONE").invoice_id, null);
  assert.ok(rows.every((x) => x.source === "revolut"));
  assert.equal(acc.loadInvoice(inv.id).state, "paid");
  assert.equal(acc.loadInvoice(other.id).paid_pence, 0);
  assert.equal(rows.length, 6);
  assert.deepEqual(r.data.bank.accounts, [{ name: "Main", balance_pence: 123456 }]);                           // only GBP
});

test("running it again adds nothing, and picks up a payment that settles later", async () => {
  const again = await call("POST", "/api/bank/sync", {});
  assert.equal(again.data.result.added, 0);
  fake.txs.find((t) => t.id === "t4").state = "completed";
  const later = await call("POST", "/api/bank/sync", {});
  assert.equal(later.data.result.added, 1);
});

test("synced lines can be categorised but not rewritten or deleted", async () => {
  const row = acc.listTransactions({}).find((x) => x.description.includes("SOMEONE"));
  assert.equal((await call("PATCH", `/api/acc/transactions/${row.id}`, { category: "other_income" })).status, 200);
  assert.equal((await call("PATCH", `/api/acc/transactions/${row.id}`, { amount_pence: 1 })).status, 400);
  assert.equal((await call("DELETE", `/api/acc/transactions/${row.id}`)).status, 400);
});

test("pages through more than 1,000 transactions", async () => {
  fake.txs = Array.from({ length: 1500 }, (_, i) => tx("bulk" + i, new Date(Date.UTC(2026, 10, 1) + i * 60_000).toISOString(), 1 + (i % 7)));
  const before = acc.listTransactions({ from: "2000-01-01", to: "2100-01-01" }).length;
  const r = await call("POST", "/api/bank/sync", { days: 90 });
  assert.equal(r.data.result.added, 1500);
  assert.equal(acc.listTransactions({ from: "2000-01-01", to: "2100-01-01" }).length, before + 1500 > 2000 ? 2000 : before + 1500);
});

test("a bad key or a Revolut outage is reported, not hidden", async () => {
  fake.status = 401;
  let r = await call("POST", "/api/bank/sync", {});
  assert.equal(r.status, 502); assert.match(r.data.error, /rejected the API key/);
  assert.match((await call("GET", "/api/bank")).data.bank.last_error, /rejected/);
  fake.status = 429;
  r = await call("POST", "/api/bank/sync", {}); assert.match(r.data.error, /too often/);
  fake.status = 200;
  assert.equal((await call("POST", "/api/bank/sync", {})).status, 200);
  assert.equal((await call("GET", "/api/bank")).data.bank.last_error, null);
  assert.equal((await call("POST", "/api/bank/sync", { days: 5000 })).status, 400);
});

test("rowsFor ignores anything that isn't completed money in a GBP account", () => {
  const g = new Set([GBP]);
  assert.equal(bank.rowsFor(tx("x", "2026-12-01T00:00:00Z", 5, { state: "declined" }), g).rows.length, 0);
  assert.equal(bank.rowsFor(tx("x", "2026-12-01T00:00:00Z", 5, {}, { account_id: EUR }), g).rows.length, 0);
  assert.equal(bank.rowsFor(tx("x", "2026-07-01T23:30:00Z", 5), g).rows[0].date, "2026-07-02");   // 00:30 in London (BST)
});
