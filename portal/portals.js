// Customer and contractor portals. Both sign in with their email and a 6-digit emailed code (no passwords).
// Customers: anyone can sign in; they only ever see jobs, invoices and bookings carrying the email they proved they own.
// Contractors: only accounts the admin added; they see the jobs assigned to them, post progress and upload the report PDF,
// which finishes the job, issues the invoice for the job's price and shows both in the customer's portal.
import crypto from "node:crypto";
import { db, getJob, moveJob } from "./db.js";
import { send, notify } from "./email.js";
import * as acc from "./accounting.js";
import { SECRET } from "./auth.js";
import { writeZip } from "./zip.js";
import * as rooms from "./rooms.js";
import * as visits from "./visits.js";

// The trading name people see in the portals. Invoices use the registered company name from Settings.
export const PORTAL_NAME = "Property Inspections UK";

const cols = (t) => db.prepare(`PRAGMA table_info(${t})`).all().map((c) => c.name);
if (!cols("jobs").includes("contractor_id")) db.exec("ALTER TABLE jobs ADD COLUMN contractor_id INTEGER");
if (!cols("jobs").includes("price_pence")) db.exec("ALTER TABLE jobs ADD COLUMN price_pence INTEGER NOT NULL DEFAULT 0");
if (!cols("jobs").includes("pay_pence")) db.exec("ALTER TABLE jobs ADD COLUMN pay_pence INTEGER NOT NULL DEFAULT 0"); // what we pay the contractor
if (!cols("jobs").includes("access")) db.exec("ALTER TABLE jobs ADD COLUMN access TEXT NOT NULL DEFAULT ''"); // key safes, parking: contractor only
if (!cols("jobs").includes("accepted_at")) db.exec("ALTER TABLE jobs ADD COLUMN accepted_at TEXT NOT NULL DEFAULT ''");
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
// A contractor's notes and date changes are for the office and that contractor, never the customer.
if (!cols("job_updates").includes("account_id")) db.exec("ALTER TABLE job_updates ADD COLUMN account_id INTEGER");

// Contractors who sign themselves up wait for approval; those the admin adds (and everyone before this column) are approved.
if (!cols("portal_accounts").includes("approved")) db.exec("ALTER TABLE portal_accounts ADD COLUMN approved INTEGER NOT NULL DEFAULT 1");
if (!cols("portal_accounts").includes("trade")) db.exec("ALTER TABLE portal_accounts ADD COLUMN trade TEXT NOT NULL DEFAULT ''");

// Invited by email: they fill in their own name and phone the first time they sign in.
if (!cols("portal_accounts").includes("invited")) db.exec("ALTER TABLE portal_accounts ADD COLUMN invited INTEGER NOT NULL DEFAULT 0");

// Contractors upload photos; we write the report. kind says which a file is ('report' for everything before photos existed).
if (!cols("job_files").includes("kind")) db.exec("ALTER TABLE job_files ADD COLUMN kind TEXT NOT NULL DEFAULT 'report'");
if (!cols("jobs").includes("photos_done_at")) db.exec("ALTER TABLE jobs ADD COLUMN photos_done_at TEXT NOT NULL DEFAULT ''");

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
export const account = (id) => db.prepare("SELECT id, role, email, name, phone, approved, invited FROM portal_accounts WHERE id = ?").get(id);
export const contractors = () => db.prepare(`SELECT a.id, a.email, a.name, a.phone, a.trade, a.approved, a.invited, a.created_at,
  (SELECT COUNT(*) FROM jobs j WHERE j.contractor_id = a.id AND j.status != 'done') AS open_jobs
  FROM portal_accounts a WHERE role = 'contractor' ORDER BY a.approved, a.name, a.email`).all().map((r) => ({ ...r }));
