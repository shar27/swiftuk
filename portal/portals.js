// Customer and contractor portals. Both sign in with their email and a 6-digit emailed code (no passwords).
// Customers: anyone can sign in; they only ever see jobs, invoices and bookings carrying the email they proved they own.
// Contractors: only accounts the admin added; they see the jobs assigned to them, post progress and upload the report PDF,
// which finishes the job, issues the invoice for the job's price and shows both in the customer's portal.
import crypto from "node:crypto";
import { db, getJob, moveJob } from "./db.js";
import { send, notify } from "./email.js";
import * as acc from "./accounting.js";
import { SECRET } from "./auth.js";

const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
if (!cols("jobs").includes("contractor_id")) db.exec("ALTER TABLE jobs ADD COLUMN contractor_id INTEGER");
if (!cols("jobs").includes("price_pence")) db.exec("ALTER TABLE jobs ADD COLUMN price_pence INTEGER NOT NULL DEFAULT 0");
db.exec(`
CREATE TABLE IF NOT EXISTS portal_accounts (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  role       TEXT NOT NULL CHECK (role IN ('customer','contractor')),
  email      TEXT NOT NULL COLLATE NOCASE,
  name       TEXT NOT NULL DEFAULT '',
  phone      TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (role, email)
);
CREATE TABLE IF NOT EXISTS portal_challenges (
  id         TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
  otp_hash   TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  attempts   INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS portal_sessions (
  token_hash TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES portal_accounts(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS job_updates (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id     INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  author     TEXT NOT NULL,
  text       TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS job_files (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  job_id      INTEGER NOT NULL REFERENCES jobs(id) ON DELETE CASCADE,
  filename    TEXT NOT NULL,
  size        INTEGER NOT NULL,
  data        BLOB NOT NULL,
  uploaded_by INTEGER REFERENCES portal_accounts(id) ON DELETE SET NULL,
  created_at  TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_jobs_contractor ON jobs(contractor_id);
CREATE INDEX IF NOT EXISTS idx_job_updates ON job_updates(job_id);
CREATE INDEX IF NOT EXISTS idx_job_files ON job_files(job_id);
`);

// Contractors who sign themselves up wait for approval; those the admin adds (and everyone before this column) are approved.
if (!cols("portal_accounts").includes("approved")) db.exec("ALTER TABLE portal_accounts ADD COLUMN approved INTEGER NOT NULL DEFAULT 1");
if (!cols("portal_accounts").includes("trade")) db.exec("ALTER TABLE portal_accounts ADD COLUMN trade TEXT NOT NULL DEFAULT ''");

export const ROLES = ["customer", "contractor"];
const SESSION_MS = 30 * 24 * 3600 * 1000, OTP_MS = 10 * 60_000, OTP_TRIES = 5;
const sha = (v) => crypto.createHash("sha256").update(v).digest("hex");
const otpHash = (id, code) => crypto.createHmac("sha256", SECRET).update(`portal:${id}:${code}`).digest("hex");
const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const one = (v, max) => String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, max);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const norm = (e) => one(e, 200).toLowerCase();

/** Public address of each portal, for links in emails. */
export const portalUrl = (role) => {
  const host = role === "customer" ? process.env.CUSTOMER_HOST : process.env.CONTRACTOR_HOST;
  return host ? `https://${host}` : `${(process.env.BASE_URL || "").replace(/\/+$/, "")}/${role}`;
};

/* ---------- accounts ---------- */
export const account = (id) => db.prepare("SELECT id, role, email, name, phone, approved FROM portal_accounts WHERE id = ?").get(id);
export const contractors = () => db.prepare(`SELECT a.id, a.email, a.name, a.phone, a.trade, a.approved, a.created_at,
  (SELECT COUNT(*) FROM jobs j WHERE j.contractor_id = a.id AND j.status != 'done') AS open_jobs
  FROM portal_accounts a WHERE role = 'contractor' ORDER BY a.approved, a.name, a.email`).all().map((r) => ({ ...r }));
export function addContractor(b, fail) {
  const email = norm(b.email), name = one(b.name, 100), phone = one(b.phone, 40);
  if (!EMAIL.test(email)) fail("Enter the contractor's email address");
  if (name.length < 2) fail("Enter the contractor's name");
  if (db.prepare("SELECT 1 FROM portal_accounts WHERE role = 'contractor' AND email = ?").get(email)) fail("That contractor already has an account");
  return account(Number(db.prepare("INSERT INTO portal_accounts (role, email, name, phone) VALUES ('contractor',?,?,?)").run(email, name, phone).lastInsertRowid));
}
export const approveContractor = (id) => db.prepare("UPDATE portal_accounts SET approved = 1 WHERE id = ? AND role = 'contractor'").run(id).changes > 0;

