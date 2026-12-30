// Inspection reports: upload the PDF from the inspection app, get the next Word report back.
// The previous Word report for the same address is the template, so everything except photos, date and iteration stays identical.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { reportHtml } from "./report-view.js";
import { db, moveJob } from "./db.js";
import { readInspectionPdf } from "./pdf-extract.js";
import { readReportDocx, buildReport, editReport, downloadCopy, fileNameFor } from "./report-docx.js";

db.exec(`
CREATE TABLE IF NOT EXISTS inspection_reports (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  address_key TEXT NOT NULL,
  address     TEXT NOT NULL,
  iteration   INTEGER NOT NULL,
  date_text   TEXT NOT NULL,
  filename    TEXT NOT NULL,
  source      TEXT NOT NULL CHECK (source IN ('imported','generated')),
  photo_count INTEGER NOT NULL DEFAULT 0,
  data        BLOB NOT NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_insp_addr ON inspection_reports(address_key, iteration);
`);

if (!db.prepare("PRAGMA table_info(inspection_reports)").all().some((c) => c.name === "job_id")) db.exec("ALTER TABLE inspection_reports ADD COLUMN job_id INTEGER REFERENCES jobs(id) ON DELETE SET NULL");

const toIso = (dmy) => { const m = /^(\d{2})\/(\d{2})\/(\d{2})$/.exec(dmy || ""); return m ? `20${m[3]}-${m[2]}-${m[1]}` : ""; };
/** A finished report is a finished job: put it on the board under Done, with the file attached, so past work is all in one place. */
function recordAsJob(reportId, { address, iteration, dateText, photos, client }) {
  const c = client || {};
  const r = db.prepare(`INSERT INTO jobs (title, customer_name, customer_phone, customer_email, address, description, due_date, priority, source_ref)
    VALUES (?,?,?,?,?,?,?,?,?)`).run(`Inspection report ${iteration}: ${address}`.slice(0, 140), c.name || "", c.phone || "", c.email || "", address,
    `Property inspection report, iteration ${iteration}, dated ${dateText}. ${photos} photos.`, toIso(dateText), "normal", `report:${reportId}`);
  const jobId = Number(r.lastInsertRowid);
  db.prepare("UPDATE inspection_reports SET job_id = ? WHERE id = ?").run(jobId, reportId);
  moveJob(jobId, "done", 0);
  return jobId;
}
const latestAny = () => db.prepare(`SELECT ${COLS} FROM inspection_reports ORDER BY id DESC LIMIT 1`).get();
const dataOf = (id) => db.prepare("SELECT data FROM inspection_reports WHERE id = ?").get(id).data;
const key = (a) => String(a || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
const COLS = "id, address, iteration, date_text, filename, source, photo_count, created_at";
const latestFor = (address) => db.prepare(`SELECT ${COLS} FROM inspection_reports WHERE address_key = ? ORDER BY iteration DESC, id DESC LIMIT 1`).get(key(address));
const toDdMmYy = (iso) => `${iso.slice(8, 10)}/${iso.slice(5, 7)}/${iso.slice(2, 4)}`;

// Parsed PDFs wait here (in memory) between "read it" and "create the report", so the file isn't uploaded twice.
const pending = new Map(); const TTL = 30 * 60_000, MAX_PENDING = 6;
function keep(pdf) {
  const now = Date.now();
  for (const [t, v] of pending) if (v.at < now - TTL) pending.delete(t);
  while (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value);
  const token = crypto.randomBytes(18).toString("base64url"); pending.set(token, { at: now, pdf }); return token;
}

export function inspectPdf(buf, fail) {
  let pdf; try { pdf = readInspectionPdf(buf); } catch (e) { fail(e.message); }
  if (!pdf.photos.length) fail("I couldn’t find any photos in that PDF.");
  const prev = pdf.address ? latestFor(pdf.address) : null;
  const model = prev || latestAny();                      // a new property uses the layout of your latest report
  let captions = [], slotCount = null, client = null;
  if (model) { const t = readReportDocx(dataOf(model.id)); captions = t.slots.map((s) => s.caption); slotCount = t.slots.length; client = t.client; }
  const warnings = [];
  if (!pdf.address) warnings.push("I couldn’t read the address from the PDF’s cover page, so pick the property below.");
  if (pdf.issues != null && pdf.issues !== pdf.photos.length) warnings.push(`The cover says ${pdf.issues} issues but I found ${pdf.photos.length} photos.`);
  if (model && slotCount !== pdf.photos.length) warnings.push(`${prev ? "Your last report for this address" : "Your latest report"} has ${slotCount} photo spots but this PDF has ${pdf.photos.length} photos. They have to match before I can build it.`);
  if (prev && (pdf.createdIso || pdf.dateIso) && toDdMmYy(pdf.createdIso || pdf.dateIso) === prev.date_text) warnings.push("This PDF has the same date as your last report. Is it the same visit?");
  const token = keep({ ...pdf, photos: pdf.photos.map(({ jpeg, pxWidth, pxHeight }) => ({ jpeg, pxWidth, pxHeight })) });
  return {
    token, address: pdf.address, dateIso: pdf.dateIso, createdIso: pdf.createdIso, dateText: pdf.dateText, preparedFor: pdf.preparedFor, issues: pdf.issues,
    previous: prev ? { id: prev.id, iteration: prev.iteration, date_text: prev.date_text, filename: prev.filename } : null,
    hasTemplate: !!model, layoutFrom: model ? { address: model.address, iteration: model.iteration } : null, client,
    suggestion: { iteration: prev ? prev.iteration + 1 : 1 },
    photos: pdf.photos.map((p, i) => ({ n: i + 1, width: p.pxWidth, height: p.pxHeight, caption: captions[i] || "", thumb: "data:image/jpeg;base64," + p.jpeg.toString("base64") })),
    knownAddresses: db.prepare("SELECT address, MAX(iteration) AS iteration FROM inspection_reports GROUP BY address_key ORDER BY address").all().map((r) => ({ ...r })), warnings,
  };
}

/** Register a previous Word report as the starting point for its address. */
export function importTemplate(buf, fail) {
  let t; try { t = readReportDocx(buf); } catch (e) { fail(e.message); }
  if (!t.address) fail("I couldn’t find the property address in that Word document (it should have an “ADDRESS:” box).");
  if (!t.iteration) fail("I couldn’t find the Iteration number in that Word document.");
  if (!t.slots.length) fail("I couldn’t find any photo spots in that Word document.");
  const filename = fileNameFor(t.address, t.dateText || "", t.iteration);
  const id = Number(db.prepare("INSERT INTO inspection_reports (address_key, address, iteration, date_text, filename, source, photo_count, data) VALUES (?,?,?,?,?,?,?,?)")
    .run(key(t.address), t.address, t.iteration, t.dateText || "", filename, "imported", t.slots.length, buf).lastInsertRowid);
  recordAsJob(id, { address: t.address, iteration: t.iteration, dateText: t.dateText || "", photos: t.slots.length, client: t.client });
  return { id, address: t.address, iteration: t.iteration, date_text: t.dateText, photos: t.slots.length };
}

export function generate({ token, address, date_iso, iteration, client }, fail) {
  const held = pending.get(String(token)); if (!held) fail("That upload has expired. Choose the PDF again.");
  const addr = String(address || held.pdf.address || "").trim(); if (!addr) fail("Pick which property this report is for.");
  const same = latestFor(addr), prev = same || latestAny(); if (!prev) fail("I don’t have a report layout stored yet. Upload one of your Word reports first.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date_iso)) || Number.isNaN(Date.parse(date_iso))) fail("Choose a valid date.");
  const n = Number(iteration); if (!Number.isInteger(n) || n < 1 || n > 9999) fail("Iteration must be a whole number.");
  const template = dataOf(prev.id), newProperty = !same;
  const dateText = toDdMmYy(date_iso);
  let out; try { out = buildReport(template, held.pdf.photos, { dateText, iteration: n, client, ...(newProperty ? { address: addr } : {}) }); } catch (e) { fail(e.message); }
  const shownAddress = newProperty ? addr : prev.address;
  const filename = fileNameFor(shownAddress, dateText, n);
  const id = Number(db.prepare("INSERT INTO inspection_reports (address_key, address, iteration, date_text, filename, source, photo_count, data) VALUES (?,?,?,?,?,?,?,?)")
    .run(key(shownAddress), shownAddress, n, dateText, filename, "generated", held.pdf.photos.length, out).lastInsertRowid);
  pending.delete(String(token));
  recordAsJob(id, { address: shownAddress, iteration: n, dateText, photos: held.pdf.photos.length, client: readReportDocx(out).client });
  return { id, filename, address: shownAddress, iteration: n, date_text: dateText };
}

export const listReports = () => db.prepare(`SELECT ${COLS} FROM inspection_reports ORDER BY id DESC LIMIT 200`).all().map((r) => ({ ...r }));
export function getReportFile(id) {
  const f = db.prepare("SELECT filename, data FROM inspection_reports WHERE id = ?").get(id);
  return f && { filename: f.filename, data: downloadCopy(f.data) };
}

export function viewReport(id) {
  const f = getReportFile(id);
  return f && reportHtml(f.data, f.filename);
}

/** The downloadable Word copy (getReportFile), under a name that says what it is to callers building attachments. */
export const reportDocx = (id) => getReportFile(id);

/** What the edit screen shows. */
export function reportDetails(id, fail) {
  const r = db.prepare(`SELECT ${COLS} FROM inspection_reports WHERE id = ?`).get(id); if (!r) fail("Report not found", 404);
  const t = readReportDocx(dataOf(id));
  return { id: r.id, address: t.address || r.address, date_iso: toIso(t.dateText), iteration: r.iteration, client: t.client, captions: t.slots.map((s) => s.text) };
}

export function updateReport(id, { address, date_iso, iteration, client, captions }, fail) {
  const r = db.prepare(`SELECT ${COLS}, job_id FROM inspection_reports WHERE id = ?`).get(id); if (!r) fail("Report not found", 404);
  const addr = String(address || "").trim(); if (!addr) fail("Enter the property address.");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(date_iso)) || Number.isNaN(Date.parse(date_iso))) fail("Choose a valid date.");
  const n = Number(iteration); if (!Number.isInteger(n) || n < 1 || n > 9999) fail("Iteration must be a whole number.");
  if (captions != null && !(Array.isArray(captions) && captions.length === r.photo_count && captions.every((c) => typeof c === "string" && c.length <= 2000))) fail("The photo headings didn’t come through properly. Reload and try again.");
  const dateText = toDdMmYy(date_iso);
  let out, t; try { out = editReport(dataOf(id), { address: addr, client, dateText, iteration: n, captions }); t = readReportDocx(out); } catch (e) { fail(e.message); }
  db.prepare("UPDATE inspection_reports SET address_key = ?, address = ?, iteration = ?, date_text = ?, filename = ?, data = ? WHERE id = ?")
    .run(key(addr), addr, n, dateText, fileNameFor(addr, dateText, n), out, id);
  if (r.job_id) db.prepare("UPDATE jobs SET title = ?, customer_name = ?, customer_phone = ?, customer_email = ?, address = ?, due_date = ?, description = ? WHERE id = ?")
    .run(`Inspection report ${n}: ${addr}`.slice(0, 140), t.client.name, t.client.phone, t.client.email, addr, date_iso, `Property inspection report, iteration ${n}, dated ${dateText}. ${r.photo_count} photos.`, r.job_id);
  return { id, address: addr, iteration: n, date_text: dateText };
}
export const deleteReport = (id) => db.prepare("DELETE FROM inspection_reports WHERE id = ?").run(id).changes;

