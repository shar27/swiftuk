import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
const { db, board } = await import("../db.js");
const { importTrello } = await import("../trello-import.js");

// Made-up board in Trello's export shape (no real customer data).
const hex = (sec) => Math.floor(sec).toString(16).padStart(8, "0") + "0000000000000000";
const T = (iso) => Date.parse(iso) / 1000;
const fixture = () => ({
  name: "Jobs", lists: [{ id: "L1", name: "To Do" }, { id: "L2", name: "Doing" }, { id: "L3", name: "Done" }],
  cards: [
    { id: hex(T("2025-06-09T10:00:00Z")), name: "fix gutter 1 Example Road AB1 2CD", desc: "Ladder needed", idList: "L3", closed: false, due: "2025-06-13T11:00:00.000Z", dateLastActivity: "2025-06-17T09:00:00.000Z", attachments: [], pos: 3 },
    { id: hex(T("2026-03-20T08:00:00Z")), name: "blocked toilet", desc: "", idList: "L3", closed: false, due: null, dateLastActivity: "2026-04-22T09:00:00.000Z", attachments: [], pos: 2 },
    { id: hex(T("2026-12-17T08:00:00Z")), name: "x".repeat(200), desc: "", idList: "L1", closed: false, due: "2026-12-21T16:00:00.000Z", dateLastActivity: "2026-12-17T09:00:00.000Z", attachments: [{ name: "email.eml" }], pos: 1 },
    { id: hex(T("2026-05-01T08:00:00Z")), name: "old enquiry", desc: "", idList: "L1", closed: true, due: null, dateLastActivity: "2026-05-02T09:00:00.000Z", attachments: [], pos: 5 },
    { id: hex(T("2026-12-10T08:00:00Z")), name: "paint room", desc: "", idList: "L2", closed: false, due: null, dateLastActivity: "2026-12-11T09:00:00.000Z", attachments: [], pos: 1 },
  ],
  actions: [{ type: "commentCard", date: "2025-06-14T10:00:00.000Z", data: { text: "Done, tenant happy", card: { id: hex(T("2025-06-09T10:00:00Z")) } } }, { type: "updateCard", date: "2025-06-14T10:00:00.000Z", data: { card: { id: "ignored" } } }],
});

test("dry run reports what would happen and writes nothing", () => {
  const s = importTrello(fixture(), { dryRun: true });
  assert.equal(s.cards, 5); assert.equal(s.imported, 5); assert.equal(s.archived, 1);
  assert.deepEqual(s.byStatus, { new: 1, in_progress: 1, done: 3 });                                  // the archived card counts as done
  assert.equal(board().length, 0);
});

test("import maps lists, dates, comments and keeps titles safe", () => {
  const s = importTrello(fixture());
  assert.equal(s.imported, 5); assert.equal(s.skippedAttachments, 1);
  const jobs = board(), byTitle = (t) => jobs.find((j) => j.title.startsWith(t));
  const gutter = byTitle("fix gutter");
  assert.equal(gutter.status, "done"); assert.equal(gutter.due_date, "2025-06-13"); assert.equal(gutter.created_at, "2025-06-09 10:00:00"); assert.equal(gutter.updated_at, "2025-06-17 09:00:00");
  assert.match(gutter.description, /Ladder needed/); assert.match(gutter.description, /Comments from Trello:\n2025-06-14: Done, tenant happy/);
  assert.equal(byTitle("paint room").status, "in_progress");
  const long = jobs.find((j) => j.title.startsWith("xxxx")); assert.equal(long.title.length, 140); assert.match(long.description, /Full title: x{200}/); assert.match(long.description, /attachment not copied: email\.eml/);
  const old = byTitle("old enquiry"); assert.equal(old.status, "done"); assert.match(old.description, /Archived in Trello/);          // archived = finished
  assert.equal(jobs.filter((j) => j.status === "done").length, 3);
});

test("newest finished jobs sit at the top of Done", () => {
  const done = board().filter((j) => j.status === "done");
  const dates = done.map((j) => j.updated_at); assert.deepEqual(dates, [...dates].sort().reverse());
});

test("running it again adds nothing", () => {
  const s = importTrello(fixture()); assert.equal(s.imported, 0); assert.equal(s.alreadyThere, 5);
  assert.equal(db.prepare("SELECT COUNT(*) AS c FROM jobs").get().c, 5);
});

test("rejects files that aren't Trello exports", () => {
  assert.throws(() => importTrello({ hello: 1 }), /Trello/); assert.throws(() => importTrello(null), /Trello/);
});
