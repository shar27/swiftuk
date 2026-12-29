import { useEffect, useRef, useState } from "react";
import { Dialog, Field, useConfirm } from "../../components/Dialog";
import { api, BASE, fmtDate, money, parsePounds, poundsText, todayIso } from "../../lib";
import { useToast } from "../../toast";
import type { Invoice } from "../../types";
import type { AccountingData } from "../Accounting";
import { vatOn } from "../accounting-helpers";
import { StateChip } from "./Invoices";

interface Line { description: string; qty: string; price: string }
const blankLine = (): Line => ({ description: "", qty: "1", price: "" });
const unit = (l: Line) => { const p = parsePounds(l.price); return Number.isNaN(p) ? 0 : p; };
const lineAmount = (l: Line) => Math.round((Number(l.qty) || 0) * unit(l));

/** Create, edit, issue, email, pay and void an invoice, all in one dialog. */
export function InvoiceDialog({ acc, id, onClose }: { acc: AccountingData; id: number | null; onClose: () => void }) {
  const { toast } = useToast();
  const [inv, setInv] = useState<Invoice | null>(null);
  const [ready, setReady] = useState(id == null);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    if (id != null) api<{ invoice: Invoice }>("GET", `/api/acc/invoices/${id}`).then((r) => { setInv(r.invoice); setReady(true); }).catch((e) => { toast(e.message, true); close.current(); });
  }, [id, toast]);
  if (!ready) return null;

  const title = inv?.number || (inv ? "Draft invoice" : "New invoice");
  return (
    <Dialog wide labelledBy="dlg-title" onClose={onClose}>
      <div className="dlg">
        <header><h2 id="dlg-title">{title}</h2><button className="btn" type="button" onClick={onClose}>Close</button></header>
        <div className="body">
          {inv && inv.status !== "draft"
            ? <InvoiceView inv={inv} setInv={setInv} />
            : <InvoiceEdit acc={acc} inv={inv} setInv={setInv} onClose={onClose} />}
        </div>
      </div>
    </Dialog>
  );
}

function reportEmail(toast: (m: string, bad?: boolean) => void, r: { invoice: Invoice; email: { ok: boolean; status?: string; detail?: string } }) {
  const e = r.email;
  if (e.ok) toast(`${r.invoice.number} emailed to ${r.invoice.customer_email}`);
  else if (e.status === "skipped") toast(`${r.invoice.number} issued, but the email wasn’t sent: ${e.detail}`, true);
  else toast(`${r.invoice.number} issued, but the email failed: ${e.detail}`, true);
}

