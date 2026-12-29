import { useEffect, useState } from "react";
import { Field } from "../../components/Dialog";
import { BASE, fmtDate, money } from "../../lib";
import { useToast } from "../../toast";
import type { Invoice } from "../../types";
import type { AccountingData, Dialogs } from "../Accounting";
import { STATE_LABEL } from "../accounting-helpers";

export const StateChip = ({ state }: { state: string }) => <span className={`chip st-${state}`}>{STATE_LABEL[state] || state}</span>;

export function InvoiceTable({ list, dialogs }: { list: Invoice[]; dialogs: Dialogs }) {
  if (!list.length) return <div className="empty"><b>No invoices here</b>Create one with “New invoice”.</div>;
  return (
    <div className="tablewrap">
      <table>
        <thead>
          <tr>{["Number", "Customer", "Date", "Due", "Total", "Balance", "Status", "Last emailed"].map((t, i) => <th key={t} scope="col" className={i >= 4 && i < 6 ? "n" : ""}>{t}</th>)}</tr>
        </thead>
        <tbody>
          {list.map((i) => (
            <tr key={i.id}>
              <th scope="row"><button className="link" onClick={() => dialogs.openInvoice(i.id)}>{i.number || "Draft"}</button></th>
              <td>{i.customer_name}</td>
              <td>{fmtDate(i.issue_date)}</td>
              <td>{fmtDate(i.due_date)}</td>
              <td className="n">{money(i.total_pence)}</td>
              <td className="n">{i.status === "issued" ? money(i.balance_pence) : ""}</td>
              <td><StateChip state={i.state} /></td>
              <td>{i.last_email ? (i.last_email.status === "sent" ? fmtDate(i.last_email.at.slice(0, 10)) : <span className="chip late">Not sent</span>) : "–"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function InvoicesView({ acc, dialogs }: { acc: AccountingData; dialogs: Dialogs }) {
  const { toast } = useToast();
  const [filter, setFilter] = useState("all");
  const { refreshInvoices } = acc;
  useEffect(() => { refreshInvoices().catch((e) => toast(e.message, true)); }, [refreshInvoices, toast]);
  const list = acc.invoices.filter((i) => filter === "all" || (filter === "open" ? ["due", "part_paid", "overdue"].includes(i.state) : i.state === filter));
  return (
    <div>
      <h2 className="pagehead">Invoices</h2>
      <div className="toolbar">
        <Field id="inv-filter" label="Show">
          <select id="inv-filter" value={filter} onChange={(e) => setFilter(e.target.value)}>
            {[["all", "All invoices"], ["open", "Unpaid"], ["overdue", "Overdue"], ["paid", "Paid"], ["draft", "Drafts"], ["void", "Void"]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </Field>
        <span className="grow" />
        <a className="btn" href={BASE + "/api/acc/export/invoices"} download="invoices.csv">Export CSV</a>
        <button className="btn primary" onClick={() => dialogs.openInvoice(null)}>+ New invoice</button>
      </div>
      <InvoiceTable list={list} dialogs={dialogs} />
    </div>
  );
}
