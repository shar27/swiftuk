// An email you write yourself in the portal, to a lead or a contractor. Replies go to your own inbox.
import * as mail from "./email.js";

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export async function emailPerson(to, b, fail, deliver = mail.send, replies = "") {
  const subject = String(b?.subject ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 150);
  const body = String(b?.body ?? "").replace(/\r\n?/g, "\n").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, "").trim().slice(0, 5000);
  if (!to) fail("There's no email address for them");
  if (!subject || !body) fail("Write a subject and a message");
  const r = await deliver({ kind: "direct", to, subject, text: body, replyTo: replies || (process.env.NOTIFY_TO || "").split(",")[0].trim() || undefined,
    html: `<div style="font-family:system-ui,Segoe UI,Arial,sans-serif;white-space:pre-wrap;color:#1b2421">${esc(body)}</div>` });
  if (!r.ok) fail(`Not sent: ${r.detail}`, 502);
  return { subject, body };
}