/** A contractor signs themselves up. They can sign in straight away but see no jobs until approved.
 *  Answers exactly like a sign-in, so it never reveals whether the email already has an account. */
export async function signUpContractor(b, fail) {
  const email = norm(b.email), name = one(b.name, 100), phone = one(b.phone, 40), trade = one(b.trade, 100);
  if (!EMAIL.test(email)) fail("Enter a valid email address");
  if (name.length < 2) fail("Enter your name or business name");
  if (phone.replace(/\D/g, "").length < 7) fail("Enter a phone number we can reach you on");
  const r = db.prepare("INSERT INTO portal_accounts (role, email, name, phone, trade, approved) VALUES ('contractor',?,?,?,?,0) ON CONFLICT(role, email) DO NOTHING").run(email, name, phone, trade);
  if (r.changes) notifySignup(account(Number(r.lastInsertRowid)), trade);
  return startLogin("contractor", email, fail);
}
function notifySignup(a, trade = "") {
  notify("contractor_signup", { id: 0, title: a.name || a.email, name: a.name, email: a.email, phone: a.phone, service: trade });
}

/* ---------- Google sign-in (optional: GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET) ---------- */
export const googleEnabled = () => !!(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
export const googleAuthUrl = (redirectUri, state) => "https://accounts.google.com/o/oauth2/v2/auth?" + new URLSearchParams({
  client_id: process.env.GOOGLE_CLIENT_ID, redirect_uri: redirectUri, response_type: "code", scope: "openid email profile", state, prompt: "select_account" });
/** Swap Google's code for the person's verified email, then sign them in (making the account if new). Returns a session token. */
export async function googleLogin(role, code, redirectUri, fail) {
  if (!ROLES.includes(role) || !googleEnabled()) fail("Not found", 404);
  let info;
  try {
    const t = await fetch("https://oauth2.googleapis.com/token", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, signal: AbortSignal.timeout(15000),
      body: new URLSearchParams({ code: String(code || ""), client_id: process.env.GOOGLE_CLIENT_ID, client_secret: process.env.GOOGLE_CLIENT_SECRET, redirect_uri: redirectUri, grant_type: "authorization_code" }) });
    const tok = await t.json();
    if (!t.ok || !tok.id_token) throw new Error(tok.error || `HTTP ${t.status}`);
    // Google checks the token's signature and expiry for us; we check it was issued to this app.
    const v = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(tok.id_token)}`, { signal: AbortSignal.timeout(15000) });
    info = await v.json();
    if (!v.ok || info.aud !== process.env.GOOGLE_CLIENT_ID || !["accounts.google.com", "https://accounts.google.com"].includes(info.iss)) throw new Error("token not valid for this app");
  } catch (e) { console.error("google sign-in:", e.message); fail("Google sign-in didn't work. Please try again, or use your email.", 502); }
  if (info.email_verified !== "true" && info.email_verified !== true) fail("Your Google email address isn't verified", 401);
  const email = norm(info.email);
  if (!EMAIL.test(email)) fail("Google didn't give us an email address", 401);
  let a = db.prepare("SELECT id FROM portal_accounts WHERE role = ? AND email = ?").get(role, email);
  if (!a) {
    const id = Number(db.prepare("INSERT INTO portal_accounts (role, email, name, approved) VALUES (?,?,?,?)").run(role, email, one(info.name, 100), role === "contractor" ? 0 : 1).lastInsertRowid);
    a = { id };
    if (role === "contractor") notifySignup(account(id));
  }
  return newSession(a.id);
}
function newSession(accountId) {
  const token = crypto.randomBytes(32).toString("base64url");
  db.prepare("INSERT INTO portal_sessions (token_hash, account_id, expires_at) VALUES (?,?,?)").run(sha(token), accountId, Date.now() + SESSION_MS);
  return token;
}

export function removeContractor(id) {
  db.prepare("UPDATE jobs SET contractor_id = NULL WHERE contractor_id = ?").run(id);
  return db.prepare("DELETE FROM portal_accounts WHERE id = ? AND role = 'contractor'").run(id).changes > 0;
}

/* ---------- sign-in ---------- */
/** Step 1. Always answers the same way, so it never reveals whether a contractor email exists. */
export async function startLogin(role, rawEmail, fail) {
  if (!ROLES.includes(role)) fail("Not found", 404);
  const email = norm(rawEmail);
  if (!EMAIL.test(email)) fail("Enter a valid email address");
  const now = Date.now();
  db.prepare("DELETE FROM portal_challenges WHERE expires_at < ?").run(now);
  db.prepare("DELETE FROM portal_sessions WHERE expires_at < ?").run(now);
  let a = db.prepare("SELECT * FROM portal_accounts WHERE role = ? AND email = ?").get(role, email);
  // Customers get an account the first time they ask. It holds nothing until the email is proved, and then only shows what carries that email.
  if (!a && role === "customer") a = account(Number(db.prepare("INSERT INTO portal_accounts (role, email) VALUES ('customer', ?)").run(email).lastInsertRowid));
  const id = crypto.randomBytes(24).toString("base64url");
  if (!a) return { challenge: id }; // unknown contractor: a challenge that can never be completed
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  db.prepare("DELETE FROM portal_challenges WHERE account_id = ?").run(a.id);
  db.prepare("INSERT INTO portal_challenges (id, account_id, otp_hash, expires_at) VALUES (?,?,?,?)").run(id, a.id, otpHash(id, code), now + OTP_MS);
  const s = acc.getSettings(), who = s.business_name || "Your account";
  const r = await send({ kind: `${role}_login_code`, to: email, subject: `Your ${who} sign-in code`, // the code stays out of the subject, which the email log keeps
    text: `Your sign-in code is ${code}. It expires in 10 minutes.\n\nIf you didn't ask for it, ignore this email.`,
    html: `<div style="font-family:system-ui,Arial,sans-serif;color:#1b2421"><p>Your sign-in code is</p><p style="font-size:28px;letter-spacing:4px;font-weight:700">${code}</p><p>It expires in 10 minutes. If you didn't ask for it, ignore this email.</p></div>` });
  if (r.status === "skipped") console.log(`[no email service] ${role} sign-in code for ${email}: ${code}`);
  else if (!r.ok) { db.prepare("DELETE FROM portal_challenges WHERE id = ?").run(id); fail("We couldn’t send your code. Please try again shortly.", 502); }
  return { challenge: id };
}
/** Step 2. Returns a session token, or fails. */
export function verifyLogin(role, challenge, code, fail) {
  const c = db.prepare("SELECT c.*, a.role FROM portal_challenges c JOIN portal_accounts a ON a.id = c.account_id WHERE c.id = ?").get(String(challenge || ""));
  if (!c || c.role !== role || c.expires_at < Date.now()) { if (c) db.prepare("DELETE FROM portal_challenges WHERE id = ?").run(c.id); fail("That code has expired or is wrong. Please ask for a new one.", 401); }
  const want = Buffer.from(c.otp_hash), got = Buffer.from(otpHash(c.id, String(code || "").replace(/\s/g, "")));
  if (!(want.length === got.length && crypto.timingSafeEqual(want, got))) {
    if (c.attempts + 1 >= OTP_TRIES) db.prepare("DELETE FROM portal_challenges WHERE id = ?").run(c.id);
    else db.prepare("UPDATE portal_challenges SET attempts = attempts + 1 WHERE id = ?").run(c.id);
    fail("That code is wrong. Check the email and try again.", 401);
  }
  db.prepare("DELETE FROM portal_challenges WHERE id = ?").run(c.id);
  return newSession(c.account_id);
}
export const sessionAccount = (token, role) => token ? db.prepare(`SELECT a.id, a.role, a.email, a.name, a.phone, a.approved FROM portal_sessions s JOIN portal_accounts a ON a.id = s.account_id
  WHERE s.token_hash = ? AND s.expires_at > ? AND a.role = ?`).get(sha(token), Date.now(), role) : null;
