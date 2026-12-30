// Phone enquiries. The AI receptionist takes the call; when it ends, ElevenLabs sends us the details here
// and they go into Leads as "Awaiting quote".
import crypto from "node:crypto";
import { db } from "./db.js";
import * as leads from "./leads.js";

db.exec("CREATE TABLE IF NOT EXISTS call_log (conversation_id TEXT PRIMARY KEY, lead_id INTEGER, at TEXT NOT NULL DEFAULT (datetime('now')))");
export const AGENT_ID = "agent_4801makr13gpft09dqkw62w7gmg2";

/** The header is "t=<seconds>,v0=<hex HMAC-SHA256 of 't.body'>". Old messages are refused, so a captured one can't be replayed. */
export function signed(raw, header, secret, now = Date.now()) {
  const parts = String(header || "").split(",");
  const t = parts.find((p) => p.startsWith("t="))?.slice(2), given = parts.find((p) => p.startsWith("v0="))?.slice(3);
  if (!secret || !/^\d+$/.test(t || "") || !given || Math.abs(now - Number(t) * 1000) > 30 * 60_000) return false;
  const want = crypto.createHmac("sha256", secret).update(`${t}.`).update(raw).digest("hex");
  return given.length === want.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(want));
}

/** Returns the new lead, or null when there's nothing to add (another agent, a repeat delivery, or a hang-up). */
export function record(event, fail) {
  const d = event?.data;
  if (event?.type !== "post_call_transcription" || d?.agent_id !== AGENT_ID || !d.conversation_id) return null;
  if (db.prepare("SELECT 1 FROM call_log WHERE conversation_id = ?").get(String(d.conversation_id))) return null;
  const got = (k) => String(d.analysis?.data_collection_results?.[k]?.value ?? "").replace(/^(null|none|unknown|n\/a)$/i, "").trim();
  const callerId = String(d.metadata?.phone_call?.external_number || d.conversation_initiation_client_data?.dynamic_variables?.system__caller_id || "");
  const name = got("caller_name"), company = got("caller_company"), address = got("property_address_or_postcode"), service = got("service_requested");
  const phone = got("phone_number") || callerId, email = got("email_address").replace(/\s+/g, "");
  if (!name && !address && !service && !company) { db.prepare("INSERT INTO call_log (conversation_id) VALUES (?)").run(String(d.conversation_id)); return null; }
  const urgency = got("urgency_level"), callback = got("callback_preference");
  const said = (d.transcript || []).filter((t) => t.message).map((t) => `${t.role === "agent" ? "Assistant" : "Caller"}: ${t.message.replace(/\[[^\]]*\]\s*/g, "")}`).join("\n");
  const message = [urgency && urgency !== "standard" ? `URGENT (${urgency.replace(/_/g, " ")})` : "", d.analysis?.transcript_summary, callback && `Call back: ${callback}`,
    email && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) ? `Email as heard: ${email}` : "", callerId && callerId !== phone ? `Called from: ${callerId}` : "", said && `\n${said}`].filter(Boolean).join("\n");
  const { id } = leads.create({ source: "phone", status: "awaiting_quote", kind: "inbound", name, company, phone, address, service, message,
    email: /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(email) ? email : "", note: "Taken by the phone assistant. Check spellings before quoting." }, fail);
  db.prepare("INSERT INTO call_log (conversation_id, lead_id) VALUES (?, ?)").run(String(d.conversation_id), id);
  return { ...leads.get(id), urgent: !!urgency && urgency !== "standard" };
}
