import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { db, STATUSES, board, getJob, moveJob } from "./db.js";
import * as pack from "./send-pack.js";
import { notify, emailCustomer, sendLoginCode } from "./email.js";
import * as auth from "./auth.js";
import * as acc from "./accounting.js";
import * as insp from "./inspections.js";
import * as bank from "./revolut.js";
import * as squareSync from "./square-sync.js";
import * as assist from "./assist.js";
import * as leads from "./leads.js";
import * as chat from "./chat.js";
import * as outreach from "./outreach.js";
import * as bookings from "./bookings.js";
import * as square from "./square.js";
import * as portals from "./portals.js";
import * as cal from "./calendar.js";
import * as ci from "./contractor-invoices.js";
import * as rooms from "./rooms.js";
import * as visits from "./visits.js";
import * as documents from "./documents.js";
import * as history from "./history.js";
import * as quotes from "./quotes.js";
import * as company from "./company.js";
import * as calls from "./calls.js";
import * as reminders from "./reminders.js";
import { emailPerson } from "./message.js";
import * as inbound from "./inbound.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const COOKIE = "jb_session";
/** Mount point, e.g. "/admin" when served under the website's address. Empty when standalone. */
const BASE = (process.env.BASE_PATH || "").replace(/\/+$/, "");

/* ---------- auth plumbing ---------- */
const cookie = (val, maxAge) => `${COOKIE}=${val}; HttpOnly; SameSite=Strict; Path=${BASE || "/"}; Max-Age=${maxAge}${process.env.COOKIE_SECURE === "1" ? "; Secure" : ""}`;
const tokenOf = (req) => { const m = (req.headers.cookie || "").split(/;\s*/).find((c) => c.startsWith(COOKIE + "=")); return m ? m.slice(COOKIE.length + 1) : ""; };
const currentUser = (req) => auth.sessionUser(tokenOf(req));
const clientIp = (req) => (process.env.TRUST_PROXY === "1" && (req.headers["x-forwarded-for"] || "").split(",")[0].trim()) || req.socket.remoteAddress || "?";

// 5 failures / 15 min per key (we key on both IP and username).
const fails = new Map();
const locked = (k) => { const a = fails.get(k); return !!a && a.reset > Date.now() && a.n >= 5; };
function addFail(k) {
  const now = Date.now(), a = fails.get(k);
  if (fails.size > 5000) for (const [key, v] of fails) if (v.reset < now) fails.delete(key);
  if (!a || a.reset < now) fails.set(k, { n: 1, reset: now + 15 * 60000 }); else a.n++;
}

// First run: create the initial admin from env if there are no users yet.
if (auth.userCount() === 0) {
  const { ADMIN_USERNAME: u, ADMIN_EMAIL: e, ADMIN_PASSWORD: p } = process.env;
  if (u && e && p) { try { await auth.createUser({ username: u, email: e, password: p }); console.log(`Created first user "${u}" from .env. You can now remove ADMIN_PASSWORD from .env.`); } catch (x) { console.error("Could not create first user:", x.message); } }
  else if (process.argv[1] === fileURLToPath(import.meta.url)) console.warn("No account yet. Open /admin in your browser and it will ask you to create one.");
}

/* ---------- helpers ---------- */
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }
const str = (v, max, { required = false, name = "field" } = {}) => {
  const s = typeof v === "string" ? v.trim() : v == null ? "" : String(v).trim();
  if (required && !s) throw new HttpError(400, `${name} is required`);
  if (s.length > max) throw new HttpError(400, `${name} is too long (max ${max})`);
  return s;
};
const dateStr = (v, name) => { const s = str(v, 10, { name }); if (s && !/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new HttpError(400, `${name} must be YYYY-MM-DD`); return s; };
const emailStr = (v) => { const s = str(v, 200, { name: "email" }); if (s && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s)) throw new HttpError(400, "Customer email looks invalid"); return s; };
const PRIORITIES = ["low", "normal", "high", "urgent"];

function readBody(req, limit = 100_000) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", (c) => { size += c.length; if (size > limit) { reject(new HttpError(413, "Request too large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => { if (!chunks.length) return resolve({}); try { const j = JSON.parse(Buffer.concat(chunks).toString()); resolve(j && typeof j === "object" ? j : {}); } catch { reject(new HttpError(400, "Invalid JSON")); } });
    req.on("error", reject);
  });
}
function readRaw(req, limit = 40_000_000) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on("data", (c) => { size += c.length; if (size > limit) { reject(new HttpError(413, "That file is too large")); req.destroy(); } else chunks.push(c); });
    req.on("end", () => resolve(Buffer.concat(chunks))); req.on("error", reject);
  });
}
const json = (res, code, data, headers = {}) => { res.writeHead(code, { "Content-Type": "application/json", "Cache-Control": "no-store", ...headers }); res.end(JSON.stringify(data)); };
const jobFields = (b, partial = false) => {
  const out = {};
  const has = (k) => !partial || k in b;
  if (has("title")) out.title = str(b.title, 140, { required: true, name: "Title" });
  if (has("customer_name")) out.customer_name = str(b.customer_name, 120, { name: "Customer name" });
  if (has("customer_phone")) out.customer_phone = str(b.customer_phone, 40, { name: "Phone" });
  if (has("customer_email")) out.customer_email = emailStr(b.customer_email);
  if (has("address")) out.address = str(b.address, 300, { name: "Address" });
  if (has("description")) out.description = str(b.description, 4000, { name: "Description" });
  if (has("due_date")) out.due_date = dateStr(b.due_date, "Due date");
  if (has("contractor_id")) {
    if (b.contractor_id == null || b.contractor_id === "") out.contractor_id = null;
    else { const c = portals.account(Number(b.contractor_id)); if (!c || c.role !== "contractor" || !c.approved) throw new HttpError(400, "Choose an approved contractor from the list"); out.contractor_id = c.id; }
  }
  if (b.invite_email) out.contractor_id = portals.invitee(b.invite_email, fail);
  if (has("repeat_weeks")) { const w = Number(b.repeat_weeks || 0); if (!Number.isInteger(w) || w < 0 || w > 52) throw new HttpError(400, "Choose how often it repeats"); out.repeat_weeks = w; }
  if (has("access")) out.access = str(b.access, 600);
  if (has("price_pence")) { const p = Number(b.price_pence || 0); if (!Number.isInteger(p) || p < 0 || p > 100_000_000) throw new HttpError(400, "Price must be a whole number of pence"); out.price_pence = p; }
  if (has("pay_pence")) { const p = Number(b.pay_pence || 0); if (!Number.isInteger(p) || p < 0 || p > 100_000_000) throw new HttpError(400, "Contractor pay must be a whole number of pence"); out.pay_pence = p; }
  if (has("priority")) { const p = str(b.priority || "normal", 10); if (!PRIORITIES.includes(p)) throw new HttpError(400, "Bad priority"); out.priority = p; }
  return out;
};
const need = (id, what = "Job") => { const j = getJob(id); if (!j) throw new HttpError(404, `${what} not found`); return j; };

/* ---------- routes ---------- */
const routes = [];
const route = (method, pattern, fn, { open = false, limit, raw = false, rawJson = false } = {}) => routes.push({ method, re: new RegExp(`^${pattern}$`), fn, open, limit, raw, rawJson });

const draftFor = (id) => inbound.prepare(id).catch((e) => console.error("draft:", e.message));
const GENERIC_BAD = "Wrong username or password";
async function issueCode(user) {
  const { id, code } = auth.startChallenge(user.id);
  const r = await sendLoginCode(user, code);
  if (r.status === "skipped") console.log(`[no email service] sign-in code for "${user.username}": ${code}  (set RESEND_API_KEY to email it)`);
  else if (!r.ok) { auth.dropChallenge(id); throw new HttpError(502, "We couldn’t send your sign-in code. Please try again shortly."); }
  return id;
}

// First run only: with no accounts yet, /admin offers to create yours. Closed for good once one exists.
route("GET", "/api/setup", (req, res) => json(res, 200, { needed: auth.userCount() === 0 }), { open: true });
route("POST", "/api/setup", async (req, res, _m, b) => {
  const ip = clientIp(req);
  if (locked("ip:" + ip)) throw new HttpError(429, "Too many attempts. Try again in 15 minutes.");
  if (auth.userCount() > 0) throw new HttpError(403, "Setup is already complete. Please sign in.");
  if (b.password !== b.confirm) throw new HttpError(400, "The two passwords don’t match");
  let id;
  try { id = await auth.createFirstUser({ username: String(b.username || "").trim(), email: String(b.email || "").trim(), password: b.password }); }
  catch (e) { addFail("ip:" + ip); throw new HttpError(400, e.message); }
  if (id == null) throw new HttpError(403, "Setup is already complete. Please sign in.");
  console.log(`Account "${String(b.username).trim()}" created through /admin setup.`);
  // They just chose the password in this browser, so sign them straight in. Every later sign-in uses the emailed code.
  json(res, 200, { ok: true }, { "Set-Cookie": cookie(auth.createSession(id), auth.SESSION_MS / 1000) });
}, { open: true });

