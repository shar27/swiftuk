import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bk-"));
Object.assign(process.env, { DB_PATH: path.join(dir, "t.db"), LEADS_SECRET: "test-secret-0123456789", RESEND_API_KEY: "test", BASE_URL: "https://portal.test",
  SQUARE_APPLICATION_ID: "sandbox-app", SQUARE_LOCATION_ID: "loc", SQUARE_ACCESS_TOKEN: "tok", SQUARE_ENVIRONMENT: "sandbox" });
const real = globalThis.fetch;
let charges = [], emails = [], decline = false;
globalThis.fetch = async (u, o) => {
  if (String(u).includes("squareup")) {
    charges.push({ u: String(u), body: JSON.parse(o.body) });
    return decline ? Response.json({ errors: [{ code: "CARD_DECLINED" }] }, { status: 400 }) : Response.json({ payment: { id: "pay_" + charges.length, status: "COMPLETED" } });
  }
  if (String(u).includes("resend")) { emails.push(JSON.parse(o.body)); return Response.json({ id: "em" }); }
  return real(u, o);
};

const { server } = await import("../server.js");
const acc = await import("../accounting.js");
const bookings = await import("../bookings.js");
const { db } = await import("../db.js");
const fail = (m) => { throw new Error(m); };
let base;
before(async () => { await new Promise((r) => server.listen(0, r)); base = `http://127.0.0.1:${server.address().port}`; acc.saveSettings({ business_name: "Test Co", business_address: "1 Test Street" }, fail); });
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString("en-CA", { timeZone: "Europe/London" });
const good = (over = {}) => ({ key: crypto.randomUUID(), source_id: "cnon:ok", name: "Jo Example", email: "jo@example.org", phone: "07700 900123", address: "1 Example Road, Manchester",
  postcode: "m1 1ae", frequency: "weekly", first_date: day(10), key_method: "lockbox", key_details: "By the back door, code 4821", site: "example.test", ...over });
const post = (body, ip = "1.1.1.1", auth = "Bearer test-secret-0123456789") => real(`${base}/api/public/booking`, { method: "POST", headers: { "Content-Type": "application/json", Authorization: auth, "X-Visitor-IP": ip }, body: JSON.stringify(body) });

test("only the website can use the booking API", async () => {
  assert.equal((await post(good(), "9.9.9.9", "Bearer wrong")).status, 401);
  assert.equal(charges.length, 0);
});
test("bad details are refused before any card is charged", async () => {
  let i = 0;
  for (const bad of [{ postcode: "BS1 4DJ" }, { first_date: day(1) }, { frequency: "daily" }, { key_method: "lockbox", key_details: "" }, { email: "no" }])
    assert.equal((await post(good(bad), `2.0.0.${i++}`)).status, 400);
  assert.equal(charges.length, 0);
});
test("a declined card leaves no booking or invoice", async () => {
  decline = true;
  assert.equal((await post(good(), "3.3.3.3")).status, 402);
  decline = false;
  assert.equal(db.prepare("SELECT COUNT(*) n FROM bookings").get().n, 0);
  assert.equal(acc.listInvoices().length, 0);
});
test("a booking charges £140 once, makes a paid invoice and emails confirmation and receipt", async () => {
  charges = []; emails = [];
  const body = good({ amount: 1 });
  const first = await (await post(body, "4.4.4.4")).json(), again = await (await post(body, "4.4.4.4")).json();
  assert.equal(first.reference, again.reference);
  assert.equal(charges.length, 1); assert.equal(charges[0].body.amount_money.amount, 14000); assert.ok(charges[0].u.includes("squareupsandbox"));
  const [inv] = acc.listInvoices(); assert.equal(inv.state, "paid");
  const mine = emails.filter((e) => e.to.includes("jo@example.org"));
  assert.equal(mine.length, 2); assert.ok(mine.every((e) => !(e.text + e.html).includes("4821")), "lock box code is never emailed");
});
test("repeat visits are invoiced once, a week ahead, and can be paid and cancelled", async () => {
  emails = []; charges = [];
  assert.equal(await bookings.runDue(fail, day(0)), 0);
  assert.equal(await bookings.runDue(fail, day(10)), 1); // second visit is day 17
  assert.equal(await bookings.runDue(fail, day(10)), 0);
  const inv = acc.listInvoices().find((i) => i.state !== "paid");
  assert.ok(emails.at(-1).text.includes(`https://portal.test/i/${inv.token}`));
  const page = await real(`${base}/i/${inv.token}`); assert.ok((await page.text()).includes('id="pay-card"')); assert.ok(page.headers.get("content-security-policy").includes("squarecdn"));
  const pay = await real(`${base}/api/public/invoices/${inv.token}/pay`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ source_id: "cnon:ok", key: crypto.randomUUID() }) });
  assert.equal(pay.status, 200); assert.equal(acc.loadInvoice(inv.id).state, "paid");
  const paidPage = await (await real(`${base}/i/${inv.token}`)).text(); assert.ok(!paidPage.includes("squarecdn"));
  const { token } = db.prepare("SELECT token FROM bookings").get();
  await real(`${base}/b/${token}`); assert.equal(db.prepare("SELECT status FROM bookings").get().status, "active", "opening the link doesn't cancel");
  await real(`${base}/b/${token}`, { method: "POST" });
  assert.equal(await bookings.runDue(fail, day(60)), 0);
});
test("monthly dates keep the day, or use the month's last day", () => {
  assert.equal(bookings.visitDate("2027-01-31", "monthly", 1), "2027-02-28");
  assert.equal(bookings.visitDate("2027-01-31", "monthly", 2), "2027-03-31");
});
