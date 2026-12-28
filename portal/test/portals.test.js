import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "pt-"));
Object.assign(process.env, { DB_PATH: path.join(dir, "t.db"), RESEND_API_KEY: "test", BASE_URL: "https://portal.test", CUSTOMER_HOST: "customer.test", CONTRACTOR_HOST: "contractor.test", TRUST_PROXY: "1",
  SQUARE_APPLICATION_ID: "sandbox-app", SQUARE_LOCATION_ID: "loc", SQUARE_ACCESS_TOKEN: "tok", SQUARE_ENVIRONMENT: "sandbox", GOOGLE_CLIENT_ID: "gid.apps", GOOGLE_CLIENT_SECRET: "gsecret", NOTIFY_TO: "boss@test.test" });
const real = globalThis.fetch;
let emails = [], google = {};
globalThis.fetch = async (u, o) => {
  if (String(u).includes("resend")) { emails.push(JSON.parse(o.body)); return Response.json({ id: "em" }); }
  if (String(u) === "https://oauth2.googleapis.com/token") return String(o.body).includes("code=good") ? Response.json({ id_token: "idt" }) : Response.json({ error: "invalid_grant" }, { status: 400 });
  if (String(u).startsWith("https://oauth2.googleapis.com/tokeninfo")) return Response.json(google);
  return real(u, o);
};

const { server } = await import("../server.js");
const acc = await import("../accounting.js");
const portals = await import("../portals.js");
const bookings = await import("../bookings.js");
const { db } = await import("../db.js");
const fail = (m) => { throw new Error(m); };
let base;
before(async () => { await new Promise((r) => server.listen(0, r)); base = `http://127.0.0.1:${server.address().port}`; acc.saveSettings({ business_name: "Test Co", business_address: "1 Test Street" }, fail); });
after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });

// A tiny client that keeps its own cookie, like one browser.
function browser(ip) {
  const jar = new Map();
  return async (method, url, body, type = "application/json") => {
    const cookie = [...jar].map(([k, v]) => `${k}=${v}`).join("; ");
    const r = await real(base + url, { method, redirect: "manual", headers: { "Content-Type": type, "X-Forwarded-For": ip, ...(cookie ? { Cookie: cookie } : {}) }, body: method === "GET" ? undefined : type === "application/json" ? JSON.stringify(body ?? {}) : body });
    for (const c of r.headers.getSetCookie()) { const [kv, ...rest] = c.split(";"), i = kv.indexOf("="); if (/Max-Age=0/i.test(rest.join(";"))) jar.delete(kv.slice(0, i)); else jar.set(kv.slice(0, i), kv.slice(i + 1)); }
    return r;
  };
}
const codeFor = (to) => { const e = emails.filter((m) => [].concat(m.to).includes(to)).at(-1); return e.text.match(/\b(\d{6})\b/)[1]; };
async function signIn(b, role, email) {
  const { challenge } = await (await b("POST", `/api/p/${role}/login`, { email })).json();
  const r = await b("POST", `/api/p/${role}/verify`, { challenge, code: codeFor(email) });
  assert.equal(r.status, 200);
}
const PDF = Buffer.from("%PDF-1.4\n% test report\n%%EOF");
let jobId, contractorId;

test("setup: a job assigned to a contractor, with a price", () => {
  contractorId = portals.addContractor({ name: "Sam Fixer", email: "sam@trade.test" }, fail).id;
  jobId = Number(db.prepare("INSERT INTO jobs (title, customer_name, customer_email, address, contractor_id, price_pence, status) VALUES (?,?,?,?,?,?,?)")
    .run("Damp inspection", "Jo Example", "Jo@Example.org", "12 High Street, Manchester M1 1AE", contractorId, 18000, "booked").lastInsertRowid);
  db.prepare("INSERT INTO jobs (title, customer_email, address) VALUES ('Someone else', 'other@example.org', '9 Far Road')").run();
  db.prepare("INSERT INTO tasks (job_id, title) VALUES (?, 'Check loft')").run(jobId);
});

