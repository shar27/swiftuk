import { useEffect, useState, type FormEvent } from "react";
import { Shell } from "../components/Shell";
import { api, errMsg, fmtDate, money } from "../lib";
import { useToast } from "../toast";

interface Sale { id: number; number: string; date: string; customer: string; description: string; total_pence: number; site: string; notes: string }
interface Answer { answer: string; invoices: string[]; suggested_pence: number }

function Sales({ rows }: { rows: Sale[] }) {
  return (
    <div className="tablewrap"><table>
      <thead><tr><th>Date</th><th>Invoice</th><th>Customer</th><th>What we did</th><th>Charged</th></tr></thead>
      <tbody>{rows.map((s) => <tr key={s.id}><td>{fmtDate(s.date)}</td><td>{s.number}</td><td>{s.customer}</td><td>{s.description}{s.site && <div className="sub">{s.site}</div>}</td><td>{money(s.total_pence)}</td></tr>)}</tbody>
    </table></div>
  );
}

export default function QuotesPage() {
  const { guard } = useToast();
  const [data, setData] = useState<{ ai: boolean; sales: Sale[] } | null>(null);
  const [question, setQuestion] = useState("");
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [find, setFind] = useState("");
  useEffect(() => { guard(async () => setData(await api("GET", "/api/quotes")))(); }, [guard]);

  async function ask(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError(""); setAnswer(null);
    try { setAnswer(await api<Answer>("POST", "/api/quotes/ask", { question })); } catch (err) { setError(errMsg(err)); } finally { setBusy(false); }
  }
  const words = find.toLowerCase().split(/\s+/).filter(Boolean);
  const rows = (data?.sales ?? []).filter((s) => words.every((w) => `${s.number} ${s.customer} ${s.description} ${s.site} ${s.notes}`.toLowerCase().includes(w)));

  return (
    <Shell title="Quotes" sub="What we've charged before, from our own invoices">
      <main id="main" className="page">
        {data?.ai && (
          <form className="card" onSubmit={ask}>
            <label htmlFor="q">What do you need to price?</label>
            <input id="q" value={question} onChange={(e) => setQuestion(e.target.value)} placeholder="e.g. What have we charged for a full drain down?" maxLength={500} required />
            <p><button className="btn primary" disabled={busy}>{busy ? "Looking through your invoices…" : "Ask"}</button></p>
            {error && <p role="alert">{error}</p>}
          </form>
        )}
        {answer && (
          <section className="card" aria-live="polite">
            <p style={{ whiteSpace: "pre-wrap" }}>{answer.answer}</p>
            {answer.suggested_pence > 0 && <p><strong>Suggested quote: {money(answer.suggested_pence)}</strong></p>}
            {!!answer.invoices.length && <Sales rows={data!.sales.filter((s) => answer.invoices.includes(s.number))} />}
          </section>
        )}
        <div className="toolbar"><input className="grow" type="search" aria-label="Search past sales" placeholder="Search past sales…" value={find} onChange={(e) => setFind(e.target.value)} /></div>
        {data && (rows.length ? <Sales rows={rows} /> : <p>Nothing found.</p>)}
      </main>
    </Shell>
  );
}
