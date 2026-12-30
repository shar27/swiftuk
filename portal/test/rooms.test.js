import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";

process.env.DB_PATH = ":memory:";
process.env.RESEND_API_KEY = "";
const { db } = await import("../db.js");
const assist = await import("../assist.js");
const insp = await import("../inspections.js");
const portals = await import("../portals.js");
const rooms = await import("../rooms.js");
const docs = await import("../documents.js");
const { readReportDocx, buildReport } = await import("../report-docx.js");
const fail = (m) => { throw new Error(m); };

const jpeg = (w = 40, h = 30) => Buffer.from([0xff, 0xd8, 0xff, 0xc0, 0, 17, 8, h >> 8, h & 255, w >> 8, w & 255, 3, 1, 17, 0, 2, 17, 0, 3, 17, 0, 0xff, 0xd9]);
const dir = new URL("../templates/", import.meta.url), template = fs.readFileSync(new URL(fs.readdirSync(dir)[0], dir));
const slots = readReportDocx(template).slots.length;

test("a report can be built with fewer or more photos than last time", () => {
  for (const n of [1, slots - 3, slots, slots + 7]) {
    const out = buildReport(template, Array.from({ length: n }, () => ({ jpeg: jpeg() })), { dateText: "30/12/26", iteration: 40, fit: true });
    assert.equal(readReportDocx(out).slots.length, n);
  }
  assert.throws(() => buildReport(template, [{ jpeg: jpeg() }], { dateText: "30/12/26", iteration: 40 }), /photo spots/, "the PDF upload still insists on a match");
});

let sent = [];
assist.useClientForTests({ beta: { messages: { create: async (req) => {
  sent.push(req);
  const ids = req.messages[0].content.filter((b) => b.type === "text" && /^Photo id \d+/.test(b.text)).map((b) => Number(b.text.match(/\d+/)[0]));
  return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ items: ids.map((id, i) => ({ id, slot: i + 1, title: i ? "Electric meter reading" : "Water meter reading", notes: "Seen", unsure: i === 1 })) }) }] };
} } } });

test("the AI fills in only empty photos, edits stick, and the office gets a Word report", async () => {
  const address = readReportDocx(template).address;
  const c = portals.addContractor({ name: "Sam", email: "sam@trade.test" }, fail);
  const id = Number(db.prepare("INSERT INTO jobs (title, address, contractor_id, status) VALUES ('Visit', ?, ?, 'booked')").run(address, c.id).lastInsertRowid);
  const [a, b] = [1, 2].map(() => portals.uploadPhoto(c, id, jpeg(), "x.jpg", fail).id);
  rooms.saveNote(b, { title: "Loft hatch", notes: "Closed" }, fail);
  await rooms.describeNext({ id, address });
  const [pa, pb] = rooms.photosOf(id);
  assert.deepEqual([pa.title, pa.source, pa.slot, pb.title, pb.source], ["Water meter reading", "ai", 1, "Loft hatch", "hand"]);
  assert.equal(sent[0].model, "claude-opus-5-6");
  assert.throws(() => portals.finishPhotos(c, id, fail), /check every room/);
  assert.equal(portals.finishPhotos(c, id, fail, { checked: true }).sent, true);
  const r = rooms.makeReport(db.prepare("SELECT * FROM jobs WHERE id = ?").get(id), fail);
  const made = readReportDocx(insp.getReportFile ? db.prepare("SELECT data FROM inspection_reports WHERE id = ?").get(r.id).data : null);
  assert.deepEqual(made.slots.map((s) => s.text), ["WATER METER READING\nSeen", "LOFT HATCH\nClosed"]);
  assert.equal(made.address, address);
});

test("documents: only their owner can fetch them", () => {
  const c = portals.addContractor({ name: "Di", email: "di@trade.test" }, fail);
  const [d] = docs.add(c.id, Buffer.from("%PDF-1.4 x"), "Public liability", "2027-01-01", fail);
  assert.ok(docs.file(d.id, c.id)); assert.equal(docs.file(d.id, c.id + 99), null);
  assert.throws(() => docs.add(c.id, Buffer.from("MZ"), "x", "", fail), /PDF/);
});

test("profile percentage counts only what's needed", async () => {
  await import("../calendar.js");
  const ci = await import("../contractor-invoices.js");
  const c = portals.addContractor({ name: "Al", email: "al@trade.test" }, fail);
  assert.equal(ci.profile(c).percent, 14);
  const p = ci.saveProfile(c, { business_name: "Al Ltd", address: "1 Road", bank_name: "Al", sort_code: "112233", account_number: "12345678", phone: "07000 000000" }, fail);
  assert.equal(p.percent, 100); assert.deepEqual(p.missing, []);
});