export const logout = (token) => token && db.prepare("DELETE FROM portal_sessions WHERE token_hash = ?").run(sha(token));

/* ---------- what each side sees ---------- */
const STAGES = { new: "Received", quoted: "Quoted", booked: "Booked", in_progress: "In progress", done: "Complete" };
const filesOf = (jobId) => db.prepare("SELECT id, filename, size, created_at FROM job_files WHERE job_id = ? ORDER BY id DESC").all(jobId).map((r) => ({ ...r }));
const updatesOf = (jobId) => db.prepare("SELECT id, author, text, created_at FROM job_updates WHERE job_id = ? ORDER BY id DESC LIMIT 100").all(jobId).map((r) => ({ ...r }));
const invoiceView = (inv) => ({ id: inv.id, number: inv.number, state: inv.state, issue_date: inv.issue_date, due_date: inv.due_date, total_pence: inv.total_pence,
  balance_pence: inv.balance_pence, link: acc.invoiceUrl(inv, process.env.BASE_URL), lines: inv.lines.map((l) => l.description) });

function jobView(j, { forContractor = false } = {}) {
  const tasks = db.prepare("SELECT id, title, done FROM tasks WHERE job_id = ? ORDER BY id").all(j.id).map((t) => ({ ...t, done: !!t.done }));
  const c = j.contractor_id ? account(j.contractor_id) : null;
  return { id: j.id, title: j.title, address: j.address, description: j.description, status: j.status, stage: STAGES[j.status] || j.status, due_date: j.due_date,
    updated_at: j.updated_at, tasks, updates: updatesOf(j.id), files: filesOf(j.id), price_pence: j.price_pence,
    ...(forContractor ? { customer_name: j.customer_name, customer_phone: j.customer_phone, invoiced: !!jobInvoice(j.id) } : { contractor: c ? c.name : "" }) };
}
const jobInvoice = (jobId) => db.prepare("SELECT id FROM invoices WHERE job_id = ? AND status != 'void' ORDER BY id DESC").get(jobId);