// Step 1: username + password. Correct credentials trigger an emailed code; nothing is signed in yet.
route("POST", "/api/login", async (req, res, _m, b) => {
  const ip = clientIp(req), name = String(b.username || "").trim().toLowerCase().slice(0, 64);
  if (locked("ip:" + ip) || locked("u:" + name)) throw new HttpError(429, "Too many attempts. Try again in 15 minutes.");
  const user = auth.findUser(name);
  const ok = await auth.verifyPassword(String(b.password || "").slice(0, 200), user ? user.password_hash : auth.DUMMY_HASH);
  if (!user || !ok) { addFail("ip:" + ip); addFail("u:" + name); throw new HttpError(401, GENERIC_BAD); }
  json(res, 200, { challenge: await issueCode(user), emailHint: auth.maskEmail(user.email) });
}, { open: true });

// Step 2: the emailed code. Only now do we create a session.
route("POST", "/api/login/verify", (req, res, _m, b) => {
  const ip = clientIp(req);
  if (locked("ip:" + ip)) throw new HttpError(429, "Too many attempts. Try again in 15 minutes.");
  const r = auth.checkChallenge(b.challenge, b.code);
  if (r.error) { addFail("ip:" + ip); throw Object.assign(new HttpError(401, r.error), { fatal: !!r.fatal }); }
  fails.delete("ip:" + ip);
  json(res, 200, { ok: true }, { "Set-Cookie": cookie(auth.createSession(r.userId), auth.SESSION_MS / 1000) });
}, { open: true });

route("POST", "/api/login/resend", async (req, res, _m, b) => {
  const ip = clientIp(req);
  if (locked("ip:" + ip)) throw new HttpError(429, "Too many attempts. Try again in 15 minutes.");
  const r = auth.resendChallenge(b.challenge);
  if (r.error) throw Object.assign(new HttpError(r.error === "expired" ? 401 : 429, r.error === "expired" ? "That sign-in has expired. Please start again." : r.error), { fatal: r.error === "expired" || !!r.fatal });
  const user = db.prepare("SELECT * FROM users WHERE id = ?").get(r.userId);
  const sent = await sendLoginCode(user, r.code);
  if (sent.status === "skipped") console.log(`[no email service] sign-in code for "${user.username}": ${r.code}`);
  else if (!sent.ok) throw new HttpError(502, "We couldn’t send your sign-in code. Please try again shortly.");
  json(res, 200, { ok: true });
}, { open: true });

route("POST", "/api/logout", (req, res) => { auth.deleteSession(tokenOf(req)); json(res, 200, { ok: true }, { "Set-Cookie": cookie("", 0) }); }, { open: true });
route("GET", "/api/me", (req, res) => { const u = currentUser(req); json(res, 200, { authenticated: !!u, username: u?.username }); }, { open: true });

// The board also carries what contractors did in their portal, so it matches what they and the calendars see.
const portalBits = () => {
  const names = new Map(db.prepare("SELECT id, name, email FROM portal_accounts WHERE role = 'contractor'").all().map((r) => [r.id, r.name || r.email]));
  const files = new Map(db.prepare("SELECT job_id, COUNT(*) n FROM job_files WHERE kind = 'report' GROUP BY job_id").all().map((r) => [r.job_id, r.n]));
  const photos = new Map(db.prepare("SELECT job_id, COUNT(*) n FROM job_files WHERE kind = 'photo' GROUP BY job_id").all().map((r) => [r.job_id, r.n]));
  const last = new Map(db.prepare("SELECT job_id, MAX(created_at) at FROM job_updates GROUP BY job_id").all().map((r) => [r.job_id, r.at]));
  return (j) => ({ ...j, contractor_name: j.contractor_id ? names.get(j.contractor_id) || "" : "", report_files: files.get(j.id) || 0, photos: photos.get(j.id) || 0, photos_done: !!j.photos_done_at, last_update: last.get(j.id) || "" });
};
route("GET", "/api/board", (req, res) => json(res, 200, { statuses: STATUSES, jobs: board().map(portalBits()), emailEnabled: !!process.env.RESEND_API_KEY, notifyTo: process.env.NOTIFY_TO || "" }));

route("POST", "/api/jobs", (req, res, _m, b) => {
  const f = jobFields(b);
  const r = db.prepare(`INSERT INTO jobs (title, customer_name, customer_phone, customer_email, address, description, due_date, priority)
    VALUES (?,?,?,?,?,?,?,?)`).run(f.title, f.customer_name, f.customer_phone, f.customer_email, f.address, f.description, f.due_date, f.priority || "normal");
  const id = Number(r.lastInsertRowid);
  db.prepare("UPDATE jobs SET contractor_id = ?, price_pence = ?, pay_pence = ?, access = ?, repeat_weeks = ? WHERE id = ?").run(f.contractor_id ?? null, f.price_pence || 0, f.pay_pence || 0, f.access || "", f.repeat_weeks || 0, id);
  moveJob(id, "new", 0);
  if (f.repeat_weeks && !f.due_date) visits.applyRepeat(id); // a date you typed wins
  const job = getJob(id);
  notify("job_created", job);
  portals.emailAssigned(id);
  json(res, 201, getJob(id));
});

route("PATCH", "/api/jobs/(\\d+)", async (req, res, m, b) => {
  const id = Number(m[1]); need(id);
  const f = jobFields(b, true), keys = Object.keys(f);
  // A different contractor or different pay has to be accepted afresh, unless the work is already done.
  const changed = ["contractor_id", "pay_pence"].some((k) => k in f && (f[k] ?? null) !== (db.prepare("SELECT contractor_id, pay_pence FROM jobs WHERE id = ?").get(id)[k] ?? null));
  const newContractor = f.contractor_id && f.contractor_id !== db.prepare("SELECT contractor_id FROM jobs WHERE id = ?").get(id).contractor_id;
  const newRepeat = "repeat_weeks" in f && f.repeat_weeks !== db.prepare("SELECT repeat_weeks FROM jobs WHERE id = ?").get(id).repeat_weeks;
  if (changed && !db.prepare("SELECT photos_done_at FROM jobs WHERE id = ?").get(id).photos_done_at) { f.accepted_at = ""; keys.push("accepted_at"); }
  if (keys.length) db.prepare(`UPDATE jobs SET ${keys.map((k) => `${k} = ?`).join(", ")}, updated_at = datetime('now') WHERE id = ?`).run(...keys.map((k) => f[k]), id);
  if ("pay_pence" in f) await ci.autoInvoice(id); // pay set after the job was finished
  if (newRepeat) visits.applyRepeat(id);
  if (newContractor) portals.emailAssigned(id);
  json(res, 200, getJob(id));
});

route("POST", "/api/jobs/(\\d+)/move", (req, res, m, b) => {
  const id = Number(m[1]), before = need(id);
  if (!STATUSES.includes(b.status)) throw new HttpError(400, "Bad status");
  moveJob(id, b.status, Number.isInteger(b.index) ? b.index : undefined);
  if (b.status === "done" && before.status !== "done") visits.rollOver(id);
  const job = getJob(id);
  if (before.status !== job.status) notify("job_moved", job, { from: before.status });
  json(res, 200, job);
});

route("DELETE", "/api/jobs/(\\d+)", (req, res, m) => { need(Number(m[1])); db.prepare("DELETE FROM jobs WHERE id = ?").run(Number(m[1])); json(res, 200, { ok: true }); });

route("POST", "/api/jobs/(\\d+)/tasks", (req, res, m, b) => {
  const job = need(Number(m[1]));
  const title = str(b.title, 200, { required: true, name: "Task" }), due = dateStr(b.due_date, "Due date");
  const r = db.prepare("INSERT INTO tasks (job_id, title, due_date) VALUES (?,?,?)").run(job.id, title, due);
  const task = db.prepare("SELECT * FROM tasks WHERE id = ?").get(r.lastInsertRowid);
  notify("task_added", job, { task });
  json(res, 201, { ...task, done: false });
});

