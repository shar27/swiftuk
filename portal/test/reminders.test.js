import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
process.env.NOTIFY_TO = "boss@example.com";
const { db } = await import("../db.js");
const leads = await import("../leads.js");
const reminders = await import("../reminders.js");
const fail = (m) => { throw new Error(m); };

test("reminds twice a day until the lead is closed or a job and the job has a contractor", async () => {
  const sent = [], deliver = async (m) => (sent.push(m), { ok: true, status: "sent" });
  const at = (iso) => reminders.runDue(new Date(iso), deliver);
  assert.equal(await at("2027-01-04T07:00:00Z"), false, "nothing to say");
  const { id } = leads.create({ name: "Ada", phone: "07000000000", service: "Repairs" }, fail);
  leads.addNote(id, "Chasing quotes from two tilers", fail);
  assert.throws(() => leads.addNote(id, "   ", fail));

  assert.equal(await at("2027-01-05T08:00:00Z"), false, "before 9am");
  assert.equal(await at("2027-01-05T09:00:00Z"), true);
  assert.equal(await at("2027-01-05T11:00:00Z"), false, "once per morning");
  assert.equal(await at("2027-01-05T16:00:00Z"), true);
  assert.equal(await at("2027-01-05T22:00:00Z"), false, "not at night");
  assert.match(sent[0].text, /Ada · Repairs/);
  assert.match(sent[0].text, /Last note: Chasing quotes/);

  leads.update(id, { follow_up: "2027-01-08" }, fail);
  assert.equal(await at("2027-01-06T09:00:00Z"), false, "paused until the follow-up date");
  assert.equal(await at("2027-01-08T09:00:00Z"), true);

  const { job_id } = leads.convertToJob(id, fail);
  assert.match(db.prepare("SELECT description FROM jobs WHERE id = ?").get(job_id).description, /Chasing quotes from two tilers/);
  assert.equal(await at("2027-01-09T09:00:00Z"), true);
  assert.equal(sent.at(-1).subject, "Reminder: 1 job to book in");
  db.prepare("UPDATE jobs SET contractor_id = 1 WHERE id = ?").run(job_id);
  assert.equal(await at("2027-01-09T16:00:00Z"), false);
});

test("a failed send is retried in the same slot", async () => {
  leads.create({ name: "Bo", phone: "07000000001" }, fail);
  const at = (ok) => reminders.runDue(new Date("2027-02-01T10:00:00Z"), async () => ({ ok, status: ok ? "sent" : "failed" }));
  assert.equal(await at(false), false);
  assert.equal(await at(true), true);
});
