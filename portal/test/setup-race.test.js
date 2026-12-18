import { test, before, after } from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
process.env.RESEND_API_KEY = "";
process.env.TRUST_PROXY = "1";

const { server } = await import("../server.js");
const auth = await import("../auth.js");
let base;
before(() => new Promise((r) => server.listen(0, () => { base = `http://localhost:${server.address().port}`; r(); })));
after(() => server.close());

test("ten simultaneous setup requests on a fresh install create exactly one account", async () => {
  const go = (i) => fetch(base + "/api/setup", { method: "POST", headers: { "Content-Type": "application/json", "X-Forwarded-For": `10.3.0.${i}` },
    body: JSON.stringify({ username: `user${i}`, email: `u${i}@example.com`, password: "a long enough password", confirm: "a long enough password" }) }).then((r) => r.status);
  const statuses = await Promise.all(Array.from({ length: 10 }, (_, i) => go(i + 1)));
  assert.equal(statuses.filter((s) => s === 200).length, 1, JSON.stringify(statuses));
  assert.equal(auth.userCount(), 1);
});
