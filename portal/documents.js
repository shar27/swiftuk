// Contractors' own paperwork (insurance, certificates). Optional: nothing depends on it.
import { db } from "./db.js";

db.exec(`CREATE TABLE IF NOT EXISTS contractor_documents (
  id INTEGER PRIMARY KEY AUTOINCREMENT, account_id INTEGER NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
  label TEXT NOT NULL, expires TEXT NOT NULL DEFAULT '', filename TEXT NOT NULL, data BLOB NOT NULL, created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);
const MAX = 20;
const kind = (b) => b.subarray(0, 5).toString("latin1") === "%PDF-" ? "pdf" : b[0] === 0xff && b[1] === 0xd8 ? "jpg" : b.subarray(0, 4).toString("hex") === "89504e47" ? "png" : null;

export const listFor = (accountId) => db.prepare("SELECT id, label, expires, filename, created_at FROM contractor_documents WHERE account_id = ? ORDER BY id DESC").all(accountId).map((r) => ({ ...r }));
export const all = () => db.prepare("SELECT id, account_id, label, expires, filename, created_at FROM contractor_documents ORDER BY id DESC").all().map((r) => ({ ...r }));
export function add(accountId, buf, label, expires, fail) {
  const ext = buf?.length ? kind(buf) : null;
  if (!ext) fail("Upload a PDF, JPEG or PNG");
  const name = String(label || "").replace(/[\u0000-\u001f]+/g, " ").trim().slice(0, 80);
  if (!name) fail("Say what the document is");
  const until = String(expires || "");
  if (until && !/^\d{4}-\d{2}-\d{2}$/.test(until)) fail("Choose a proper expiry date");
  if (listFor(accountId).length >= MAX) fail(`That’s the most documents you can keep (${MAX})`);
  db.prepare("INSERT INTO contractor_documents (account_id, label, expires, filename, data) VALUES (?,?,?,?,?)")
    .run(accountId, name, until, `${name.replace(/[^\w .()-]/g, "_")}.${ext}`, buf);
  return listFor(accountId);
}
/** The file, only for its owner (or the office when accountId is null). */
export function file(id, accountId) {
  const f = db.prepare("SELECT account_id, filename, data FROM contractor_documents WHERE id = ?").get(id);
  return f && (accountId == null || f.account_id === accountId) ? { filename: f.filename, data: Buffer.from(f.data) } : null;
}
export function remove(id, accountId) {
  db.prepare("DELETE FROM contractor_documents WHERE id = ? AND account_id = ?").run(id, accountId);
  return listFor(accountId);
}
