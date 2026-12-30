import { useCallback, useEffect, useState } from "react";
import { api, money } from "../../lib";
import { useToast } from "../../toast";

interface SquareStatus {
  configured: boolean; from: string | null; last_ok: string | null; last_error: string | null;
  payments: { id: string; date: string; amount_pence: number; fee_pence: number; refunded_pence: number; who: string; note: string; receipt_url: string }[];
  payouts: { id: string; date: string; amount_pence: number; bank_tx_id: number | null }[];
}
const day = (iso: string) => new Date(iso + "T00:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

/** Card payments taken through Square, and the deposits Square has made to the bank. */
export function SquareView() {
  const { toast, guard } = useToast();
  const [sq, setSq] = useState<SquareStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => setSq(await api<SquareStatus>("GET", "/api/square")), []);
  useEffect(() => { load().catch(() => {}); }, [load]);
  if (!sq) return null;
  if (!sq.configured) return <p className="sub">Add SQUARE_ACCESS_TOKEN to the portal to see Square payments here.</p>;
  const sync = guard(async () => {
    setBusy(true);
    try { await api("POST", "/api/square/sync", {}); toast("Square is up to date"); }
    finally { setBusy(false); await load().catch(() => {}); }
  });
  return (
    <>
      <p className="sub">
        {sq.from ? `Counted into your accounts from ${day(sq.from)}: payments as sales, fees as expenses, and Square’s bank deposits as transfers so nothing is counted twice. Earlier payments are shown here only.` : "Press Sync now to fetch your payments."}
      </p>
      {sq.last_error && <p className="err">Last sync failed: {sq.last_error}</p>}
      <p><button type="button" className="btn" disabled={busy} onClick={sync}>{busy ? "Syncing…" : "Sync now"}</button></p>
      <h2>Payments</h2>
      {sq.payments.length ? (
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", textAlign: "left" }}>
            <thead><tr><th>Date</th><th>From</th><th>Amount</th><th>Fee</th><th>You get</th><th></th></tr></thead>
            <tbody>
              {sq.payments.map((p) => (
                <tr key={p.id}>
                  <td>{day(p.date)}</td><td>{p.note || p.who || "Card payment"}</td><td>{money(p.amount_pence)}{p.refunded_pence ? ` (${money(p.refunded_pence)} refunded)` : ""}</td>
                  <td>{money(p.fee_pence)}</td><td>{money(p.amount_pence - p.fee_pence - p.refunded_pence)}</td>
                  <td>{p.receipt_url && <a href={p.receipt_url} target="_blank" rel="noopener">Receipt</a>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : <p className="sub">No payments in the last 13 months.</p>}
      <h2>Deposits to your bank</h2>
      <ul className="plain">{sq.payouts.map((p) => <li key={p.id}>{day(p.date)} · {money(p.amount_pence)}{p.bank_tx_id ? " · found in your bank, marked as transfer" : ""}</li>)}</ul>
    </>
  );
}
