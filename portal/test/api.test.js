import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";

// Isolated: in-memory DB, no real email (key blank).
process.env.DB_PATH = ":memory:";
process.env.RESEND_API_KEY = "";
process.env.NOTIFY_TO = "owner@example.com";
// A stand-in for the built React app (web/dist), so these tests don't depend on running the front-end build.
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
const dist = fs.mkdtempSync(path.join(os.tmpdir(), "portal-dist-"));
fs.mkdirSync(path.join(dist, "assets"));
fs.writeFileSync(path.join(dist, "index.html"), '<!doctype html><meta name="base" content="__BASE__"><div id="root"></div>');
fs.writeFileSync(path.join(dist, "assets", "app-abc123.js"), "console.log(1)");
process.env.WEB_DIST = dist;
process.env.TRUST_PROXY = "1"; // lets each test act as a different client IP so the rate limiter does not leak between tests

const { server } = await import("../server.js");
const auth = await import("../auth.js");
let base, cookie = "", ip = "";
let n = 0; beforeEach(() => { ip = `10.1.0.${++n}`; });

// With no Resend key the server prints the code to the console. Capture it, as a person would read it from their inbox.
let lastCode = "";
const realLog = console.log;
console.log = (...a) => { const m = String(a[0]).match(/sign-in code for "[^"]+": (\d{6})/); if (m) lastCode = m[1]; else realLog(...a); };

before(async () => {
  await auth.createUser({ username: "Shar", email: "shar@example.com", password: "correct horse battery" });
  await new Promise((r) => server.listen(0, () => { base = `http://localhost:${server.address().port}`; r(); }));
});
after(() => { console.log = realLog; server.close(); });

async function raw(method, url, body, headers = {}) {
  return fetch(base + url, { method, redirect: "manual", headers: { "Content-Type": "application/json", "X-Forwarded-For": ip, ...headers }, body: method === "GET" ? undefined : JSON.stringify(body ?? {}) });
}
async function call(method, url, body, { auth = true } = {}) {
  const r = await raw(method, url, body, auth && cookie ? { Cookie: cookie } : {});
  return { status: r.status, data: await r.json().catch(() => ({})), headers: r.headers };
}
async function step1() { return call("POST", "/api/login", { username: "shar", password: "correct horse battery" }, { auth: false }); }
async function signIn() {
  const s1 = await step1(); const s2 = await call("POST", "/api/login/verify", { challenge: s1.data.challenge, code: lastCode }, { auth: false });
  cookie = s2.headers.get("set-cookie").split(";")[0]; return s2;
}

test("app and API are locked until sign-in; / redirects to /login", async () => {
  assert.equal((await call("GET", "/api/board", null, { auth: false })).status, 401);
  assert.equal((await call("POST", "/api/jobs", { title: "x" }, { auth: false })).status, 401);
  const r = await raw("GET", "/"); assert.equal(r.status, 302); assert.equal(r.headers.get("location"), "/login");
  assert.equal((await raw("GET", "/inspections")).status, 302);
  const login = await raw("GET", "/login"); assert.equal(login.status, 200);
  assert.match(await login.text(), /<meta name="base" content="">/);                   // the shell, with BASE filled in
  const asset = await raw("GET", "/assets/app-abc123.js"); assert.equal(asset.status, 200);
  assert.match(asset.headers.get("cache-control"), /immutable/); assert.match(asset.headers.get("content-type"), /javascript/);
  assert.equal((await raw("GET", "/assets/missing.js")).status, 404);
  assert.equal((await raw("GET", "/assets/..%2Fserver.js")).status, 404);              // no way out of the assets folder
  assert.equal((await raw("GET", "/app.js")).status, 404);
});

test("passwords are stored hashed, never in plain text", async () => {
  const { db } = await import("../db.js");
  const row = db.prepare("SELECT password_hash FROM users").get();
  assert.match(row.password_hash, /^scrypt\$/); assert.ok(!row.password_hash.includes("correct horse"));
});

test("wrong password / unknown user give the same generic error, and no session", async () => {
  const a = await call("POST", "/api/login", { username: "shar", password: "nope-nope-nope" }, { auth: false });
  const b = await call("POST", "/api/login", { username: "ghost", password: "nope-nope-nope" }, { auth: false });
  assert.equal(a.status, 401); assert.equal(b.status, 401); assert.equal(a.data.error, b.data.error);
  assert.equal(a.headers.get("set-cookie"), null);
});

test("correct password alone does NOT sign you in: it emails a code and returns a masked address", async () => {
  lastCode = ""; const s1 = await step1();
  assert.equal(s1.status, 200); assert.ok(s1.data.challenge); assert.match(s1.data.emailHint, /^s\*+@e\*+\.com$/);
  assert.equal(s1.headers.get("set-cookie"), null);
  assert.match(lastCode, /^\d{6}$/);
  assert.equal((await call("GET", "/api/board", null, { auth: false })).status, 401);
});

test("wrong code is rejected; after 5 wrong tries the challenge is dead even for the right code", async () => {
  lastCode = ""; const s1 = await step1(); const good = lastCode, bad = good === "000000" ? "111111" : "000000";
  for (let i = 0; i < 4; i++) { const r = await call("POST", "/api/login/verify", { challenge: s1.data.challenge, code: bad }, { auth: false }); assert.equal(r.status, 401); assert.ok(!r.data.restart); }
  const fifth = await call("POST", "/api/login/verify", { challenge: s1.data.challenge, code: bad }, { auth: false });
  assert.equal(fifth.status, 401); assert.equal(fifth.data.restart, true);
  ip = "10.9.9.9"; // fresh client, so we test the challenge itself and not the IP lockout
  const after = await call("POST", "/api/login/verify", { challenge: s1.data.challenge, code: good }, { auth: false });
  assert.equal(after.status, 401); assert.equal(after.headers.get("set-cookie"), null);
});

test("a code is single-use and tied to its own challenge", async () => {
  lastCode = ""; const s1 = await step1(); const code = lastCode;
  const other = await step1(); // newer challenge replaces the old one
  assert.equal((await call("POST", "/api/login/verify", { challenge: s1.data.challenge, code }, { auth: false })).status, 401);
  lastCode = ""; const s3 = await step1(); const c3 = lastCode;
  assert.equal((await call("POST", "/api/login/verify", { challenge: s3.data.challenge, code: c3 }, { auth: false })).status, 200);
  assert.equal((await call("POST", "/api/login/verify", { challenge: s3.data.challenge, code: c3 }, { auth: false })).status, 401); // replay
  void other;
});

test("resend: respects cooldown", async () => {
  const s1 = await step1();
  const r = await call("POST", "/api/login/resend", { challenge: s1.data.challenge }, { auth: false });
  assert.equal(r.status, 429); assert.match(r.data.error, /wait/i);
});

test("full sign-in: password + emailed code gives an HttpOnly SameSite=Strict session", async () => {
  lastCode = ""; const s1 = await step1();
  const s2 = await call("POST", "/api/login/verify", { challenge: s1.data.challenge, code: lastCode }, { auth: false });
  assert.equal(s2.status, 200);
  const sc = s2.headers.get("set-cookie"); assert.match(sc, /HttpOnly/); assert.match(sc, /SameSite=Strict/);
  cookie = sc.split(";")[0];
  const me = await call("GET", "/api/me"); assert.deepEqual([me.data.authenticated, me.data.username], [true, "Shar"]);
  assert.equal((await raw("GET", "/", null, { Cookie: cookie })).status, 200);
  assert.equal((await raw("GET", "/login", null, { Cookie: cookie })).status, 302); // already signed in
});

test("forged session cookie rejected", async () => {
  assert.equal((await raw("GET", "/api/board", null, { Cookie: "jb_session=not-a-real-token" })).status, 401);
});

test("non-JSON writes refused (CSRF defence)", async () => {
  const r = await fetch(base + "/api/jobs", { method: "POST", headers: { Cookie: cookie, "Content-Type": "text/plain", "X-Forwarded-For": ip }, body: "{}" });
  assert.equal(r.status, 415);
});

let jobId;
test("jobs: validation, create, tasks, move, ordering", async () => {
  assert.equal((await call("POST", "/api/jobs", { title: "" })).status, 400);
  assert.equal((await call("POST", "/api/jobs", { title: "t", customer_email: "nope" })).status, 400);
  assert.equal((await call("POST", "/api/jobs", { title: "t", due_date: "tomorrow" })).status, 400);
  const r = await call("POST", "/api/jobs", { title: "Fix tap", customer_name: "Sam", customer_email: "sam@example.com", priority: "high", due_date: "2030-01-31" });
  assert.equal(r.status, 201); assert.equal(r.data.status, "new"); jobId = r.data.id;
  const t = await call("POST", `/api/jobs/${jobId}/tasks`, { title: "Buy washer" });
  assert.equal(t.status, 201);
  assert.equal((await call("PATCH", `/api/tasks/${t.data.id}`, { done: true })).data.done, true);
  const b2 = (await call("POST", "/api/jobs", { title: "Second" })).data.id;
  await call("POST", `/api/jobs/${jobId}/move`, { status: "booked", index: 0 });
  await call("POST", `/api/jobs/${b2}/move`, { status: "booked", index: 0 });
  assert.deepEqual((await call("GET", "/api/board")).data.jobs.filter((j) => j.status === "booked").map((j) => j.id), [b2, jobId]);
  assert.equal((await call("POST", `/api/jobs/${jobId}/move`, { status: "bogus" })).status, 400);
});

test("job emails are logged as skipped without a Resend key; OTP code never appears in the email log", async () => {
  await new Promise((r) => setTimeout(r, 100));
  const kinds = (await call("GET", `/api/jobs/${jobId}/emails`)).data.map((l) => l.kind);
  for (const k of ["job_created", "job_moved", "task_added", "task_completed"]) assert.ok(kinds.includes(k), "missing " + k);
  const { db } = await import("../db.js");
  const otp = db.prepare("SELECT subject, detail FROM emails WHERE kind = 'login_otp'").all();
  assert.ok(otp.length > 0); assert.ok(otp.every((o) => !/\d{6}/.test(o.subject + o.detail)));
  const r = await call("POST", `/api/jobs/${jobId}/email`, { message: "Hello Sam" });
  assert.equal(r.status, 502); assert.equal(r.data.status, "skipped");
});

test("security headers; no path traversal; secrets not served", async () => {
  const r = await fetch(base + "/login"); assert.match(r.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.equal((await fetch(base + "/../server.js")).status, 404);
  assert.equal((await fetch(base + "/.env")).status, 404);
});

test("sign out revokes the session server-side (old cookie stops working)", async () => {
  const old = cookie;
  assert.equal((await call("POST", "/api/logout")).status, 200);
  assert.equal((await raw("GET", "/api/board", null, { Cookie: old })).status, 401);
});

test("changing a password signs the user out everywhere", async () => {
  await signIn(); const old = cookie;
  await auth.setPassword("Shar", "a brand new passphrase");
  assert.equal((await raw("GET", "/api/board", null, { Cookie: old })).status, 401);
  const bad = await step1(); assert.equal(bad.status, 401);
  const ok = await call("POST", "/api/login", { username: "shar", password: "a brand new passphrase" }, { auth: false }); assert.equal(ok.status, 200);
});

test("too many failed passwords locks the account/IP for a while", async () => {
  for (let i = 0; i < 5; i++) await call("POST", "/api/login", { username: "locktest", password: "wrongwrongwrong" }, { auth: false });
  const r = await call("POST", "/api/login", { username: "locktest", password: "wrongwrongwrong" }, { auth: false });
  assert.equal(r.status, 429);
});