function InvoiceEdit({ acc, inv, setInv, onClose }: { acc: AccountingData; inv: Invoice | null; setInv: (i: Invoice) => void; onClose: () => void }) {
  const { toast, guard } = useToast();
  const confirm = useConfirm();
  const vat = vatOn(acc.settings);
  const [f, setF] = useState(() => ({
    job_id: inv?.job_id ? String(inv.job_id) : "", name: inv?.customer_name || "", email: inv?.customer_email || "", addr: inv?.customer_address || "",
    date: inv?.issue_date || todayIso(), due: inv?.due_date || "", rate: String(inv?.vat_rate ?? 20), notes: inv?.notes || "",
  }));
  const [lines, setLines] = useState<Line[]>(() => (inv?.lines?.length ? inv.lines.map((l) => ({ description: l.description, qty: String(+l.qty), price: l.unit_pence ? poundsText(l.unit_pence) : "" })) : [blankLine()]));
  const nameRef = useRef<HTMLInputElement>(null), emailRef = useRef<HTMLInputElement>(null), lastLine = useRef<HTMLDivElement>(null);
  useEffect(() => nameRef.current?.focus(), []);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }));

  const net = lines.reduce((a, l) => a + lineAmount(l), 0);
  const rate = vat ? Number(f.rate) : 0;
  const vatAmt = Math.round((net * rate) / 100);
  const setLine = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  const pickJob = (value: string) => {
    const j = acc.jobs.find((x) => String(x.id) === value);
    setF((p) => ({ ...p, job_id: value, ...(j ? { name: p.name || j.customer_name || "", email: p.email || j.customer_email || "", addr: p.addr || j.address || "" } : {}) }));
  };

  const collect = () => ({
    job_id: f.job_id || null, customer_name: f.name, customer_email: f.email, customer_address: f.addr, issue_date: f.date, due_date: f.due, vat_rate: vat ? Number(f.rate) : 0, notes: f.notes,
    lines: lines.filter((l) => l.description.trim() || unit(l)).map((l) => ({ description: l.description, qty: Number(l.qty), unit_pence: unit(l) })),
  });
  const save = async () => {
    const r = inv ? await api<{ invoice: Invoice }>("PATCH", `/api/acc/invoices/${inv.id}`, collect()) : await api<{ invoice: Invoice }>("POST", "/api/acc/invoices", collect());
    setInv(r.invoice);
    return r.invoice;
  };

  return (
    <div>
      {!vat && <p className="hint">VAT is off because you’re not marked as VAT registered in Settings.</p>}
      <div className="grid2">
        <Field id="iv-name" label="Customer name"><input id="iv-name" ref={nameRef} value={f.name} onChange={set("name")} required autoComplete="off" /></Field>
        <Field id="iv-email" label="Customer email"><input id="iv-email" ref={emailRef} type="email" value={f.email} onChange={set("email")} placeholder="name@example.com" /></Field>
        <Field id="iv-addr" label="Customer address"><textarea id="iv-addr" rows={3} value={f.addr} onChange={set("addr")} /></Field>
        <div>
          <Field id="iv-job" label="Linked job (optional)">
            <select id="iv-job" value={f.job_id} onChange={(e) => pickJob(e.target.value)}>
              <option value="">None</option>
              {acc.jobs.map((j) => <option key={j.id} value={j.id}>{`${j.title}${j.customer_name ? " (" + j.customer_name + ")" : ""}`}</option>)}
            </select>
          </Field>
          <Field id="iv-date" label="Invoice date"><input id="iv-date" type="date" value={f.date} onChange={set("date")} /></Field>
          <Field id="iv-due" label="Due date" hint={`Blank means ${acc.settings.payment_terms_days} days after the invoice date`}><input id="iv-due" type="date" value={f.due} onChange={set("due")} /></Field>
        </div>
      </div>
      {vat && (
        <Field id="iv-vat" label="VAT rate">
          <select id="iv-vat" value={f.rate} onChange={set("rate")}>{[20, 5, 0].map((r) => <option key={r} value={r}>{r}%</option>)}</select>
        </Field>
      )}
      <h3>Items</h3>
      <div className="lines">
        <div className="lhead" aria-hidden="true"><span>Description</span><span>Qty</span><span>Price</span><span>Amount</span><span /></div>
        {lines.map((l, i) => (
          <div className="line" key={i} ref={i === lines.length - 1 ? lastLine : undefined}>
            <input aria-label={`Line ${i + 1} description`} value={l.description} placeholder="e.g. Replace kitchen tap" onChange={(e) => setLine(i, { description: e.target.value })} />
            <input aria-label={`Line ${i + 1} quantity`} inputMode="decimal" value={l.qty} onChange={(e) => setLine(i, { qty: e.target.value })} />
            <input aria-label={`Line ${i + 1} price each in pounds`} inputMode="decimal" value={l.price} placeholder="0.00" onChange={(e) => setLine(i, { price: e.target.value })} />
            <span className="n lamt">{money(lineAmount(l))}</span>
            <button type="button" className="x" aria-label={`Remove line ${i + 1}`} onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((_, j) => j !== i) : [blankLine()]))}>×</button>
          </div>
        ))}
        <button type="button" className="link" onClick={() => { setLines((ls) => [...ls, blankLine()]); setTimeout(() => lastLine.current?.querySelector("input")?.focus(), 0); }}>+ Add line</button>
      </div>
      <div className="sums" aria-live="polite">
        <div>Subtotal <b>{money(net)}</b></div>
        {rate ? <div>{`VAT ${rate}% `}<b>{money(vatAmt)}</b></div> : null}
        <div className="tot">Total <b>{money(net + vatAmt)}</b></div>
      </div>
      <Field id="iv-notes" label="Notes shown on the invoice"><textarea id="iv-notes" rows={2} value={f.notes} onChange={set("notes")} /></Field>
      <div className="foot">
        {inv && <button className="btn danger" type="button" onClick={guard(async () => {
          if (!(await confirm({ title: "Delete this draft?", message: "The draft is removed. Nothing has been sent to the customer.", action: "Delete draft" }))) return;
          await api("DELETE", `/api/acc/invoices/${inv.id}`); toast("Draft deleted"); onClose();
        })}>Delete draft</button>}
        <span className="grow" />
        <button className="btn" type="button" onClick={guard(async () => { await save(); toast("Draft saved"); })}>Save draft</button>
        <button className="btn" type="button" onClick={guard(async () => { const i = await save(); window.open(`${BASE}/i/${i.token}`, "_blank", "noopener"); })}>Preview</button>
        <button className="btn" type="button" onClick={guard(async () => { const i = await save(); const r = await api<{ invoice: Invoice }>("POST", `/api/acc/invoices/${i.id}/issue`); toast(`Issued ${r.invoice.number}`); setInv(r.invoice); })}>Issue</button>
        <button className="btn" type="button" onClick={guard(async () => { const i = await save(); const r = await api<{ invoice: Invoice }>("POST", `/api/acc/invoices/${i.id}/issue`); setInv(r.invoice); })}>Issue &amp; attach report…</button>
        <button className="btn primary" type="button" onClick={guard(async () => {
          if (!f.email.trim()) { emailRef.current?.focus(); throw new Error("Add the customer’s email to send it, or use Issue to just number it"); }
          const i = await save(); const r = await api<any>("POST", `/api/acc/invoices/${i.id}/send`); reportEmail(toast, r); setInv(r.invoice);
        })}>Issue &amp; email</button>
      </div>
    </div>
  );
}

