// Square payments: shown in the admin, and counted into the accounts without counting any money twice.
// Read-only towards Square. From the start date (the day this was first switched on, so past figures don't move):
//   - each card payment is a sale (unless the portal already recorded it against an invoice), and Square's fee an expense;
//   - a refund takes the sale back off;
//   - the deposit Square then makes into the bank is marked "Transfer", because the sale is already counted.
import { db } from "./db.js";
import * as acc from "./accounting.js";
import "./revolut.js"; // adds the source and external_id columns to transactions

db.exec(`
CREATE TABLE IF NOT EXISTS square_payments (
  id TEXT PRIMARY KEY, date TEXT NOT NULL, amount_pence INTEGER NOT NULL, fee_pence INTEGER NOT NULL DEFAULT 0,
  refunded_pence INTEGER NOT NULL DEFAULT 0, who TEXT NOT NULL DEFAULT '', note TEXT NOT NULL DEFAULT '', receipt_url TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS square_payouts (id TEXT PRIMARY KEY, date TEXT NOT NULL, amount_pence INTEGER NOT NULL, payment_ids TEXT NOT NULL DEFAULT '', bank_tx_id INTEGER);
CREATE TABLE IF NOT EXISTS square_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);
`);
const state = {
  get: (k) => db.prepare("SELECT value FROM square_state WHERE key = ?").get(k)?.value ?? "",
  set: (k, v) => db.prepare("INSERT INTO square_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, String(v)),
};

export const configured = () => !!process.env.SQUARE_ACCESS_TOKEN;
const host = () => process.env.SQUARE_API_BASE || `https://connect.squareup${process.env.SQUARE_ENVIRONMENT === "production" ? "" : "sandbox"}.com`;
const ukDay = (iso) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "Europe/London" });

async function get(path, params = {}) {
  const url = new URL(host() + path);
  for (const [k, v] of Object.entries(params)) if (v) url.searchParams.set(k, v);
  let res;
  try { res = await fetch(url, { headers: { Authorization: `Bearer ${process.env.SQUARE_ACCESS_TOKEN}` }, signal: AbortSignal.timeout(25_000) }); }
  catch (e) { throw new Error(`Couldn’t reach Square (${e.name === "TimeoutError" ? "timed out" : e.message})`); }
  if (res.status === 401 || res.status === 403) throw new Error("Square refused the access token. Check it’s current and can read payments and payouts.");
  if (!res.ok) throw new Error(`Square returned an error (${res.status})`);
  return res.json();
}
async function list(path, key, params) {
  const out = [];
  for (let cursor = "", page = 0; page < 50; page++) {
    const b = await get(path, { ...params, cursor });
    out.push(...(b[key] || []));
    if (!(cursor = b.cursor || "")) break;
  }
  return out;
}

const insert = (externalId, date, description, amount, category, invoiceId = null) =>
  db.prepare("INSERT OR IGNORE INTO transactions (date, description, amount_pence, category, invoice_id, source, external_id) VALUES (?,?,?,?,?,'square',?)")
    .run(date, description.slice(0, 300), amount, category, invoiceId, externalId).changes;
// A card payment made on the portal's own invoice or booking pages is already in the accounts, with Square's id in its text.
const portalRecorded = (id) => !!db.prepare("SELECT 1 FROM transactions WHERE source != 'square' AND instr(description, ?) > 0").get(`Square ${id}`.slice(0, 40));
const counted = (id) => portalRecorded(id) || !!db.prepare("SELECT 1 FROM transactions WHERE external_id = ?").get(`square:${id}`);