export function addContractor(b, fail) {
  const email = norm(b.email), name = one(b.name, 100), phone = one(b.phone, 40);
  if (!EMAIL.test(email)) fail("Enter the contractor's email address");
  if (name.length < 2) fail("Enter the contractor's name");
  if (db.prepare("SELECT 1 FROM portal_accounts WHERE role = 'contractor' AND email = ?").get(email)) fail("That contractor already has an account");
  const a = account(Number(db.prepare("INSERT INTO portal_accounts (role, email, name, phone) VALUES ('contractor',?,?,?)").run(email, name, phone).lastInsertRowid));
  welcome(a);
  return a;
}
/** The account to give a job to when only an email address is known. Nothing else about them is filled in by us. */
export function invitee(rawEmail, fail) {
  const email = norm(rawEmail);
  if (!EMAIL.test(email)) fail("Enter the contractor's email address");
  const old = db.prepare("SELECT id, approved FROM portal_accounts WHERE role = 'contractor' AND email = ?").get(email);
  if (old) { if (!old.approved) fail("They've signed up already: approve them first"); return old.id; }
  return Number(db.prepare("INSERT INTO portal_accounts (role, email, invited) VALUES ('contractor',?,1)").run(email).lastInsertRowid);
}
const needsDetails = (a) => !!a.invited && !a.name;
/** An invited contractor's own details, given after they've proved the email is theirs. */
export function saveDetails(a, b, fail) {
  if (!needsDetails(a)) fail("Your details are already saved");
  const name = one(b.name, 100), phone = one(b.phone, 40), trade = one(b.trade, 100);
  if (name.length < 2) fail("Enter your name or business name");
  if (phone.replace(/\D/g, "").length < 7) fail("Enter a phone number we can reach you on");
  db.prepare("UPDATE portal_accounts SET name = ?, phone = ?, trade = ? WHERE id = ?").run(name, phone, trade, a.id);
  notify("contractor_joined", { id: 0, title: name, name, email: a.email, phone, service: trade });
}
export function approveContractor(id) {
  const a = account(id);
  if (a?.role !== "contractor") return false;
  if (!a.approved) { db.prepare("UPDATE portal_accounts SET approved = 1 WHERE id = ?").run(id); welcome(a); }
  return true;
}
const welcome = (a) => mail(a, "contractor_welcome", undefined, `You're set up with ${PORTAL_NAME}`,
  ["Your contractor account is ready.", "We'll email you whenever there's a new job for you. To get your invoices made, fill in your Profile."]);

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
  const who = PORTAL_NAME;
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
export const sessionAccount = (token, role) => token ? db.prepare(`SELECT a.id, a.role, a.email, a.name, a.phone, a.approved, a.invited FROM portal_sessions s JOIN portal_accounts a ON a.id = s.account_id
  WHERE s.token_hash = ? AND s.expires_at > ? AND a.role = ?`).get(sha(token), Date.now(), role) : null;
export const logout = (token) => token && db.prepare("DELETE FROM portal_sessions WHERE token_hash = ?").run(sha(token));

/* ---------- what each side sees ---------- */
const STAGES = { new: "Received", quoted: "Quoted", booked: "Booked", in_progress: "In progress", done: "Complete" };
const filesOf = (jobId, kind) => db.prepare("SELECT id, kind, filename, size, created_at FROM job_files WHERE job_id = ? AND (? IS NULL OR kind = ?) ORDER BY id").all(jobId, kind ?? null, kind ?? null).map((r) => ({ ...r }));
const updatesOf = (jobId) => db.prepare("SELECT id, author, text, created_at FROM job_updates WHERE job_id = ? ORDER BY id DESC LIMIT 100").all(jobId).map((r) => ({ ...r }));
const customerUpdates = (jobId) => db.prepare("SELECT id, author, text, created_at FROM job_updates WHERE job_id = ? AND account_id IS NULL ORDER BY id DESC LIMIT 100").all(jobId).map((r) => ({ ...r }));
const notesOf = (j) => db.prepare("SELECT id, text, created_at FROM job_updates WHERE job_id = ? AND account_id = ? ORDER BY id DESC LIMIT 50").all(j.id, j.contractor_id).map((r) => ({ ...r }));
const invoiceView = (inv) => ({ id: inv.id, number: inv.number, state: inv.state, issue_date: inv.issue_date, due_date: inv.due_date, total_pence: inv.total_pence,
  balance_pence: inv.balance_pence, link: acc.invoiceUrl(inv, process.env.BASE_URL), lines: inv.lines.map((l) => l.description) });

