import { useEffect, useState } from "react";
import { Shell } from "../components/Shell";
import { api, errMsg } from "../lib";
import { useToast } from "../toast";

interface Due { next: string; due: string }
interface Record_ {
  number: string; name: string; status: string; type: string; incorporated: string; address: string; sic: string[]; fetched_at: string; accounts: Due; confirmation: Due;
  officers: { name: string; role: string; appointed: string; resigned: string }[]; control: { name: string; ceased: string; nature: string[] }[];
}
interface View { record: Record_ | null; error: string; source: string; settings: Record<string, string> }

const OURS: [string, string][] = [["business_name", "Trading name on invoices"], ["business_address", "Business address"], ["business_email", "Email"], ["business_phone", "Phone"], ["company_number", "Company number"], ["vat_number", "VAT number"], ["bank_name", "Account name"], ["sort_code", "Sort code"], ["account_number", "Account number"]];
/** "31 July 2027" -> days from today, or null. */
const daysTo = (d: string) => { const t = Date.parse(d); return Number.isNaN(t) ? null : Math.ceil((t - Date.now()) / 864e5); };

function Rows({ rows }: { rows: [string, React.ReactNode][] }) {
  return <div className="tablewrap"><table><tbody>{rows.filter(([, v]) => v).map(([k, v]) => <tr key={k}><th scope="row">{k}</th><td>{v}</td></tr>)}</tbody></table></div>;
}
function DueDate({ d }: { d: Due }) {
  if (!d.due) return null;
  const n = daysTo(d.due);
  return <>Due by <strong>{d.due}</strong> {n !== null && <span className={`chip${n < 30 ? " late" : ""}`}>{n < 0 ? `${-n} days overdue` : `${n} days left`}</span>}<div className="sub">For {d.next}</div></>;
}

export default function CompanyPage() {
  const { toast, guard } = useToast();
  const [view, setView] = useState<View | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { guard(async () => setView(await api("GET", "/api/company")))(); }, [guard]);
  async function refresh() {
    setBusy(true);
    try { setView(await api<View>("POST", "/api/company/refresh")); toast("Updated from Companies House"); } catch (e) { toast(errMsg(e)); } finally { setBusy(false); }
  }
  const r = view?.record;
  return (
    <Shell title="Company" sub="Your public record and the details on your invoices"
      actions={<button className="btn primary" onClick={refresh} disabled={busy}>{busy ? "Checking…" : "Refresh"}</button>}>
      <main id="main" className="page">
        {view?.error && <p role="alert">{view.error}</p>}
        {r && (
          <>
            <section className="card"><h3>{r.name}</h3>
              <Rows rows={[["Company number", r.number], ["Status", r.status], ["Type", r.type], ["Incorporated", r.incorporated], ["Registered office", r.address], ["Nature of business", r.sic.join("; ")], ["Accounts", r.accounts.due && <DueDate d={r.accounts} />], ["Confirmation statement", r.confirmation.due && <DueDate d={r.confirmation} />]]} />
            </section>
            <section className="card"><h3>Officers</h3><Rows rows={r.officers.map((o) => [o.name, `${o.role} · appointed ${o.appointed}${o.resigned ? ` · resigned ${o.resigned}` : ""}`])} /></section>
            <section className="card"><h3>Persons with significant control</h3><Rows rows={r.control.map((c) => [c.name, `${c.nature.join("; ")}${c.ceased ? ` · ceased ${c.ceased}` : ""}`])} /></section>
          </>
        )}
        {view && (
          <>
            <section className="card"><h3>Details on your invoices</h3><Rows rows={OURS.map(([k, label]) => [label, view.settings[k]])} /><p className="sub">Change these under Accounting, in Settings.</p></section>
            <p className="sub"><a href={view.source} target="_blank" rel="noreferrer">View on Companies House</a>{r && ` · read ${new Date(r.fetched_at.replace(" ", "T") + "Z").toLocaleString("en-GB")}`}</p>
          </>
        )}
      </main>
    </Shell>
  );
}
