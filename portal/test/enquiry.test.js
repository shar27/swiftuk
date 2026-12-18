import { test } from "node:test";
import assert from "node:assert/strict";
import { onRequestPost } from "../../fettle-site/functions/api/enquiry.js";

const env = { RESEND_API_KEY: "test-key", ENQUIRY_FROM: "Site <enquiries@example.test>", ENQUIRY_TO: "owner@example.test, second@example.test" };
const good = { fname: "Jo Example", user_number: "01234 567890", user_email: "jo@example.org", user_postcode: "ab1 2cd", user_enquiry: "Property inspection report", message: "Need a report for <b>1 Example Road</b>", current_url: "https://example.test/x", website: "" };
const req = (body, { origin = "https://example.test", type = "application/json", url = "https://example.test/api/enquiry" } = {}) =>
  new Request(url, { method: "POST", headers: { ...(origin ? { Origin: origin } : {}), "Content-Type": type }, body: typeof body === "string" ? body : JSON.stringify(body) });
const withFetch = async (fn, reply = { ok: true, status: 200 }) => { const calls = []; const old = globalThis.fetch; globalThis.fetch = async (u, o) => { calls.push({ u, o }); return reply; }; try { return [await fn(), calls]; } finally { globalThis.fetch = old; } };

test("a good enquiry is emailed through Resend, with the visitor as reply-to", async () => {
  const [res, calls] = await withFetch(() => onRequestPost({ request: req(good), env }));
  assert.equal(res.status, 200); assert.equal(calls.length, 1); assert.equal(calls[0].u, "https://api.resend.com/emails");
  assert.equal(calls[0].o.headers.Authorization, "Bearer test-key");
  const sent = JSON.parse(calls[0].o.body);
  assert.deepEqual(sent.to, ["owner@example.test", "second@example.test"]); assert.equal(sent.reply_to, "jo@example.org");
  assert.equal(sent.subject, "New enquiry: Property inspection report (AB1 2CD)");
  assert.ok(sent.html.includes("&lt;b&gt;1 Example Road&lt;/b&gt;") && !sent.html.includes("<b>1 Example Road"), "visitor text is escaped");
});
test("the hidden honeypot field means nothing is sent", async () => {
  const [res, calls] = await withFetch(() => onRequestPost({ request: req({ ...good, website: "http://spam" }), env }));
  assert.equal(res.status, 200); assert.equal(calls.length, 0);
});
test("missing or bad fields are refused", async () => {
  for (const bad of [{ ...good, fname: "" }, { ...good, user_email: "nope" }, { ...good, message: "" }, { ...good, user_postcode: "" }]) {
    const [res, calls] = await withFetch(() => onRequestPost({ request: req(bad), env })); assert.equal(res.status, 422); assert.equal(calls.length, 0);
  }
});
test("other websites can't post to it, and only JSON is accepted", async () => {
  let [res] = await withFetch(() => onRequestPost({ request: req(good, { origin: "https://evil.test" }), env })); assert.equal(res.status, 403);
  [res] = await withFetch(() => onRequestPost({ request: req(good, { type: "text/plain" }), env })); assert.equal(res.status, 415);
  [res] = await withFetch(() => onRequestPost({ request: req("{not json"), env })); assert.equal(res.status, 400);
  [res] = await withFetch(() => onRequestPost({ request: req({ ...good, message: "x".repeat(25000) }), env })); assert.equal(res.status, 413);
});
test("line breaks can't be smuggled into the subject", async () => {
  const [, calls] = await withFetch(() => onRequestPost({ request: req({ ...good, user_enquiry: "Plumbing\r\nBcc: x@evil.test" }), env }));
  assert.ok(!/[\r\n]/.test(JSON.parse(calls[0].o.body).subject));
});
test("missing settings or a Resend failure gives a plain error and leaks nothing", async () => {
  let [res] = await withFetch(() => onRequestPost({ request: req(good), env: {} })); assert.equal(res.status, 500); assert.ok(!(await res.text()).includes("RESEND"));
  [res] = await withFetch(() => onRequestPost({ request: req(good), env }), { ok: false, status: 403 }); assert.equal(res.status, 502);
});
