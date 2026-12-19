import { test, before, after } from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
process.env.RESEND_API_KEY = "";
process.env.TRUST_PROXY = "1";
process.env.BASE_URL = "https://example.test/admin";
delete process.env.ANTHROPIC_API_KEY;

const { server } = await import("../server.js");
const auth = await import("../auth.js");
const acc = await import("../accounting.js");
const assist = await import("../assist.js");
let base, cookie = "", lastCode = "";
const realLog = console.log;
console.log = (...a) => { const m = String(a[0]).match(/sign-in code for "[^"]+": (\d{6})/); if (m) lastCode = m[1]; else realLog(...a); };
const raw = (method, url, body, headers = {}) => fetch(base + url, { method, redirect: "manual", headers: { "Content-Type": "application/json", "X-Forwarded-For": "10.8.0.1", ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
const call = async (method, url, body) => { const r = await raw(method, url, body, { Cookie: cookie }); return { status: r.status, data: await r.json().catch(() => ({})) }; };
before(async () => {
  await auth.createUser({ username: "boss", email: "b@example.com", password: "correct horse battery" });
  await new Promise((r) => server.listen(0, () => { base = `http://localhost:${server.address().port}`; r(); }));
  const s1 = await raw("POST", "/api/login", { username: "boss", password: "correct horse battery" });
  const s2 = await raw("POST", "/api/login/verify", { challenge: (await s1.json()).challenge, code: lastCode });
  cookie = s2.headers.get("set-cookie").split(";")[0];
});
after(() => { console.log = realLog; assist.useClientForTests(null); server.close(); });

/** A stand-in for the Anthropic client that records what it was sent and answers with `reply(request)`. */
const fakeClient = (reply) => { const sent = []; return { sent, messages: { create: async (req) => { sent.push(req); return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify(reply(req)) }] }; } } }; };
const seed = (date, description, amount_pence, category = "") => call("POST", "/api/acc/transactions", { date, description, amount_pence, category });

test("without a key the AI helper is off, but history suggestions still work", async () => {
  assert.equal((await call("GET", "/api/assist")).data.ai, false);
  assert.equal((await call("POST", "/api/assist/columns", { headers: ["a", "b"], rows: [] })).status, 404);
  await seed("2031-01-01", "TESCO STORES 1234", -2000, "materials");
  await seed("2031-01-09", "Tesco Stores 8891 LONDON", -3550);          // same payee, new number
  await seed("2031-01-10", "Tesco Stores refund", 500);                  // money in: different direction, no history
  await seed("2031-01-11", "Mystery Ltd", -999);
  const r = await call("POST", "/api/assist/categories");
  assert.equal(r.status, 200);
  const got = Object.fromEntries(r.data.suggestions.map((s) => [s.description, s]));
  assert.equal(got["Tesco Stores 8891 LONDON"].category, "materials");
  assert.equal(got["Tesco Stores 8891 LONDON"].source, "history");
  assert.equal(got["Mystery Ltd"], undefined);
  assert.equal(got["Tesco Stores refund"], undefined);
});

test("applying suggestions only touches uncategorised, unmatched lines and respects direction", async () => {
  const [a, b, c] = [await seed("2031-02-01", "A", -100), await seed("2031-02-01", "B", 100), await seed("2031-02-01", "C", -100, "fuel")];
  const ids = [a, b, c].map((x) => x.data.id);
  const r = await call("POST", "/api/acc/transactions/categorise", { items: [{ id: ids[0], category: "software" }, { id: ids[1], category: "software" }, { id: ids[2], category: "software" }] });
  assert.deepEqual(r.data, { applied: 1, skipped: 2 });                  // B is money in (can't be an expense); C already categorised (and "fuel" isn't even a category here)
  assert.equal((await call("POST", "/api/acc/transactions/categorise", { items: [{ id: ids[0], category: "nonsense" }] })).status, 400);
  assert.equal((await call("POST", "/api/acc/transactions/categorise", { items: [] })).status, 400);
});

test("AI maps unfamiliar CSV columns, and a bad answer is ignored rather than trusted", async () => {
  const fake = fakeClient(() => ({ date: 0, description: 2, reference: -1, state: -1, amount: 3, money_in: -1, money_out: 99 }));
  assist.useClientForTests(fake);
  assert.equal((await call("GET", "/api/assist")).data.ai, true);
  const r = await call("POST", "/api/assist/columns", { headers: ["When", "Ref no", "Who", "Value"], rows: [["01/02/2031", "x1", "Bob", "5.00"]] });
  assert.deepEqual(r.data.map, { date: 0, description: 2, reference: -1, state: -1, amount: 3, money_in: -1, money_out: -1 });   // 99 is out of range -> -1
  const req = fake.sent[0];
  assert.equal(req.model, "claude-haiku-5-5");
  assert.equal(req.tools, undefined);                                    // the model is given no tools at all
  assert.equal(req.output_config.format.type, "json_schema");
  assert.match(req.messages[0].content, /"Who"/);
});

test("AI category suggestions are limited to real categories that fit the direction", async () => {
  const seedOut = await seed("2031-03-01", "Zorbo Widgets", -4000), seedIn = await seed("2031-03-01", "Zorbo customer", 4000);
  const fake = fakeClient(() => ({ items: [
    { id: seedOut.data.id, category: "tools" },
    { id: seedIn.data.id, category: "materials" },                       // money in labelled as an expense: dropped
    { id: 999999, category: "tools" },                                    // not one of ours: dropped
  ] }));
  assist.useClientForTests(fake);
  const r = await call("POST", "/api/assist/categories");
  const ai = r.data.suggestions.filter((s) => s.source === "ai");
  assert.deepEqual(ai.map((s) => [s.id, s.category]), [[seedOut.data.id, "tools"]]);
  assert.ok(!JSON.stringify(fake.sent[0]).includes('"tools":['));       // no tool definitions sent
  assert.ok(fake.sent[0].messages[0].content.includes("Zorbo Widgets"));
});

test("a failing or refusing model gives a clear error, not a made-up answer", async () => {
  assist.useClientForTests({ messages: { create: async () => ({ stop_reason: "refusal", content: [] }) } });
  assert.equal((await call("POST", "/api/assist/columns", { headers: ["a", "b"], rows: [] })).status, 502);
  assist.useClientForTests({ messages: { create: async () => { const e = new Error("x"); e.status = 401; throw e; } } });
  const r = await call("POST", "/api/assist/columns", { headers: ["a", "b"], rows: [] });
  assert.equal(r.status, 502); assert.match(r.data.error, /key was rejected/);
  assist.useClientForTests({ messages: { create: async () => ({ stop_reason: "end_turn", content: [{ type: "text", text: "not json" }] }) } });
  assert.equal((await call("POST", "/api/assist/columns", { headers: ["a", "b"], rows: [] })).status, 502);
});
