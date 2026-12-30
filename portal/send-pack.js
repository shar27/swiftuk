// Emails an invoice and its inspection report together, both as PDF attachments, with a copy to the client's accounts address.
import { db } from "./db.js";
import { send } from "./email.js";
import * as acc from "./accounting.js";
import { reportDocx } from "./inspections.js";
import { invoicePdf, reportPdf } from "./pdf.js";
import * as visits from "./visits.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const date = (iso) => (iso ? new Date(iso + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) : "-");
const EMAIL = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
const addresses = (v) => String(v || "").split(/[,;]/).map((s) => s.trim()).filter(Boolean);
const invoiceName = (inv) => `Invoice_${String(inv.number || "draft").replace(/[^\w.-]+/g, "_")}.pdf`;
const found = (id, fail) => { const inv = acc.loadInvoice(id); if (!inv) fail("Invoice not found", 404); return inv; };

/** An accounts address this client has been billed at before, e.g. invoices@theircompany. */
function accountsAddress(email) {
  const domain = String(email || "").split("@")[1];
  if (!domain) return "";
  const rows = db.prepare("SELECT customer_email AS e FROM invoices WHERE customer_email <> '' ORDER BY id DESC").all();
  return rows.map((r) => r.e.trim()).find((e) => /^(invoices?|accounts)@/i.test(e) && e.split("@")[1].toLowerCase() === domain.toLowerCase()) || "";
}

/** What the send screen starts with. */
export function packOptions(id, fail) {
  const inv = found(id, fail);
  const job = inv.job_id ? db.prepare("SELECT customer_email FROM jobs WHERE id = ?").get(inv.job_id) : null;
  const to = job?.customer_email || inv.customer_email || "";
  let cc = /^(invoices?|accounts)@/i.test(inv.customer_email) ? inv.customer_email : accountsAddress(inv.customer_email || to);
  if (cc.toLowerCase() === to.toLowerCase()) cc = "";
  const reports = db.prepare("SELECT id, address, iteration, date_text, job_id FROM inspection_reports ORDER BY id DESC LIMIT 100").all().map((r) => ({ ...r }));
  const linked = inv.job_id ? reports.find((r) => r.job_id === inv.job_id) : null;
  return { to, cc, reportId: linked?.id ?? null, reports: reports.map(({ job_id, ...r }) => r) };
}

export async function packInvoice(id, fail) {
  const inv = found(id, fail);
  return { filename: invoiceName(inv), data: await invoicePdf(inv, acc.getSettings(), { gbp: acc.gbp, date }) };
}

export async function packReport(reportId, fail) {
  const f = reportDocx(Number(reportId)); if (!f) fail("Choose the report to attach", 404);
  return { filename: f.filename.replace(/\.docx$/i, ".pdf"), data: await reportPdf(f.data) };
}

export async function sendPack(id, { to, cc, reportId }, baseUrl, fail) {
  const toList = addresses(to), ccList = addresses(cc);
  if (!toList.length) fail("Enter who to send it to");
  for (const a of [...toList, ...ccList]) if (!EMAIL.test(a)) fail(`“${a}” isn’t a valid email address`);
  const inv = found(id, fail);
  if (inv.status !== "issued") fail("Issue the invoice before sending it");
  const files = [await packInvoice(id, fail), await packReport(reportId, fail)];   // both must build before anything is sent
  const s = acc.getSettings(), link = acc.invoiceUrl(inv, baseUrl);
  const lines = ["Hello,", `Please find attached invoice ${inv.number} for ${acc.gbp(inv.total_pence)}, due on ${date(inv.due_date)}, and the inspection report.`];
  const sent = await send({ jobId: inv.job_id, kind: "invoice_report", to: toList, cc: ccList, replyTo: s.business_email || undefined,
    subject: `Invoice ${inv.number} and inspection report from ${s.business_name}`,
    text: `${lines.join("\n\n")}\n\nView the invoice online: ${link}\n\nThank you,\n${s.business_name}`,
    html: `<div style="font-family:system-ui,Segoe UI,Arial,sans-serif;max-width:560px;margin:auto;color:#1b2421">${lines.map((l) => `<p>${esc(l)}</p>`).join("")}<p><a href="${esc(link)}">View the invoice online</a></p><p>Thank you,<br>${esc(s.business_name)}</p></div>`,
    attachments: files.map((f) => ({ filename: f.filename, content: f.data.toString("base64") })) });
  if (sent.ok) visits.reportSent(Number(reportId)); // dates the next repeat visit
  return sent;
}