test("signed out, the portals show nothing; the sign-in code never appears in the email subject", async () => {
  const b = browser("10.0.0.1");
  assert.equal((await b("GET", "/api/p/customer/home")).status, 401);
  emails = [];
  await b("POST", "/api/p/customer/login", { email: "jo@example.org" });
  assert.ok(!/\d{6}/.test(emails[0].subject));
});

test("an unknown contractor email gets the same answer but no code", async () => {
  const b = browser("10.0.0.2"); emails = [];
  const r = await b("POST", "/api/p/contractor/login", { email: "nobody@trade.test" });
  assert.equal(r.status, 200); assert.ok((await r.json()).challenge);
  assert.equal(emails.length, 0);
});

test("a wrong code doesn't sign in", async () => {
  const b = browser("10.0.0.3");
  const { challenge } = await (await b("POST", "/api/p/customer/login", { email: "jo@example.org" })).json();
  assert.equal((await b("POST", "/api/p/customer/verify", { challenge, code: "000000" === codeFor("jo@example.org") ? "111111" : "000000" })).status, 401);
  assert.equal((await b("GET", "/api/p/customer/home")).status, 401);
});

test("a customer session can't be used on the contractor portal", async () => {
  const b = browser("10.0.0.4");
  await signIn(b, "customer", "sam@trade.test"); // same email, but a customer account
  assert.equal((await b("GET", "/api/p/contractor/home")).status, 401);
});

test("the contractor sees only their job, posts progress and uploads the report", async () => {
  const k = browser("10.0.0.5");
  await signIn(k, "contractor", "sam@trade.test");
  const home = await (await k("GET", "/api/p/contractor/home")).json();
  assert.deepEqual(home.jobs.map((j) => j.id), [jobId]);
  const [task] = home.jobs[0].tasks;
  assert.equal((await k("PATCH", `/api/p/contractor/jobs/${jobId}`, { status: "in_progress" })).status, 200);
  assert.equal((await k("PATCH", `/api/p/contractor/jobs/${jobId}`, { task_id: task.id, done: true })).status, 200);
  assert.equal((await k("PATCH", `/api/p/contractor/jobs/${jobId}`, { note: "Loft checked, all dry." })).status, 200);
  assert.equal((await k("PATCH", `/api/p/contractor/jobs/${jobId}`, { status: "done" })).status, 400, "only the report finishes a job");
  const other = db.prepare("SELECT id FROM jobs WHERE title = 'Someone else'").get().id;
  assert.equal((await k("PATCH", `/api/p/contractor/jobs/${other}`, { note: "x" })).status, 404);

  const up = (q, body = PDF) => k("POST", `/api/p/contractor/jobs/${jobId}/report?${q}`, body, "application/pdf");
  assert.equal((await up("filename=r.pdf&address=9%20Far")).status, 400, "wrong address is refused");
  assert.equal((await up("filename=r.pdf&address=12%20High", Buffer.from("not a pdf"))).status, 400);
  assert.equal(acc.listInvoices().length, 0);

  emails = [];
  const r = await (await up("filename=Damp%20report.pdf&address=12%20high%20st")).json();
  assert.equal(r.invoiced, true);
  assert.equal(r.job.status, "done");
  const [inv] = acc.listInvoices();
  assert.equal(inv.status, "issued"); assert.equal(inv.total_pence, 18000); assert.equal(inv.job_id, jobId);
  assert.ok(bookings.payable(inv), "the customer can pay it by card");
  assert.ok(emails.some((e) => [].concat(e.to).includes("Jo@Example.org") && /Report ready/.test(e.subject)));
  // Uploading again doesn't invoice twice (and the job is already finished).
  assert.equal((await up("filename=again.pdf&address=12%20High")).status, 200);
  assert.equal(acc.listInvoices().length, 1);
});

