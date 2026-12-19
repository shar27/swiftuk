import { useEffect, useState } from "react";
import { Link } from "react-router";
import { Field } from "../../components/Dialog";
import { api, BASE, fmtDate, money } from "../../lib";
import { useToast } from "../../toast";
import type { Report } from "../../types";
import type { AccountingData, Dialogs } from "../Accounting";
import { fyRange, presetRange, PRESETS } from "../accounting-helpers";

const Row = ({ a, b, cls = "" }: { a: string; b: string; cls?: string }) => <tr className={cls}><th scope="row">{a}</th><td className="n">{b}</td></tr>;

export function ReportsView({ acc, dialogs }: { acc: AccountingData; dialogs: Dialogs }) {
  const { toast } = useToast();
  const [initFrom, initTo] = fyRange(acc.settings, 0);
  const [preset, setPreset] = useState("fy");
  const [from, setFrom] = useState(initFrom);
  const [to, setTo] = useState(initTo);
  const [r, setR] = useState<Report | null>(null);
  useEffect(() => { api<{ report: Report }>("GET", `/api/acc/report?from=${from}&to=${to}`).then((d) => setR(d.report)).catch((e) => toast(e.message, true)); }, [from, to, toast]);

  const pick = (p: string) => {
    setPreset(p);
    const range = presetRange(acc.settings, p);
    if (range) { setFrom(range[0]); setTo(range[1]); }
  };

  return (
    <div>
      <h2 className="pagehead">Reports<small>For your accountant and for tax time</small></h2>
      <div className="toolbar">
        <Field id="r-preset" label="Period"><select id="r-preset" value={preset} onChange={(e) => pick(e.target.value)}>{PRESETS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></Field>
        <Field id="r-from" label="From"><input id="r-from" type="date" value={from} disabled={preset !== "custom"} onChange={(e) => setFrom(e.target.value)} /></Field>
        <Field id="r-to" label="To"><input id="r-to" type="date" value={to} disabled={preset !== "custom"} onChange={(e) => setTo(e.target.value)} /></Field>
      </div>
      {r && (
        <div>
          {r.uncategorised.count > 0 && (
            <div className="banner">
              {`${r.uncategorised.count} bank transaction${r.uncategorised.count === 1 ? " is" : "s are"} still uncategorised in this period, so these figures are incomplete. `}
              <Link to="#transactions" onClick={() => dialogs.goToTransactions({ uncategorised: true, from, to })}>Categorise them</Link>
            </div>
          )}
          <section className="card">
            <h3>Profit and loss</h3>
            <p className="hint">{`${fmtDate(r.from)} to ${fmtDate(r.to)}. Income counts invoices by the date they were issued, whether or not they’re paid yet.`}</p>
            <table className="rep"><tbody>
              <Row a={`Invoiced (${r.income.invoice_count})`} b={money(r.income.invoiced_net)} />
              {r.income.cash_sales ? <Row a="Sales without an invoice" b={money(r.income.cash_sales)} /> : null}
              {r.income.other ? <Row a="Other income" b={money(r.income.other)} /> : null}
              <Row a="Total income" b={money(r.income.total)} cls="sub" />
              {r.expenses.by_category.map((c) => <Row key={c.label} a={c.label} b={money(c.pence)} />)}
              <Row a="Total expenses" b={money(r.expenses.total)} cls="sub" />
              <Row a="Profit before tax" b={money(r.profit)} cls="grand" />
            </tbody></table>
          </section>
          <section className="card">
            <h3>Corporation tax set-aside (estimate only)</h3>
            <p className="big">{money(r.corporation_tax_estimate)}</p>
            <p className="hint">A rough guide based on the profit above using the UK main rates (19% up to £50,000, 25% over £250,000, marginal relief between). It ignores allowable adjustments, capital allowances, losses and associated companies. Your accountant’s figure is the one that counts.</p>
          </section>
          {r.vat && (
            <section className="card">
              <h3>VAT worksheet</h3>
              <p className="hint">Matches the boxes on a VAT return. It is a worksheet to check against, not a submission to HMRC.</p>
              <table className="rep"><tbody>
                <Row a="Box 1: VAT due on sales" b={money(r.vat.box1_output)} />
                <Row a="Box 4: VAT reclaimed on purchases" b={money(r.vat.box4_input)} />
                <Row a={r.vat.box5_net_due >= 0 ? "Box 5: VAT to pay HMRC" : "Box 5: VAT HMRC owes you"} b={money(Math.abs(r.vat.box5_net_due))} cls="sub" />
                <Row a="Box 6: Sales excluding VAT" b={money(r.vat.box6_sales_ex_vat)} />
                <Row a="Box 7: Purchases excluding VAT" b={money(r.vat.box7_purchases_ex_vat)} />
              </tbody></table>
            </section>
          )}
          <section className="card">
            <h3>Cash and what you’re owed</h3>
            <table className="rep"><tbody>
              <Row a="Money in (bank)" b={money(r.cash.in)} /><Row a="Money out (bank)" b={money(r.cash.out)} />
              <Row a="Owed to you now" b={money(r.owed.total)} /><Row a="…of which overdue" b={money(r.owed.overdue)} />
            </tbody></table>
          </section>
          <div className="actions">
            <a className="btn" href={`${BASE}/api/acc/export/transactions?from=${from}&to=${to}`} download="transactions.csv">Export transactions (CSV)</a>
            <a className="btn" href={BASE + "/api/acc/export/invoices"} download="invoices.csv">Export invoices (CSV)</a>
            <button className="btn" onClick={() => window.print()}>Print this report</button>
          </div>
        </div>
      )}
    </div>
  );
}
