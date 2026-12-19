import { test, before, after } from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
process.env.TRUST_PROXY = "1";
process.env.RESEND_API_KEY = "re_test";
process.env.FROM_EMAIL = "Property Inspections UK <hello@mail.example.test>";
process.env.OUTREACH_FROM = "Property Inspections UK <hello@mail.example.test>";
process.env.OUTREACH_REPLY_TO = "boss@example.test";
process.env.BASE_URL = "https://admin.example.test";
process.env.OUTREACH_DAILY_LIMIT = "2";
process.env.NODE_ENV = "test";
delete process.env.ANTHROPIC_API_KEY;

const { server } = await import("../server.js");
const auth = await import("../auth.js");
const assist = await import("../assist.js");
const outreach = await import("../outreach.js");
const { db } = await import("../db.js");
let base, cookie = "", lastCode = "";
const realLog = console.log;
console.log = (...a) => { const m = String(a[0]).match(/sign-in code for "[^"]+": (\d{6})/); if (m) lastCode = m[1]; else if (!String(a[0]).includes("[no email service]")) realLog(...a); };
const raw = (method, url, body, headers = {}) => fetch(base + url, { method, redirect: "manual", headers: { "Content-Type": "application/json", "X-Forwarded-For": "10.7.0.1", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
const call = async (method, url, body) => { const r = await raw(method, url, body, { Cookie: cookie }); return { status: r.status, data: await r.json().catch(() => ({})) }; };

// Capture what would be emailed instead of calling Resend.
const sent = []; const realFetch = globalThis.fetch;
before(async () => {
  globalThis.fetch = async (u, o) => {
    if (String(u).startsWith("https://api.resend.com")) {
      const m = JSON.parse(o.body), code = /sign-in code is (\d{6})/.exec(m.text || "");
      if (code) lastCode = code[1]; else sent.push(m);               // login codes are captured, everything else counts as sent
      return { ok: true, status: 200, json: async () => ({ id: "em_1" }) };
    }
    return realFetch(u, o);
  };
  await auth.createUser({ username: "boss", email: "b@example.com", password: "correct horse battery" });
  await new Promise((r) => server.listen(0, () => { base = `http://localhost:${server.address().port}`; r(); }));
  const s1 = await raw("POST", "/api/login", { username: "boss", password: "correct horse battery" });
  const s2 = await raw("POST", "/api/login/verify", { challenge: (await s1.json()).challenge, code: lastCode });
  cookie = s2.headers.get("set-cookie").split(";")[0];
});
after(() => { console.log = realLog; globalThis.fetch = realFetch; assist.useClientForTests(null); server.close(); });

const draftAi = { messages: { create: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ subject: "Inspection reports for Hart & Co", body: "Hi Priya,\n\nWe do photo-led inspection reports for letting agents across the UK. Could I send you a free sample?" }) }] }) } };

test("prospects: only business emails, no duplicates", async () => {
  const r = (await call("POST", "/api/outreach/prospects", { rows: [
    { company: "Hart & Co Lettings", name: "Priya Shah", email: "priya@hartco.example", website: "hartco.example", note: "Independent letting agent, 300 properties" },
    { company: "Sole trader", email: "bob@gmail.com" },
    { company: "No email" },
    { company: "Hart again", email: "PRIYA@hartco.example" },
    { company: "Beta Solicitors", name: "Sam", email: "sam@beta-law.example" },
    { company: "Gamma Homes", name: "Gail", email: "gail@gamma.example" },
  ] })).data;
  assert.equal(r.added, 3); assert.equal(r.skipped.length, 3);
  assert.match(JSON.stringify(r.skipped), /personal email/); assert.match(JSON.stringify(r.skipped), /already in your list/);
  assert.equal((await call("GET", "/api/leads?kind=outreach")).data.leads.length, 3);
  assert.equal((await call("GET", "/api/leads?kind=inbound")).data.leads.length, 0);
});

