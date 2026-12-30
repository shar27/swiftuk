import { test } from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

process.env.DB_PATH = ":memory:";
await import("../db.js");
const calls = await import("../calls.js");
const leads = await import("../leads.js");

test("only a correctly signed, recent report is accepted", () => {
  const body = Buffer.from('{"a":1}'), now = 1_800_000_000_000, t = String(now / 1000);
  const sig = `t=${t},v0=${crypto.createHmac("sha256", "s3cret").update(`${t}.`).update(body).digest("hex")}`;
  assert.equal(calls.signed(body, sig, "s3cret", now), true);
  assert.equal(calls.signed(body, sig, "other", now), false);
  assert.equal(calls.signed(Buffer.from('{"a":2}'), sig, "s3cret", now), false);
  assert.equal(calls.signed(body, sig, "s3cret", now + 31 * 60_000), false);
});

test("a call becomes one lead awaiting a quote", () => {
  const fail = (m) => { throw new Error(m); };
  const v = (value) => ({ value });
  const event = { type: "post_call_transcription", data: { agent_id: calls.AGENT_ID, conversation_id: "c1", transcript: [{ role: "user", message: "Hello" }],
    analysis: { transcript_summary: "Wants an inspection", data_collection_results: { caller_name: v("Jo"), service_requested: v("Inspection"), urgency_level: v("urgent"), email_address: v("jo at example") } },
    metadata: { phone_call: { external_number: "+447000000000" } } } };
  const lead = calls.record(event, fail);
  assert.equal(lead.status, "awaiting_quote");
  assert.equal(lead.phone, "+447000000000");
  assert.equal(lead.email, "");
  assert.match(lead.message, /URGENT[\s\S]*Email as heard: joatexample/);
  assert.equal(calls.record(event, fail), null, "a repeat delivery adds nothing");
  assert.equal(calls.record({ ...event, data: { ...event.data, agent_id: "someone_else", conversation_id: "c2" } }, fail), null);
  assert.ok(leads.STATUSES.includes("awaiting_quote"));
});