async function pull() {
  if (!state.get("from")) state.set("from", ukDay(new Date().toISOString()));
  const from = state.get("from"), since = new Date(Date.now() - 400 * 864e5).toISOString();
  const locations = (await get("/v2/locations")).locations || [];
  const payments = [], payouts = [];
  for (const l of locations) {
    payments.push(...await list("/v2/payments", "payments", { location_id: l.id, begin_time: since, limit: 100 }));
    payouts.push(...await list("/v2/payouts", "payouts", { location_id: l.id, begin_time: since, limit: 100 }));
  }
  const refunds = await list("/v2/refunds", "refunds", { begin_time: since, limit: 100 });
  // Which payments each new payout is made of, so a bank deposit is only treated as a transfer when we counted all of them.
  const parts = new Map();
  for (const p of payouts) {
    if (ukDay(p.created_at) < from || db.prepare("SELECT 1 FROM square_payouts WHERE id = ? AND payment_ids != ''").get(p.id)) continue;
    const entries = await list(`/v2/payouts/${encodeURIComponent(p.id)}/payout-entries`, "payout_entries", { limit: 100 });
    parts.set(p.id, entries.map((e) => e.type_charge_details?.payment_id).filter(Boolean).join(","));
  }

  let added = 0, transfers = 0;
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const p of payments) {
      if (p.status !== "COMPLETED" || p.amount_money?.currency !== "GBP") continue;
      const date = ukDay(p.created_at), amount = p.amount_money.amount, fee = (p.processing_fee || []).reduce((n, f) => n + (f.amount_money?.amount || 0), 0);
      const who = p.buyer_email_address || "", note = [p.reference_id, p.note].filter(Boolean).join(" · ").slice(0, 200);
      db.prepare(`INSERT INTO square_payments (id, date, amount_pence, fee_pence, refunded_pence, who, note, receipt_url) VALUES (?,?,?,?,?,?,?,?)
        ON CONFLICT(id) DO UPDATE SET fee_pence = excluded.fee_pence, refunded_pence = excluded.refunded_pence`)
        .run(p.id, date, amount, fee, p.refunded_money?.amount || 0, who, note, p.receipt_url || "");
      if (date < from) continue;
      const text = ["Square payment", note, who].filter(Boolean).join(" · ");
      if (!counted(p.id)) added += insert(`square:${p.id}`, date, text, amount, "sales", acc.matchInvoice(note, amount));
      if (fee > 0) added += insert(`square:${p.id}:fee`, date, `Square fee: ${note || who || p.id}`, -fee, "bank_charges");
    }
    for (const r of refunds) {
      if (r.status !== "COMPLETED" || !r.amount_money?.amount || !counted(r.payment_id)) continue;
      added += insert(`square:refund:${r.id}`, ukDay(r.created_at), `Square refund${r.reason ? `: ${r.reason}` : ""}`, -r.amount_money.amount, "sales");
    }
    for (const p of payouts) {
      db.prepare("INSERT INTO square_payouts (id, date, amount_pence, payment_ids) VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET payment_ids = CASE WHEN excluded.payment_ids != '' THEN excluded.payment_ids ELSE payment_ids END")
        .run(p.id, p.arrival_date || ukDay(p.created_at), p.amount_money?.amount || 0, parts.get(p.id) || "");
    }
    transfers = markDeposits();
    db.exec("COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
  return { added, transfers };
}

/** Finds each payout in the bank lines (same amount, about the same day, says Square) and marks it a transfer. */
export function markDeposits() {
  let done = 0;
  for (const p of db.prepare("SELECT * FROM square_payouts WHERE bank_tx_id IS NULL AND payment_ids != '' AND amount_pence > 0 ORDER BY date").all()) {
    if (!p.payment_ids.split(",").every(counted)) continue;
    const near = (days) => new Date(Date.parse(p.date + "T00:00:00Z") + days * 864e5).toISOString().slice(0, 10);
    const line = db.prepare(`SELECT id, description FROM transactions WHERE source != 'square' AND invoice_id IS NULL AND category IN ('', 'sales') AND amount_pence = ? AND date BETWEEN ? AND ? ORDER BY date`)
      .all(p.amount_pence, near(-2), near(6)).find((t) => /squ?are|\bsq\b/i.test(t.description));
    if (!line) continue;
    db.prepare("UPDATE transactions SET category = 'transfer' WHERE id = ?").run(line.id);
    db.prepare("UPDATE square_payouts SET bank_tx_id = ? WHERE id = ?").run(line.id, p.id);
    done++;
  }
  return done;
}

let running = null;
export function sync() {
  if (!configured()) return Promise.reject(new Error("The Square access token isn’t set up"));
  return (running ??= pull().then(
    (r) => { state.set("last_ok", new Date().toISOString()); state.set("last_error", ""); return r; },
    (e) => { state.set("last_error", e.message); throw e; },
  ).finally(() => { running = null; }));
}

export function status() {
  return {
    configured: configured(), from: state.get("from") || null, last_ok: state.get("last_ok") || null, last_error: state.get("last_error") || null,
    payments: db.prepare("SELECT * FROM square_payments ORDER BY date DESC, id LIMIT 200").all().map((p) => ({ ...p })),
    payouts: db.prepare("SELECT id, date, amount_pence, bank_tx_id FROM square_payouts ORDER BY date DESC LIMIT 100").all().map((p) => ({ ...p })),
  };
}

export function startSchedule(log = console.log) {
  if (!configured()) return;
  const run = () => sync().then((r) => (r.added || r.transfers) && log(`Square: ${r.added} new line(s), ${r.transfers} deposit(s) matched`), (e) => log(`Square sync failed: ${e.message}`));
  setTimeout(run, 15_000).unref();
  setInterval(run, 15 * 60_000).unref();
}