test("draft, edit, approve and send; the email carries identity and an unsubscribe link", async () => {
  const id = (await call("GET", "/api/leads?kind=outreach&q=Hart")).data.leads[0].id;
  assert.equal((await call("POST", `/api/outreach/${id}/draft`, {})).status, 400);             // no AI configured
  assist.useClientForTests(draftAi);
  const d = (await call("POST", `/api/outreach/${id}/draft`, {})).data.lead;
  assert.equal(d.o_state, "drafted"); assert.match(d.o_body, /free sample/);
  assert.equal((await call("PUT", `/api/outreach/${id}/draft`, { subject: "", body: "x" })).status, 400);
  await call("PUT", `/api/outreach/${id}/draft`, { subject: "Inspection reports for Hart & Co", body: d.o_body + "\n\nThanks" });
  assert.equal(sent.length, 0);                                                                // nothing goes out until you press send
  const s = (await call("POST", `/api/outreach/${id}/send`, {})).data.lead;
  assert.equal(s.o_state, "active"); assert.equal(s.o_step, 1); assert.equal(s.status, "lead"); assert.ok(s.o_next);            // emailed but no reply: still a lead
  assert.equal(sent.length, 1);
  const m = sent[0];
  assert.deepEqual(m.to, ["priya@hartco.example"]); assert.equal(m.reply_to, "boss@example.test");
  assert.match(m.text, /company number 15244665/); assert.match(m.text, /https:\/\/admin\.example\.test\/u\/[\w-]{20,}/);
  assert.match(m.headers["List-Unsubscribe"], /\/u\//); assert.equal(m.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
  assert.equal((await call("POST", `/api/outreach/${id}/send`, {})).status, 400);             // can't send the first email twice
  assert.equal((await call("GET", `/api/outreach/${id}/history`)).data.emails.length, 1);
});

test("follow-ups: due ones send in working hours, stop on reply, and respect the daily cap", async () => {
  const hart = (await call("GET", "/api/leads?q=Hart")).data.leads[0];
  const wk = new Date("2031-03-05T11:00:00Z"), sat = new Date("2031-03-08T11:00:00Z"), night = new Date("2031-03-05T22:00:00Z");
  assert.equal(outreach.workingHours(wk), true); assert.equal(outreach.workingHours(sat), false); assert.equal(outreach.workingHours(night), false);
  db.prepare("UPDATE leads SET o_next = datetime('now','-1 hour') WHERE id = ?").run(hart.id);
  const realNow = Date; // working-hours gate: call with a time inside hours by stubbing Date for the gate only
  const out = await outreach.runFollowups({ now: wk });
  assert.equal(out.sent, 1); assert.equal(sent.length, 2);
  assert.match(sent[1].subject, /^Re: /); assert.match(sent[1].text, /Hi Priya/);
  assert.equal((await call("GET", "/api/leads?q=Hart")).data.leads[0].o_step, 2);
  // the daily cap is 2: a second prospect can't be sent now
  const beta = (await call("GET", "/api/leads?q=Beta")).data.leads[0];
  await call("PUT", `/api/outreach/${beta.id}/draft`, { subject: "Hello", body: "Hi Sam, a quick intro." });
  assert.equal((await call("POST", `/api/outreach/${beta.id}/send`, {})).status, 400);
  // a reply stops the sequence
  db.prepare("UPDATE leads SET o_next = datetime('now','-1 hour') WHERE id = ?").run(hart.id);
  await call("POST", `/api/outreach/${hart.id}/stop`, { how: "replied" });
  db.prepare("DELETE FROM outreach_emails").run();                                              // new "day": cap cleared
  assert.equal((await outreach.runFollowups({ now: wk })).sent, 0); assert.equal(sent.length, 2);
  const h = (await call("GET", "/api/leads?q=Hart")).data.leads[0]; assert.equal(h.o_state, "replied"); assert.equal(h.status, "warm"); assert.equal(h.o_next, "");
});

test("moving a prospect on in the pipeline stops follow-ups too", async () => {
  const beta = (await call("GET", "/api/leads?q=Beta")).data.leads[0];
  const s = (await call("POST", `/api/outreach/${beta.id}/send`, {})).data.lead; assert.equal(s.o_state, "active");
  const u = (await call("PATCH", `/api/leads/${beta.id}`, { status: "qualified" })).data.lead;
  assert.equal(u.o_state, "stopped"); assert.equal(u.o_next, "");
});

test("unsubscribe: GET only asks, POST does it, and they are never emailed again", async () => {
  const gamma = (await call("GET", "/api/leads?q=Gamma")).data.leads[0];
  await call("PUT", `/api/outreach/${gamma.id}/draft`, { subject: "Hello", body: "Hi Gail, a quick intro." });
  await call("POST", `/api/outreach/${gamma.id}/send`, {});
  const tok = db.prepare("SELECT unsub_token t FROM leads WHERE id = ?").get(gamma.id).t;
  const g = await fetch(`${base}/u/${tok}`); assert.match(await g.text(), /Unsubscribe me/);
  assert.equal(db.prepare("SELECT o_state s FROM leads WHERE id = ?").get(gamma.id).s, "active");   // a link scanner opening it changes nothing
  const p = await fetch(`${base}/u/${tok}`, { method: "POST" }); assert.match(await p.text(), /unsubscribed/);
  const after = (await call("GET", "/api/leads?q=Gamma")).data.leads[0];
  assert.equal(after.o_state, "unsubscribed"); assert.equal(after.status, "lost");
  const again = (await call("POST", "/api/outreach/prospects", { rows: [{ company: "Gamma 2", email: "gail@gamma.example" }] })).data;
  assert.equal(again.added, 0); assert.match(JSON.stringify(again.skipped), /asked not to be contacted/);
  assert.match(await (await fetch(`${base}/u/${"x".repeat(24)}`, { method: "POST" })).text(), /not recognised/);
});