test("the customer sees their job's progress, report and invoice, and nobody else's", async () => {
  const c = browser("10.0.0.6");
  await signIn(c, "customer", "jo@example.org");
  const d = await (await c("GET", "/api/p/customer/home")).json();
  assert.deepEqual(d.jobs.map((j) => j.id), [jobId]);
  const j = d.jobs[0];
  assert.equal(j.stage, "Complete"); assert.equal(j.contractor, "Sam Fixer");
  assert.ok(j.updates.some((u) => u.text === "Loft checked, all dry."));
  assert.equal(d.invoices.length, 1); assert.equal(d.owed_pence, 18000);
  assert.ok(!("customer_phone" in j));
  const file = await c("GET", `/api/p/customer/files/${j.files.at(-1).id}`);
  assert.equal(file.status, 200); assert.equal(Buffer.from(await file.arrayBuffer()).toString("latin1").slice(0, 5), "%PDF-");

  const o = browser("10.0.0.7");
  await signIn(o, "customer", "other@example.org");
  const od = await (await o("GET", "/api/p/customer/home")).json();
  assert.equal(od.invoices.length, 0);
  assert.equal((await o("GET", `/api/p/customer/files/${j.files[0].id}`)).status, 404);
});

test("each portal host serves only its own page and API", async () => {
  const http = await import("node:http");
  const get = (host, url) => new Promise((ok, no) => http.get(base + url, { headers: { Host: host } }, (r) => {
    let t = ""; r.on("data", (c) => (t += c)); r.on("end", () => ok({ status: r.statusCode, text: async () => t }));
  }).on("error", no));
  const page = await get("customer.test", "/");
  assert.equal(page.status, 200); assert.match(await page.text(), /data-role="customer"/);
  assert.equal((await get("customer.test", "/api/board")).status, 404);
  assert.equal((await get("customer.test", "/api/p/contractor/home")).status, 404);
  assert.match(await (await get("contractor.test", "/")).text(), /data-role="contractor"/);
  // Through the Cloudflare Worker: the host arrives in X-Portal-Host.
  const viaWorker = await new Promise((ok) => http.get(base + "/api/board", { headers: { "X-Portal-Host": "contractor.test" } }, (r) => { r.resume(); ok(r.statusCode); }));
  assert.equal(viaWorker, 404, "the admin API isn't reachable through the contractor address");
  const old = await real(base + "/contractor", { redirect: "manual" });
  assert.equal(old.status, 301); assert.equal(old.headers.get("location"), "https://contractor.test/");
});

test("a contractor signs up, waits for approval, and only then can be given work", async () => {
  const k = browser("10.0.1.1"); emails = [];
  const { challenge } = await (await k("POST", "/api/p/contractor/signup", { name: "New Trade Ltd", phone: "07700 900456", email: "new@trade.test", trade: "Plumber" })).json();
  assert.ok(emails.some((e) => /New contractor sign-up/.test(e.subject)), "you're alerted");
  assert.equal((await k("POST", "/api/p/contractor/verify", { challenge, code: codeFor("new@trade.test") })).status, 200);
  const home = await (await k("GET", "/api/p/contractor/home")).json();
  assert.equal(home.pending, true); assert.equal(home.jobs.length, 0);
  const id = db.prepare("SELECT id FROM portal_accounts WHERE email = 'new@trade.test'").get().id;
  assert.equal(portals.account(id).approved, 0);
  portals.approveContractor(id);
  db.prepare("UPDATE jobs SET contractor_id = ? WHERE title = 'Someone else'").run(id);
  const after = await (await k("GET", "/api/p/contractor/home")).json();
  assert.equal(after.pending, undefined); assert.equal(after.jobs.length, 1);
});

test("signing up with an email that already has an account changes nothing", async () => {
  const k = browser("10.0.1.2");
  assert.equal((await k("POST", "/api/p/contractor/signup", { name: "Impostor", phone: "07700 900999", email: "sam@trade.test" })).status, 200);
  assert.equal(portals.account(portals.contractors().find((c) => c.email === "sam@trade.test").id).name, "Sam Fixer");
});

