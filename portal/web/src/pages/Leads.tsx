import { useCallback, useEffect, useState } from "react";
import { Dialog, DlgFrame, Field, useConfirm } from "../components/Dialog";
import { Shell } from "../components/Shell";
import { Message } from "../components/Message";
import { BASE, api, errMsg, fmtDate, money, parsePounds, poundsText } from "../lib";
import { useToast } from "../toast";
import type { Lead, LeadList, OutreachStatus } from "../types";

const SOURCE_LABEL: Record<string, string> = { website: "Website", checkatrade: "Checkatrade", bark: "Bark", mybuilder: "MyBuilder", ratedpeople: "Rated People", phone: "Phone", email: "Email", referral: "Referral", other: "Other" };
const STATUS_LABEL: Record<string, string> = { lead: "Lead", warm: "Warm lead", awaiting_quote: "Awaiting quote", qualified: "Qualified", customer: "Customer", lost: "Lost" };
const O_LABEL: Record<string, string> = { none: "Not emailed", drafted: "Draft ready", active: "Following up", replied: "Replied", stopped: "Finished", unsubscribed: "Unsubscribed", bounced: "Bounced" };
const title = (l: Lead) => l.company || l.name || l.email || l.phone || "Lead";
const when = (iso: string) => fmtDate(iso.slice(0, 10));

export default function LeadsPage() {
  const { guard } = useToast();
  const [kind, setKind] = useState<"inbound" | "outreach">("inbound");
  const [status, setStatus] = useState("");
  const [q, setQ] = useState("");
  const [data, setData] = useState<LeadList | null>(null);
  const [ost, setOst] = useState<OutreachStatus | null>(null);
  const [open, setOpen] = useState<number | "new" | "bulk" | null>(null);

  const load = useCallback(async () => {
    const p = new URLSearchParams({ kind }); if (status) p.set("status", status); if (q.trim()) p.set("q", q.trim());
    setData(await api<LeadList>("GET", `/api/leads?${p}`));
    if (kind === "outreach") setOst(await api<OutreachStatus>("GET", "/api/outreach"));
  }, [kind, status, q]);
  useEffect(() => { const t = setTimeout(guard(load), q ? 250 : 0); return () => clearTimeout(t); }, [load, guard, q]);

  const total = data ? Object.values(data.counts).reduce((a, b) => a + b, 0) : 0;
  return (
    <Shell title="Leads" sub="Every enquiry and every company you're reaching out to, in one pipeline"
      actions={kind === "outreach" ? <button className="btn primary" onClick={() => setOpen("bulk")}>+ Add companies</button> : <button className="btn primary" onClick={() => setOpen("new")}>+ Add lead</button>}
      tabs={<nav aria-label="Lead types" className="subtabs">
        <a href="#inbound" aria-current={kind === "inbound" ? "page" : undefined} onClick={(e) => { e.preventDefault(); setKind("inbound"); setStatus(""); }}>Enquiries</a>
        <a href="#outreach" aria-current={kind === "outreach" ? "page" : undefined} onClick={(e) => { e.preventDefault(); setKind("outreach"); setStatus(""); }}>Outreach</a>
      </nav>}>
      <main id="main" className="page">
        {kind === "outreach" && ost && <OutreachBanner s={ost} />}
        <div className="toolbar">
          <div className="pillrow" role="group" aria-label="Filter by status">
            <button className={`btn ${status === "" ? "primary" : ""}`} onClick={() => setStatus("")}>All {total}</button>
            {data?.statuses.map((s) => <button key={s} className={`btn ${status === s ? "primary" : ""}`} onClick={() => setStatus(s)}>{STATUS_LABEL[s]} {data.counts[s] ?? 0}</button>)}
          </div>
          <span className="grow" />
          <input type="search" aria-label="Search leads" placeholder="Search name, company, email…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        {!data ? <p aria-live="polite">Loading…</p> : !data.leads.length ? (
          <div className="empty"><b>{kind === "inbound" ? "No enquiries yet" : "No companies yet"}</b>{kind === "inbound" ? "Website form and chat enquiries land here automatically. Add ones from Checkatrade, Bark or the phone with “Add lead”." : "Use “Add companies” to paste a list of letting agents, solicitors or property managers you want to write to."}</div>
        ) : (
          <div className="tablewrap"><table className="tx">
            <thead><tr><th scope="col">{kind === "outreach" ? "Company" : "Who"}</th><th scope="col">{kind === "outreach" ? "Outreach" : "Source"}</th><th scope="col">Status</th><th scope="col">{kind === "outreach" ? "Next" : "Follow up"}</th><th scope="col">Added</th></tr></thead>
            <tbody>{data.leads.map((l) => (
              <tr key={l.id}>
                <td><button className="linkbtn" onClick={() => setOpen(l.id)}><b>{title(l)}</b></button><div className="sub">{[l.company && l.name, l.service].filter(Boolean).join(" · ") || l.email}</div></td>
                <td>{kind === "outreach" ? <span className={`chip ${l.o_state === "replied" ? "ok" : l.o_state === "unsubscribed" || l.o_state === "bounced" ? "late" : ""}`}>{O_LABEL[l.o_state]}{l.o_state === "active" ? ` (${l.o_step}/3)` : ""}</span> : <>{SOURCE_LABEL[l.source]}{l.found_via && <div className="sub">{l.found_via.split(" · ")[0]}</div>}</>}</td>
                <td><span className={`chip ${l.status === "customer" ? "ok" : l.status === "warm" || l.status === "awaiting_quote" || l.status === "qualified" ? "high" : l.status === "lost" ? "low" : ""}`}>{STATUS_LABEL[l.status]}</span>{l.draft === "ready" && <div className="sub">Reply ready to check</div>}{l.draft === "you" && <div className="sub">Needs your reply</div>}</td>
                <td>{kind === "outreach" ? (l.o_next ? when(l.o_next) : "") : (l.follow_up ? fmtDate(l.follow_up) : "")}</td>
                <td>{when(l.created_at)}</td>
              </tr>))}</tbody>
          </table></div>
        )}
      </main>
      {open === "new" && <AddLeadDialog onClose={() => setOpen(null)} onDone={() => { setOpen(null); load(); }} />}
      {open === "bulk" && <AddCompaniesDialog onClose={() => setOpen(null)} onDone={() => { setOpen(null); load(); }} />}
      {typeof open === "number" && <LeadDialog id={open} ost={ost} onClose={() => { setOpen(null); load(); }} />}
    </Shell>
  );
}

