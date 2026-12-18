import crypto from "node:crypto";
import { promisify } from "node:util";
import { db } from "./db.js";

const scrypt = promisify(crypto.scrypt);
const sha = (v) => crypto.createHash("sha256").update(v).digest("hex");
export const SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");

export const OTP_TTL_MS = 10 * 60_000, OTP_MAX_ATTEMPTS = 5, OTP_MAX_SENDS = 3, OTP_RESEND_GAP_MS = 30_000;
export const SESSION_MS = 7 * 24 * 3600 * 1000;

/* ---------- passwords (scrypt, per-user random salt) ---------- */
export async function hashPassword(pw) {
  const salt = crypto.randomBytes(16), N = 16384, r = 8, p = 1;
  const h = await scrypt(pw, salt, 64, { N, r, p });
  return `scrypt$${N}$${r}$${p}$${salt.toString("base64")}$${h.toString("base64")}`;
}
export async function verifyPassword(pw, stored) {
  const [alg, N, r, p, s, h] = String(stored).split("$");
  if (alg !== "scrypt" || !h) return false;
  const want = Buffer.from(h, "base64");
  const got = await scrypt(pw, Buffer.from(s, "base64"), want.length, { N: +N, r: +r, p: +p });
  return crypto.timingSafeEqual(got, want);
}
// Verified against when the username doesn't exist, so "no such user" costs the same time as "wrong password".
export const DUMMY_HASH = await hashPassword(crypto.randomBytes(12).toString("hex"));

/* ---------- users ---------- */
export function validateNewUser({ username, email, password }) {
  if (!/^[a-z0-9._-]{3,32}$/i.test(username || "")) throw new Error("Username must be 3-32 characters: letters, numbers, . _ -");
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email || "") || email.length > 200) throw new Error("A valid email address is required (sign-in codes are sent there)");
  if (typeof password !== "string" || password.length < 10) throw new Error("Password must be at least 10 characters");
  if (password.length > 200) throw new Error("Password is too long");
}
export async function createUser(u) {
  validateNewUser(u);
  if (db.prepare("SELECT 1 FROM users WHERE username = ?").get(u.username)) throw new Error(`User "${u.username}" already exists`);
  db.prepare("INSERT INTO users (username, email, password_hash) VALUES (?,?,?)").run(u.username, u.email.trim().toLowerCase(), await hashPassword(u.password));
}
/** First-run setup: only ever creates the very first account. The count is re-checked synchronously
 *  right before the insert so two simultaneous requests can't both win. Returns the new user id, or null if setup is closed. */
export async function createFirstUser(u) {
  validateNewUser(u);
  const hash = await hashPassword(u.password);
  if (userCount() > 0) return null;
  return Number(db.prepare("INSERT INTO users (username, email, password_hash) VALUES (?,?,?)").run(u.username, u.email.trim().toLowerCase(), hash).lastInsertRowid);
}
export async function setPassword(username, password) {
  if (typeof password !== "string" || password.length < 10) throw new Error("Password must be at least 10 characters");
  const r = db.prepare("UPDATE users SET password_hash = ? WHERE username = ?").run(await hashPassword(password), username);
  if (!r.changes) throw new Error(`No such user "${username}"`);
  db.prepare("DELETE FROM sessions WHERE user_id = (SELECT id FROM users WHERE username = ?)").run(username); // sign out everywhere
}
export function setEmail(username, email) {
  const e = String(email || "").trim();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e)) throw new Error("That doesn't look like an email address");
  const r = db.prepare("UPDATE users SET email = ? WHERE username = ?").run(e, username);
  if (!r.changes) throw new Error(`No such user "${username}"`);
}
export const findUser = (username) => db.prepare("SELECT * FROM users WHERE username = ?").get(String(username || ""));
export const listUsers = () => db.prepare("SELECT id, username, email, created_at FROM users ORDER BY id").all();
export const removeUser = (username) => db.prepare("DELETE FROM users WHERE username = ?").run(username).changes;
export const userCount = () => db.prepare("SELECT COUNT(*) AS n FROM users").get().n;