export function customerHome(a) {
  const jobs = db.prepare("SELECT * FROM jobs WHERE customer_email = ? COLLATE NOCASE ORDER BY (status = 'done'), updated_at DESC").all(a.email).map((j) => jobView(j));
  const invoices = db.prepare("SELECT id FROM invoices WHERE customer_email = ? COLLATE NOCASE AND status != 'draft' ORDER BY id DESC").all(a.email).map((r) => invoiceView(acc.loadInvoice(r.id)));
  let bookings = [];
  try { bookings = db.prepare("SELECT id, status, address, postcode, frequency, first_date, visits, token FROM bookings WHERE email = ? COLLATE NOCASE AND status != 'pending' ORDER BY id DESC").all(a.email).map((r) => ({ ...r })); } catch { /* bookings table not created */ }
  return { me: { email: a.email, name: a.name }, jobs, invoices, bookings, owed_pence: invoices.filter((i) => i.state !== "void").reduce((n, i) => n + Math.max(0, i.balance_pence), 0) };
}
export const contractorHome = (a) => !a.approved ? { me: { email: a.email, name: a.name }, pending: true, jobs: [] } : ({ me: { email: a.email, name: a.name },
  calendar: !!db.prepare("SELECT cal_hash FROM portal_accounts WHERE id = ?").get(a.id)?.cal_hash,
  jobs: db.prepare("SELECT * FROM jobs WHERE contractor_id = ? ORDER BY (status = 'done'), due_date = '', due_date, id").all(a.id).map((j) => jobView(j, { forContractor: true })) });

/** A file the signed-in person may download: their own job's (customer, by email) or an assigned job's (contractor). */
export function fileFor(a, fileId) {
  const f = db.prepare("SELECT f.*, j.customer_email, j.contractor_id FROM job_files f JOIN jobs j ON j.id = f.job_id WHERE f.id = ?").get(fileId);
  if (!f) return null;
  if (!a) return f; // admin
  if (a.role === "customer" && f.customer_email.toLowerCase() === a.email.toLowerCase()) return f;
  if (a.role === "contractor" && f.contractor_id === a.id) return f;
  return null;
}
export const jobFiles = filesOf;

/* ---------- contractor actions ---------- */
function assigned(a, jobId, fail) {
  if (!a.approved) fail("Your account is waiting for approval", 403);
  const j = db.prepare("SELECT * FROM jobs WHERE id = ? AND contractor_id = ?").get(jobId, a.id);
  if (!j) fail("Job not found", 404);
  return j;
}
const authorOf = (a) => a.name || a.email;

export function contractorUpdate(a, jobId, b, fail) {
  const j = assigned(a, jobId, fail);
  if (j.status === "done") fail("This job is finished");
  if (b.status !== undefined) {
    if (!["booked", "in_progress"].includes(b.status)) fail("Upload the report to finish the job");
    if (b.status !== j.status) {
      moveJob(j.id, b.status);
      db.prepare("INSERT INTO job_updates (job_id, author, text) VALUES (?,?,?)").run(j.id, authorOf(a), b.status === "in_progress" ? "Work started." : "Back to booked.");
      notify("job_moved", getJob(j.id), { from: j.status });
    }
  }
  if (b.task_id !== undefined) {
    const r = db.prepare("UPDATE tasks SET done = ? WHERE id = ? AND job_id = ?").run(b.done ? 1 : 0, Number(b.task_id), j.id);
    if (!r.changes) fail("Task not found", 404);
  }
  if (b.note !== undefined) {
    const text = one(b.note, 2000);
    if (!text) fail("Write an update first");
    db.prepare("INSERT INTO job_updates (job_id, author, text) VALUES (?,?,?)").run(j.id, authorOf(a), text);
    db.prepare("UPDATE jobs SET updated_at = datetime('now') WHERE id = ?").run(j.id);
  }
  return jobView(db.prepare("SELECT * FROM jobs WHERE id = ?").get(j.id), { forContractor: true });
}