function OutreachBanner({ s }: { s: OutreachStatus }) {
  if (!s.ready) return <div className="aicard"><div><b>Email isn’t set up for outreach yet</b><span>Needs the email service key, a sending address (OUTREACH_FROM), the portal address (BASE_URL) and a reply-to inbox (OUTREACH_REPLY_TO or NOTIFY_TO). You can still add companies and write drafts.</span></div></div>;
  return <p className="hint" role="status">Sending from <b>{s.sender}</b>, replies go to <b>{s.reply_to}</b>. Today: {s.sent_today} of {s.per_day} emails sent. {s.followups ? `Follow-ups go out automatically on working days (after ${s.gaps[0]} days, then ${s.gaps[1]} more) and stop the moment someone replies, you move them on, or they unsubscribe.` : "Automatic follow-ups are switched off."}{s.due > 0 && ` ${s.due} follow-up${s.due === 1 ? " is" : "s are"} due.`}</p>;
}

/* ---------- add one lead (type it, or paste the enquiry and let the AI fill it in) ---------- */
function AddLeadDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { guard, toast } = useToast();
  const [f, setF] = useState({ source: "other", name: "", phone: "", email: "", address: "", service: "", message: "" });
  const [paste, setPaste] = useState(""); const [busy, setBusy] = useState(false); const [ai, setAi] = useState(false);
  useEffect(() => { api<{ ai: boolean }>("GET", "/api/assist").then((r) => setAi(r.ai)).catch(() => {}); }, []);
  const set = (k: string) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setF({ ...f, [k]: e.target.value });
  const fill = async () => { setBusy(true); try { const r = await api<{ lead: typeof f }>("POST", "/api/assist/lead", { text: paste }); setF({ ...f, ...Object.fromEntries(Object.entries(r.lead).filter(([, v]) => v)) }); } catch (e) { toast(errMsg(e), true); } finally { setBusy(false); } };
  const save = guard(async (e: React.FormEvent) => { e.preventDefault(); await api("POST", "/api/leads", f); toast("Lead added"); onDone(); });
  return (
    <Dialog labelledBy="dlg-title" onClose={onClose}>
      <DlgFrame as="form" title="Add a lead" onClose={onClose} onSubmit={save} footer={<button className="btn primary" type="submit">Save lead</button>}>
        {ai && <div className="fld"><label htmlFor="l-paste">Paste the enquiry (email, Checkatrade or Bark message, a note of a call)</label>
          <textarea id="l-paste" rows={4} value={paste} onChange={(e) => setPaste(e.target.value)} />
          <button type="button" className="btn primary big" disabled={busy || paste.trim().length < 10} onClick={fill}>{busy ? "Reading it…" : "✨ Fill in with AI"}</button></div>}
        <div className="grid2">
          <Field id="l-name" label="Name"><input id="l-name" value={f.name} onChange={set("name")} /></Field>
          <Field id="l-src" label="Where from"><select id="l-src" value={f.source} onChange={set("source")}>{Object.entries(SOURCE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          <Field id="l-phone" label="Phone"><input id="l-phone" value={f.phone} onChange={set("phone")} /></Field>
          <Field id="l-email" label="Email"><input id="l-email" type="email" value={f.email} onChange={set("email")} /></Field>
        </div>
        <Field id="l-addr" label="Address or postcode"><input id="l-addr" value={f.address} onChange={set("address")} /></Field>
        <Field id="l-svc" label="What they need"><input id="l-svc" value={f.service} onChange={set("service")} /></Field>
        <Field id="l-msg" label="Their message"><textarea id="l-msg" rows={3} value={f.message} onChange={set("message")} /></Field>
      </DlgFrame>
    </Dialog>
  );
}

/* ---------- add many companies to write to ---------- */
function AddCompaniesDialog({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const { guard, toast } = useToast();
  const [text, setText] = useState(""); const [res, setRes] = useState<{ added: number; skipped: [string, string][] } | null>(null);
  const parse = () => text.split(/\r?\n/).map((ln) => ln.trim()).filter(Boolean).map((ln) => {
    const c = ln.split(/\t|,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((x) => x.trim().replace(/^"|"$/g, ""));
    if (/^company$/i.test(c[0])) return null;                                   // a header row
    return { company: c[0] || "", name: c[1] || "", email: c[2] || "", website: c[3] || "", note: c[4] || "" };
  }).filter(Boolean);
  const go = guard(async () => { const r = await api<{ added: number; skipped: [string, string][] }>("POST", "/api/outreach/prospects", { rows: parse() }); setRes(r); if (r.added) toast(`Added ${r.added} ${r.added === 1 ? "company" : "companies"}`); });
  return (
    <Dialog wide labelledBy="dlg-title" onClose={onClose}>
      <DlgFrame title="Add companies to write to" onClose={res?.added ? onDone : onClose} footer={res ? <button className="btn primary" onClick={onDone}>Done</button> : <button className="btn primary" disabled={!text.trim()} onClick={go}>Add them</button>}>
        {!res ? <>
          <p>One company per line: <b>company, contact name, email, website, a note</b>. The note is what the AI uses to personalise the email, so put real facts in it (for example “independent agent, about 300 lets in Leeds”). Business email addresses only.</p>
          <Field id="b-text" label="Companies"><textarea id="b-text" rows={9} value={text} onChange={(e) => setText(e.target.value)} placeholder={"Hart & Co Lettings, Priya Shah, priya@hartco.co.uk, hartco.co.uk, independent agent, around 300 lets in Leeds"} /></Field>
        </> : <>
          <p><b>{res.added}</b> added{res.skipped.length ? `, ${res.skipped.length} skipped:` : "."}</p>
          {res.skipped.length > 0 && <ul>{res.skipped.map(([n, why], i) => <li key={i}>{n}: {why}</li>)}</ul>}
        </>}
      </DlgFrame>
    </Dialog>
  );
}

/* ---------- one lead ---------- */
function LeadDialog({ id, ost, onClose }: { id: number; ost: OutreachStatus | null; onClose: () => void }) {
  const { guard, toast } = useToast(); const confirm = useConfirm();
  const [l, setL] = useState<Lead | null>(null); const [emails, setEmails] = useState<{ step: number; subject: string; status: string; sent_at: string }[]>([]);
  const [subject, setSubject] = useState(""); const [body, setBody] = useState(""); const [busy, setBusy] = useState("");
  const [value, setValue] = useState("");
  const [notes, setNotes] = useState<{ id: number; text: string; created_at: string }[]>([]); const [note, setNote] = useState("");
  const [files, setFiles] = useState<{ id: number; filename: string; type: string }[]>([]);
  const [draft, setDraft] = useState<{ subject: string; body: string; flag: string } | null>(null);
  const apply = (x: Lead) => { setL(x); setSubject(x.o_subject); setBody(x.o_body); setValue(x.value_pence ? poundsText(x.value_pence) : ""); };
  const reload = useCallback(async () => {
    const r = await api<LeadList>("GET", "/api/leads"); const x = r.leads.find((y) => y.id === id); if (x) apply(x);
    const n = await api<{ notes: typeof notes; files: typeof files; draft: typeof draft }>("GET", `/api/leads/${id}/notes`);
    setNotes(n.notes); setFiles(n.files); setDraft(n.draft);
    api<{ emails: typeof emails }>("GET", `/api/outreach/${id}/history`).then((h) => setEmails(h.emails)).catch(() => {});
  }, [id]);
  useEffect(() => { guard(reload)(); }, [reload, guard]);
  if (!l) return null;
  const patch = guard(async (p: Partial<Lead>) => { apply((await api<{ lead: Lead }>("PATCH", `/api/leads/${id}`, p)).lead); });
  const run = (label: string, fn: () => Promise<unknown>) => guard(async () => { setBusy(label); try { await fn(); await reload(); } finally { setBusy(""); } })();
  const isO = l.kind === "outreach", editable = ["none", "drafted"].includes(l.o_state);
  const remove = guard(async () => { if (!(await confirm({ title: `Delete ${title(l)}?`, message: "This removes the lead and its history. It can't be undone.", action: "Delete lead", danger: true }))) return; await api("DELETE", `/api/leads/${id}`); onClose(); });
  const convert = guard(async () => { await api("POST", `/api/leads/${id}/convert`); toast("Added to the job board"); await reload(); });
  return (
    <Dialog wide labelledBy="dlg-title" onClose={onClose}>
      <DlgFrame title={title(l)} onClose={onClose} footer={<><button className="btn" onClick={remove}>Delete</button><span className="grow" />{l.job_id ? <span className="chip ok">On the job board</span> : <button className="btn" onClick={convert}>Turn into a job</button>}</>}>
        <div className="grid2">
          <Field id="d-status" label="Status"><select id="d-status" value={l.status} onChange={(e) => patch({ status: e.target.value })}>{Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></Field>
          <Field id="d-fu" label="Follow up on"><input id="d-fu" type="date" value={l.follow_up} onChange={(e) => patch({ follow_up: e.target.value })} /></Field>
          <Field id="d-val" label="Rough value (£)"><input id="d-val" inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} onBlur={() => { try { patch({ value_pence: value.trim() ? parsePounds(value) : 0 }); } catch (e) { toast(errMsg(e), true); } }} /></Field>
          {l.status === "lost" && <Field id="d-lost" label="Why lost"><input id="d-lost" defaultValue={l.lost_reason} onBlur={(e) => e.target.value !== l.lost_reason && patch({ lost_reason: e.target.value })} /></Field>}
        </div>
        <dl className="kv">
          {l.company && <><dt>Company</dt><dd>{l.company}{l.website && <> · {l.website}</>}</dd></>}
          {l.name && <><dt>Name</dt><dd>{l.name}</dd></>}
          {l.phone && <><dt>Phone</dt><dd><a href={`tel:${l.phone}`}>{l.phone}</a></dd></>}
          {l.email && <><dt>Email</dt><dd><a href={`mailto:${l.email}`}>{l.email}</a></dd></>}
          {l.address && <><dt>Where</dt><dd>{l.address}</dd></>}
          {l.service && <><dt>Needs</dt><dd>{l.service}</dd></>}
          <dt>Source</dt><dd>{SOURCE_LABEL[l.source]}{l.value_pence ? ` · worth about ${money(l.value_pence)}` : ""}</dd>
          {l.found_via && <><dt>Found us</dt><dd>{l.found_via}</dd></>}
        </dl>
        {draft?.flag && <p className="chip late">Needs your reply: {draft.flag}</p>}
        {draft?.body && <section aria-label="Drafted reply">
          <h3>Drafted reply to {l.email}</h3>
          <Field id="r-sub" label="Subject"><input id="r-sub" value={draft.subject} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} /></Field>
          <Field id="r-body" label="Message (nothing is sent until you press Send)"><textarea id="r-body" rows={8} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} /></Field>
          <div className="actions">
            <button className="btn primary" disabled={!!busy} onClick={() => run("reply", async () => { await api("POST", `/api/leads/${id}/draft`, { subject: draft.subject, body: draft.body }); toast("Email sent"); })}>Send reply</button>
            <button className="btn" disabled={!!busy} onClick={() => run("reply", () => api("DELETE", `/api/leads/${id}/draft`))}>Discard</button>
          </div>
        </section>}
        {files.length > 0 && <><h3>Their photos and files</h3><p>{files.map((f) => <a key={f.id} href={`${BASE}/api/leads/${id}/files/${f.id}`} target="_blank" rel="noreferrer" style={{ display: "inline-block", marginRight: 8 }}>
          {/^image\/(jpeg|png|webp|gif)$/.test(f.type) ? <img src={`${BASE}/api/leads/${id}/files/${f.id}`} alt={f.filename} style={{ width: 110, height: 110, objectFit: "cover", borderRadius: 6 }} /> : f.filename}</a>)}</p></>}
        {!isO && <Message name={l.name} about={l.service ? `your enquiry (${l.service})` : "your enquiry"} phone={l.phone} email={l.email} emailUrl={`/api/leads/${id}/email`}
          onDone={(what) => run("msg", async () => { if (what) await api("POST", `/api/leads/${id}/notes`, { text: what }); })} />}
        {l.message && <><h3>Their message</h3><p style={{ whiteSpace: "pre-wrap" }}>{l.message}</p></>}
        <section aria-label="Notes">
          <Field id="d-new-note" label="Add a note (e.g. who you're chasing for a quote)"><textarea id="d-new-note" rows={3} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          <div className="actions"><button className="btn primary" disabled={!!busy || !note.trim()} onClick={() => run("note", async () => { await api("POST", `/api/leads/${id}/notes`, { text: note }); setNote(""); toast("Note saved"); })}>Save note</button></div>
          {!isO && !l.job_id && !["customer", "lost"].includes(l.status) && <p className="hint">You'll be emailed a reminder morning and afternoon until this is turned into a job or marked Lost. To pause it, set "Follow up on" to a later date.</p>}
          {notes.length > 0 && <ul className="plain">{notes.map((n) => <li key={n.id}><small>{when(n.created_at)}</small><br /><span style={{ whiteSpace: "pre-wrap" }}>{n.text}</span></li>)}</ul>}
        </section>
        <Field id="d-note" label={isO ? "About them (used to personalise the email)" : "Summary"}><textarea id="d-note" rows={2} defaultValue={l.note} onBlur={(e) => e.target.value !== l.note && patch({ note: e.target.value })} /></Field>

        {isO && <section aria-label="Outreach">
          <h3>Outreach · {O_LABEL[l.o_state]}{l.o_state === "active" ? ` · ${l.o_step} of 3 sent${l.o_next ? `, next ${when(l.o_next)}` : ""}` : ""}</h3>
          {editable && <>
            <p className="hint">{l.note ? "The AI uses your notes above to personalise this. Nothing is sent until you press Send." : "Add a note above with a real fact about them (size, area, what they do) so the email feels personal. Nothing is sent until you press Send."}</p>
            <button className="btn primary big" disabled={!!busy || !ost?.ai} onClick={() => run("draft", async () => { await api("POST", `/api/outreach/${id}/draft`, {}); })}>{busy === "draft" ? "Writing…" : l.o_body ? "✨ Write it again" : "✨ Write a personalised email"}</button>
            <Field id="o-sub" label="Subject"><input id="o-sub" value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>
            <Field id="o-body" label="Email (your sign-off and unsubscribe link are added automatically)"><textarea id="o-body" rows={9} value={body} onChange={(e) => setBody(e.target.value)} /></Field>
            <div className="actions">
              <button className="btn" disabled={!!busy} onClick={() => run("save", () => api("PUT", `/api/outreach/${id}/draft`, { subject, body }))}>Save draft</button>
              <button className="btn primary" disabled={!!busy || !ost?.ready || !subject.trim() || !body.trim() || !l.email}
                onClick={async () => { if (await confirm({ title: `Send this to ${l.email}?`, message: "It goes out now from your sending address. Two polite follow-ups will follow automatically unless they reply.", action: "Send email" })) run("send", async () => { await api("PUT", `/api/outreach/${id}/draft`, { subject, body }); await api("POST", `/api/outreach/${id}/send`, {}); toast("Email sent"); }); }}>Send first email</button>
            </div></>}
          {["active"].includes(l.o_state) && <div className="actions">
            <button className="btn" onClick={() => run("stop", () => api("POST", `/api/outreach/${id}/stop`, { how: "replied" }))}>They replied (make warm)</button>
            <button className="btn" onClick={() => run("stop", () => api("POST", `/api/outreach/${id}/stop`, { how: "stopped" }))}>Stop follow-ups</button></div>}
          {emails.length > 0 && <><h3>Sent</h3><ul>{emails.map((m, i) => <li key={i}>Email {m.step}: “{m.subject}” · {m.status} · {when(m.sent_at)}</li>)}</ul></>}
        </section>}
      </DlgFrame>
    </Dialog>
  );
}
