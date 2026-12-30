import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
const company = await import("../company.js");

const overview = `<h1 class="x">ACME &amp; CO LTD</h1><dl><dt>Registered office address</dt><dd class="a">1 Road, Town</dd></dl><dd id="company-status">Active</dd>
<p>Next accounts made up to <strong>31 October 2026</strong> due by <strong>31 July 2027</strong></p><span id="sic0">68100 - Buying and selling</span>`;
const officers = `<span id="officer-name-1"><a href="#">DOE, Jo</a></span><dd id="officer-role-1">Director</dd><dd id="officer-appointed-on-1">1 May 2024</dd>`;

test("reads the public record, and a page it can't read is an error rather than blanks", async () => {
  const pages = [overview, officers, ""];
  const r = await company.refresh("1", async () => ({ ok: true, text: async () => pages.shift() }));
  assert.equal(r.name, "ACME & CO LTD");
  assert.equal(r.accounts.due, "31 July 2027");
  assert.deepEqual(r.officers, [{ name: "DOE, Jo", role: "Director", appointed: "1 May 2024", resigned: "" }]);
  await assert.rejects(company.refresh("1", async () => ({ ok: true, text: async () => "<h1>busy</h1>" })), /couldn’t read/);
  assert.equal(company.saved().name, "ACME & CO LTD", "a failed refresh keeps what we had");
});
