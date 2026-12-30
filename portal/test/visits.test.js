import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
process.env.RESEND_API_KEY = "";
const { db, moveJob } = await import("../db.js");
await import("../portals.js");
await import("../calendar.js");
const visits = await import("../visits.js");

const address = db.prepare("SELECT address, id FROM inspection_reports").get();
const add = (status, weeks, due = "2025-07-03") => Number(db.prepare("INSERT INTO jobs (title, address, status, due_date, repeat_weeks) VALUES ('Visit', ?, ?, ?, ?)").run(address.address, status, due, weeks).lastInsertRowid);
const get = (id) => db.prepare("SELECT * FROM jobs WHERE id = ?").get(id);
const open = () => db.prepare("SELECT * FROM jobs WHERE repeat_weeks > 0 AND status != 'done'").all();

test("the next visit is dated from when the report was emailed, and keeps coming round", () => {
  const id = add("booked", 2);
  visits.reportSent(address.id, "2026-12-29");
  visits.applyRepeat(id);
  assert.equal(get(id).due_date, "2027-01-12");
  visits.reportSent(address.id, "2027-01-13");
  assert.equal(get(id).due_date, "2027-01-27", "an empty visit just moves");
  db.prepare("UPDATE jobs SET photos_done_at = datetime('now') WHERE id = ?").run(id);
  visits.reportSent(address.id, "2027-01-28");
  assert.equal(get(id).status, "done"); assert.equal(get(id).repeat_weeks, 0);
  assert.deepEqual(open().map((j) => j.due_date), ["2027-02-11"]);
});

test("finishing a repeating job adds exactly one next visit", () => {
  const [next] = open();
  moveJob(next.id, "done");
  visits.rollOver(next.id, "2027-02-11");
  visits.rollOver(next.id, "2027-02-11");
  assert.deepEqual(open().map((j) => j.due_date), ["2027-02-25"]);
});

test("someone invited by email is asked to sign up, and fills in their own details", async () => {
  const portals = await import("../portals.js");
  const fail = (m) => { throw new Error(m); };
  const id = portals.invitee("Ryan@Example.test", fail);
  assert.equal(portals.invitee("ryan@example.test", fail), id);
  let a = portals.account(id);
  assert.equal(a.name, "");
  assert.equal(portals.contractorHome(a).needs_details, true);
  assert.throws(() => portals.saveDetails(a, { name: "R", phone: "1" }, fail), /name/);
  portals.saveDetails(a, { name: "Ryan", phone: "07000 000000" }, fail);
  a = portals.account(id);
  assert.equal(portals.contractorHome(a).needs_details, undefined);
  assert.throws(() => portals.saveDetails(a, { name: "Other", phone: "07000 000001" }, fail), /already/);
});

test("history: a contractor sees only their own, and sent reports date the next visit", async () => {
  const history = await import("../history.js");
  const fail = (m) => { throw new Error(m); };
  history.add({ kind: "contractor_report", account_id: 1, filename: "a.pdf", sha: "a", data: Buffer.from("%PDF") });
  history.add({ kind: "sent_report", address: "9 history road", sent_on: "2026-03-04", filename: "b.docx", sha: "b" });
  const [mine] = history.listFor(1);
  assert.equal(history.listFor(1).length, 1);
  assert.equal(history.file(mine.id, 1, fail).filename, "a.pdf");
  assert.throws(() => history.file(mine.id, 2, fail), /not found/);
  assert.equal(visits.lastReportDay("9 History Road"), "2026-03-04");
});