route("PATCH", "/api/tasks/(\\d+)", (req, res, m, b) => {
  const t = db.prepare("SELECT * FROM tasks WHERE id = ?").get(Number(m[1]));
  if (!t) throw new HttpError(404, "Task not found");
  const title = "title" in b ? str(b.title, 200, { required: true, name: "Task" }) : t.title;
  const due = "due_date" in b ? dateStr(b.due_date, "Due date") : t.due_date;
  const done = "done" in b ? (b.done ? 1 : 0) : t.done;
  db.prepare("UPDATE tasks SET title = ?, due_date = ?, done = ? WHERE id = ?").run(title, due, done, t.id);
  const updated = db.prepare("SELECT * FROM tasks WHERE id = ?").get(t.id);
  if (!t.done && done) {
    const job = getJob(t.job_id);
    notify("task_completed", job, { task: updated, progress: `${job.tasks.filter((x) => x.done).length}/${job.tasks.length}` });
  }
  json(res, 200, { ...updated, done: !!updated.done });
});

route("DELETE", "/api/tasks/(\\d+)", (req, res, m) => { db.prepare("DELETE FROM tasks WHERE id = ?").run(Number(m[1])); json(res, 200, { ok: true }); });

route("GET", "/api/jobs/(\\d+)/emails", (req, res, m) => json(res, 200, db.prepare("SELECT id, kind, to_addr, subject, status, detail, created_at FROM emails WHERE job_id = ? ORDER BY id DESC LIMIT 50").all(Number(m[1]))));

route("POST", "/api/jobs/(\\d+)/email", async (req, res, m, b) => {
  const job = need(Number(m[1]));
  if (!job.customer_email) throw new HttpError(400, "This job has no customer email");
  const message = str(b.message, 5000, { required: true, name: "Message" });
  const r = await emailCustomer(job, message, str(b.subject, 200, { name: "Subject" }));
  json(res, r.ok ? 200 : 502, r);
});