/* Load the stored layout automatically: any .docx in portal/templates/ is imported the first time, so nobody has to upload it. */
const TEMPLATE_DIR = process.env.TEMPLATES_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), "templates");
export function seedTemplates(dir = TEMPLATE_DIR) {
  if (db.prepare("SELECT COUNT(*) AS c FROM inspection_reports").get().c || !fs.existsSync(dir)) return 0;
  let n = 0;
  for (const f of fs.readdirSync(dir).filter((x) => /\.docx$/i.test(x)).sort()) {
    try { importTemplate(fs.readFileSync(path.join(dir, f)), (m) => { throw new Error(m); }); n++; } catch (e) { console.warn(`[reports] skipped template ${f}: ${e.message}`); }
  }
  return n;
}
seedTemplates();

/* ---------- from a contractor's job ---------- */
/** The headings of the last report for this address: [{ n, title, notes }]. */
export function previousRooms(address) {
  const prev = latestFor(address);
  if (!prev) return [];
  return readReportDocx(dataOf(prev.id)).slots.map((s, i) => { const [title = "", ...rest] = String(s.text).split("\n"); return { n: i + 1, title, notes: rest.join(" ") }; });
}

/** Build the report for a job from its photos and headings, filed against that job. */
export function generateForJob(job, photos, fail) {
  const addr = String(job.address || "").trim(); if (!addr) fail("The job has no address");
  const same = latestFor(addr), prev = same || latestAny(); if (!prev) fail("I don’t have a report layout stored yet. Upload one of your Word reports first.");
  const n = same ? same.iteration + 1 : 1, dateIso = (job.photos_done_at || new Date().toISOString()).slice(0, 10), dateText = toDdMmYy(dateIso);
  // A new property borrows another report's layout, so every client box is filled: nobody else's details can carry over.
  const client = same ? undefined : { name: job.customer_name || "-", email: job.customer_email || "-", phone: job.customer_phone || "-" };
  const shown = same ? same.address : addr;
  let out;
  try {
    out = buildReport(dataOf(prev.id), photos, { dateText, iteration: n, client, fit: true, ...(same ? {} : { address: addr }) });
    out = editReport(out, { address: shown, dateText, iteration: n, captions: photos.map((p) => p.caption) });
  } catch (e) { fail(e.message); }
  const filename = fileNameFor(shown, dateText, n);
  const id = Number(db.prepare("INSERT INTO inspection_reports (address_key, address, iteration, date_text, filename, source, photo_count, data, job_id) VALUES (?,?,?,?,?,?,?,?,?)")
    .run(key(shown), shown, n, dateText, filename, "generated", photos.length, out, job.id).lastInsertRowid);
  return { id, filename, address: shown, iteration: n, newProperty: !same };
}
