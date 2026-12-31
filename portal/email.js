import { db, STATUS_LABELS } from "./db.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const cfg = () => ({
  key: process.env.RESEND_API_KEY || "",
  from: process.env.FROM_EMAIL || "Job Board <onboarding@resend.dev>",
  notifyTo: (process.env.NOTIFY_TO || "").split(",").map((s) => s.trim()).filter(Boolean),
  events: (process.env.NOTIFY_EVENTS || "job_created,job_moved,task_added,task_completed").split(",").map((s) => s.trim()),
  baseUrl: process.env.BASE_URL || "",
});

function log(jobId, kind, to, subject, status, detail = "") {
  db.prepare("INSERT INTO emails (job_id, kind, to_addr, subject, status, detail) VALUES (?,?,?,?,?,?)").run(jobId, kind, to, subject, status, String(detail).slice(0, 500));
}

/** Send one email through Resend. Never throws: records the outcome in the emails table. */
export async function send({ jobId = null, kind, to, subject, text, html, replyTo, from, headers, cc, attachments }) {
  const c = cfg();
  const recipients = [].concat(to).filter(Boolean);
  const copies = [].concat(cc).filter(Boolean);
  const toStr = recipients.join(", ") + (copies.length ? ` (cc ${copies.join(", ")})` : "");
  if (!recipients.length) { log(jobId, kind, "(none)", subject, "skipped", "No recipient configured"); return { ok: false, status: "skipped", detail: "No recipient configured" }; }
  if (!c.key) { log(jobId, kind, toStr, subject, "skipped", "RESEND_API_KEY not set"); return { ok: false, status: "skipped", detail: "RESEND_API_KEY not set. Email not sent." }; }
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: { Authorization: `Bearer ${c.key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: from || c.from, to: recipients, subject, text, html, ...(replyTo ? { reply_to: replyTo } : {}), ...(headers ? { headers } : {}), ...(copies.length ? { cc: copies } : {}), ...(attachments ? { attachments } : {}) }),
      signal: AbortSignal.timeout(attachments ? 60000 : 15000),
    });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) { const d = body.message || `HTTP ${r.status}`; log(jobId, kind, toStr, subject, "failed", d); return { ok: false, status: "failed", detail: d }; }
    log(jobId, kind, toStr, subject, "sent", body.id || "");
    return { ok: true, status: "sent", id: body.id };
  } catch (e) {
    log(jobId, kind, toStr, subject, "failed", e.message);
    return { ok: false, status: "failed", detail: e.message };
  }
}

const wrap = (title, rows, link) => `<div style="font-family:system-ui,Segoe UI,Arial,sans-serif;max-width:560px;margin:auto;color:#1b2421">
<h2 style="margin:0 0 12px">${esc(title)}</h2>${rows.map(([k, v]) => `<p style="margin:4px 0"><strong>${esc(k)}:</strong> ${esc(v)}</p>`).join("")}
${link ? `<p style="margin-top:18px"><a href="${esc(link)}" style="background:#173f35;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">Open job board</a></p>` : ""}</div>`;

/** Alert YOU (NOTIFY_TO) about something that happened. Fire-and-forget. */
export function notify(event, job, extra = {}) {
  const c = cfg();
  if (event !== "lead_created" && event !== "call_lead" && event !== "report_uploaded" && event !== "contractor_signup" && event !== "contractor_joined" && event !== "photos_in" && event !== "contractor_invoice" && event !== "contractor_note" && event !== "contractor_rescheduled" && !c.events.includes(event)) return;   // new leads and contractor reports always alert you
  const j = (job.title || job.service || "Enquiry") + ((job.customer_name || job.name) ? ` (${job.customer_name || job.name})` : "");
  const map = {
    job_created: [`New job: ${j}`, "A new job was created", [["Job", job.title], ["Customer", job.customer_name], ["Phone", job.customer_phone], ["Address", job.address], ["Priority", job.priority], ["Due", job.due_date]]],
    call_lead: [`${job.urgent ? "URGENT: " : ""}Awaiting quote: ${job.name || job.company || job.phone || "phone enquiry"}`, "A caller is waiting for a quote", [["Name", job.name], ["Company", job.company], ["Phone", job.phone], ["Email", job.email], ["Property", job.address], ["Service", job.service], ["Details", String(job.message || "").slice(0, 1500)]]],
    lead_created: [`New lead: ${j}`, "A new lead arrived", [["Name", job.name], ["Phone", job.phone], ["Email", job.email], ["Where", job.address], ["Service", job.service], ["Source", job.source], ["Found us", job.found_via], ["Message", String(job.message || "").slice(0, 600)]]],
    job_moved: [`Job moved to ${STATUS_LABELS[job.status]}: ${j}`, `Job moved: ${STATUS_LABELS[extra.from]} → ${STATUS_LABELS[job.status]}`, [["Job", job.title], ["Customer", job.customer_name]]],
    task_added: [`Task added on ${j}`, "New task added", [["Job", job.title], ["Task", extra.task?.title], ["Due", extra.task?.due_date]]],
    photos_in: [`Photos in, report needed: ${j}`, "A contractor finished a visit. Download the photos from the job and send the report.", [["Job", job.title], ["Address", job.address], ["Contractor", extra.by], ["Photos", String(extra.count)]]],
    contractor_invoice: [`Contractor invoice ${extra.number}: ${extra.amount}`, "A contractor finished a job, so their invoice is ready to pay. Open it in Jobs → To pay.", [["From", extra.by], ["Amount", extra.amount], ["Job", job.title], ["Address", job.address]]],
    contractor_note: [`Contractor note: ${j}`, "A contractor added a note to a job", [["Job", job.title], ["Address", job.address], ["Contractor", extra.by], ["Note", extra.note]]],
    contractor_rescheduled: [`Job rescheduled: ${j}`, "A contractor changed the date of a job. The customer has not been told.", [["Job", job.title], ["Address", job.address], ["Contractor", extra.by], ["Date", extra.change], ["Reason", extra.note]]],
    contractor_signup: [`New contractor sign-up: ${job.name || job.email}`, "A contractor signed up. Approve them in Jobs → Contractors before assigning work.", [["Name", job.name], ["Email", job.email], ["Phone", job.phone], ["Trade", job.service]]],
    contractor_joined: [`${job.name} has signed up`, "A contractor you invited has set up their account.", [["Name", job.name], ["Email", job.email], ["Phone", job.phone], ["Trade", job.service]]],
    report_uploaded: [`Report uploaded: ${j}`, "A contractor finished a job", [["Job", job.title], ["Address", job.address], ["Contractor", extra.by], ["Invoice", extra.invoice], ["Needs you", extra.problem]]],
    task_completed: [`Task completed on ${j}`, "Task completed", [["Job", job.title], ["Task", extra.task?.title], ["Tasks done", extra.progress]]],
  };
  const m = map[event]; if (!m) return;
  const rows = m[2].filter(([, v]) => v);
  const text = m[1] + "\n\n" + rows.map(([k, v]) => `${k}: ${v}`).join("\n") + (c.baseUrl ? `\n\n${c.baseUrl}` : "");
  send({ jobId: event.startsWith("lead_") ? undefined : job.id || undefined, kind: event, to: c.notifyTo, subject: m[0], text, html: wrap(m[1], rows, c.baseUrl) });
}

/** Email the CUSTOMER a free-text update (manual, from the job screen). */
export function emailCustomer(job, message, subject) {
  const sub = subject || `Update on your job: ${job.title}`;
  return send({ jobId: job.id, kind: "customer_update", to: job.customer_email, subject: sub, text: message,
    html: `<div style="font-family:system-ui,Segoe UI,Arial,sans-serif;max-width:560px;margin:auto;color:#1b2421;white-space:pre-wrap">${esc(message)}</div>` });
}

/** Sign-in code email. The code is only in the body, never in the subject or the email log. */
export function sendLoginCode(user, code) {
  const text = `Your sign-in code is ${code}\n\nIt expires in 10 minutes. If you didn't try to sign in, you can ignore this email and your account stays safe.`;
  const html = `<div style="font-family:system-ui,Segoe UI,Arial,sans-serif;max-width:480px;margin:auto;color:#1b2421"><p>Your sign-in code is</p><p style="font-size:34px;letter-spacing:8px;font-weight:700;margin:8px 0;color:#173f35">${esc(code)}</p><p style="color:#5b6661">It expires in 10 minutes. If you didn't try to sign in, you can ignore this email.</p></div>`;
  return send({ kind: "login_otp", to: user.email, subject: "Your Job Board sign-in code", text, html });
}
