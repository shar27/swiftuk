// Revolut Business bank feed: pulls completed GBP transactions into the accounting ledger.
// Read-only: it uses an API key with only "read accounts" and "read transactions" permissions, so it can't move money.
// Config (environment): REVOLUT_API_KEY (required), REVOLUT_ENV = "production" (default) or "sandbox",
// REVOLUT_SYNC_MINUTES (default 15, 0 turns the timer off), REVOLUT_API_BASE (tests only).
import { db } from "./db.js";
import * as acc from "./accounting.js";

db.exec(`CREATE TABLE IF NOT EXISTS bank_state (key TEXT PRIMARY KEY, value TEXT NOT NULL);`);
const cols = db.prepare("PRAGMA table_info(transactions)").all().map((c) => c.name);
if (!cols.includes("source")) db.exec("ALTER TABLE transactions ADD COLUMN source TEXT NOT NULL DEFAULT ''");
if (!cols.includes("external_id")) db.exec("ALTER TABLE transactions ADD COLUMN external_id TEXT");
db.exec("CREATE UNIQUE INDEX IF NOT EXISTS idx_tx_external ON transactions(external_id) WHERE external_id IS NOT NULL");

const state = {
  get: (k) => db.prepare("SELECT value FROM bank_state WHERE key = ?").get(k)?.value ?? "",
  set: (k, v) => db.prepare("INSERT INTO bank_state (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(k, String(v)),
};

const sandbox = () => process.env.REVOLUT_ENV === "sandbox";
const baseUrl = () => process.env.REVOLUT_API_BASE || (sandbox() ? "https://sandbox-b2b.revolut.com/api/1.0" : "https://b2b.revolut.com/api/1.0");
export const configured = () => !!process.env.REVOLUT_API_KEY;

async function call(path, params = {}) {
  const url = new URL(baseUrl() + path);
  for (const [k, v] of Object.entries(params)) if (v != null) url.searchParams.set(k, v);
  let res;
  try {
    res = await fetch(url, { headers: { Authorization: `Bearer ${process.env.REVOLUT_API_KEY}`, Accept: "application/json" }, signal: AbortSignal.timeout(25_000) });
  } catch (e) { throw new Error(`Couldn’t reach Revolut (${e.name === "TimeoutError" ? "timed out" : e.message})`); }
  if (res.status === 401 || res.status === 403) throw new Error("Revolut rejected the API key. Check it is current and has read access to accounts and transactions.");
  if (res.status === 429) throw new Error("Revolut says we’re asking too often. It will retry on the next sync.");
  if (!res.ok) throw new Error(`Revolut returned an error (${res.status})`);
  return res.json();
}

const pence = (n) => Math.round(Number(n) * 100);
/** The UK calendar day of a timestamp (so a payment at 23:30 on the 31st isn't filed on the 1st). */
const ukDay = (iso) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "Europe/London" });

/** Which issued invoice does this bank text mention? Only returns one if it's unambiguous. */
function invoiceMentioned(text, issued) {
  const hits = new Set();
  for (const inv of issued) {
    const core = String(inv.number || "").replace(/[^A-Za-z0-9]/g, ""); if (!core) continue;
    // "INV-0001", "inv0001" and "INV 0001" all count; "INV-00012" and "XINV-0001" don't.
    const pattern = core.replace(/[A-Za-z]\d/g, (m) => `${m[0]}[\\s._-]*${m[1]}`).replace(/\d[A-Za-z]/g, (m) => `${m[0]}[\\s._-]*${m[1]}`);
    if (new RegExp(`(?<![A-Za-z0-9])${pattern}(?!\\d)`, "i").test(text)) hits.add(inv.id);
  }
  return hits.size === 1 ? [...hits][0] : null;
}

/** Turn one Revolut transaction into ledger rows (one per GBP leg we track, plus a row for any fee). */
export function rowsFor(t, gbpAccounts) {
  if (t.state !== "completed") return { rows: [], skipped: 0 };
  const rows = []; let skipped = 0;
  for (const leg of t.legs || []) {
    if (!gbpAccounts.has(leg.account_id)) { skipped++; continue; }                         // other currencies / closed accounts
    if (leg.counterparty?.account_type === "self" || t.type === "exchange") { skipped++; continue; }   // moving money between our own pots isn't income or spend
    const amount = pence(leg.amount);
    const date = ukDay(t.completed_at || t.created_at);
    const text = [t.merchant?.name, leg.description, t.reference].filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).join(" · ").slice(0, 300);
    if (amount) rows.push({ external_id: `revolut:${t.id}:${leg.leg_id}`, date, description: text || t.type, amount_pence: amount, reference: t.reference || "", category: "" });
    const fee = pence(leg.fee || 0);
    if (fee) rows.push({ external_id: `revolut:${t.id}:${leg.leg_id}:fee`, date, description: `Revolut fee: ${text || t.type}`.slice(0, 300), amount_pence: fee > 0 ? -fee : fee, reference: "", category: "bank_charges" });
  }
  return { rows, skipped };
}

