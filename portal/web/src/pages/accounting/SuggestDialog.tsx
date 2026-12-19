import { useEffect, useMemo, useState } from "react";
import { Dialog } from "../../components/Dialog";
import { api, fmtDate, money } from "../../lib";
import { useToast } from "../../toast";
import type { Category } from "../../types";

interface Suggestion { id: number; category: string; source: "history" | "ai"; date: string; description: string; amount_pence: number }

/** Suggests a category for every bank line that has none. Nothing changes until you press Apply. */
export function SuggestDialog({ categories, onClose }: { categories: Category[]; onClose: () => void }) {
  const { toast, guard } = useToast();
  const [data, setData] = useState<{ total: number; ai: boolean; suggestions: Suggestion[] } | null>(null);
  const [pick, setPick] = useState<Record<number, { on: boolean; category: string }>>({});
  const [error, setError] = useState("");

  useEffect(() => {
    api<{ total: number; ai: boolean; suggestions: Suggestion[] }>("POST", "/api/assist/categories", {})
      .then((r) => { setData(r); setPick(Object.fromEntries(r.suggestions.map((s) => [s.id, { on: true, category: s.category }]))); })
      .catch((e) => setError(e.message));
  }, []);

  const chosen = useMemo(() => Object.entries(pick).filter(([, v]) => v.on && v.category), [pick]);
  const catOptions = (amount: number) => categories.filter((c) => (amount > 0 ? c.kind !== "expense" : c.kind !== "income"));

  return (
    <Dialog wide labelledBy="dlg-title" onClose={onClose}>
      <div className="dlg">
        <header><h2 id="dlg-title">Fill in categories</h2><button className="btn" type="button" onClick={onClose}>Close</button></header>
        <div className="body">
          {error && <p className="err" role="alert">{error}</p>}
          {!data && !error && <p aria-live="polite">Working out categories…</p>}
          {data && !data.total && <div className="empty"><b>Nothing needs a category</b>Every bank line already has one.</div>}
          {data && data.total > 0 && (
            <>
              <p><b>{data.suggestions.length}</b> of {data.total} lines have a suggestion. Untick or change any you disagree with, then apply. {data.suggestions.some((s) => s.source === "ai") && "Suggestions marked AI come from an AI helper that saw only the description and amount."}{!data.ai && " These are based on how you categorised the same payees before."}</p>
              {data.suggestions.length > 0 && (
                <div className="tablewrap" style={{ maxHeight: "50vh", overflow: "auto" }}>
                  <table className="tx">
                    <thead><tr><th scope="col"><span className="sr">Apply</span></th><th scope="col">Date</th><th scope="col">Description</th><th scope="col" className="n">Amount</th><th scope="col">Category</th></tr></thead>
                    <tbody>
                      {data.suggestions.map((s) => (
                        <tr key={s.id}>
                          <td><input type="checkbox" aria-label={`Apply to ${s.description}`} checked={pick[s.id]?.on ?? false} onChange={(e) => setPick({ ...pick, [s.id]: { ...pick[s.id], on: e.target.checked } })} /></td>
                          <td>{fmtDate(s.date)}</td>
                          <td className="desc">{s.description}{s.source === "ai" && <span className="chip src" title="Suggested by the AI helper">AI</span>}</td>
                          <td className={"n " + (s.amount_pence > 0 ? "in" : "out")}>{(s.amount_pence > 0 ? "+" : "") + money(s.amount_pence)}</td>
                          <td>
                            <select aria-label={`Category for ${s.description}`} value={pick[s.id]?.category ?? s.category} onChange={(e) => setPick({ ...pick, [s.id]: { ...pick[s.id], category: e.target.value } })}>
                              {catOptions(s.amount_pence).map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
                            </select>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="foot" style={{ marginTop: 12 }}>
                <button className="btn primary" disabled={!chosen.length} onClick={guard(async () => {
                  const r = await api<{ applied: number }>("POST", "/api/acc/transactions/categorise", { items: chosen.map(([id, v]) => ({ id: Number(id), category: v.category })) });
                  toast(`Categorised ${r.applied} line${r.applied === 1 ? "" : "s"}`); onClose();
                })}>{`Apply ${chosen.length}`}</button>
              </div>
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
}
