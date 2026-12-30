// Room by room: a heading and short description for each of a contractor's photos.
// For a property we've reported on before, the AI matches each photo to a line of the last report; for a new one it
// describes what it sees. It only ever suggests: the contractor checks every line before pressing Job done.
import { db } from "./db.js";
import * as assist from "./assist.js";
import * as insp from "./inspections.js";

db.exec(`CREATE TABLE IF NOT EXISTS photo_notes (
  file_id INTEGER PRIMARY KEY REFERENCES job_files(id) ON DELETE CASCADE,
  title TEXT NOT NULL DEFAULT '', notes TEXT NOT NULL DEFAULT '', slot INTEGER NOT NULL DEFAULT 0, unsure INTEGER NOT NULL DEFAULT 0, source TEXT NOT NULL DEFAULT 'hand'
)`);

const AI_TYPES = { jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp" };
const BATCH = 8, AI_MAX_BYTES = 5_000_000;
const ext = (n) => String(n).split(".").pop().toLowerCase();

/** A job's photos, in upload order, with whatever has been written about each. */
export const photosOf = (jobId) => db.prepare(`SELECT f.id, f.filename, f.size, f.created_at, COALESCE(n.title, '') AS title, COALESCE(n.notes, '') AS notes,
  COALESCE(n.slot, 0) AS slot, COALESCE(n.unsure, 0) AS unsure, COALESCE(n.source, '') AS source
  FROM job_files f LEFT JOIN photo_notes n ON n.file_id = f.id WHERE f.job_id = ? AND f.kind = 'photo' ORDER BY f.id`).all(jobId).map((r) => ({ ...r }));

/** The headings of the last report for this address, in order, or [] for a property we haven't done. */
export const expectedFor = (address) => insp.previousRooms(address);

export function saveNote(fileId, { title, notes }, fail) {
  const t = String(title ?? "").replace(/\s+/g, " ").trim().slice(0, 80), d = String(notes ?? "").replace(/\r/g, "").trim().slice(0, 600);
  if (!t) fail("Give the room or item a name");
  const old = db.prepare("SELECT title, slot FROM photo_notes WHERE file_id = ?").get(fileId);
  const slot = old && old.title.toUpperCase() === t.toUpperCase() ? old.slot : 0; // renamed: it's no longer that line of the last report
  db.prepare(`INSERT INTO photo_notes (file_id, title, notes, slot, unsure, source) VALUES (?,?,?,?,0,'hand')
    ON CONFLICT(file_id) DO UPDATE SET title = excluded.title, notes = excluded.notes, slot = excluded.slot, unsure = 0, source = 'hand'`).run(fileId, t, d, slot);
}

const canRead = (p) => AI_TYPES[ext(p.filename)] && p.size <= AI_MAX_BYTES;
const toFill = (jobId) => photosOf(jobId).filter((p) => !p.source && canRead(p));
export const available = () => assist.available();

/** Fill in the next few photos that have nothing written yet. Never touches what's already there. */
export async function describeNext(job) {
  const batch = toFill(job.id).slice(0, BATCH);
  if (batch.length) {
    const previous = expectedFor(job.address);
    const used = new Set(photosOf(job.id).map((p) => p.slot).filter(Boolean));
    const images = batch.map((p) => ({ id: p.id, type: AI_TYPES[ext(p.filename)], data: Buffer.from(db.prepare("SELECT data FROM job_files WHERE id = ?").get(p.id).data) }));
    const items = await assist.describePhotos(images, previous, [...used]);
    for (const p of batch) {
      const it = items.find((x) => x.id === p.id);
      if (!it?.title) continue;
      const slot = previous.some((r) => r.n === it.slot) && !used.has(it.slot) ? it.slot : 0;
      if (slot) used.add(slot);
      // OR IGNORE: the contractor may have typed something while we were waiting.
      db.prepare("INSERT OR IGNORE INTO photo_notes (file_id, title, notes, slot, unsure, source) VALUES (?,?,?,?,?,'ai')")
        .run(p.id, it.title.trim().slice(0, 80), it.notes.trim().slice(0, 600), slot, it.unsure ? 1 : 0);
    }
  }
  const left = toFill(job.id).length;
  return { left: batch.length && batch.every((p) => toFill(job.id).some((q) => q.id === p.id)) ? 0 : left }; // nothing moved: stop asking
}

/** The Word report from a job's photos and headings, in the last report's order, with anything extra at the end. */
export function makeReport(job, fail) {
  const photos = photosOf(job.id);
  if (!photos.length) fail("This job has no photos yet");
  const missing = photos.filter((p) => !p.title).length;
  if (missing) fail(`${missing} photo${missing === 1 ? " has" : "s have"} no room name yet`);
  if (photos.some((p) => !["jpg", "jpeg"].includes(ext(p.filename)))) fail("Some photos aren’t JPEGs, so they can’t go in the Word report automatically. Download the zip instead.");
  photos.sort((a, b) => (a.slot || 1e9) - (b.slot || 1e9) || a.id - b.id);
  return insp.generateForJob(job, photos.map((p) => ({ jpeg: Buffer.from(db.prepare("SELECT data FROM job_files WHERE id = ?").get(p.id).data), caption: [p.title.toUpperCase(), p.notes].filter(Boolean).join("\n") })), fail);
}
