import { useCallback, useEffect, useMemo, useState } from "react";
import { Dialog, Field, useConfirm } from "../../components/Dialog";
import { api, BASE, errMsg, fmtDate, money, parsePounds, poundsText, todayIso } from "../../lib";
import { useToast } from "../../toast";
import type { Category, Transaction } from "../../types";
import type { AccountingData, Dialogs } from "../Accounting";
import { fyRange, parseCsv, parseDate, vatOn } from "../accounting-helpers";
import { BankFeed } from "./BankFeed";

export interface TxFilter { uncategorised?: boolean; from?: string; to?: string }

const GROUPS: Record<string, string> = { income: "Money in", expense: "Money out (expenses)", other: "Not profit or loss" };
function CategorySelect({ categories, value, onChange, id }: { categories: Category[]; value: string; onChange: (v: string) => void; id?: string }) {
  return (
    <select id={id} value={value} onChange={(e) => onChange(e.target.value)}>
      <option value="">Choose category…</option>
      {Object.entries(GROUPS).map(([k, label]) => (
        <optgroup key={k} label={label}>{categories.filter((c) => c.kind === k).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}</optgroup>
      ))}
    </select>
  );
}

export function TransactionsView({ acc, dialogs, initial, consumeFilter }: { acc: AccountingData; dialogs: Dialogs; initial: TxFilter | null; consumeFilter: () => void }) {
  const { toast, guard } = useToast();
  const confirm = useConfirm();
  const [fy0, fy1] = fyRange(acc.settings, 0);
  const [from, setFrom] = useState(initial?.from || fy0);
  const [to, setTo] = useState(initial?.to || fy1);
  const [unc, setUnc] = useState(!!initial?.uncategorised);
  const [txs, setTxs] = useState<Transaction[] | null>(null);
  const vat = vatOn(acc.settings);
  const { refreshInvoices } = acc;
  useEffect(() => { consumeFilter(); /* the filter only seeds the first render */ }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { refreshInvoices().catch((e) => toast(e.message, true)); }, [refreshInvoices, toast]);

  const load = useCallback(async () => {
    const r = await api<{ transactions: Transaction[] }>("GET", `/api/acc/transactions?from=${from}&to=${to}${unc ? "&uncategorised=1" : ""}`);
    setTxs(r.transactions);
  }, [from, to, unc]);
  useEffect(() => { load().catch((e) => toast(e.message, true)); }, [load, toast]);

  const update = (t: Transaction, patch: Record<string, unknown>) => guard(async () => { await api("PATCH", `/api/acc/transactions/${t.id}`, patch); await refreshInvoices(); await load(); })();
  const open = acc.invoices.filter((i) => i.status === "issued");

  return (
    <div>
      <h2 className="pagehead">Transactions<small>Bank lines, payments and expenses</small></h2>
      <BankFeed onSynced={() => { refreshInvoices().catch(() => {}); load().catch(() => {}); }} />
      <div className="toolbar">
        <Field id="tx-from" label="From"><input id="tx-from" type="date" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field id="tx-to" label="To"><input id="tx-to" type="date" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
        <div className="fld chk"><input id="tx-unc" type="checkbox" checked={unc} onChange={(e) => setUnc(e.target.checked)} /><label htmlFor="tx-unc">Only ones that need a category</label></div>
        <span className="grow" />
        <button className="btn primary" onClick={dialogs.openSuggest}>✨ Fill in with AI</button>
        <button className="btn" onClick={dialogs.openImport}>Import bank CSV</button>
        <button className="btn" onClick={dialogs.openAddTx}>+ Add</button>
        <a className="btn" href={`${BASE}/api/acc/export/transactions?from=${from}&to=${to}`} download="transactions.csv">Export CSV</a>
      </div>
      {txs && !txs.length ? (
        <div className="empty"><b>{unc ? "Nothing needs attention" : "No transactions in this period"}</b>{unc ? "Every bank line has a category." : "Import your bank statement CSV, or add one by hand."}</div>
      ) : txs && (
        <div className="tablewrap">
          <table className="tx">
            <thead>
              <tr>
                {["Date", "Description", "Amount", "Category", vat ? "VAT in amount" : null, "Matched invoice", ""].map((t, i) => t === null ? null : <th key={i} scope="col" className={i === 2 ? "n" : ""}>{t || <span className="sr">Delete</span>}</th>)}
              </tr>
            </thead>
            <tbody>
              {txs.map((t) => {
                const matched = t.invoice_id ? acc.invoices.find((i) => i.id === t.invoice_id) : null;
                return (
                  <tr key={t.id} className={!t.category && !t.invoice_id ? "attn" : ""}>
                    <td>{fmtDate(t.date)}</td>
                    <td className="desc">{t.description || <i>(no description)</i>}{t.source === "revolut" && <span className="chip src" title="Synced from your Revolut account">Revolut</span>}{t.source === "square" && <span className="chip src" title="From your Square account">Square</span>}</td>
                    <td className={"n " + (t.amount_pence > 0 ? "in" : "out")}>{(t.amount_pence > 0 ? "+" : "") + money(t.amount_pence)}</td>
                    <td>{matched ? <span>Sales</span> : <CategorySelect categories={acc.categories} value={t.category || ""} onChange={(v) => update(t, { category: v })} />}</td>
                    {vat && (
                      <td>
                        {t.amount_pence < 0 && (
                          <input key={`${t.id}:${t.vat_pence}`} className="vatin" aria-label={`VAT included in “${t.description}”`} inputMode="decimal" defaultValue={t.vat_pence ? poundsText(t.vat_pence) : ""} placeholder="0.00"
                            onBlur={(e) => {
                              const raw = e.target.value.trim(), p = raw ? parsePounds(raw) : 0;
                              if (Number.isNaN(p)) return toast("Enter VAT as an amount like 12.50", true);
                              if (p !== (t.vat_pence || 0)) update(t, { vat_pence: p });
                            }} />
                        )}
                      </td>
                    )}
                    <td>
                      {t.amount_pence > 0 && (
                        <select aria-label={`Match “${t.description}” to an invoice`} value={t.invoice_id ? String(t.invoice_id) : ""} onChange={(e) => update(t, { invoice_id: e.target.value || null })}>
                          <option value="">Not an invoice</option>
                          {open.filter((i) => i.id === t.invoice_id || i.balance_pence > 0).map((i) => <option key={i.id} value={i.id}>{`${i.number} · ${i.customer_name} · ${money(i.balance_pence)} due`}</option>)}
                        </select>
                      )}
                    </td>
                    <td>
                      {t.source ? null : <button className="x" aria-label={`Delete “${t.description}”`} onClick={guard(async () => {
                        if (!(await confirm({ title: "Delete this transaction?", message: `${fmtDate(t.date)}, ${money(t.amount_pence)}, ${t.description || "no description"}.${t.invoice_id ? " The invoice it was matched to will show as unpaid again." : ""}`, action: "Delete transaction" }))) return;
                        await api("DELETE", `/api/acc/transactions/${t.id}`); await refreshInvoices(); await load();
                      })}>×</button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function AddTransactionDialog({ acc, onClose }: { acc: AccountingData; onClose: () => void }) {
  const { toast, guard } = useToast();
  const [f, setF] = useState({ date: todayIso(), dir: "out", desc: "", amt: "", cat: "", vat: "" });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }));
  const add = guard(async () => {
    const p = parsePounds(f.amt); if (!(p > 0)) throw new Error("Enter the amount as a positive number, like 24.50");
    const v = f.vat.trim() ? parsePounds(f.vat) : 0; if (Number.isNaN(v)) throw new Error("Enter VAT as an amount like 4.08");
    await api("POST", "/api/acc/transactions", { date: f.date, description: f.desc, amount_pence: f.dir === "out" ? -p : p, category: f.cat, vat_pence: f.dir === "out" ? v : 0 });
    toast("Transaction added"); onClose();
  });
  return (
    <Dialog labelledBy="dlg-title" onClose={onClose}>
      <div className="dlg">
        <header><h2 id="dlg-title">Add a transaction</h2><button className="btn" type="button" onClick={onClose}>Close</button></header>
        <div className="body">
          <div className="grid2">
            <Field id="t-date" label="Date"><input id="t-date" type="date" value={f.date} onChange={set("date")} autoFocus /></Field>
            <Field id="t-dir" label="Type"><select id="t-dir" value={f.dir} onChange={set("dir")}><option value="out">Money out (an expense)</option><option value="in">Money in</option></select></Field>
            <Field id="t-desc" label="Description"><input id="t-desc" value={f.desc} onChange={set("desc")} placeholder="e.g. Screwfix, taps and fittings" /></Field>
            <Field id="t-amt" label="Amount (£)"><input id="t-amt" inputMode="decimal" value={f.amt} onChange={set("amt")} placeholder="0.00" /></Field>
            <Field id="t-cat" label="Category"><CategorySelect id="t-cat" categories={acc.categories} value={f.cat} onChange={(v) => setF((p) => ({ ...p, cat: v }))} /></Field>
            {vatOn(acc.settings) && <Field id="t-vat" label="VAT included (£)" hint="From the receipt. Leave blank if none."><input id="t-vat" inputMode="decimal" value={f.vat} onChange={set("vat")} placeholder="0.00" /></Field>}
          </div>
          <div className="foot"><span className="grow" /><button className="btn primary" onClick={add}>Add transaction</button></div>
        </div>
      </div>
    </Dialog>
  );
}

/* ---------- bank CSV import ---------- */
function parseAmount(s: string | undefined): number | null {
  let t = String(s ?? "").trim(); if (!t) return null;
  const neg = /^\(.*\)$/.test(t) || t.startsWith("-"); t = t.replace(/[()£,\s-]/g, "");
  const p = parsePounds(t); return Number.isNaN(p) ? null : neg ? -p : p;
}
const find = (head: string[], ...names: string[]) => head.findIndex((c) => names.some((n) => c.toLowerCase().includes(n)));

export function ImportDialog({ onClose, onImported }: { onClose: () => void; onImported: () => void }) {
  const { toast, guard } = useToast();
  const [head, setHead] = useState<string[]>([]);
  const [rows, setRows] = useState<string[][]>([]);
  const [map, setMap] = useState({ date: -1, desc: -1, ref: -1, state: -1, amt: -1, inn: -1, out: -1 });
  const [ai, setAi] = useState(false);
  const [showCols, setShowCols] = useState(false);
  const [asking, setAsking] = useState(false);
  const [aiError, setAiError] = useState("");
  const [twoCols, setTwoCols] = useState(false);
  useEffect(() => { api<{ ai: boolean }>("GET", "/api/assist").then((r) => setAi(r.ai)).catch(() => {}); }, []);

  const { items, bad, unsettled } = useMemo(() => {
    const items: { date: string; description: string; reference: string; amount_pence: number }[] = [], bad: number[] = []; let unsettled = 0;
    if (!head.length) return { items, bad, unsettled: 0 };
    rows.forEach((r, i) => {
      if (map.state >= 0) { const st = (r[map.state] || "").trim().toLowerCase(); if (st && st !== "completed" && st !== "complete") { unsettled++; return; } }   // pending, declined, reverted
      const date = parseDate(r[map.date]), desc = (r[map.desc] || "").trim(), reference = map.ref >= 0 ? (r[map.ref] || "").trim() : "";
      let amt = map.amt >= 0 ? parseAmount(r[map.amt]) : null;
      if (amt == null && (map.inn >= 0 || map.out >= 0)) {
        const a = map.inn >= 0 ? parseAmount(r[map.inn]) : null, b = map.out >= 0 ? parseAmount(r[map.out]) : null;
        amt = (a || 0) - Math.abs(b || 0); if (!amt) amt = null;
      }
      if (!date || amt == null || amt === 0) bad.push(i + 2); else items.push({ date, description: desc, reference, amount_pence: amt });
    });
    return { items, bad, unsettled };
  }, [head, rows, map]);
  const inn = items.filter((x) => x.amount_pence > 0).reduce((a, x) => a + x.amount_pence, 0);
  const outt = items.filter((x) => x.amount_pence < 0).reduce((a, x) => a - x.amount_pence, 0);

  const onFile = guard(async (e: React.ChangeEvent<HTMLInputElement>) => {
    const f = e.target.files?.[0]; if (!f) return;
    if (f.size > 1_500_000) throw new Error("That file is too big. Try a shorter date range.");
    const all = parseCsv(await f.text());
    if (all.length < 2) throw new Error("That doesn’t look like a bank CSV (no rows found)");
    const h = all[0].map((x) => x.trim().replace(/^\uFEFF/, ""));
    const exact = (n: string) => h.findIndex((c) => c.toLowerCase() === n);
    const am = exact("amount") >= 0 ? exact("amount") : find(h, "amount", "value");          // Revolut also has "Orig amount" and "Total amount"
    const done = h.findIndex((c) => /complet/i.test(c) && /date/i.test(c));                  // Revolut: "Date completed (UTC)" beats "Date started (UTC)"
    const dsc = find(h, "description", "details", "memo", "narrative", "name");
    const sure = (m: typeof map) => m.date >= 0 && m.desc >= 0 && (m.amt >= 0 || (m.inn >= 0 && m.out >= 0));
    const first = { date: done >= 0 ? done : find(h, "date"), desc: dsc >= 0 ? dsc : find(h, "reference"), ref: dsc >= 0 ? exact("reference") : -1, state: h.findIndex((c) => ["state", "status"].includes(c.toLowerCase())), amt: am, inn: am >= 0 ? -1 : find(h, "paid in", "money in", "credit"), out: am >= 0 ? -1 : find(h, "paid out", "money out", "debit", "withdraw") };
    setHead(h); setRows(all.slice(1)); setMap(first); setShowCols(false); setAiError(""); setTwoCols(first.amt < 0 && (first.inn >= 0 || first.out >= 0));
    if (!sure(first)) { setShowCols(true); if (ai) await askAi(h, all.slice(1, 7)); }
  });

  /** Ask the AI helper which column is which. */
  const askAi = async (h: string[] = head, sample: string[][] = rows.slice(0, 6)) => {
    setAsking(true); setAiError("");
    try {
      const r = await api<{ map: Record<string, number> }>("POST", "/api/assist/columns", { headers: h, rows: sample });
      const m = { date: r.map.date, desc: r.map.description, ref: r.map.reference, state: r.map.state, amt: r.map.amount, inn: r.map.money_in, out: r.map.money_out };
      setMap(m); setTwoCols(m.amt < 0 && (m.inn >= 0 || m.out >= 0));
      setShowCols(!(m.date >= 0 && m.desc >= 0 && (m.amt >= 0 || (m.inn >= 0 && m.out >= 0))));
    } catch (e) { setAiError(errMsg(e)); setShowCols(true); } finally { setAsking(false); }
  };

  const col = (id: string, label: string, key: keyof typeof map, optional = true) => (
    <Field id={id} label={label}>
      <select id={id} value={map[key]} onChange={(e) => setMap({ ...map, [key]: Number(e.target.value) })}>
        {optional && <option value={-1}>(none)</option>}
        {head.map((c, i) => <option key={i} value={i}>{c || `Column ${i + 1}`}</option>)}
      </select>
    </Field>
  );

  return (
    <Dialog wide labelledBy="dlg-title" onClose={onClose}>
      <div className="dlg">
        <header><h2 id="dlg-title">Import bank transactions</h2><button className="btn" type="button" onClick={onClose}>Close</button></header>
        <div className="body">
          <p>Download a CSV from your online banking, then choose it here. Anything already imported is skipped, so overlapping files are safe. Payments whose reference contains an invoice number (like INV-0001) are matched to that invoice.</p>
          <Field id="imp-file" label="Bank CSV file"><input id="imp-file" type="file" accept=".csv,text/csv" onChange={onFile} /></Field>
          {asking && <p aria-live="polite">Working out which column is which…</p>}
          {head.length > 0 && !showCols && !asking && (
            <p className="hint">{`Found: Date = ${head[map.date]}, Description = ${head[map.desc]}${map.ref >= 0 ? `, Reference = ${head[map.ref]}` : ""}, Amount = ${map.amt >= 0 ? head[map.amt] : `${head[map.inn]} / ${head[map.out]}`}. `}<button type="button" className="linkbtn" onClick={() => setShowCols(true)}>Change columns</button></p>
          )}
          {head.length > 0 && showCols && !asking && (
            <div>
              {ai && <button type="button" className="btn primary big" onClick={() => askAi()}>✨ Let the AI work out the columns</button>}
              {aiError && <p className="err" role="alert">{aiError}</p>}
              <p className="hint">{`${rows.length} rows found. ${ai ? "Or pick them yourself:" : "Tell me which column is which:"}`}</p>
              <div className="grid3">
                {col("m-date", "Date", "date", false)}{col("m-desc", "Description", "desc")}{col("m-ref", "Reference", "ref")}{col("m-state", "Status (only completed)", "state")}
                <Field id="m-style" label="Amounts are in">
                  <select id="m-style" value={twoCols ? "two" : "one"} onChange={(e) => { const two = e.target.value === "two"; setTwoCols(two); setMap({ ...map, ...(two ? { amt: -1 } : { inn: -1, out: -1 }) }); }}>
                    <option value="one">One column (money out is negative)</option>
                    <option value="two">Two columns (money in / money out)</option>
                  </select>
                </Field>
                {twoCols ? <>{col("m-in", "Money in column", "inn")}{col("m-out", "Money out column", "out")}</> : col("m-amt", "Amount column", "amt")}
              </div>
            </div>
          )}
          <div aria-live="polite">
            {head.length > 0 && (
              <>
                <p><b>{`${items.length} transactions ready`}</b>{` · money in ${money(inn)} · money out ${money(outt)}`}{bad.length ? ` · ${bad.length} row${bad.length === 1 ? "" : "s"} skipped (no usable date or amount)` : ""}{unsettled ? ` · ${unsettled} not completed, left out` : ""}</p>
                <p className="hint">Check these against your bank statement. Money in should be positive and money out negative. If it’s the wrong way round, pick the other column setup above.</p>
                <div className="tablewrap"><table><tbody>{items.slice(0, 5).map((x, i) => <tr key={i}><td>{fmtDate(x.date)}</td><td>{[x.description, x.reference].filter(Boolean).join(" · ")}</td><td className="n">{money(x.amount_pence)}</td></tr>)}</tbody></table></div>
                <button className="btn primary" disabled={!items.length} onClick={guard(async () => {
                  const r = await api<{ added: number; matched: number; skipped: number }>("POST", "/api/acc/transactions/import", { rows: items });
                  toast(`Imported ${r.added}${r.matched ? `, ${r.matched} matched to invoices` : ""}${r.skipped ? `, skipped ${r.skipped} already imported` : ""}`);
                  if (r.added) onImported(); else onClose();
                })}>{`Import ${items.length}`}</button>
              </>
            )}
          </div>
        </div>
      </div>
    </Dialog>
  );
}