/* ---------- email one-time codes ---------- */
const otpHash = (id, code) => crypto.createHmac("sha256", SECRET).update(`${id}:${code}`).digest("hex");
const newCode = () => String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");

export function purgeExpired() {
  const now = Date.now();
  db.prepare("DELETE FROM challenges WHERE expires_at < ?").run(now);
  db.prepare("DELETE FROM sessions WHERE expires_at < ?").run(now);
}
export function startChallenge(userId) {
  purgeExpired();
  db.prepare("DELETE FROM challenges WHERE user_id = ?").run(userId); // one live challenge per user
  const id = crypto.randomBytes(24).toString("base64url"), code = newCode(), now = Date.now();
  db.prepare("INSERT INTO challenges (id, user_id, otp_hash, expires_at, last_sent) VALUES (?,?,?,?,?)").run(id, userId, otpHash(id, code), now + OTP_TTL_MS, now);
  return { id, code };
}
export const dropChallenge = (id) => db.prepare("DELETE FROM challenges WHERE id = ?").run(id);
/** New code for an existing challenge (cooldown + max sends enforced). */
export function resendChallenge(id) {
  const c = db.prepare("SELECT * FROM challenges WHERE id = ?").get(String(id || ""));
  if (!c || c.expires_at < Date.now()) return { error: "expired" };
  if (c.sends >= OTP_MAX_SENDS) return { error: "Too many codes requested. Please sign in again." , fatal: true };
  const wait = c.last_sent + OTP_RESEND_GAP_MS - Date.now();
  if (wait > 0) return { error: `Please wait ${Math.ceil(wait / 1000)}s before requesting another code.` };
  const code = newCode(), now = Date.now();
  db.prepare("UPDATE challenges SET otp_hash = ?, expires_at = ?, attempts = 0, sends = sends + 1, last_sent = ? WHERE id = ?").run(otpHash(id, code), now + OTP_TTL_MS, now, id);
  return { code, userId: c.user_id };
}
export function checkChallenge(id, code) {
  const c = db.prepare("SELECT * FROM challenges WHERE id = ?").get(String(id || ""));
  if (!c || c.expires_at < Date.now()) { if (c) db.prepare("DELETE FROM challenges WHERE id = ?").run(c.id); return { error: "That code has expired. Please sign in again.", fatal: true }; }
  const given = otpHash(c.id, String(code || "").replace(/\s/g, ""));
  const stored = Buffer.from(c.otp_hash), attempt = Buffer.from(given);
  if (stored.length === attempt.length && crypto.timingSafeEqual(stored, attempt)) {
    db.prepare("DELETE FROM challenges WHERE id = ?").run(c.id); // single use
    return { userId: c.user_id };
  }
  const attempts = c.attempts + 1;
  if (attempts >= OTP_MAX_ATTEMPTS) { db.prepare("DELETE FROM challenges WHERE id = ?").run(c.id); return { error: "Too many wrong codes. Please sign in again.", fatal: true }; }
  db.prepare("UPDATE challenges SET attempts = ? WHERE id = ?").run(attempts, c.id);
  return { error: `Wrong code. ${OTP_MAX_ATTEMPTS - attempts} attempt${OTP_MAX_ATTEMPTS - attempts === 1 ? "" : "s"} left.` };
}

/* ---------- sessions (server-side, revocable) ---------- */
export function createSession(userId) {
  const token = crypto.randomBytes(32).toString("base64url");
  db.prepare("INSERT INTO sessions (token_hash, user_id, expires_at) VALUES (?,?,?)").run(sha(token), userId, Date.now() + SESSION_MS);
  return token;
}
export const sessionUser = (token) => token ? db.prepare("SELECT u.id, u.username, u.email FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = ? AND s.expires_at > ?").get(sha(token), Date.now()) : null;
export const deleteSession = (token) => token && db.prepare("DELETE FROM sessions WHERE token_hash = ?").run(sha(token));

export function maskEmail(e) {
  const [u, d] = e.split("@"), [host, ...tld] = d.split(".");
  return `${u[0]}${"*".repeat(Math.max(2, u.length - 1))}@${host[0]}${"*".repeat(Math.max(2, host.length - 1))}.${tld.join(".")}`;
}
