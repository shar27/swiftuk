// "What have we sold this for before?" The answer comes from our own invoices, plus what contractors billed us.
import { db } from "./db.js";
import "./accounting.js"; // creates the invoice tables
import "./history.js";

/** Every line we've invoiced, newest first. Drafts and void invoices were never sold, so they're left out. */
export const sales = () => db.prepare(`SELECT l.id, i.number, i.issue_date AS date, i.customer_name AS customer, l.description, l.qty, l.unit_pence,
  CAST(ROUND(l.qty * l.unit_pence) AS INTEGER) AS total_pence, i.notes, COALESCE(j.address, '') AS site
  FROM invoice_lines l JOIN invoices i ON i.id = l.invoice_id LEFT JOIN jobs j ON j.id = i.job_id
  WHERE i.status NOT IN ('draft', 'void') ORDER BY i.issue_date DESC, i.id DESC, l.position`).all().map((r) => ({ ...r }));

/** What contractors billed us, so a price can be judged against what the work costs. */
export const costs = () => db.prepare("SELECT doc_date AS date, address, amount_pence FROM history_files WHERE kind = 'contractor_invoice' AND amount_pence > 0 ORDER BY doc_date DESC").all().map((r) => ({ ...r }));
