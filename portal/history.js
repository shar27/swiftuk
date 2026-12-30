// What happened before the portal: contractors' own reports and invoices, and the reports we emailed to clients.
// Loaded from our email; it's the record of who did what, when it went out, and what it cost.
import { db } from "./db.js";

db.exec(`CREATE TABLE IF NOT EXISTS history_files (
  id INTEGER PRIMARY KEY,
  kind TEXT NOT NULL CHECK (kind IN ('contractor_report','contractor_invoice','sent_report')),
  account_id INTEGER, address TEXT NOT NULL DEFAULT '', number TEXT NOT NULL DEFAULT '',
  doc_date TEXT NOT NULL DEFAULT '', sent_on TEXT NOT NULL DEFAULT '', sent_to TEXT NOT NULL DEFAULT '',
  amount_pence INTEGER NOT NULL DEFAULT 0, filename TEXT NOT NULL, sha TEXT NOT NULL UNIQUE, data BLOB
)`);

const COLS = "id, kind, account_id, address, number, doc_date, sent_on, sent_to, amount_pence, filename, data IS NOT NULL AS has_file";
export function add(r) {
  const out = db.prepare(`INSERT OR IGNORE INTO history_files (kind, account_id, address, number, doc_date, sent_on, sent_to, amount_pence, filename, sha, data) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(r.kind, r.account_id ?? null, r.address || "", r.number || "", r.doc_date || "", r.sent_on || "", r.sent_to || "", r.amount_pence || 0, r.filename, r.sha, r.data ?? null);
  return Number(out.changes);
}
/** A contractor sees only their own work, never what we sent to clients. */
export const listFor = (accountId) => db.prepare(`SELECT id, kind, address, number, doc_date, amount_pence, filename FROM history_files WHERE account_id = ? AND kind != 'sent_report' ORDER BY doc_date DESC, id DESC`).all(accountId).map((r) => ({ ...r }));
export const all = () => db.prepare(`SELECT ${COLS} FROM history_files ORDER BY doc_date DESC, id DESC`).all().map((r) => ({ ...r }));
export function file(id, accountId, fail) {
  const r = db.prepare("SELECT account_id, kind, filename, data FROM history_files WHERE id = ?").get(id);
  if (!r?.data || (accountId !== null && (r.account_id !== accountId || r.kind === "sent_report"))) fail("File not found", 404);
  return { filename: r.filename, data: Buffer.from(r.data) };
}
