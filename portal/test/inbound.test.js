import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
process.env.NOTIFY_TO = "boss@example.com";
process.env.INBOUND_ADDRESS = "replies@inbox.example.com";
delete process.env.ANTHROPIC_API_KEY;
const leads = await import("../leads.js");
const inbound = await import("../inbound.js");
const fail = (m) => { throw new Error(m); };

const sent = [], deliver = async (m) => (sent.push(m), { ok: true, status: "sent" });
const event = (n) => ({ type: "email.received", data: { email_id: `00000000-0000-0000-0000-00000000000${n}` } });
const email = (over) => ({ from: "Ada <ada@example.com>", to: ["replies@inbox.example.com"], subject: "Re: photos", text: "Here you go\n\nOn Tue, we wrote:\n> how much will it cost", headers: {}, ...over });
const get = (n, over, files = []) => inbound.receive(event(n), { fetchEmail: async () => email(over), fetchFiles: async () => files, deliver });
const photo = { filename: "a.jpg", type: "image/jpeg", data: Buffer.from("x") };

test("asks only for what is missing, then says we have everything", async () => {
  const { id } = leads.create({ name: "Ada Smith", email: "ada@example.com", phone: "07000000000", address: "Postcode M4 4EH", service: "Repairs", message: "Window stuck" }, fail);
  await inbound.prepare(id, undefined, deliver);
  assert.equal(inbound.draftOf(id).items, "photos");
  assert.match(inbound.draftOf(id).body, /^Hi Ada,\n\nThank you for your enquiry\. Could you send us some photos/);
  await inbound.sendDraft(id, {}, fail, deliver);
  assert.equal(sent.at(-1).replyTo, "replies@inbox.example.com");
  await assert.rejects(inbound.sendDraft(id, {}, fail, deliver), /no draft/);

  assert.equal(await get(1, {}, [photo]), "saved");
  assert.equal(await get(1, {}, [photo]), "seen");
  assert.equal(inbound.files(id).length, 1);
  assert.match(inbound.draftOf(id).body, /we have everything we need/);
  assert.ok(sent.some((m) => m.kind === "enquiry_complete"));
  assert.ok(leads.notes(id).some((n) => n.text.startsWith("Their reply") && !n.text.includes("how much")));
});

test("prices, asking twice, automatic mail and strangers go to a person or nowhere", async () => {
  const { id } = leads.create({ name: "Bo", email: "bo@example.com", phone: "07000000001", address: "M1 1AA", message: "Leak under sink" }, fail);
  await get(2, { from: "bo@example.com", text: "How much will it be?" });
  assert.equal(inbound.draftOf(id).body, "");
  assert.match(inbound.draftOf(id).flag, /how much/i);

  for (const n of [1, 2]) { await inbound.prepare(id, "ok", deliver); await inbound.sendDraft(id, {}, fail, deliver); assert.ok(n); }
  await inbound.prepare(id, "ok", deliver);
  assert.match(inbound.draftOf(id).flag, /Asked twice/);

  const before = sent.length;
  assert.equal(await get(3, { headers: { "Auto-Submitted": "auto-replied" } }), "automatic");
  assert.equal(await get(4, { to: ["someone@else.com"] }), "ignored");
  assert.equal(sent.length, before);
  assert.equal(await get(5, { from: "stranger@example.com" }), "no lead");
  assert.equal(sent.at(-1).kind, "inbound_forward");
});
