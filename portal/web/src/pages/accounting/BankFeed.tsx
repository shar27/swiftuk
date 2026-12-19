import { useCallback, useEffect, useState } from "react";
import { api, money } from "../../lib";
import { useToast } from "../../toast";
import type { BankStatus } from "../../types";

const ago = (iso: string | null) => {
  if (!iso) return "never";
  const m = Math.round((Date.now() - new Date(iso).getTime()) / 60000);
  return m < 1 ? "just now" : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} h ago` : `${Math.round(m / 1440)} days ago`;
};

/** Revolut bank-feed strip: shows whether the feed is connected and lets you pull new transactions now. */
export function BankFeed({ onSynced }: { onSynced: () => void }) {
  const { toast, guard } = useToast();
  const [bank, setBank] = useState<BankStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => setBank((await api<{ bank: BankStatus }>("GET", "/api/bank")).bank), []);
  useEffect(() => { load().catch(() => {}); }, [load]);
  if (!bank) return null;

  if (!bank.configured) {
    return (
      <details className="bankfeed">
        <summary><b>Automatic Revolut bank feed</b> (optional, needs a paid Revolut Business plan)</summary>
        <ol>
          <li>On the Free plan, use <b>Import bank CSV</b> instead: payments that mention an invoice number are matched for you.</li>
          <li>On a paid plan, open the <b>API Console</b> in Revolut Business and create an API key with <b>read-only</b> access to Accounts and Transactions (no payment permissions, no signing).</li>
          <li>Add it to the portal’s environment as <code>REVOLUT_API_KEY</code> and restart.</li>
          <li>Payments that mention an invoice number (for example INV-0001) are matched to that invoice automatically.</li>
        </ol>
      </details>
    );
  }
  const sync = guard(async () => {
    setBusy(true);
    try {
      const r = await api<{ result: { added: number; matched: number } }>("POST", "/api/bank/sync", {});
      toast(r.result.added ? `${r.result.added} new transaction${r.result.added === 1 ? "" : "s"}${r.result.matched ? `, ${r.result.matched} matched to invoices` : ""}` : "Already up to date");
      onSynced();
    } finally { setBusy(false); await load().catch(() => {}); }
  });
  const total = bank.accounts.reduce((n, a) => n + a.balance_pence, 0);
  return (
    <div className="bankfeed on" role="status">
      <span><b>Revolut{bank.sandbox ? " (sandbox)" : ""}</b> · synced {ago(bank.last_ok)}{bank.accounts.length ? ` · balance ${money(total)}` : ""}</span>
      {bank.last_error && <span className="err">Last sync failed: {bank.last_error}</span>}
      <span className="grow" />
      <button className="btn" disabled={busy || bank.syncing} onClick={sync}>{busy || bank.syncing ? "Syncing…" : "Sync now"}</button>
    </div>
  );
}
