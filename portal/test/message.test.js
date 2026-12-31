import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
process.env.NOTIFY_TO = "boss@example.com";
const { emailPerson } = await import("../message.js");
const fail = (m) => { throw new Error(m); };

test("sends what was written, escaped, with replies to us, and says when it fails", async () => {
  const sent = [], ok = async (m) => (sent.push(m), { ok: true });
  await emailPerson("a@example.com", { subject: "Hello\r\nBcc: x@y.z", body: "<b>Hi</b>" }, fail, ok);
  assert.equal(sent[0].subject, "Hello Bcc: x@y.z");
  assert.equal(sent[0].replyTo, "boss@example.com");
  assert.match(sent[0].html, /&lt;b&gt;Hi/);
  await assert.rejects(emailPerson("", { subject: "s", body: "b" }, fail, ok), /no email/);
  await assert.rejects(emailPerson("a@example.com", { subject: "s", body: " " }, fail, ok), /message/);
  await assert.rejects(emailPerson("a@example.com", { subject: "s", body: "b" }, fail, async () => ({ ok: false, detail: "nope" })), /Not sent: nope/);
});