// Customers see progress and the finished report, never the contractor's raw photos.
function customerJob(j) {
  const tasks = db.prepare("SELECT id, title, done FROM tasks WHERE job_id = ? ORDER BY id").all(j.id).map((t) => ({ ...t, done: !!t.done }));
  const c = j.contractor_id ? account(j.contractor_id) : null;
  return { id: j.id, title: j.title, address: j.address, description: j.description, status: j.status, stage: STAGES[j.status] || j.status, due_date: j.due_date,
    updated_at: j.updated_at, tasks, updates: customerUpdates(j.id), files: filesOf(j.id, "report"), contractor: c ? c.name : "" };
}
// Contractors see where and when, what we pay them, and their own photos. No customer details, no customer price.
function contractorJob(j) {
  return { id: j.id, title: j.title, address: j.address, description: j.description, status: j.status, due_date: j.due_date,
    pay_pence: j.pay_pence, accepted: !!j.accepted_at, notes: notesOf(j), photos: rooms.photosOf(j.id), expected: j.photos_done_at || j.status === "done" ? [] : rooms.expectedFor(j.address).map((r) => r.title),
    access: j.pay_pence > 0 && !j.accepted_at ? "" : j.access, sent: !!j.photos_done_at, sent_at: j.photos_done_at };
}
const jobInvoice = (jobId) => db.prepare("SELECT id FROM invoices WHERE job_id = ? AND status != 'void' ORDER BY id DESC").get(jobId);

export function customerHome(a) {
  const jobs = db.prepare("SELECT * FROM jobs WHERE customer_email = ? COLLATE NOCASE ORDER BY (status = 'done'), updated_at DESC").all(a.email).map(customerJob);
  const invoices = db.prepare("SELECT id FROM invoices WHERE customer_email = ? COLLATE NOCASE AND status != 'draft' ORDER BY id DESC").all(a.email).map((r) => invoiceView(acc.loadInvoice(r.id)));
  let bookings = [];
  try { bookings = db.prepare("SELECT id, status, address, postcode, frequency, first_date, visits, token FROM bookings WHERE email = ? COLLATE NOCASE AND status != 'pending' ORDER BY id DESC").all(a.email).map((r) => ({ ...r })); } catch { /* bookings table not created */ }
  return { me: { email: a.email, name: a.name }, jobs, invoices, bookings, owed_pence: invoices.filter((i) => i.state !== "void").reduce((n, i) => n + Math.max(0, i.balance_pence), 0) };
}
export const contractorHome = (a) => !a.approved ? { me: { email: a.email, name: a.name }, pending: true, jobs: [] } : needsDetails(a) ? { me: { email: a.email, name: "" }, needs_details: true, jobs: [] } : ({ me: { email: a.email, name: a.name },
  office_phone: acc.getSettings().business_phone, ai: rooms.available(),
  calendar: !!db.prepare("SELECT cal_hash FROM portal_accounts WHERE id = ?").get(a.id)?.cal_hash,
  jobs: db.prepare("SELECT * FROM jobs WHERE contractor_id = ? ORDER BY (photos_done_at != '' OR status = 'done'), due_date = '', due_date, id").all(a.id).map(contractorJob) });

/** A file the signed-in person may download: a customer gets their jobs' reports; a contractor their assigned jobs' photos; the admin anything. */
export function fileFor(a, fileId) {
  const f = db.prepare("SELECT f.*, j.customer_email, j.contractor_id FROM job_files f JOIN jobs j ON j.id = f.job_id WHERE f.id = ?").get(fileId);
  if (!f) return null;
  if (!a) return f;
  if (a.role === "customer" && f.kind === "report" && f.customer_email.toLowerCase() === a.email.toLowerCase()) return f;
  if (a.role === "contractor" && f.kind === "photo" && f.contractor_id === a.id) return f;
  return null;
}
export const jobFiles = filesOf;
export const fileType = (name) => ({ pdf: "application/pdf", jpg: "image/jpeg", jpeg: "image/jpeg", png: "image/png", webp: "image/webp", heic: "image/heic", heif: "image/heif" })[String(name).split(".").pop().toLowerCase()] || "application/octet-stream";