/** The contractor uploads the finished report: stored on the job, job marked done, invoice issued and the customer emailed. */
export async function uploadReport(a, jobId, buf, rawName, confirmAddress, fail) {
  const j = assigned(a, jobId, fail);
  // The address typed back must match, so a report can't land on the wrong property by a slip of the finger.
  const flat = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  if (!j.address || !flat(confirmAddress) || !flat(j.address).startsWith(flat(confirmAddress)) || flat(confirmAddress).length < Math.min(6, flat(j.address).length))
    fail("Type the start of the property address to confirm it's the right job");
  if (!buf?.length || buf.subarray(0, 5).toString("latin1") !== "%PDF-") fail("Upload the report as a PDF");
  const filename = (one(rawName, 150).replace(/[^\w .()-]/g, "_") || "report").replace(/(\.pdf)?$/i, ".pdf");
  const fileId = Number(db.prepare("INSERT INTO job_files (job_id, filename, size, data, uploaded_by) VALUES (?,?,?,?,?)").run(j.id, filename, buf.length, buf, a.id).lastInsertRowid);
  db.prepare("INSERT INTO job_updates (job_id, author, text) VALUES (?,?,?)").run(j.id, authorOf(a), `Report uploaded: ${filename}`);
  if (j.status !== "done") moveJob(j.id, "done");

  let invoice = null, problem = "";
  const existing = jobInvoice(j.id);
  if (existing) invoice = acc.loadInvoice(existing.id);
  else if (!(j.price_pence > 0)) problem = "no price is set on the job";
  else if (!j.customer_email) problem = "the job has no customer email";
  else {
    try {
      const draft = acc.createInvoice({ job_id: j.id, customer_name: j.customer_name || j.customer_email, customer_email: j.customer_email, customer_address: j.address,
        lines: [{ description: `${j.title}, ${j.address}`.slice(0, 300), qty: 1, unit_pence: j.price_pence }] }, fail);
      invoice = acc.issueInvoice(draft.id, fail);
    } catch (e) { problem = e.message; }
  }
  if (j.customer_email) {
    const s = acc.getSettings(), link = portalUrl("customer");
    const lines = [`Your job "${j.title}" at ${j.address} is complete and the report is ready.`,
      ...(invoice && invoice.status === "issued" ? [`Invoice ${invoice.number} for ${acc.gbp(invoice.total_pence)} is due on ${invoice.due_date}. You can pay it by card in your portal.`] : [])];
    await send({ jobId: j.id, kind: "job_complete", to: j.customer_email, subject: `Report ready: ${j.title}`, replyTo: s.business_email || undefined,
      text: `Hello ${j.customer_name || ""},\n\n${lines.join("\n\n")}\n\nSign in with this email address: ${link}\n\nThank you,\n${s.business_name}`,
      html: `<div style="font-family:system-ui,Arial,sans-serif;max-width:560px;margin:auto;color:#1b2421"><p>Hello ${esc(j.customer_name)},</p>${lines.map((l) => `<p>${esc(l)}</p>`).join("")}
<p><a href="${esc(link)}" style="background:#173f35;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;display:inline-block">Open your portal</a></p><p style="font-size:13px">Sign in with this email address.</p><p>Thank you,<br>${esc(s.business_name)}</p></div>` });
  }
  if (problem) console.error(`job ${j.id}: report uploaded but no invoice was raised: ${problem}`);
  notify("report_uploaded", getJob(j.id), { by: authorOf(a), invoice: invoice ? `${invoice.number} ${acc.gbp(invoice.total_pence)}` : "",
    problem: problem ? `No invoice was raised because ${problem}. Raise it in Accounting.` : "" });
  return { ok: true, file_id: fileId, invoiced: !!invoice, job: jobView(db.prepare("SELECT * FROM jobs WHERE id = ?").get(j.id), { forContractor: true }) };
}

/* ---------- admin ---------- */
export function adminJobExtras(jobId) {
  return { files: filesOf(jobId), updates: updatesOf(jobId) };
}
