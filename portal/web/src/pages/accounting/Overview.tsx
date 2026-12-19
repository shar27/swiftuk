import { useEffect, useState } from "react";
import { Link } from "react-router";
import { api, fmtDate, money } from "../../lib";
import { useToast } from "../../toast";
import type { Report } from "../../types";
import type { AccountingData, Dialogs } from "../Accounting";
import { fyRange } from "../accounting-helpers";
import { InvoiceTable } from "./Invoices";

const plural = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

function Stat({ label, value, sub, cls = "" }: { label: string; value: string; sub?: string; cls?: string }) {
  return <div className={"stat " + cls}><small>{label}</small><b>{value}</b>{sub && <span>{sub}</span>}</div>;
}

export function OverviewView({ acc, dialogs }: { acc: AccountingData; dialogs: Dialogs }) {
  const { toast } = useToast();
  const [from, to] = fyRange(acc.settings, 0);
  const [r, setR] = useState<Report | null>(null);
  useEffect(() => { api<{ report: Report }>("GET", `/api/acc/report?from=${from}&to=${to}`).then((d) => setR(d.report)).catch((e) => toast(e.message, true)); }, [from, to, toast]);
  if (!r) return <p className="muted">Loading…</p>;

  const overdue = acc.invoices.filter((i) => i.state === "overdue");
  const needsSetup = !acc.settings.business_name || !acc.settings.business_address;
  return (
    <div>
      <h2 className="pagehead">Overview<small>{`Financial year ${fmtDate(from)} to ${fmtDate(to)}`}</small></h2>
      {needsSetup && <div className="banner">Add your business name and address in <Link to="#settings">Settings</Link> before you issue your first invoice. They must appear on every invoice.</div>}
      <div className="stats">
        <Stat label="Owed to you" value={money(r.owed.total)} sub={`${plural(r.owed.count, "unpaid invoice")}`} />
        <Stat label="Overdue" value={money(r.owed.overdue)} sub={overdue.length ? plural(overdue.length, "invoice") : "Nothing overdue"} cls={r.owed.overdue ? "bad" : ""} />
        <Stat label="Income this year" value={money(r.income.total)} sub="Before VAT" />
        <Stat label="Expenses this year" value={money(r.expenses.total)} sub="Before VAT" />
        <Stat label="Profit so far" value={money(r.profit)} sub={r.profit > 0 ? `Tax set-aside estimate ${money(r.corporation_tax_estimate)}` : ""} cls={r.profit < 0 ? "bad" : ""} />
      </div>
      {r.uncategorised.count > 0 && (
        <div className="aicard" role="region" aria-label="Bank lines that need a category">
          <div><b>{`${r.uncategorised.count} bank transaction${r.uncategorised.count === 1 ? " needs" : "s need"} a category`}</b><span>So your profit figure is right. Let the AI fill them in, then check and apply.</span></div>
          <button className="btn primary big" onClick={dialogs.openSuggest}>✨ Fill in with AI</button>
          <Link className="alt" to="#transactions" onClick={() => dialogs.goToTransactions({ uncategorised: true })}>or do it by hand</Link>
        </div>
      )}
      <div className="actions">
        <button className="btn primary" onClick={() => dialogs.openInvoice(null)}>+ New invoice</button>
        <button className="btn" onClick={dialogs.openAddTx}>+ Add transaction</button>
        <button className="btn" onClick={dialogs.openImport}>Import bank CSV</button>
      </div>
      {overdue.length > 0 && <section className="card"><h3>Overdue invoices</h3><InvoiceTable list={overdue} dialogs={dialogs} /></section>}
    </div>
  );
}