/* ---------- contractor: photos, then Done ---------- */
function assigned(a, jobId, fail) {
  if (!a.approved) fail("Your account is waiting for approval", 403);
  const j = db.prepare("SELECT * FROM jobs WHERE id = ? AND contractor_id = ?").get(jobId, a.id);
  if (!j) fail("Job not found", 404);
  return j;
}
const authorOf = (a) => a.name || a.email;
const open = (j, fail) => { if (j.photos_done_at || j.status === "done") fail("You've already sent the photos for this job. Contact us if you need to add more."); };
export const PHOTO_MAX = 25_000_000, PHOTOS_PER_JOB = 400;

/** What kind of picture the bytes are, by their first bytes (not the name), or null. */
function imageExt(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return "jpg";
  if (buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return "png";
  if (buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return "webp";
  if (buf.subarray(4, 8).toString("latin1") === "ftyp" && /^(heic|heix|hevc|heim|heis|mif1|msf1)$/.test(buf.subarray(8, 12).toString("latin1"))) return "heic";
  return null;
}
const needsAccept = (j, fail) => { if (j.pay_pence > 0 && !j.accepted_at) fail("Accept the job first"); };
/** The contractor agrees to do the job for the pay shown. */
export function acceptJob(a, jobId, fail) {
  const j = assigned(a, jobId, fail); open(j, fail);
  if (!j.accepted_at) {
    db.prepare("UPDATE jobs SET accepted_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(j.id);
  }
  return contractorJob(db.prepare("SELECT * FROM jobs WHERE id = ?").get(j.id));
}
const officeNote = (a, jobId, text) => db.prepare("INSERT INTO job_updates (job_id, author, text, account_id) VALUES (?,?,?,?)").run(jobId, authorOf(a), text, a.id);
const fresh = (id) => contractorJob(db.prepare("SELECT * FROM jobs WHERE id = ?").get(id));
export function addNote(a, jobId, b, fail) {
  const j = assigned(a, jobId, fail), text = String(b.text ?? "").trim();
  if (!text) fail("Write your note first");
  if (text.length > 2000) fail("That note is too long");
  officeNote(a, j.id, text);
  notify("contractor_note", getJob(j.id), { by: authorOf(a), note: text.slice(0, 600) });
  return fresh(j.id);
}
export function reschedule(a, jobId, b, fail) {
  const j = assigned(a, jobId, fail); open(j, fail);
  const date = String(b.date ?? ""), reason = one(b.reason, 500);
  const today = new Date().toLocaleDateString("en-CA", { timeZone: "Europe/London" });
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || new Date(date + "T00:00:00Z").toISOString().slice(0, 10) !== date) fail("Choose the new date");
  if (date < today) fail("Choose today or a later date");
  if (date === j.due_date) fail("That's already the date for this job");
  db.prepare("UPDATE jobs SET due_date = ?, updated_at = datetime('now') WHERE id = ?").run(date, j.id);
  const change = `${j.due_date || "no date"} → ${date}`;
  officeNote(a, j.id, `Date changed: ${change}${reason ? `. ${reason}` : ""}`);
  notify("contractor_rescheduled", getJob(j.id), { by: authorOf(a), change, note: reason });
  return fresh(j.id);
}

/* ---------- emails to contractors ---------- */
const mail = (a, kind, jobId, subject, lines) => send({ jobId, kind, to: a.email, subject, replyTo: acc.getSettings().business_email || undefined,
  text: `Hello${a.name ? ` ${a.name}` : ""},\n\n${lines.join("\n")}\n\nOpen your dashboard: ${portalUrl("contractor")}\n\nThank you,\n${PORTAL_NAME}`,
  html: `<div style="font-family:system-ui,Arial,sans-serif;max-width:560px;margin:auto;color:#0F172A"><p>Hello${a.name ? ` ${esc(a.name)}` : ""},</p>${lines.map((l) => `<p>${esc(l)}</p>`).join("")}
<p><a href="${esc(portalUrl("contractor"))}" style="background:#FF6A1A;color:#0B1B3A;font-weight:bold;padding:10px 16px;border-radius:6px;text-decoration:none;display:inline-block">Open your dashboard</a></p><p>Thank you,<br>${PORTAL_NAME}</p></div>` });
/** Tell a contractor their invoice has been paid. */
export function emailPaid(inv) {
  const a = account(inv.account_id);
  if (a) return mail(a, "contractor_paid", inv.job_id ?? undefined, `Paid: invoice ${inv.number}`, [`We've paid your invoice ${inv.number} for ${acc.gbp(inv.total_pence)}.`, "It can take a little while to show in your bank."]);
}
/** Tell a contractor they've been given a job. No customer details. */
export function emailAssigned(jobId) {
  const j = db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId);
  const a = j?.contractor_id ? account(j.contractor_id) : null;
  if (!a?.approved || j.status === "done" || j.photos_done_at) return;
  const date = j.due_date ? new Date(j.due_date + "T00:00:00Z").toLocaleDateString("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }) : "not set yet";
  if (needsDetails(a)) return mail(a, "contractor_invite", j.id, `Please sign up to view your job: ${j.address || j.title}`, [`${PORTAL_NAME} has a job for you.`, ...(j.address ? [`Address: ${j.address}`] : []), `Date: ${date}`,
    `Please sign up to view it: open the dashboard below, enter this email address (${a.email}) and we'll send you a 6-digit code. Then fill in your details.`]);
  return mail(a, "contractor_new_job", j.id, `New job: ${j.address || j.title}`, ["You have a new job.", `Job: ${j.title}`, ...(j.address ? [`Address: ${j.address}`] : []), `Date: ${date}`,
    ...(j.pay_pence > 0 ? [`Pay: ${acc.gbp(j.pay_pence)}`] : []), "Open your dashboard to check it, accept it, change the date or add a note."]);
}

export function uploadPhoto(a, jobId, buf, rawName, fail) {
  const j = assigned(a, jobId, fail); open(j, fail); needsAccept(j, fail);
  const ext = imageExt(buf || Buffer.alloc(0));
  if (!ext) fail("That isn't a photo. Upload JPEG, PNG, HEIC or WebP pictures.");
  if (db.prepare("SELECT COUNT(*) n FROM job_files WHERE job_id = ? AND kind = 'photo'").get(j.id).n >= PHOTOS_PER_JOB) fail(`That's the most photos one job can take (${PHOTOS_PER_JOB})`);
  const base = one(rawName, 120).replace(/\.[^.]*$/, "").replace(/[^\w .()-]/g, "_") || "photo";
  const id = Number(db.prepare("INSERT INTO job_files (job_id, kind, filename, size, data, uploaded_by) VALUES (?,?,?,?,?,?)").run(j.id, "photo", `${base}.${ext}`, buf.length, buf, a.id).lastInsertRowid);
  return { id, filename: `${base}.${ext}`, size: buf.length };
}
export function deletePhoto(a, jobId, fileId, fail) {
  const j = assigned(a, jobId, fail); open(j, fail);
  if (!db.prepare("DELETE FROM job_files WHERE id = ? AND job_id = ? AND kind = 'photo'").run(fileId, j.id).changes) fail("Photo not found", 404);
  return contractorJob(j);
}
/** The contractor has finished: lock the photos, move the job on and tell the office to write the report. */
export function finishPhotos(a, jobId, fail, b = {}) {
  const j = assigned(a, jobId, fail); open(j, fail); needsAccept(j, fail);
  const n = db.prepare("SELECT COUNT(*) n FROM job_files WHERE job_id = ? AND kind = 'photo'").get(j.id).n;
  if (!n) fail("Add the photos first");
  if (rooms.photosOf(j.id).some((p) => p.source) && !b.checked) fail("Please check every room is detailed correctly, then tick the box");
  db.prepare("UPDATE jobs SET photos_done_at = datetime('now'), updated_at = datetime('now') WHERE id = ?").run(j.id);
  if (j.status !== "in_progress") moveJob(j.id, "in_progress");
  db.prepare("INSERT INTO job_updates (job_id, author, text) VALUES (?,?,?)").run(j.id, authorOf(a), "Visit done. We're writing up the report.");
  notify("photos_in", getJob(j.id), { by: authorOf(a), count: n });
  return contractorJob(db.prepare("SELECT * FROM jobs WHERE id = ?").get(j.id));
}

/* ---------- contractor: room by room ---------- */
export function savePhotoNote(a, jobId, fileId, b, fail) {
  const j = assigned(a, jobId, fail); open(j, fail);
  if (!db.prepare("SELECT 1 FROM job_files WHERE id = ? AND job_id = ? AND kind = 'photo'").get(fileId, j.id)) fail("Photo not found", 404);
  rooms.saveNote(fileId, b, fail);
  return contractorJob(j);
}
export async function describePhotos(a, jobId, fail) {
  const j = assigned(a, jobId, fail); open(j, fail); needsAccept(j, fail);
  if (!rooms.available()) fail("Filling in automatically isn't switched on. Type the rooms in instead.");
  let left;
  try { ({ left } = await rooms.describeNext(j)); } catch (e) { fail(e.message, 502); }
  return { job: fresh(j.id), left };
}

/* ---------- admin ---------- */
export const adminJobExtras = (jobId) => ({ files: filesOf(jobId), rooms: rooms.photosOf(jobId), updates: updatesOf(jobId), ...(db.prepare("SELECT photos_done_at, accepted_at FROM jobs WHERE id = ?").get(jobId) || { photos_done_at: "", accepted_at: "" }) });
/** Every photo of a job as one zip, numbered in the order they were taken (uploaded). */
export function photosZip(jobId) {
  const rows = db.prepare("SELECT filename, data FROM job_files WHERE job_id = ? AND kind = 'photo' ORDER BY id").all(jobId);
  if (!rows.length) return null;
  return writeZip(rows.map((r, i) => [`${String(i + 1).padStart(3, "0")}-${r.filename}`, Buffer.from(r.data)]));
}

/** We upload the finished report: stored on the job (the customer sees it), job marked done, invoice issued, customer emailed. */
export async function sendReport(jobId, buf, rawName, fail) {
  const j = db.prepare("SELECT * FROM jobs WHERE id = ?").get(jobId);
  if (!j) fail("Job not found", 404);
  if (!buf?.length || buf.subarray(0, 5).toString("latin1") !== "%PDF-") fail("Upload the report as a PDF");
  const filename = (one(rawName, 150).replace(/[^\w .()-]/g, "_") || "report").replace(/(\.pdf)?$/i, ".pdf");
  const fileId = Number(db.prepare("INSERT INTO job_files (job_id, kind, filename, size, data) VALUES (?,?,?,?,?)").run(j.id, "report", filename, buf.length, buf).lastInsertRowid);
  const s = acc.getSettings();
  db.prepare("INSERT INTO job_updates (job_id, author, text) VALUES (?,?,?)").run(j.id, s.business_name || "Office", "Your report is ready.");
  if (j.status !== "done") { moveJob(j.id, "done"); visits.rollOver(j.id); }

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
  let emailed = null;
  if (j.customer_email) {
    const link = portalUrl("customer");
    const lines = [`Your report for ${j.address} is ready.`,
      ...(invoice && invoice.status === "issued" ? [`Invoice ${invoice.number} for ${acc.gbp(invoice.total_pence)} is due on ${invoice.due_date}. You can pay it by card in your account.`] : [])];
    emailed = await send({ jobId: j.id, kind: "job_complete", to: j.customer_email, subject: `Your report is ready: ${j.title}`, replyTo: s.business_email || undefined,
      text: `Hello ${j.customer_name || ""},\n\n${lines.join("\n\n")}\n\nSign in with this email address to download it: ${link}\n\nThank you,\n${s.business_name}`,
      html: `<div style="font-family:system-ui,Arial,sans-serif;max-width:560px;margin:auto;color:#1b2421"><p>Hello ${esc(j.customer_name)},</p>${lines.map((l) => `<p>${esc(l)}</p>`).join("")}
<p><a href="${esc(link)}" style="background:#173f35;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none;display:inline-block">Download your report</a></p><p style="font-size:13px">Sign in with this email address.</p><p>Thank you,<br>${esc(s.business_name)}</p></div>` });
  }
  return { ok: true, file_id: fileId, invoice: invoice ? { number: invoice.number, total_pence: invoice.total_pence } : null, problem,
    emailed: emailed ? emailed.status : "no customer email" };
}