type Pack = { to: string; cc: string; reportId: number | null; reports: { id: number; address: string; iteration: number; date_text: string }[] };

function SendWithReport({ inv, onSent }: { inv: Invoice; onSent: () => Promise<void> }) {
  const { toast, guard } = useToast();
  const confirm = useConfirm();
  const [p, setP] = useState<Pack | null>(null);
  const [sending, setSending] = useState(false);
  useEffect(() => { api<Pack>("GET", `/api/acc/invoices/${inv.id}/pack`).then(setP).catch((e) => toast(e.message, true)); }, [inv.id, toast]);
  if (!p) return null;
  const send = guard(async () => {
    if (!p.reportId) throw new Error("Choose the report to attach");
    if (!(await confirm({ title: `Send ${inv.number} with the report?`, message: `To: ${p.to}${p.cc ? `. Copy to: ${p.cc}` : ""}. Both are attached as PDFs.`, action: "Send email", danger: false }))) return;
    setSending(true);
    try {
      const r = await api<{ email: { ok: boolean; detail?: string } }>("POST", `/api/acc/invoices/${inv.id}/pack`, { to: p.to, cc: p.cc, reportId: p.reportId });
      if (r.email.ok) toast("Invoice and report sent"); else toast(`Not sent: ${r.email.detail}`, true);
      await onSent();
    } finally { setSending(false); }
  });
  return (
    <div className="card">
      <h3>Send invoice and report together</h3>
      <div className="grid2">
        <Field id="pk-to" label="To"><input id="pk-to" value={p.to} onChange={(e) => setP({ ...p, to: e.target.value })} /></Field>
        <Field id="pk-cc" label="Copy to (cc)"><input id="pk-cc" value={p.cc} placeholder="invoices@client.co.uk" onChange={(e) => setP({ ...p, cc: e.target.value })} /></Field>
      </div>
      <Field id="pk-report" label="Report to attach">
        <select id="pk-report" value={p.reportId ?? ""} onChange={(e) => setP({ ...p, reportId: Number(e.target.value) || null })}>
          <option value="">Choose a report</option>
          {p.reports.map((r) => <option key={r.id} value={r.id}>{`${r.address}, iteration ${r.iteration}, ${r.date_text}`}</option>)}
        </select>
      </Field>
      <p>
        <a href={`${BASE}/api/acc/invoices/${inv.id}/invoice.pdf`} target="_blank" rel="noopener">Check the invoice PDF</a>
        {p.reportId ? <>{" · "}<a href={`${BASE}/api/inspections/${p.reportId}/report.pdf`} target="_blank" rel="noopener">Check the report PDF</a></> : null}
      </p>
      <button className="btn primary" type="button" disabled={sending} onClick={send}>{sending ? "Sending…" : "Send both"}</button>
    </div>
  );
}