/* ---------- accounting ---------- */
const fail = (msg, code = 400) => { throw new HttpError(code, msg); };
const baseUrl = () => (process.env.BASE_URL || "").replace(/\/+$/, "");
const q = (url, k) => new URL(url, "http://x").searchParams.get(k) || "";
const rangeOf = (req) => ({ from: q(req.url, "from"), to: q(req.url, "to") });
const idOf = (m) => Number(m[1]);
const invoiceFull = (inv) => ({ ...inv, payments: acc.paymentsOf(inv.id), emails: acc.emailLog().get(inv.number) || [], link: acc.invoiceUrl(inv, baseUrl()) });
const download = (res, name, text) => { res.writeHead(200, { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${name}"`, "Cache-Control": "no-store" }); res.end(text); };

route("GET", "/api/acc/meta", (req, res) => json(res, 200, { categories: acc.CATEGORIES, settings: acc.getSettings() }));
route("PUT", "/api/acc/settings", (req, res, _m, b) => json(res, 200, { settings: acc.saveSettings(b, fail) }));

route("GET", "/api/acc/invoices", (req, res) => {
  const log = acc.emailLog();
  json(res, 200, { invoices: acc.listInvoices().map((i) => ({ ...i, last_email: log.get(i.number)?.[0] || null })) });
});
route("GET", "/api/acc/invoices/(\\d+)", (req, res, m) => { const i = acc.loadInvoice(idOf(m)); if (!i) fail("Invoice not found", 404); json(res, 200, { invoice: invoiceFull(i) }); });
route("POST", "/api/acc/invoices", (req, res, _m, b) => json(res, 201, { invoice: invoiceFull(acc.createInvoice(b, fail)) }));
route("PATCH", "/api/acc/invoices/(\\d+)", (req, res, m, b) => json(res, 200, { invoice: invoiceFull(acc.updateInvoice(idOf(m), b, fail)) }));
route("DELETE", "/api/acc/invoices/(\\d+)", (req, res, m) => { acc.deleteDraft(idOf(m), fail); json(res, 200, { ok: true }); });
route("POST", "/api/acc/invoices/(\\d+)/issue", (req, res, m) => json(res, 200, { invoice: invoiceFull(acc.issueInvoice(idOf(m), fail)) }));
route("POST", "/api/acc/invoices/(\\d+)/void", (req, res, m) => json(res, 200, { invoice: invoiceFull(acc.voidInvoice(idOf(m), fail)) }));
route("POST", "/api/acc/invoices/(\\d+)/payments", (req, res, m, b) => json(res, 200, { invoice: invoiceFull(acc.recordPayment(idOf(m), b, fail)) }));
route("POST", "/api/acc/invoices/(\\d+)/send", async (req, res, m) => {
  const id = idOf(m);
  acc.issueInvoice(id, fail);                                  // sending a draft issues it first
  const r = await acc.emailInvoice(id, baseUrl(), fail);
  json(res, 200, { invoice: invoiceFull(acc.loadInvoice(id)), email: { ok: r.ok, status: r.status, detail: r.detail } });
});

const pdfFile = (res, f) => { res.writeHead(200, { "Content-Type": "application/pdf", "Content-Disposition": `inline; filename="${f.filename.replace(/[^\w .()-]/g, "_")}"`, "Cache-Control": "private, no-store" }); res.end(f.data); };
route("GET", "/api/acc/invoices/(\\d+)/pack", (req, res, m) => json(res, 200, pack.packOptions(idOf(m), fail)));
route("GET", "/api/acc/invoices/(\\d+)/invoice\\.pdf", async (req, res, m) => pdfFile(res, await pack.packInvoice(idOf(m), fail)));
route("GET", "/api/inspections/(\\d+)/report\\.pdf", async (req, res, m) => pdfFile(res, await pack.packReport(idOf(m), fail)));
route("POST", "/api/acc/invoices/(\\d+)/pack", async (req, res, m, b) => {
  const r = await pack.sendPack(idOf(m), b || {}, baseUrl(), fail);
  json(res, 200, { email: { ok: r.ok, status: r.status, detail: r.detail } });
});

route("GET", "/api/acc/transactions", (req, res) => json(res, 200, { transactions: acc.listTransactions({ ...rangeOf(req), uncategorised: q(req.url, "uncategorised") === "1" }) }));
route("POST", "/api/acc/transactions", (req, res, _m, b) => json(res, 201, { id: acc.createTransaction(b, fail) }));
route("PATCH", "/api/acc/transactions/(\\d+)", (req, res, m, b) => { acc.updateTransaction(idOf(m), b, fail); json(res, 200, { ok: true }); });
route("DELETE", "/api/acc/transactions/(\\d+)", (req, res, m) => { if (!acc.deleteTransaction(idOf(m), fail)) fail("Transaction not found", 404); json(res, 200, { ok: true }); });
route("POST", "/api/acc/transactions/import", (req, res, _m, b) => json(res, 200, acc.importTransactions(b.rows, fail)), { limit: 2_000_000 });

const companyView = (record, error = "") => { const s = acc.getSettings(); return { record, error, source: company.url(record?.number || s.company_number || company.DEFAULT_NUMBER), settings: s }; };
route("GET", "/api/company", async (req, res) => {
  let record = company.saved(), error = "";
  if (!record) try { record = await company.refresh(acc.getSettings().company_number || company.DEFAULT_NUMBER); } catch (e) { error = e.message; }
  json(res, 200, companyView(record, error));
});
route("POST", "/api/company/refresh", async (req, res) => {
  let record; try { record = await company.refresh(acc.getSettings().company_number || company.DEFAULT_NUMBER); } catch (e) { fail(e.message, 502); }
  json(res, 200, companyView(record));
});
route("GET", "/api/quotes", (req, res) => json(res, 200, { ai: assist.available(), sales: quotes.sales() }));
route("POST", "/api/quotes/ask", async (req, res, _m, b) => {
  const question = String(b?.question || "").trim().slice(0, 500);
  if (question.length < 3) fail("Type what you want to price");
  if (!assist.available()) fail("The AI helper isn’t switched on", 404);
  const sales = quotes.sales();
  if (!sales.length) fail("There are no invoices to look through yet");
  try { json(res, 200, await assist.askPrices(question, sales, quotes.costs())); } catch (e) { fail(e.message, 502); }
}, { limit: 4_000 });
route("GET", "/api/assist", (req, res) => json(res, 200, { ai: assist.available() }));
route("POST", "/api/assist/columns", async (req, res, _m, b) => {
  if (!assist.available()) fail("The AI helper isn’t switched on", 404);
  try { json(res, 200, { map: await assist.mapColumns(b?.headers, b?.rows) }); } catch (e) { fail(e.message, 502); }
});
route("POST", "/api/assist/categories", async (req, res) => {
  const lines = db.prepare("SELECT id, date, description, amount_pence FROM transactions WHERE category = '' AND invoice_id IS NULL ORDER BY date DESC, id DESC LIMIT 300").all().map((r) => ({ ...r }));
  let found; try { found = await assist.categorise(lines); } catch (e) { fail(e.message, 502); }
  const by = new Map(lines.map((l) => [l.id, l]));
  json(res, 200, { total: lines.length, ai: assist.available(), suggestions: found.map((f) => ({ ...f, date: by.get(f.id).date, description: by.get(f.id).description, amount_pence: by.get(f.id).amount_pence })) });
});
route("POST", "/api/acc/transactions/categorise", (req, res, _m, b) => json(res, 200, acc.categoriseMany(b?.items, fail)));
route("POST", "/api/assist/lead", async (req, res, _m, b) => {
  if (!assist.available()) fail("The AI helper isn’t switched on", 404);
  try { json(res, 200, { lead: await assist.extractLead(b?.text) }); } catch (e) { fail(e.message, 502); }
});
route("GET", "/api/leads", (req, res) => { const u = new URL(req.url, "http://x"); json(res, 200, { ...leads.list({ status: u.searchParams.get("status") || "", q: u.searchParams.get("q") || "", kind: u.searchParams.get("kind") || "" }), statuses: leads.STATUSES, sources: leads.SOURCES }); });
route("POST", "/api/leads", (req, res, _m, b) => json(res, 201, { lead: leads.get(leads.create(b, fail).id) }));
route("PATCH", "/api/leads/(\\d+)", (req, res, m, b) => json(res, 200, { lead: leads.update(idOf(m), b, fail) }));
route("DELETE", "/api/leads/(\\d+)", (req, res, m) => { if (!leads.remove(idOf(m))) fail("Lead not found", 404); json(res, 200, { ok: true }); });
route("GET", "/api/leads/(\\d+)/notes", (req, res, m) => json(res, 200, { notes: leads.notes(idOf(m)), files: inbound.files(idOf(m)), draft: inbound.draftOf(idOf(m)) }));
route("GET", "/api/leads/(\\d+)/files/(\\d+)", (req, res, m) => {
  const f = inbound.file(Number(m[1]), Number(m[2])); if (!f) fail("Not found", 404);
  res.writeHead(200, { "Content-Type": f.type, "Content-Length": f.size, "Cache-Control": "private, no-store", "Content-Disposition": `${f.type.startsWith("image/") ? "inline" : "attachment"}; filename="${f.filename}"` });
  res.end(Buffer.from(f.data));
});
route("POST", "/api/leads/(\\d+)/draft", async (req, res, m, b) => { await inbound.sendDraft(idOf(m), b, fail); json(res, 200, { ok: true }); });
route("DELETE", "/api/leads/(\\d+)/draft", (req, res, m) => { inbound.dismissDraft(idOf(m)); json(res, 200, { ok: true }); });
// Resend tells us an email has arrived. Only its id is used; see inbound.js.
route("POST", "/api/inbound/resend", async (req, res, _m, raw) => {
  let event; try { event = JSON.parse(raw); } catch { fail("Bad request"); }
  try { json(res, 200, { ok: true, result: await inbound.receive(event) }); }
  catch (e) { console.error("inbound:", e.message); fail("Try again", 500); }
}, { open: true, rawJson: true, limit: 200_000 });
route("POST", "/api/leads/(\\d+)/notes", (req, res, m, b) => json(res, 201, { notes: leads.addNote(idOf(m), b?.text, fail) }));
route("POST", "/api/leads/(\\d+)/email", async (req, res, m, b) => {
  const lead = leads.get(idOf(m)); if (!lead) fail("Lead not found", 404);
  const sent = await emailPerson(lead.email, b, fail, undefined, inbound.address());
  json(res, 200, { notes: leads.addNote(lead.id, `Emailed them: ${sent.subject}\n${sent.body}`, fail) });
});
route("POST", "/api/leads/(\\d+)/convert", (req, res, m) => json(res, 200, leads.convertToJob(idOf(m), fail)));
// The website's enquiry form posts here (server to server). Needs LEADS_SECRET; without it the endpoint doesn't exist.
// The phone assistant's call reports. Only ElevenLabs knows the signing secret.
route("POST", "/api/calls/elevenlabs", (req, res, _m, raw) => {
  const secret = process.env.ELEVENLABS_WEBHOOK_SECRET || "";
  if (!secret) fail("Not found", 404);
  if (!calls.signed(raw, req.headers["elevenlabs-signature"], secret)) fail("Not allowed", 401);
  let event; try { event = JSON.parse(raw.toString("utf8")); } catch { fail("Bad request"); }
  const lead = calls.record(event, fail);
  if (lead) { notify("call_lead", lead); draftFor(lead.id); }
  json(res, 200, { ok: true });
}, { open: true, rawJson: true, limit: 2_000_000 });
route("POST", "/api/leads/intake", (req, res, _m, b) => {
  const secret = process.env.LEADS_SECRET || "";
  const given = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const ok = secret.length >= 16 && given.length === secret.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(secret));
  if (!secret) fail("Not found", 404);
  if (!ok) fail("Not allowed", 401);
  const r = leads.create({ source: "website", name: b.name, email: b.email, phone: b.phone, address: b.postcode ? `Postcode ${b.postcode}` : b.address, service: b.service, message: b.message, found_via: b.found_via,
    note: /^[\w.-]{3,100}$/.test(String(b.site || "")) ? `Via ${b.site}` : "" }, fail, { dedupe: true }); // which of our websites it came from
  if (!r.duplicate) { notify("lead_created", leads.get(r.id)); draftFor(r.id); }
  json(res, 200, { ok: true, id: r.id, duplicate: r.duplicate });
}, { open: true, limit: 30_000 });
// Website bookings. Only the site's own worker may call these two (same shared secret as the enquiry form).
const fromSite = (req) => {
  const secret = process.env.LEADS_SECRET || "", given = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  if (!secret) fail("Not found", 404);
  if (secret.length < 16 || given.length !== secret.length || !crypto.timingSafeEqual(Buffer.from(given), Buffer.from(secret))) fail("Not allowed", 401);
};
const attempts = new Map(); // card attempts per visitor, to stop stolen-card testing
function limitCard(ip) {
  const now = Date.now();
  for (const [k, v] of attempts) if (v.reset < now) attempts.delete(k);
  const a = attempts.get(ip) || { n: 0, reset: now + 15 * 60000 };
  if (a.n >= 6) fail("Too many attempts. Please try again in 15 minutes.", 429);
  a.n++; attempts.set(ip, a);
}
route("GET", "/api/public/booking", (req, res) => {
  fromSite(req);
  json(res, 200, bookings.enabled() ? { enabled: true, pricePence: bookings.PRICE_PENCE, noticeDays: bookings.NOTICE_DAYS, square: square.publicConfig() } : { enabled: false });
}, { open: true });
route("POST", "/api/public/booking", async (req, res, _m, b) => {
  fromSite(req);
  limitCard(String(req.headers["x-visitor-ip"] || "").slice(0, 64));
  json(res, 200, await bookings.create(b, fail));
}, { open: true, limit: 12_000 });
// Called from the public invoice page; the long secret invoice token is the permission.
route("POST", "/api/public/invoices/([A-Za-z0-9_-]{20,64})/pay", async (req, res, m, b) => {
  limitCard(clientIp(req));
  json(res, 200, await bookings.payInvoice(m[1], b, fail));
}, { open: true, limit: 4_000 });
// The website chat assistant. Only the site's own worker may call this (shared secret); it passes the visitor's IP for rate limiting.
route("POST", "/api/public/chat", async (req, res, _m, b) => {
  if (!chat.enabled()) fail("Not found", 404);
  if (!chat.secretOk(req.headers.authorization)) fail("Not allowed", 401);
  const r = await chat.turn({ messages: b?.messages, found_via: b?.found_via, ip: String(req.headers["x-visitor-ip"] || "").slice(0, 64) }, (event, lead) => { notify(event, lead); draftFor(lead.id); });
  json(res, r.status, r.body);
}, { open: true, limit: 12_000 });
route("GET", "/api/outreach", (req, res) => json(res, 200, outreach.status()));
route("POST", "/api/outreach/prospects", (req, res, _m, b) => json(res, 200, outreach.addProspects(b?.rows, fail)), { limit: 200_000 });
route("POST", "/api/outreach/(\\d+)/draft", async (req, res, m) => json(res, 200, { lead: await outreach.draft(idOf(m), fail) }));
route("PUT", "/api/outreach/(\\d+)/draft", (req, res, m, b) => json(res, 200, { lead: outreach.saveDraft(idOf(m), b, fail) }));
route("POST", "/api/outreach/(\\d+)/send", async (req, res, m) => json(res, 200, { lead: await outreach.sendFirst(idOf(m), fail) }));
route("POST", "/api/outreach/(\\d+)/stop", (req, res, m, b) => json(res, 200, { lead: outreach.stop(idOf(m), b?.how, fail) }));
route("GET", "/api/outreach/(\\d+)/history", (req, res, m) => json(res, 200, { emails: outreach.history(idOf(m)) }));
route("POST", "/api/outreach/run", async (req, res) => json(res, 200, await outreach.runFollowups()));
route("GET", "/api/bank", (req, res) => json(res, 200, { bank: bank.status() }));
route("POST", "/api/bank/sync", async (req, res, _m, b) => {
  if (!bank.configured()) fail("The Revolut API key isn’t set up yet");
  const days = b?.days == null ? undefined : Number(b.days);
  if (days !== undefined && !(Number.isInteger(days) && days >= 1 && days <= 730)) fail("Choose between 1 and 730 days");
  try { json(res, 200, { result: await bank.sync({ days }), bank: bank.status() }); }
  catch (e) { fail(e.message, 502); }
});
route("GET", "/api/acc/report", (req, res) => { const { from, to } = rangeOf(req); json(res, 200, { report: acc.report(from, to, fail) }); });
route("GET", "/api/acc/export/transactions", (req, res) => { const { from, to } = rangeOf(req); download(res, "transactions.csv", acc.transactionsCsv(from, to)); });
route("GET", "/api/acc/export/invoices", (req, res) => download(res, "invoices.csv", acc.invoicesCsv()));

/* ---------- inspection reports ---------- */
route("POST", "/api/inspections/inspect", (req, res, _m, buf) => json(res, 200, insp.inspectPdf(buf, fail)), { raw: true, limit: 40_000_000 });
route("POST", "/api/inspections/template", (req, res, _m, buf) => json(res, 201, insp.importTemplate(buf, fail)), { raw: true, limit: 40_000_000 });
route("POST", "/api/inspections/generate", (req, res, _m, b) => json(res, 201, { report: insp.generate(b, fail) }));
route("GET", "/api/inspections", (req, res) => json(res, 200, { reports: insp.listReports() }));
route("DELETE", "/api/inspections/(\\d+)", (req, res, m) => { if (!insp.deleteReport(Number(m[1]))) fail("Report not found", 404); json(res, 200, { ok: true }); });
route("GET", "/api/inspections/(\\d+)", (req, res, m) => json(res, 200, { report: insp.reportDetails(Number(m[1]), fail) }));
route("PATCH", "/api/inspections/(\\d+)", (req, res, m, b) => json(res, 200, { report: insp.updateReport(Number(m[1]), b || {}, fail) }));
route("GET", "/api/inspections/(\\d+)/view", (req, res, m) => {
  const html = insp.viewReport(Number(m[1])); if (html == null) fail("Report not found", 404);
  // Shown in a frame on our own reports page. No scripts at all; only its own styles and embedded pictures.
  res.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'", "Cache-Control": "no-store" });
  res.end(html);
});
route("GET", "/api/inspections/(\\d+)/download", (req, res, m) => {
  const f = insp.getReportFile(Number(m[1])); if (!f) fail("Report not found", 404);
  res.writeHead(200, { "Content-Type": "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "Content-Disposition": `attachment; filename="${f.filename.replace(/[^\w .-]/g, "_")}"`, "Cache-Control": "no-store" });
  res.end(f.data);
});

/* ---------- customer and contractor portals ---------- */
// Admin side: contractor accounts, and what contractors have posted on a job.
route("GET", "/api/portal/contractors", (req, res) => json(res, 200, { contractors: portals.contractors().map((c) => { const { percent, missing } = ci.profile(c); return { ...c, percent, missing }; }), urls: { customer: portals.portalUrl("customer"), contractor: portals.portalUrl("contractor") } }));
route("POST", "/api/portal/contractors", (req, res, _m, b) => json(res, 201, { contractor: portals.addContractor(b, fail) }));
route("POST", "/api/portal/contractors/(\\d+)/email", async (req, res, m, b) => {
  const c = portals.account(idOf(m)); if (!c || c.role !== "contractor") fail("Contractor not found", 404);
  await emailPerson(c.email, b, fail);
  json(res, 200, { ok: true });
});
route("POST", "/api/portal/contractors/(\\d+)/approve", (req, res, m) => { if (!portals.approveContractor(idOf(m))) fail("Contractor not found", 404); json(res, 200, { ok: true }); });
route("DELETE", "/api/portal/contractors/(\\d+)", (req, res, m) => { if (!portals.removeContractor(idOf(m))) fail("Contractor not found", 404); json(res, 200, { ok: true }); });
route("GET", "/api/jobs/(\\d+)/portal", (req, res, m) => { need(idOf(m)); json(res, 200, portals.adminJobExtras(idOf(m))); });
route("GET", "/api/files/(\\d+)", (req, res, m) => sendFile(res, portals.fileFor(null, idOf(m))));
route("GET", "/api/jobs/(\\d+)/photos.zip", (req, res, m) => {
  const z = portals.photosZip(idOf(m)); if (!z) fail("No photos on this job", 404);
  res.writeHead(200, { "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="job-${idOf(m)}-photos.zip"`, "Content-Length": z.length, "Cache-Control": "private, no-store" });
  res.end(z);
});
// We upload the finished report: the customer sees it in their portal, gets an email, and the invoice is issued.
route("POST", "/api/jobs/(\\d+)/report", async (req, res, m, buf) => json(res, 200, await portals.sendReport(idOf(m), buf, q(req.url, "filename"), fail)), { raw: true, limit: 40_000_000 });

const PCOOKIE = (role) => `jb_${role}`;
// Lax, not Strict, so the link in the "report ready" email opens the portal signed in. Writes still need JSON or a PDF body, which a cross-site form can't send.
const pcookie = (role, val, maxAge) => `${PCOOKIE(role)}=${val}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${maxAge}${process.env.COOKIE_SECURE === "1" ? "; Secure" : ""}`;
const ptoken = (req, role) => { const m = (req.headers.cookie || "").split(/;\s*/).find((c) => c.startsWith(PCOOKIE(role) + "=")); return m ? m.slice(PCOOKIE(role).length + 1) : ""; };
const pme = (req, role) => { const a = portals.sessionAccount(ptoken(req, role), role); if (!a) fail("Please sign in", 401); return a; };
function sendFile(res, f) {
  if (!f) fail("File not found", 404);
  res.writeHead(200, { "Content-Type": portals.fileType(f.filename), "Content-Disposition": `attachment; filename="${f.filename.replace(/[^\w .()-]/g, "_")}"`, "Content-Length": f.size, "Cache-Control": "private, no-store" });
  res.end(f.data);
}
const R = "(customer|contractor)";
route("POST", `/api/p/${R}/login`, async (req, res, m, b) => {
  const ip = clientIp(req), email = String(b.email || "").trim().toLowerCase().slice(0, 200);
  if (locked("ip:" + ip) || locked("pe:" + email)) fail("Too many attempts. Try again in 15 minutes.", 429);
  addFail("pe:" + email); // every code request counts, so nobody can flood an inbox
  json(res, 200, await portals.startLogin(m[1], email, fail));
}, { open: true, limit: 2_000 });
/* ---------- calendar subscriptions ---------- */
const calOrigin = (role) => role === "contractor" && process.env.CONTRACTOR_HOST ? `https://${process.env.CONTRACTOR_HOST}` : baseUrl();
const calLinks = (url, name) => ({ url, google: `https://calendar.google.com/calendar/r?cid=${encodeURIComponent(url.replace(/^https:/, "webcal:"))}`,
  apple: url.replace(/^https?:/, "webcal:"), outlook: `https://outlook.live.com/calendar/0/addfromweb?url=${encodeURIComponent(url)}&name=${encodeURIComponent(name)}` });
// Makes a new link (and stops the old one). The link is only shown now, so pressing it again is how you see it again.
route("POST", "/api/p/contractor/calendar", (req, res) => {
  const a = pme(req, "contractor");
  if (!a.approved) fail("Your account is waiting for approval", 403);
  json(res, 200, calLinks(`${calOrigin("contractor")}/cal/${cal.resetContractor(a.id)}.ics`, "My jobs"));
}, { open: true });
route("GET", "/api/portal/calendar", (req, res) => json(res, 200, { exists: cal.adminHasLink() }));
route("POST", "/api/portal/calendar", (req, res) => json(res, 200, calLinks(`${baseUrl()}/cal/${cal.resetAdmin()}.ics`, "All jobs")));

route("POST", "/api/p/contractor/signup", async (req, res, _m, b) => {
  const ip = clientIp(req), email = String(b.email || "").trim().toLowerCase().slice(0, 200);
  if (locked("ip:" + ip) || locked("pe:" + email) || locked("su:" + ip)) fail("Too many attempts. Try again in 15 minutes.", 429);
  addFail("pe:" + email); addFail("su:" + ip);
  json(res, 200, await portals.signUpContractor(b, fail));
}, { open: true, limit: 2_000 });
// Google sign-in. Google sends the person back to /callback with a code; the state cookie proves the round trip started here.
const googleBack = (req, role) => `${portalHost(req) ? `https://${hostOf(req)}` : baseUrl()}/api/p/${role}/google/callback`;
const portalHome = (req, role) => (portalHost(req) ? "/" : `${BASE}/${role}`);
const redirect = (res, to, cookies = []) => { res.writeHead(302, { Location: to, "Cache-Control": "no-store", "Set-Cookie": cookies }); res.end(); };
route("GET", `/api/p/${R}/google`, (req, res, m) => {
  if (!portals.googleEnabled()) fail("Not found", 404);
  const state = crypto.randomBytes(24).toString("base64url");
  redirect(res, portals.googleAuthUrl(googleBack(req, m[1]), state),
    [`jb_gstate=${state}; HttpOnly; SameSite=Lax; Path=/; Max-Age=600${process.env.COOKIE_SECURE === "1" ? "; Secure" : ""}`]);
}, { open: true });
route("GET", `/api/p/${R}/google/callback`, async (req, res, m) => {
  const role = m[1], home = portalHome(req, role), clear = `jb_gstate=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0`;
  const want = ((req.headers.cookie || "").split(/;\s*/).find((c) => c.startsWith("jb_gstate=")) || "").slice(10), got = q(req.url, "state");
  if (!want || want.length !== got.length || !crypto.timingSafeEqual(Buffer.from(want), Buffer.from(got)) || !q(req.url, "code")) return redirect(res, `${home}?signin=failed`, [clear]);
  try { redirect(res, home, [clear, pcookie(role, await portals.googleLogin(role, q(req.url, "code"), googleBack(req, role), fail), 30 * 86400)]); }
  catch (e) { if (!(e instanceof HttpError)) console.error(e); redirect(res, `${home}?signin=failed`, [clear]); }
}, { open: true });
route("POST", `/api/p/${R}/verify`, (req, res, m, b) => {
  const ip = clientIp(req);
  if (locked("ip:" + ip)) fail("Too many attempts. Try again in 15 minutes.", 429);
  let token; try { token = portals.verifyLogin(m[1], b.challenge, b.code, fail); } catch (e) { addFail("ip:" + ip); throw e; }
  json(res, 200, { ok: true }, { "Set-Cookie": pcookie(m[1], token, 30 * 86400) });
}, { open: true, limit: 2_000 });
route("POST", `/api/p/${R}/logout`, (req, res, m) => { portals.logout(ptoken(req, m[1])); json(res, 200, { ok: true }, { "Set-Cookie": pcookie(m[1], "", 0) }); }, { open: true });
route("GET", `/api/p/${R}/home`, (req, res, m) => {
  const a = pme(req, m[1]);
  if (m[1] === "contractor") return json(res, 200, { ...portals.contractorHome(a), ...(a.approved ? { profile: ci.profile(a), invoices: ci.invoicesOf(a), documents: documents.listFor(a.id), history: history.listFor(a.id) } : {}) });
  json(res, 200, { ...portals.customerHome(a), booking: bookings.enabled() ? { pricePence: bookings.PRICE_PENCE, noticeDays: bookings.NOTICE_DAYS, frequencies: bookings.FREQUENCIES, keyMethods: bookings.KEY_METHODS, square: square.publicConfig() } : null });
}, { open: true });
route("GET", `/api/p/${R}/files/(\\d+)`, (req, res, m) => sendFile(res, portals.fileFor(pme(req, m[1]), Number(m[2]))), { open: true });
// A signed-in customer books and pays for a visit. The booking always carries the email they signed in with, so it shows in their portal.
route("POST", "/api/p/customer/book", async (req, res, _m, b) => {
  const a = pme(req, "customer");
  limitCard(clientIp(req));
  json(res, 200, await bookings.create({ ...b, email: a.email, site: "customer-portal" }, fail));
}, { open: true, limit: 12_000 });
// Contractors: add photos one at a time (so a weak phone signal only loses one), remove a wrong one, then press Done.
route("POST", "/api/p/contractor/jobs/(\\d+)/photos", (req, res, m, buf) => json(res, 201, portals.uploadPhoto(pme(req, "contractor"), idOf(m), buf, q(req.url, "filename"), fail)),
  { open: true, raw: true, limit: portals.PHOTO_MAX });
route("DELETE", "/api/p/contractor/jobs/(\\d+)/photos/(\\d+)", (req, res, m) => json(res, 200, { job: portals.deletePhoto(pme(req, "contractor"), idOf(m), Number(m[2]), fail) }), { open: true });
route("POST", "/api/p/contractor/jobs/(\\d+)/note", (req, res, m, b) => json(res, 200, { job: portals.addNote(pme(req, "contractor"), idOf(m), b, fail) }), { open: true, limit: 8_000 });
route("POST", "/api/p/contractor/jobs/(\\d+)/schedule", (req, res, m, b) => json(res, 200, { job: portals.reschedule(pme(req, "contractor"), idOf(m), b, fail) }), { open: true, limit: 4_000 });
route("POST", "/api/p/contractor/jobs/(\\d+)/accept", (req, res, m) => json(res, 200, { job: portals.acceptJob(pme(req, "contractor"), idOf(m), fail) }), { open: true });
route("POST", "/api/p/contractor/jobs/(\\d+)/done", async (req, res, m, b) => {
  const job = portals.finishPhotos(pme(req, "contractor"), idOf(m), fail, b);
  await ci.autoInvoice(job.id);
  json(res, 200, { job });
}, { open: true });

route("PUT", "/api/p/contractor/jobs/(\\d+)/photos/(\\d+)", (req, res, m, b) => json(res, 200, { job: portals.savePhotoNote(pme(req, "contractor"), idOf(m), Number(m[2]), b || {}, fail) }), { open: true, limit: 4_000 });
route("POST", "/api/p/contractor/jobs/(\\d+)/describe", async (req, res, m) => json(res, 200, await portals.describePhotos(pme(req, "contractor"), idOf(m), fail)), { open: true });
route("POST", "/api/jobs/(\\d+)/room-report", (req, res, m) => json(res, 201, { report: rooms.makeReport(need(idOf(m)), fail) }));

// Contractors' own documents.
const sendDoc = (res, f) => {
  if (!f) fail("Document not found", 404);
  res.writeHead(200, { "Content-Type": portals.fileType(f.filename), "Content-Disposition": `attachment; filename="${f.filename}"`, "Content-Length": f.data.length, "Cache-Control": "private, no-store" });
  res.end(f.data);
};
const approved = (req) => { const a = pme(req, "contractor"); if (!a.approved) fail("Your account is waiting for approval", 403); return a; };
route("POST", "/api/p/contractor/documents", (req, res, _m, buf) => json(res, 201, { documents: documents.add(approved(req).id, buf, q(req.url, "label"), q(req.url, "expires"), fail) }), { open: true, raw: true, limit: 10_000_000 });
route("GET", "/api/p/contractor/documents/(\\d+)", (req, res, m) => sendDoc(res, documents.file(idOf(m), approved(req).id)), { open: true });
route("DELETE", "/api/p/contractor/documents/(\\d+)", (req, res, m) => json(res, 200, { documents: documents.remove(idOf(m), approved(req).id) }), { open: true });
route("GET", "/api/p/contractor/history/(\\d+)", (req, res, m) => pdfFile(res, history.file(idOf(m), approved(req).id, fail)), { open: true });
route("GET", "/api/history", (req, res) => json(res, 200, { files: history.all() }));
route("GET", "/api/history/(\\d+)", (req, res, m) => pdfFile(res, history.file(idOf(m), null, fail)));
route("GET", "/api/contractor-documents", (req, res) => json(res, 200, { documents: documents.all() }));
route("GET", "/api/contractor-documents/(\\d+)", (req, res, m) => sendDoc(res, documents.file(idOf(m), null)));

route("POST", "/api/p/contractor/details", (req, res, _m, b) => { portals.saveDetails(approved(req), b || {}, fail); json(res, 200, { ok: true }); }, { open: true, limit: 2_000 });

// Contractors: their profile, and their invoices to us.
const sendPdf = (res, f) => {
  if (!f) fail("Invoice not found", 404);
  res.writeHead(200, { "Content-Type": "application/pdf", "Content-Disposition": `attachment; filename="${f.filename}"`, "Content-Length": f.data.length, "Cache-Control": "private, no-store" });
  res.end(f.data);
};
route("POST", "/api/p/contractor/profile", async (req, res, _m, b) => {
  const a = pme(req, "contractor"), profile = ci.saveProfile(a, b, fail);
  await ci.invoiceWaiting(a);
  json(res, 200, { profile, invoices: ci.invoicesOf(a) });
}, { open: true, limit: 5_000 });
route("GET", "/api/p/contractor/logo", (req, res) => {
  const logo = ci.logoOf(pme(req, "contractor")); if (!logo) fail("No logo yet", 404);
  res.writeHead(200, { "Content-Type": "image/png", "Cache-Control": "private, no-store" }); res.end(Buffer.from(logo));
}, { open: true });
route("POST", "/api/p/contractor/logo", (req, res, _m, buf) => json(res, 200, { profile: ci.saveLogo(pme(req, "contractor"), buf, fail) }), { open: true, raw: true, limit: 1_000_000 });
route("DELETE", "/api/p/contractor/logo", (req, res) => json(res, 200, { profile: ci.removeLogo(pme(req, "contractor")) }), { open: true });
route("POST", "/api/p/contractor/invoices/(\\d+)/paid", (req, res, m, b) => json(res, 200, { invoices: ci.contractorPaid(pme(req, "contractor"), idOf(m), !!b.paid, fail) }), { open: true, limit: 500 });
route("GET", "/api/p/contractor/invoices/(\\d+)/pdf", (req, res, m) => sendPdf(res, ci.pdfOf(idOf(m), pme(req, "contractor"))), { open: true });
// The same invoice as a page, shown in a frame on our own pages only.
const sendView = (res, html) => {
  if (!html) fail("Invoice not found", 404);
  res.writeHead(200, { "Content-Type": TYPES[".html"], "Cache-Control": "private, no-store", "Content-Security-Policy": "default-src 'none'; style-src 'self'; img-src data:; frame-ancestors 'self'; base-uri 'none'; form-action 'none'" });
  res.end(html);
};
route("GET", "/api/p/contractor/invoices/(\\d+)/view", (req, res, m) => sendView(res, ci.viewOf(idOf(m), pme(req, "contractor"), `${portalHost(req) ? "" : BASE}/invoice-view.css`)), { open: true });
route("GET", "/api/contractor-invoices/(\\d+)/view", (req, res, m) => sendView(res, ci.viewOf(idOf(m), null, `${BASE}/invoice-view.css`)));
route("GET", "/api/contractor-invoices", (req, res) => json(res, 200, { invoices: ci.allInvoices(), waiting: ci.waiting() }));
route("GET", "/api/contractor-invoices/(\\d+)/pdf", (req, res, m) => sendPdf(res, ci.pdfOf(idOf(m), null)));
route("POST", "/api/contractor-invoices/(\\d+)/paid", (req, res, m, b) => { if (!ci.setPaid(idOf(m), !!b.paid)) fail("Invoice not found", 404); json(res, 200, { ok: true }); });
route("DELETE", "/api/contractor-invoices/(\\d+)", (req, res, m) => { if (!ci.deleteInvoice(idOf(m))) fail("Invoice not found", 404); json(res, 200, { ok: true }); });

/* ---------- Square payments ---------- */
route("GET", "/api/square", (req, res) => json(res, 200, squareSync.status()));
route("POST", "/api/square/sync", async (req, res) => {
  try { await squareSync.sync(); } catch (e) { fail(e.message, 502); }
  json(res, 200, squareSync.status());
});

/* ---------- static ---------- */
// The admin front end is a React app built by `npm run build` into web/dist: one HTML shell for every page, plus hashed files under /assets.
const DIST = process.env.WEB_DIST || path.join(here, "web", "dist");
const APP_PAGES = new Set(["/", "/index.html", "/login", "/inspections", "/leads", "/quotes", "/contractors", "/company", "/accounting"]);
// Served to the public invoice page (rendered by accounting.js), so they stay as plain files.
const PUBLIC_FILES = { "/invoice.css": "invoice.css", "/invoice.js": "invoice.js", "/invoice-pay.js": "invoice-pay.js", "/portal.css": "portal.css", "/portal.js": "portal.js", "/logo.svg": "logo.svg", "/invoice-view.css": "invoice-view.css",
  "/sw.js": "sw.js", "/app-192.png": "app-192.png", "/app-512.png": "app-512.png", "/app-touch.png": "app-touch.png" };
// The customer and contractor portals: one page each, at /customer and /contractor, or at the root of their own host
// (CUSTOMER_HOST=customer.example.co.uk, CONTRACTOR_HOST=contractor.example.co.uk, both pointed at this server).
// A portal host can also reach us through a Cloudflare Worker (see contractor-proxy/), which names it in X-Portal-Host.
// Sending that header by hand only ever narrows what this server shows (a portal page instead of the admin), so it needs no secret.
const hostOf = (req) => String(req.headers["x-portal-host"] || req.headers.host || "").toLowerCase().replace(/:\d+$/, "");
const portalHost = (req) => { const h = hostOf(req); return h && h === (process.env.CUSTOMER_HOST || "").toLowerCase() ? "customer" : h && h === (process.env.CONTRACTOR_HOST || "").toLowerCase() ? "contractor" : null; };
function portalPage(res, role, base) {
  const name = portals.PORTAL_NAME, title = role === "customer" ? `${name} customer portal` : `${name} contractor portal`;
  const card = role === "customer" && bookings.enabled() ? square.publicConfig() : null;
  res.writeHead(200, { "Content-Type": TYPES[".html"], "Cache-Control": "no-cache", ...(card ? { "Content-Security-Policy": SQUARE_CSP } : {}) });
  res.end(`<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">
<title>${title.replace(/[<&>"]/g, "")}</title><meta name="theme-color" content="#0B1B3A"><link rel="icon" href="${base}/logo.svg" type="image/svg+xml"><link rel="stylesheet" href="${base}/portal.css">
<link rel="manifest" href="${base}/${role}.webmanifest"><link rel="apple-touch-icon" href="${base}/app-touch.png"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="${role === "customer" ? "My account" : "PI Jobs"}"></head>
<body><div id="app" data-role="${role}" data-base="${base}" data-google="${portals.googleEnabled() ? "1" : ""}" data-name="${name.replace(/[<&>"]/g, "")}"></div>
${card ? `<script src="https://${card.production ? "" : "sandbox."}web.squarecdn.com/v1/square.js"></script>` : ""}<script src="${base}/portal.js" type="module"></script></body></html>`);
}
// Only the pages that take a card payment may load Square.
const SQUARE_CSP = "default-src 'self'; script-src 'self' https://web.squarecdn.com https://sandbox.web.squarecdn.com; style-src 'self' 'unsafe-inline' https://web.squarecdn.com https://sandbox.web.squarecdn.com; frame-src https://web.squarecdn.com https://sandbox.web.squarecdn.com; connect-src 'self' https://pci-connect.squareup.com https://pci-connect.squareupsandbox.com; font-src 'self' https://square-fonts-production-f.squarecdn.com https://d1g145x70srn7h.cloudfront.net; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'";
const TYPES = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".map": "application/json" };
const SEC = {
  "Content-Security-Policy": "default-src 'self'; style-src 'self'; script-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  "X-Content-Type-Options": "nosniff", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex, nofollow",
};

export const server = http.createServer(async (req, res) => {
  for (const [k, v] of Object.entries(SEC)) res.setHeader(k, v);
  try {
    const url = new URL(req.url, "http://x");
    let pathname = url.pathname;
    const onPortalHost = portalHost(req);
    if (onPortalHost) {
      // Its own host: the portal page at the root, its API and files, nothing of the admin.
      if (pathname === "/") { if (req.method !== "GET") throw new HttpError(404, "Not found"); return portalPage(res, onPortalHost, ""); }
      const ok = pathname.startsWith(`/api/p/${onPortalHost}/`) || pathname === "/portal.css" || pathname === "/portal.js" || pathname === "/logo.svg" || pathname === "/invoice-view.css" || pathname === "/sw.js" || /^\/app-(192|512|touch)\.png$/.test(pathname) || pathname === `/${onPortalHost}.webmanifest` || (onPortalHost === "contractor" && pathname.startsWith("/cal/")); // invoice links point at BASE_URL, so they open on the main address
      if (!ok) throw new HttpError(404, "Not found");
    } else if (BASE) {
      if (pathname === BASE) { res.writeHead(302, { Location: BASE + "/" }); return res.end(); }
      if (!pathname.startsWith(BASE + "/")) throw new HttpError(404, "Not found");
      pathname = pathname.slice(BASE.length);
    }
    if (pathname.startsWith("/api/")) {
      const r = routes.find((r) => r.method === req.method && r.re.test(pathname));
      if (!r) throw new HttpError(404, "Not found");
      if (!r.open && !currentUser(req)) throw new HttpError(401, "Not logged in");
      // CSRF defence in depth (cookie is SameSite=Strict too): state-changing calls must be JSON, which cross-site forms cannot send.
      // File uploads must use a file content type (a cross-site <form> can't send these), everything else must be JSON.
      const ct = req.headers["content-type"] || "";
      if (req.method !== "GET" && !(r.raw ? /^application\/(pdf|octet-stream|vnd\.openxmlformats-officedocument\.wordprocessingml\.document)\b/.test(ct) : ct.startsWith("application/json"))) throw new HttpError(415, r.raw ? "Upload the file as a PDF or Word document" : "JSON only");
      const body = req.method === "GET" ? {} : r.raw || r.rawJson ? await readRaw(req, r.limit) : await readBody(req, r.limit);
      return await r.fn(req, res, pathname.match(r.re), body);
    }
    const unsub$ = pathname.match(/^\/u\/([A-Za-z0-9_-]{20,40})$/);
    if (unsub$ && (req.method === "GET" || req.method === "POST")) {
      // GET only shows a button (mail scanners open links); the POST, or the mail app's one-click POST, does the unsubscribing.
      const done = req.method === "POST" ? outreach.unsubscribe(unsub$[1]) : null;
      const page = (h) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Email preferences</title><body style="font-family:system-ui,Arial,sans-serif;max-width:480px;margin:12vh auto;padding:0 20px;color:#1b2421">${h}</body>`;
      res.writeHead(200, { "Content-Type": TYPES[".html"], "Cache-Control": "no-store" });
      return res.end(req.method === "POST" ? page(done ? "<h1>You're unsubscribed</h1><p>We won't email you again. Sorry to have bothered you.</p>" : "<h1>Link not recognised</h1><p>This link has expired or isn't valid.</p>")
        : page(`<h1>Stop these emails?</h1><p>Press the button and Property Inspections UK won't email you again.</p><form method="post"><button style="font-size:16px;padding:10px 18px">Unsubscribe me</button></form>`));
    }
    const inv$ = req.method === "GET" && pathname.match(/^\/i\/([A-Za-z0-9_-]{20,64})$/);
    if (inv$) {
      const inv = acc.loadInvoiceByToken(inv$[1]);
      const signedInNow = !!currentUser(req);
      if (!inv || (inv.status === "draft" && !signedInNow)) throw new HttpError(404, "Not found");
      const card = bookings.payable(inv) ? square.publicConfig() : null;
      res.writeHead(200, { "Content-Type": TYPES[".html"], "Cache-Control": "no-store", ...(card ? { "Content-Security-Policy": SQUARE_CSP } : {}) });
      return res.end(acc.renderInvoicePage(inv, BASE, { preview: inv.status === "draft", card }));
    }
    const cancel$ = pathname.match(/^\/b\/([A-Za-z0-9_-]{20,64})$/);
    if (cancel$ && (req.method === "GET" || req.method === "POST")) {
      // GET only shows a button (mail scanners open links); the POST does the cancelling.
      if (req.method === "POST") bookings.cancel(cancel$[1]);
      const b = bookings.byToken(cancel$[1]);
      if (!b) throw new HttpError(404, "Not found");
      res.writeHead(200, { "Content-Type": TYPES[".html"], "Cache-Control": "no-store" });
      return res.end(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Your visits</title><body style="font-family:system-ui,Arial,sans-serif;max-width:480px;margin:12vh auto;padding:0 20px;color:#1b2421">${b.status === "cancelled"
        ? "<h1>Future visits stopped</h1><p>We won't raise any more invoices for this booking. Contact us about any visit already invoiced.</p>"
        : `<h1>Stop future visits?</h1><p>This ends your repeat inspections.</p><form method="post"><button style="font-size:16px;padding:10px 18px">Stop future visits</button></form>`}</body>`);
    }
    if (req.method !== "GET") throw new HttpError(404, "Not found");
    if (pathname === "/customer" || pathname === "/contractor") {
      // Once a portal has its own address, send people there (customers only with CUSTOMER_REDIRECT=1, once that address works), so contractors and customers never use the admin's address.
      const own = pathname === "/customer" ? (process.env.CUSTOMER_REDIRECT === "1" && process.env.CUSTOMER_HOST) : process.env.CONTRACTOR_HOST;
      if (own) { res.writeHead(301, { Location: `https://${own}/` }); return res.end(); }
      return portalPage(res, pathname.slice(1), BASE);
    }
    const cal$ = req.method === "GET" && pathname.match(/^\/cal\/([\w.-]{20,80})\.ics$/);
    if (cal$) {
      const name = portals.PORTAL_NAME;
      const body = cal.feed(cal$[1], { calName: cal$[1].startsWith("a.") ? `${name}: all jobs` : `${name}: my jobs`, host: new URL(baseUrl() || "http://portal").hostname,
        portalLink: cal$[1].startsWith("a.") ? baseUrl() : calOrigin("contractor") });
      if (!body) throw new HttpError(404, "Not found");
      res.writeHead(200, { "Content-Type": "text/calendar; charset=utf-8", "Cache-Control": "private, max-age=300", "Content-Disposition": 'inline; filename="jobs.ics"' });
      return res.end(body);
    }
    // What a phone needs to add a portal to its home screen as an app.
    const app$ = /^\/(customer|contractor|admin)\.webmanifest$/.exec(pathname); // admin: never answers on a portal host (see above)
    if (app$) {
      const role = app$[1], base = onPortalHost ? "" : BASE, start = onPortalHost ? "/" : role === "admin" ? `${base}/` : `${base}/${role}`;
      res.writeHead(200, { "Content-Type": "application/manifest+json", "Cache-Control": "no-cache" });
      return res.end(JSON.stringify({ name: `${portals.PORTAL_NAME} ${{ customer: "account", contractor: "contractors", admin: "admin" }[role]}`, short_name: { customer: "My account", contractor: "PI Jobs", admin: "PI Admin" }[role],
        start_url: start, scope: onPortalHost ? "/" : `${base}/`, display: "standalone", background_color: "#FFF7EC", theme_color: "#0B1B3A",
        icons: [192, 512].map((n) => ({ src: `${base}/app-${n}.png`, sizes: `${n}x${n}`, type: "image/png" })) }));
    }
    const pub = PUBLIC_FILES[pathname];
    if (pub) {
      res.writeHead(200, { "Content-Type": TYPES[path.extname(pub)], "Cache-Control": "no-cache" });
      return fs.createReadStream(path.join(here, "public", pub)).pipe(res);
    }
    const asset = /^\/assets\/([\w.-]+)$/.exec(pathname);
    if (asset) {
      const file = path.join(DIST, "assets", asset[1]);
      if (!fs.existsSync(file)) throw new HttpError(404, "Not found");
      res.writeHead(200, { "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", "Cache-Control": "public, max-age=31536000, immutable" });
      return fs.createReadStream(file).pipe(res);
    }
    if (!APP_PAGES.has(pathname)) throw new HttpError(404, "Not found");
    // Gate the app: signed-out visitors go to /login, signed-in ones skip it.
    const signedIn = !!currentUser(req);
    if (!signedIn && pathname !== "/login") { res.writeHead(302, { Location: BASE + "/login" }); return res.end(); }
    if (signedIn && pathname === "/login") { res.writeHead(302, { Location: BASE + "/" }); return res.end(); }
    const shell = path.join(DIST, "index.html");
    if (!fs.existsSync(shell)) { res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" }); return res.end("The admin front end is not built yet. Run: npm run build (in the portal folder)."); }
    res.writeHead(200, { "Content-Type": TYPES[".html"], "Cache-Control": "no-cache" });
    const phone = `<meta name="theme-color" content="#0B1B3A"><link rel="manifest" href="${BASE}/admin.webmanifest"><link rel="apple-touch-icon" href="${BASE}/app-touch.png"><meta name="mobile-web-app-capable" content="yes"><meta name="apple-mobile-web-app-title" content="PI Admin">`;
    return res.end(fs.readFileSync(shell, "utf8").replace("</head>", `${phone}</head>`).replaceAll("__BASE__", BASE));
  } catch (e) {
    if (e instanceof HttpError) return json(res, e.code, { error: e.message, ...(e.fatal ? { restart: true } : {}) });
    console.error(e); json(res, 500, { error: "Something went wrong" });
  }
});

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 3000;
  server.listen(port, () => console.log(`Job board running on http://localhost:${port}  (email: ${process.env.RESEND_API_KEY ? "Resend enabled" : "NOT sending, no RESEND_API_KEY"}, Revolut: ${bank.configured() ? (process.env.REVOLUT_ENV === "sandbox" ? "sandbox" : "live") : "off"})`));
  // Each deploy stops the old copy with SIGTERM. Exit cleanly, or the host reports it as a crash.
  for (const sig of ["SIGTERM", "SIGINT"]) process.once(sig, () => { server.close(() => process.exit(0)); setTimeout(() => process.exit(0), 3000).unref(); });
  squareSync.startSchedule(); bank.startSchedule();
  bookings.startSchedule();
outreach.startSchedule();
  reminders.startSchedule();
}