let running = null;
export const syncing = () => !!running;

/** Pull new transactions. `days` widens how far back the first (or a repair) sync looks. Safe to run repeatedly. */
export function sync({ days } = {}) {
  if (!configured()) return Promise.reject(new Error("The Revolut API key isn’t set up yet"));
  if (running) return running;
  running = (async () => {
    try {
      const accounts = (await call("/accounts")).filter((a) => a.state !== "inactive");
      const gbp = new Map(accounts.filter((a) => a.currency === "GBP").map((a) => [a.id, a]));
      const since = days ? new Date(Date.now() - days * 864e5) : state.get("cursor") ? new Date(new Date(state.get("cursor")).getTime() - 7 * 864e5) : new Date(Date.now() - 90 * 864e5);
      const fetched = []; let to = null;
      for (let page = 0; page < 50; page++) {                                                // 50 x 1,000 is far more than a small business has
        const batch = await call("/transactions", { from: since.toISOString(), to, count: 1000 });
        fetched.push(...batch);
        if (batch.length < 1000) break;
        to = batch[batch.length - 1].created_at;
      }
      const found = fetched.flatMap((t) => rowsFor(t, new Set(gbp.keys())).rows).sort((a, b) => a.date.localeCompare(b.date) || a.external_id.localeCompare(b.external_id));
      const skipped = fetched.reduce((n, t) => n + rowsFor(t, new Set(gbp.keys())).skipped, 0);
      let added = 0, matched = 0;
      db.exec("BEGIN IMMEDIATE");
      try {
        const ins = db.prepare("INSERT OR IGNORE INTO transactions (date, description, amount_pence, category, invoice_id, source, external_id) VALUES (?,?,?,?,?,'revolut',?)");
        for (const r of found) {
          let invoiceId = null, category = r.category;
          if (r.amount_pence > 0 && !db.prepare("SELECT 1 FROM transactions WHERE external_id = ?").get(r.external_id)) {
            const issued = acc.listInvoices().filter((i) => i.status === "issued");   // judge "which invoice" among all, so a mention of a paid one stays ambiguous
            const id = invoiceMentioned(`${r.description} ${r.reference}`, issued);
            const inv = issued.find((i) => i.id === id);
            if (inv && r.amount_pence <= inv.balance_pence) { invoiceId = inv.id; category = "sales"; }
          }
          if (ins.run(r.date, r.description, r.amount_pence, category, invoiceId, r.external_id).changes) { added++; if (invoiceId) matched++; }
        }
        db.exec("COMMIT");
      } catch (e) { db.exec("ROLLBACK"); throw e; }
      const newest = fetched.reduce((m, t) => (t.created_at > m ? t.created_at : m), state.get("cursor"));
      if (newest) state.set("cursor", newest);
      const result = { added, matched, skipped, accounts: [...gbp.values()].map((a) => ({ name: a.name, balance_pence: pence(a.balance) })), at: new Date().toISOString() };
      state.set("last_ok", result.at); state.set("last_error", ""); state.set("last_result", JSON.stringify(result));
      return result;
    } catch (e) {
      state.set("last_error", e.message); state.set("last_error_at", new Date().toISOString());
      throw e;
    } finally { running = null; }
  })();
  return running;
}

export function status() {
  let last = null; try { last = JSON.parse(state.get("last_result") || "null"); } catch { /* ignore */ }
  return {
    configured: configured(), sandbox: sandbox(), syncing: syncing(),
    last_ok: state.get("last_ok") || null, last_error: state.get("last_error") || null, last_error_at: state.get("last_error_at") || null,
    accounts: last?.accounts || [], last: last ? { added: last.added, matched: last.matched, skipped: last.skipped } : null,
    every_minutes: Number(process.env.REVOLUT_SYNC_MINUTES ?? 15),
  };
}

/** Start the background timer (call once after the server is listening). */
export function startSchedule(log = console.log) {
  if (!configured()) return;
  const mins = Number(process.env.REVOLUT_SYNC_MINUTES ?? 15);
  const run = () => sync().then((r) => r.added && log(`Revolut: ${r.added} new transaction(s), ${r.matched} matched to invoices`), (e) => log(`Revolut sync failed: ${e.message}`));
  setTimeout(run, 10_000).unref();
  if (mins > 0) setInterval(run, Math.max(mins, 1) * 60_000).unref();
}
