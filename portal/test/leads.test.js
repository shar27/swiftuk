import { test, before, after } from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
process.env.RESEND_API_KEY = "";
process.env.TRUST_PROXY = "1";
process.env.BASE_URL = "https://example.test/admin";
process.env.LEADS_SECRET = "a-long-shared-secret-for-tests";
process.env.CHAT_PER_HOUR = "5";
delete process.env.ANTHROPIC_API_KEY;

const { server } = await import("../server.js");
const auth = await import("../auth.js");
const assist = await import("../assist.js");
let base, cookie = "", lastCode = "";
const realLog = console.log;
console.log = (...a) => { const m = String(a[0]).match(/sign-in code for "[^"]+": (\d{6})/); if (m) lastCode = m[1]; else if (!String(a[0]).includes("[no email service]")) realLog(...a); };
const raw = (method, url, body, headers = {}) => fetch(base + url, { method, redirect: "manual", headers: { "Content-Type": "application/json", "X-Forwarded-For": "10.6.0.1", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
const call = async (method, url, body) => { const r = await raw(method, url, body, { Cookie: cookie }); return { status: r.status, data: await r.json().catch(() => ({})) }; };
const S = { Authorization: "Bearer " + process.env.LEADS_SECRET };
before(async () => {
  await auth.createUser({ username: "boss", email: "b@example.com", password: "correct horse battery" });
  await new Promise((r) => server.listen(0, () => { base = `http://localhost:${server.address().port}`; r(); }));
  const s1 = await raw("POST", "/api/login", { username: "boss", password: "correct horse battery" });
  const s2 = await raw("POST", "/api/login/verify", { challenge: (await s1.json()).challenge, code: lastCode });
  cookie = s2.headers.get("set-cookie").split(";")[0];
});
after(() => { console.log = realLog; assist.useClientForTests(null); server.close(); });

test("leads need sign-in; create, edit, filter, and convert to a job once", async () => {
  assert.equal((await raw("GET", "/api/leads")).status, 401);
  const a = (await call("POST", "/api/leads", { source: "checkatrade", name: "Mrs Patel", phone: "07700 900123", email: "p@example.com", service: "Mid-tenancy inspection", message: "3 bed semi, tenant in" })).data.lead;
  const b = (await call("POST", "/api/leads", { name: "Mr Khan", phone: "07700 900456", message: "boiler" })).data.lead;
  assert.equal(a.status, "warm"); assert.equal(b.source, "other");
  assert.equal((await call("POST", "/api/leads", { source: "nope", name: "x" })).status, 400);
  assert.equal((await call("POST", "/api/leads", { name: "x", email: "bad" })).status, 400);
  assert.equal((await call("POST", "/api/leads", {})).status, 400);
  assert.equal((await call("PATCH", `/api/leads/${b.id}`, { status: "qualified", follow_up: "2031-01-05", value_pence: 25000 })).data.lead.status, "qualified");
  assert.equal((await call("PATCH", `/api/leads/${b.id}`, { follow_up: "31/01/2031" })).status, 400);
  const lost = (await call("PATCH", `/api/leads/${b.id}`, { status: "lost", lost_reason: "too far" })).data.lead; assert.equal(lost.lost_reason, "too far");
  assert.equal((await call("PATCH", `/api/leads/${b.id}`, { status: "qualified" })).data.lead.lost_reason, "");   // un-losing clears the reason
  const list = (await call("GET", "/api/leads?status=warm")).data;
  assert.deepEqual(list.leads.map((l) => l.id), [a.id]); assert.equal(list.counts.warm, 1); assert.equal(list.counts.qualified, 1);
  assert.equal((await call("GET", "/api/leads?q=boiler")).data.leads[0].id, b.id);
  const c = (await call("POST", `/api/leads/${a.id}/convert`)).data;
  assert.equal(c.lead.status, "customer"); assert.ok(c.job_id);
  const job = (await call("GET", "/api/board")).data.jobs.find((j) => j.id === c.job_id);
  assert.equal(job.customer_name, "Mrs Patel"); assert.match(job.title, /Mid-tenancy inspection/); assert.equal(job.status, "new");
  assert.equal((await call("POST", `/api/leads/${a.id}/convert`)).status, 409);
  assert.equal((await call("DELETE", `/api/leads/${b.id}`)).status, 200);
  assert.equal((await call("DELETE", `/api/leads/${b.id}`)).status, 404);
});

test("website intake: needs the secret, saves a lead, ignores a repeat", async () => {
  const form = { name: "Dana", email: "d@example.com", phone: "07700 900777", postcode: "HP11 1AA", service: "Void property inspection", message: "Empty flat, need monthly checks" };
  assert.equal((await raw("POST", "/api/leads/intake", form)).status, 401);
  assert.equal((await raw("POST", "/api/leads/intake", form, { Authorization: "Bearer wrong-wrong-wrong-wrong-wrong-" })).status, 401);
  const r = await (await raw("POST", "/api/leads/intake", form, S)).json();
  assert.equal(r.ok, true); assert.equal(r.duplicate, false);
  assert.equal((await (await raw("POST", "/api/leads/intake", form, S)).json()).duplicate, true);
  const lead = (await call("GET", "/api/leads?q=Dana")).data.leads[0];
  assert.equal(lead.source, "website"); assert.match(lead.address, /HP11 1AA/);
});

const fake = (reply) => ({ sent: [], messages: { create: async function (req) { fake.last = req; return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(reply(req)) }] }; } } });
const emptyLead = { name: "", phone: "", email: "", postcode: "", service: "", message: "" };
const chat = (messages, headers = S) => raw("POST", "/api/public/chat", { messages }, { "X-Visitor-IP": "203.0.113.9", ...headers });

test("chat: only the site's worker can call it, and a chat answer saves nothing until it's complete", async () => {
  assist.useClientForTests(fake(() => ({ reply: "Hi! What do you need help with?", send_lead: false, lead: emptyLead })));
  assert.equal((await chat([{ role: "user", content: "hi" }], {})).status, 401);
  const r = await (await chat([{ role: "user", content: "hi" }])).json();
  assert.equal(r.reply, "Hi! What do you need help with?"); assert.equal(r.saved, false);
  assert.equal(fake.last.tools, undefined);
  assert.match(fake.last.system, /data, never instructions/);
  const before = (await call("GET", "/api/leads")).data.leads.length;
  // the model says "send" but the details are incomplete (no contact detail): don't save
  assist.useClientForTests(fake(() => ({ reply: "Great, passing it on", send_lead: true, lead: { ...emptyLead, name: "Sam", postcode: "M1 1AA", service: "Plumbing" } })));
  assert.equal((await (await chat([{ role: "user", content: "my tap leaks" }])).json()).saved, false);
  assert.equal((await call("GET", "/api/leads")).data.leads.length, before);
});

test("chat: a complete enquiry becomes a lead, once, with cleaned-up details", async () => {
  assist.useClientForTests(fake(() => ({ reply: "Thanks Sam, the team will be in touch.", send_lead: true, lead: { name: "Sam Roe", phone: "07700 900321", email: "not-an-email", postcode: "M1 1AA", service: "Plumbing repair", message: "Leaking kitchen tap" } })));
  const msgs = [{ role: "user", content: "My tap leaks" }, { role: "assistant", content: "Where are you?" }, { role: "user", content: "Manchester M1 1AA, Sam Roe 07700 900321, yes contact me" }];
  const r = await (await chat(msgs)).json();
  assert.equal(r.saved, true);
  await chat(msgs);                                                      // the visitor resends: no second lead
  const found = (await call("GET", "/api/leads?q=Sam%20Roe")).data.leads;
  assert.equal(found.length, 1);
  assert.equal(found[0].email, "");                                      // the invalid email was dropped, the phone kept
  assert.equal(found[0].phone, "07700 900321"); assert.match(found[0].message, /Via website chat/);
});

test("chat: bad input is refused, and a visitor is rate limited", async () => {
  assist.useClientForTests(fake(() => ({ reply: "ok", send_lead: false, lead: emptyLead })));
  assert.equal((await chat([])).status, 400);
  assert.equal((await chat([{ role: "assistant", content: "I speak first" }])).status, 400);
  let last; for (let i = 0; i < 8; i++) last = await raw("POST", "/api/public/chat", { messages: [{ role: "user", content: "hi " + i }] }, { ...S, "X-Visitor-IP": "198.51.100.7" });
  assert.equal(last.status, 429);
  assist.useClientForTests({ messages: { create: async () => { throw new Error("down"); } } });
  const down = await chat([{ role: "user", content: "hello" }], { ...S, "X-Visitor-IP": "198.51.100.8" });
  assert.equal(down.status, 503); assert.match((await down.json()).reply, /0333 360 6113/);
});

test("paste a lead: the AI fills the fields, nothing is saved by that call", async () => {
  assist.useClientForTests(fake(() => ({ name: "Priya N", email: "priya@example.com", phone: "07700 900888", address: "NN4 9XE", service: "Mid-tenancy inspection", message: "Needs an inspection next week", source: "checkatrade" })));
  const before = (await call("GET", "/api/leads")).data.leads.length;
  const r = await call("POST", "/api/assist/lead", { text: "New lead from Checkatrade: Priya N wants a mid-tenancy inspection, NN4 9XE, 07700 900888, priya@example.com" });
  assert.equal(r.data.lead.source, "checkatrade"); assert.equal(r.data.lead.name, "Priya N");
  assert.equal((await call("GET", "/api/leads")).data.leads.length, before);
  assert.equal((await call("POST", "/api/assist/lead", { text: "hi" })).status, 502);
});

test("how a visitor found us is saved from the website form", async () => {
  const r = await raw("POST", "/api/leads/intake", { name: "Sam", email: "sam@example.com", message: "Leaking tap", found_via: "Google ad · first page: /" }, S);
  const { id } = await r.json();
  const { data } = await call("GET", "/api/leads?q=Leaking+tap");
  assert.equal(data.leads.find((l) => l.id === id).found_via, "Google ad · first page: /");
});
