import { test, before, after } from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
process.env.RESEND_API_KEY = "";
process.env.TRUST_PROXY = "1";

const { server } = await import("../server.js");
let base, n = 0;
before(() => new Promise((r) => server.listen(0, () => { base = `http://localhost:${server.address().port}`; r(); })));
after(() => server.close());
const call = async (method, url, body, headers = {}) => {
  const r = await fetch(base + url, { method, redirect: "manual", headers: { "Content-Type": "application/json", "X-Forwarded-For": `10.2.0.${++n}`, ...headers }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => ({})), headers: r.headers };
};
const good = { username: "boss", email: "boss@example.com", password: "a long enough password", confirm: "a long enough password" };

test("fresh install reports that setup is needed", async () => {
  assert.equal((await call("GET", "/api/setup")).data.needed, true);
});
test("setup rejects mismatched, short and malformed input without creating anyone", async () => {
  assert.equal((await call("POST", "/api/setup", { ...good, confirm: "different" })).status, 400);
  assert.equal((await call("POST", "/api/setup", { ...good, password: "short", confirm: "short" })).status, 400);
  assert.equal((await call("POST", "/api/setup", { ...good, email: "nope" })).status, 400);
  assert.equal((await call("POST", "/api/setup", { ...good, username: "a b" })).status, 400);
  assert.equal((await call("GET", "/api/setup")).data.needed, true);
});
test("setup creates the first account, signs in, and then closes for good", async () => {
  const r = await call("POST", "/api/setup", good);
  assert.equal(r.status, 200);
  const cookie = r.headers.get("set-cookie").split(";")[0];
  assert.equal((await call("GET", "/api/me", null, { Cookie: cookie })).data.authenticated, true);
  assert.equal((await call("GET", "/api/setup")).data.needed, false);
  const again = await call("POST", "/api/setup", { ...good, username: "intruder", email: "x@example.com" });
  assert.equal(again.status, 403);
});