test("Google sign-in: checks the state, makes a pending contractor, and signs them in", async () => {
  const k = browser("10.0.1.3");
  const start = await k("GET", "/api/p/contractor/google");
  assert.equal(start.status, 302);
  const to = new URL(start.headers.get("location"));
  assert.equal(to.host, "accounts.google.com");
  const state = to.searchParams.get("state");
  // A callback with someone else's state is refused.
  const bad = browser("10.0.1.4");
  assert.match((await bad("GET", `/api/p/contractor/google/callback?code=good&state=${state}`)).headers.get("location"), /signin=failed/);
  google = { aud: "other-app", iss: "https://accounts.google.com", email: "g@trade.test", email_verified: "true", name: "Gee Builder" };
  assert.match((await k("GET", `/api/p/contractor/google/callback?code=good&state=${state}`)).headers.get("location"), /signin=failed/, "a token for another app is refused");
  const st2 = new URL((await k("GET", "/api/p/contractor/google")).headers.get("location")).searchParams.get("state");
  google = { aud: "gid.apps", iss: "https://accounts.google.com", email: "G@Trade.test", email_verified: "true", name: "Gee Builder" };
  const back = await k("GET", `/api/p/contractor/google/callback?code=good&state=${st2}`);
  assert.equal(back.headers.get("location"), "/contractor");
  const home = await (await k("GET", "/api/p/contractor/home")).json();
  assert.equal(home.pending, true); assert.equal(home.me.email, "g@trade.test");
});

test("calendar: a contractor's feed shows only their dated jobs; links can be replaced; the admin feed shows all", async () => {
  const k = browser("10.0.2.1");
  await signIn(k, "contractor", "sam@trade.test");
  db.prepare("UPDATE jobs SET due_date = ?, description = 'Bring ladder; side gate, code 12' WHERE id = ?").run(new Date(Date.now() + 5 * 864e5).toISOString().slice(0, 10), jobId);
  db.prepare("UPDATE jobs SET due_date = ? WHERE title = 'Someone else'").run(new Date(Date.now() + 6 * 864e5).toISOString().slice(0, 10));
  const l = await (await k("POST", "/api/p/contractor/calendar")).json();
  assert.match(l.url, /^https:\/\/contractor\.test\/cal\/k\d+\.[\w-]+\.ics$/);
  assert.match(l.google, /^https:\/\/calendar\.google\.com\/calendar\/r\?cid=webcal/);
  const path = new URL(l.url).pathname, ics = await (await real(base + path)).text();
  assert.match(ics, /^BEGIN:VCALENDAR\r\n/); assert.equal((ics.match(/BEGIN:VEVENT/g) || []).length, 1);
  const flat = ics.replace(/\r\n /g, "");
  assert.match(flat, /SUMMARY:✓ Damp inspection – 12 High Street/); assert.match(flat, /side gate\\, code 12/); assert.match(flat, /DTSTAMP:\d{8}T\d{6}Z\r\n/);
  assert.ok(ics.split("\r\n").every((line) => Buffer.byteLength(line) <= 75), "lines are folded");
  // A new link stops the old one.
  await k("POST", "/api/p/contractor/calendar");
  assert.equal((await real(base + path)).status, 404);
  assert.equal((await real(base + "/cal/k1.aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.ics")).status, 404);
  // A pending contractor gets no link.
  const p = browser("10.0.2.2"); await signIn(p, "contractor", "g@trade.test");
  assert.equal((await p("POST", "/api/p/contractor/calendar")).status, 403);
  // Admin feed (signed in as admin through the API needs a session; use the module directly).
  const cal = await import("../calendar.js");
  const all = cal.feed(cal.resetAdmin(), { calName: "All", portalLink: "https://portal.test", host: "portal.test" });
  assert.match(all, /SUMMARY:Someone else/); assert.match(all, /SUMMARY:✓ Damp inspection/); assert.match(all, /Contractor: (New Trade Ltd|Sam Fixer)/);
});

test("the admin board shows each job's contractor and whether the report is in", async () => {
  const auth = await import("../auth.js");
  await auth.createUser({ username: "boss", email: "boss@test.test", password: "a-long-password-1" });
  const { id } = auth.startChallenge(auth.findUser("boss").id);
  const token = auth.createSession(auth.findUser("boss").id); assert.ok(id);
  const r = await (await real(base + "/api/board", { headers: { Cookie: `jb_session=${token}` } })).json();
  const j = r.jobs.find((x) => x.id === jobId);
  assert.equal(j.contractor_name, "Sam Fixer"); assert.ok(j.report_files >= 1); assert.ok(j.last_update);
});