function InvoiceView({ inv, setInv }: { inv: Invoice; setInv: (i: Invoice) => void }) {
  const { toast, guard } = useToast();
  const confirm = useConfirm();
  const [date, setDate] = useState(todayIso());
  const [amt, setAmt] = useState(poundsText(inv.balance_pence));
  const [method, setMethod] = useState("Bank transfer");
  const pays = inv.payments || [];
  return (
    <div>
      <div className="viewhead">
        <StateChip state={inv.state} />
        <span>{`${inv.customer_name}${inv.customer_email ? " · " + inv.customer_email : ""}`}</span>
        <span>{`Issued ${fmtDate(inv.issue_date)} · Due ${fmtDate(inv.due_date)}`}</span>
      </div>
      <div className="tablewrap">
        <table>
          <thead><tr>{["Item", "Qty", "Price", "Amount"].map((t, i) => <th key={t} scope="col" className={i ? "n" : ""}>{t}</th>)}</tr></thead>
          <tbody>
            {inv.lines.map((l, i) => (
              <tr key={i}><td>{l.description}</td><td className="n">{+l.qty}</td><td className="n">{money(l.unit_pence)}</td><td className="n">{money(Math.round(l.qty * l.unit_pence))}</td></tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="sums">
        <div>Subtotal <b>{money(inv.net_pence)}</b></div>
        {inv.vat_rate ? <div>{`VAT ${inv.vat_rate}% `}<b>{money(inv.vat_pence)}</b></div> : null}
        <div className="tot">Total <b>{money(inv.total_pence)}</b></div>
        <div>Paid <b>{money(inv.paid_pence)}</b></div>
        <div className="tot">Balance <b>{money(inv.balance_pence)}</b></div>
      </div>
      {pays.length > 0 && <div><h3>Payments</h3><ul className="plain">{pays.map((p, i) => <li key={i}>{`${fmtDate(p.date)}: ${money(p.amount_pence)}`}</li>)}</ul></div>}
      {inv.status === "issued" && <SendWithReport key={inv.id} inv={inv} onSent={async () => setInv((await api<{ invoice: Invoice }>("GET", `/api/acc/invoices/${inv.id}`)).invoice)} />}
      {inv.status !== "draft" && (
        <div>
          <h3>Email history</h3>
          {inv.emails?.length ? (
            <ul className="plain">
              {inv.emails.map((e, i) => (
                <li key={i}>
                  <b>{e.status === "sent" ? "Sent" : "Not sent"}</b>{` ${new Date(e.at.replace(" ", "T") + "Z").toLocaleString("en-GB", { dateStyle: "medium", timeStyle: "short" })} to ${e.to}, ${e.withReport ? "invoice and report attached" : "invoice link only"}`}
                  {e.error ? `. ${e.error}` : ""}
                </li>
              ))}
            </ul>
          ) : <p className="sub">Not emailed from the portal yet.</p>}
        </div>
      )}
      {inv.status === "issued" && inv.balance_pence > 0 && (
        <div className="card">
          <h3>Record a payment</h3>
          <p className="sub">You don’t need to type it in: import your bank export under Accounting, Transactions, and payments whose reference has the invoice number are marked paid. Use this for cash or a payment without a reference.</p>
          <div className="grid3">
            <Field id="pay-date" label="Date received"><input id="pay-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
            <Field id="pay-amt" label="Amount (£)"><input id="pay-amt" inputMode="decimal" value={amt} onChange={(e) => setAmt(e.target.value)} /></Field>
            <Field id="pay-method" label="Method"><select id="pay-method" value={method} onChange={(e) => setMethod(e.target.value)}>{["Bank transfer", "Card", "Cash", "Cheque"].map((x) => <option key={x}>{x}</option>)}</select></Field>
          </div>
          <button className="btn primary" type="button" onClick={guard(async () => {
            const p = parsePounds(amt); if (!(p > 0)) throw new Error("Enter the amount received");
            const r = await api<{ invoice: Invoice }>("POST", `/api/acc/invoices/${inv.id}/payments`, { date, amount_pence: p, method });
            toast("Payment recorded"); setInv(r.invoice); setAmt(poundsText(r.invoice.balance_pence));
          })}>Record payment</button>
        </div>
      )}
      <div className="foot">
        {inv.status === "issued" && <button className="btn danger" type="button" onClick={guard(async () => {
          if (!(await confirm({ title: `Void ${inv.number}?`, message: "The invoice stays on record as void, and its number is never reused. This can’t be undone.", action: "Void invoice" }))) return;
          const r = await api<{ invoice: Invoice }>("POST", `/api/acc/invoices/${inv.id}/void`); toast(`${inv.number} voided`); setInv(r.invoice);
        })}>Void invoice</button>}
        <span className="grow" />
        <a className="btn" href={`${BASE}/i/${inv.token}`} target="_blank" rel="noopener">Open / print</a>
        <button className="btn" type="button" onClick={guard(async () => { await navigator.clipboard.writeText(inv.link); toast("Link copied"); })}>Copy customer link</button>
        {inv.status === "issued" && <button className="btn primary" type="button" onClick={guard(async () => { const r = await api<any>("POST", `/api/acc/invoices/${inv.id}/send`); reportEmail(toast, r); setInv(r.invoice); })}>{inv.customer_email ? "Email to customer" : "Email (add address first)"}</button>}
      </div>
    </div>
  );
}
