import { test, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

process.env.DB_PATH = ":memory:";
const today = new Date().toISOString(), day = today.slice(0, 10);
const fake = { payments: [], refunds: [], payouts: [], entries: {} };
const api = http.createServer((req, res) => {
  const p = new URL(req.url, "http://x").pathname, entry = /^\/v2\/payouts\/(\w+)\/payout-entries$/.exec(p);
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(p === "/v2/locations" ? { locations: [{ id: "L1" }] } : entry ? { payout_entries: fake.entries[entry[1]] } : { [p.split("/")[2]]: fake[p.split("/")[2]] }));
});
await new Promise((r) => api.listen(0, r));
Object.assign(process.env, { SQUARE_API_BASE: `http://localhost:${api.address().port}`, SQUARE_ACCESS_TOKEN: "t" });
after(() => api.close());
const sq = await import("../square-sync.js");
const acc = await import("../accounting.js");
const { db } = await import("../db.js");
const fail = (m) => { throw new Error(m); };
const money = (amount) => ({ amount, currency: "GBP" });
const pay = (id, amount, fee, at = today) => ({ id, status: "COMPLETED", created_at: at, amount_money: money(amount), processing_fee: [{ amount_money: money(fee) }] });

test("Square payments are counted once: sale, fee, and the bank deposit as a transfer; old ones are only shown", async () => {
  const bankLine = db.prepare("INSERT INTO transactions (date, description, amount_pence, category) VALUES (?,?,?,?)");
  bankLine.run(day, "SQUAREUP LTD", 9825, "");
  bankLine.run("2020-01-05", "Squareup old", 500, "sales");
  fake.payments = [pay("P1", 10000, 175), pay("OLD", 500, 9, "2020-01-03T10:00:00Z")];
  fake.payouts = [{ id: "PO1", created_at: today, arrival_date: day, amount_money: money(9825) }];
  fake.entries = { PO1: [{ type_charge_details: { payment_id: "P1" } }] };
  assert.deepEqual(await sq.sync(), { added: 2, transfers: 1 });
  assert.deepEqual(await sq.sync(), { added: 0, transfers: 0 }, "running again adds nothing");
  let r = acc.report(day, day, fail);
  assert.equal(r.income.total, 10000); assert.equal(r.expenses.total, 175); assert.equal(r.cash.in, 10000);
  assert.equal(sq.status().payments.length, 2);
  assert.equal(acc.report("2020-01-01", "2020-12-31", fail).income.total, 500, "history is unchanged");
  fake.refunds = [{ id: "R1", payment_id: "P1", status: "COMPLETED", created_at: today, amount_money: money(4000) }];
  await sq.sync();
  assert.equal(acc.report(day, day, fail).income.total, 6000);
});

test("a payment already recorded against an invoice by the portal only adds Square's fee", async () => {
  db.prepare("INSERT INTO transactions (date, description, amount_pence, category) VALUES (?, 'Payment for INV-1 (A), Square PORTAL1', 3000, 'sales')").run(day);
  fake.payments = [pay("PORTAL1", 3000, 50)]; fake.refunds = []; fake.payouts = [];
  assert.equal((await sq.sync()).added, 1);
});
