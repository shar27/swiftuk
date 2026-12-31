import { useCallback, useEffect, useRef, useState, type DragEvent, type FormEvent } from "react";
import { Dialog, useConfirm } from "../components/Dialog";
import { Icon, Shell } from "../components/Shell";
import { api, apiResult, BASE, fmtDay, money } from "../lib";
import { useToast } from "../toast";
import type { Board, Contractor, Payables, EmailLogRow, Job, PortalExtras } from "../types";

const LABELS: Record<string, string> = { new: "New enquiry", quoted: "Quoted", booked: "Booked", in_progress: "In progress", done: "Done" };
const today = () => new Date().toISOString().slice(0, 10);

function matches(j: Job, q: string) {
  q = q.toLowerCase();
  return !q || [j.title, j.customer_name, j.address, j.customer_phone, j.description].some((s) => (s || "").toLowerCase().includes(q));
}

function Stat({ label, n, tone }: { label: string; n: number; tone?: string }) {
  return <div className={"stat " + (tone || "")}><small>{label}</small><b>{n}</b></div>;
}

function Stats({ jobs }: { jobs: Job[] }) {
  const open = jobs.filter((j) => j.status !== "done"), t = today(), wk = new Date(Date.now() + 7 * 864e5).toLocaleDateString("en-CA");
  const late = open.filter((j) => j.due_date && j.due_date < t).length;
  const soon = open.filter((j) => j.due_date && j.due_date >= t && j.due_date <= wk).length;
  return (
    <div className="stats">
      <Stat label="Open jobs" n={open.length} />
      <Stat label="In progress" n={jobs.filter((j) => j.status === "in_progress").length} />
      <Stat label="Due in 7 days" n={soon} tone={soon ? "warn" : ""} />
      <Stat label="Overdue" n={late} tone={late ? "bad" : ""} />
    </div>
  );
}

function Card({ job, dragging, onOpen, onDragStart, onDragEnd }: { job: Job; dragging: boolean; onOpen: () => void; onDragStart: (e: DragEvent) => void; onDragEnd: () => void }) {
  const done = job.tasks.filter((t) => t.done).length;
  const initials = job.customer_name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
  return (
    <button className={"job" + (dragging ? " dragging" : "")} type="button" draggable data-id={job.id} onClick={onOpen} onDragStart={onDragStart} onDragEnd={onDragEnd}>
      <b>{job.title}</b>
      {(job.customer_name || job.address) && (
        <div className="sub">
          {job.customer_name && <i className="av" aria-hidden="true">{initials}</i>}
          <span>{[job.customer_name, job.address].filter(Boolean).join(" · ")}</span>
        </div>
      )}
      <div className="meta">
        {job.priority !== "normal" && <span className={`chip ${job.priority}`}>{job.priority}</span>}
        {!!job.repeat_weeks && <span className="chip" title="Repeat visit">↻ {job.repeat_weeks === 1 ? "weekly" : `every ${job.repeat_weeks} weeks`}</span>}
        {job.due_date && <span className={`chip ${job.status !== "done" && job.due_date < today() ? "late" : ""}`}>Due {fmtDay(job.due_date)}</span>}
        {job.tasks.length > 0 && <span className={`chip ${done === job.tasks.length ? "ok" : ""}`}>✓ {done}/{job.tasks.length}</span>}
        {job.status !== "done" && !job.contractor_id && <span className="chip late" title="You'll be emailed about this twice a day until a contractor is assigned">Book in contractor</span>}
        {job.contractor_name && <span className="chip" title="Contractor">👷 {job.contractor_name}</span>}
        {!!job.report_files && <span className="chip ok">Report sent</span>}
        {!job.report_files && job.photos_done && <span className="chip late" title="The contractor sent the photos: write and send the report">📷 {job.photos} photos: report needed</span>}
        {job.status !== "done" && !job.due_date && job.contractor_name && <span className="chip late" title="Jobs without a date don't appear in calendars">No date</span>}
      </div>
    </button>
  );
}

export default function JobsPage() {
  const { toast, guard } = useToast();
  const [board, setBoard] = useState<Board | null>(null);
  const [filter, setFilter] = useState("");
  const [open, setOpen] = useState<number | "new" | null>(null);
  const [dragId, setDragId] = useState<number | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [people, setPeople] = useState(false);
  const [cal, setCal] = useState(false);
  const [bills, setBills] = useState(false);
  const [crew, setCrew] = useState<Contractor[]>([]);
  const loadCrew = useCallback(async () => setCrew((await api<{ contractors: Contractor[] }>("GET", "/api/portal/contractors")).contractors), []);
  useEffect(() => { loadCrew().catch(() => {}); }, [loadCrew, board, open, people]); // new sign-ups appear without a reload
  const [payables, setPayables] = useState<Payables | null>(null);
  const loadPayables = useCallback(async () => setPayables(await api<Payables>("GET", "/api/contractor-invoices")), []);
  useEffect(() => { loadPayables().catch(() => {}); }, [loadPayables, board]); // again whenever the board refreshes
  const owed = payables?.invoices.filter((i) => !i.paid_at) ?? [];

  const load = useCallback(async () => setBoard(await api<Board>("GET", "/api/board")), []);
  useEffect(() => { load().catch((e) => toast(e.message, true)); }, [load, toast]);
  // Contractors move jobs, tick tasks and upload reports from their portal: pick that up without a reload.
  // Paused while a job is open, so nothing changes under your typing.
  useEffect(() => {
    if (open !== null || dragId !== null) return;
    const t = setInterval(() => { if (document.visibilityState === "visible") load().catch(() => {}); }, 30_000);
    const back = () => { if (document.visibilityState === "visible") load().catch(() => {}); };
    document.addEventListener("visibilitychange", back);
    return () => { clearInterval(t); document.removeEventListener("visibilitychange", back); };
  }, [load, open, dragId]);

  async function drop(e: DragEvent<HTMLDivElement>, status: string) {
    e.preventDefault(); setOver(null);
    const id = Number(e.dataTransfer.getData("text/plain")); if (!id) return;
    const others = [...e.currentTarget.querySelectorAll<HTMLElement>(".job:not(.dragging)")];
    let index = others.findIndex((c) => { const r = c.getBoundingClientRect(); return e.clientY < r.top + r.height / 2; });
    if (index < 0) index = others.length;
    await api("POST", `/api/jobs/${id}/move`, { status, index });
    await load();
  }

  if (!board) return <Shell title="Jobs" sub="Drag a card to move it along.">{null}</Shell>;
  const { jobs, statuses } = board;

  return (
    <Shell
      title="Jobs"
      sub="Drag a card to move it along."
      banner={!board.emailEnabled && <div className="banner">Email is OFF: set RESEND_API_KEY to send notifications. Events are logged as “skipped” until then.</div>}
      actions={
        <>
          <label className="search">
            <Icon name="search" />
            <input type="search" placeholder="Search jobs…" aria-label="Search jobs" value={filter} onChange={(e) => setFilter(e.target.value)} />
          </label>
          <button className="btn" onClick={() => setCal(true)}>Calendar</button>
          <button className="btn" onClick={() => setPeople(true)}>Contractors{crew.some((c) => !c.approved) ? ` (${crew.filter((c) => !c.approved).length} to approve)` : ""}</button>
          <button className="btn" onClick={() => setBills(true)}>To pay{owed.length ? `: ${money(owed.reduce((n, i) => n + i.total_pence, 0))} (${owed.length})` : ""}</button>
          <button className="btn primary" onClick={() => setOpen("new")}><Icon name="plus" />New job</button>
        </>
      }
    >
      <title>Jobs | Property Inspections UK admin</title>
      <main id="main" className="page wideboard" tabIndex={-1}>
        <Stats jobs={jobs} />
        <div className="board" id="cols">
          {statuses.map((s) => {
            const list = jobs.filter((j) => j.status === s && matches(j, filter));
            return (
              <section key={s} className={"col s-" + s} aria-label={LABELS[s]}>
                <h2>{LABELS[s]}<span>{list.length}</span></h2>
                <div
                  className={"cards" + (over === s ? " over" : "")}
                  data-status={s}
                  onDragOver={(e) => { e.preventDefault(); setOver(s); }}
                  onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null); }}
                  onDrop={guard((e: DragEvent<HTMLDivElement>) => drop(e, s))}
                >
                  {list.length ? list.map((j) => (
                    <Card
                      key={j.id}
                      job={j}
                      dragging={dragId === j.id}
                      onOpen={() => setOpen(j.id)}
                      onDragStart={(e) => {
                        e.dataTransfer.setData("text/plain", String(j.id));
                        e.dataTransfer.effectAllowed = "move";
                        requestAnimationFrame(() => setDragId(j.id)); // after the browser has taken the drag picture
                      }}
                      onDragEnd={() => { setDragId(null); setOver(null); }}
                    />
                  )) : (
                    <div className="empty">
                      {filter ? `No jobs match “${filter}”` : <b>Nothing here yet</b>}
                      {!filter && "Drag a job here, or open one and change its status."}
                    </div>
                  )}
                </div>
              </section>
            );
          })}
        </div>
      </main>
      {open !== null && <JobDialog board={board} crew={crew} reloadCrew={loadCrew} jobId={open === "new" ? null : open} reload={load} onClose={() => setOpen(null)} />}
      {cal && <CalendarDialog onClose={() => setCal(false)} />}
      {bills && <ToPayDialog payables={payables} reload={loadPayables} onClose={() => setBills(false)} />}
      {people && <ContractorsDialog crew={crew} reload={loadCrew} onClose={() => setPeople(false)} />}
    </Shell>
  );
}

const BLANK: Omit<Job, "id" | "tasks"> = { title: "", customer_name: "", customer_phone: "", customer_email: "", address: "", description: "", due_date: "", priority: "normal", status: "new", contractor_id: null, price_pence: 0, pay_pence: 0, access: "", repeat_weeks: 0 };
const toPence = (s: string) => { const n = Math.round(Number(String(s).replace(/[£,\s]/g, "")) * 100); return Number.isFinite(n) && n >= 0 ? n : NaN; };

function ReportSection({ job, extras, reloadExtras, reload }: { job: Job; extras: PortalExtras | null; reloadExtras: () => Promise<void>; reload: () => Promise<void> }) {
  const { toast, guard } = useToast();
  const [busy, setBusy] = useState(false);
  const fileRef = useRef<HTMLInputElement>(null);
  if (!extras) return null;
  const photos = extras.files.filter((f) => f.kind === "photo"), reports = extras.files.filter((f) => f.kind === "report");
  const send = guard(async () => {
    const f = fileRef.current?.files?.[0];
    if (!f) return toast("Choose the report PDF first", true);
    if (!window.confirm(`Send ${f.name} to ${job.customer_email || "the customer"}? This finishes the job${job.price_pence ? " and issues the invoice" : ""}.`)) return;
    setBusy(true);
    try {
      const r = await fetch(`${BASE}/api/jobs/${job.id}/report?filename=${encodeURIComponent(f.name)}`, { method: "POST", headers: { "Content-Type": "application/pdf" }, body: f });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error || `Error ${r.status}`);
      toast([d.emailed === "sent" ? "Report sent to the customer" : `Report saved; email ${d.emailed}`, d.invoice ? `invoice ${d.invoice.number} issued` : d.problem ? `no invoice: ${d.problem}` : ""].filter(Boolean).join(", "), d.emailed !== "sent" || !!d.problem);
      if (fileRef.current) fileRef.current.value = "";
      await reloadExtras(); await reload();
    } finally { setBusy(false); }
  });
  const makeWord = guard(async () => {
    setBusy(true);
    try {
      const r = (await api<{ report: { id: number; iteration: number; newProperty: boolean } }>("POST", `/api/jobs/${job.id}/room-report`, {})).report;
      toast(r.newProperty ? "New property: report made from your latest layout. Check the front page." : `Iteration ${r.iteration} made. It's also under Inspections.`);
      location.href = `${BASE}/api/inspections/${r.id}/download`;
    } finally { setBusy(false); }
  });
  return (
    <div className="sec">
      <h3>Photos and report</h3>
      {photos.length ? (
        <p><a className="btn" href={`${BASE}/api/jobs/${job.id}/photos.zip`}>Download all {photos.length} photos (zip)</a>
          <small> {extras.photos_done_at ? `Sent by the contractor ${extras.photos_done_at}` : "The contractor is still adding photos"}</small></p>
      ) : <p className="sub">{job.contractor_id ? "No photos from the contractor yet." : "Assign a contractor above. They upload the photos from the contractor portal."}</p>}
      {!!extras.rooms.length && (
        <>
          <details><summary>Rooms as described ({extras.rooms.filter((r) => r.title).length} of {extras.rooms.length} named)</summary>
            <ul className="plain">{extras.rooms.map((r) => <li key={r.id}><a href={`${BASE}/api/files/${r.id}`}><b>{r.title || "Not named"}</b></a>{r.notes ? `: ${r.notes}` : ""}{r.unsure ? <small className="sub"> (not sure)</small> : null}</li>)}</ul>
          </details>
          {!!extras.photos_done_at && <p><button type="button" className="btn primary" disabled={busy} onClick={makeWord}>Make the Word report</button> <small>Built from these photos and headings, using the last report's layout. Check it before sending.</small></p>}
        </>
      )}
      {reports.map((x) => <p key={x.id}><a className="btn" href={`${BASE}/api/files/${x.id}`}>{x.filename}</a><small> sent {x.created_at}</small></p>)}
      <label htmlFor="rep-file">{reports.length ? "Send another report (PDF)" : "Send the report to the customer (PDF)"}</label>
      <div className="add">
        <input id="rep-file" ref={fileRef} type="file" accept="application/pdf,.pdf" />
        <button type="button" className="btn primary" disabled={busy} onClick={send}>{busy ? "Sending…" : "Send report"}</button>
      </div>
      <p className="sub">The customer gets an email and downloads it from their account{job.price_pence ? `; the invoice for £${(job.price_pence / 100).toFixed(2)} is issued with it.` : ". Set a price above to invoice with it."}</p>
    </div>
  );
}

type CalLinks = { url: string; google: string; apple: string; outlook: string };
function CalendarDialog({ onClose }: { onClose: () => void }) {
  const { guard } = useToast();
  const [exists, setExists] = useState<boolean | null>(null);
  const [links, setLinks] = useState<CalLinks | null>(null);
  useEffect(() => { api<{ exists: boolean }>("GET", "/api/portal/calendar").then((r) => setExists(r.exists)).catch(() => {}); }, []);
  const make = guard(async () => setLinks(await api<CalLinks>("POST", "/api/portal/calendar")));
  return (
    <Dialog label="Calendar" onClose={onClose}>
      <div className="dlg">
        <header><h2>All jobs in your calendar</h2><button type="button" className="btn" onClick={onClose}>Close</button></header>
        <div className="body">
          <p className="sub">Every job with a due date appears on that date, with the address, customer and contractor, and updates by itself. Contractors get their own link in the contractor portal, showing only their jobs.</p>
          {links ? (
            <>
              <p><a className="btn primary" href={links.google} target="_blank" rel="noopener">Add to Google Calendar</a> <a className="btn" href={links.apple}>Apple Calendar</a> <a className="btn" href={links.outlook} target="_blank" rel="noopener">Outlook</a></p>
              <details>
                <summary>Other (Proton, Samsung…)</summary>
                <p><b>Proton Calendar:</b> on calendar.proton.me, choose Add calendar, then Add calendar from URL, and paste the link below.</p>
                <p><b>Samsung Calendar:</b> it shows your Google calendars, so use Add to Google Calendar, then switch that calendar on in Samsung Calendar.</p>
                <p><b>Anything else:</b> look for “subscribe” or “add calendar from URL” and paste the link below.</p>
              </details>
              <label htmlFor="cal-url">Or subscribe by URL</label><input id="cal-url" readOnly value={links.url} onFocus={(e) => e.target.select()} />
              <p className="sub">Keep this link private: anyone with it can see every job and customer. Google can take a few hours to show changes.</p>
            </>
          ) : (
            <>
              {exists && <p className="sub">You already have a link. Making a new one stops the old one working.</p>}
              <button type="button" className="btn primary" onClick={make}>{exists ? "Make a new link" : "Get the calendar link"}</button>
            </>
          )}
        </div>
      </div>
    </Dialog>
  );
}

// What we owe contractors. Their invoices are made when they press Job done; unpaid ones come first.
function ToPayDialog({ payables, reload, onClose }: { payables: Payables | null; reload: () => Promise<void>; onClose: () => void }) {
  const { guard } = useToast();
  const confirm = useConfirm();
  const list = payables?.invoices ?? [], waiting = payables?.waiting ?? [];
  const owed = list.filter((i) => !i.paid_at).reduce((n, i) => n + i.total_pence, 0);
  return (
    <Dialog label="To pay" onClose={onClose}>
      <div className="dlg">
        <header><h2>To pay: {money(owed)}</h2><button type="button" className="btn" onClick={onClose}>Close</button></header>
        <div className="body">
          <div className="sec">
            {list.map((i) => (
              <div key={i.id}>
              <div className="task">
                <span>{i.from_name} · {i.number} · {money(i.total_pence)} · {fmtDay(i.issue_date)}<br /><small>{i.paid_at ? (i.paid_by === "contractor" ? "Paid (marked by contractor)" : "Paid") : "Need to pay"} · {i.address}</small></span>
                <a className="btn" href={`${BASE}/api/contractor-invoices/${i.id}/pdf`} download>Download</a>
                <button type="button" className={"btn" + (i.paid_at ? "" : " primary")} onClick={guard(async () => { await api("POST", `/api/contractor-invoices/${i.id}/paid`, { paid: !i.paid_at }); await reload(); })}>{i.paid_at ? "Undo paid" : "Mark paid"}</button>
                <button type="button" title="Delete" aria-label={"Delete invoice " + i.number} onClick={guard(async () => {
                  if (!(await confirm({ title: `Delete invoice ${i.number}?`, message: "To make it again with a different amount, change the contractor pay on the job and save.", action: "Delete" }))) return;
                  await api("DELETE", `/api/contractor-invoices/${i.id}`); await reload();
                })}>×</button>
              </div>
              <iframe src={`${BASE}/api/contractor-invoices/${i.id}/view`} title={`Invoice ${i.number}`} loading="lazy" style={{ width: "100%", height: 560, border: "1px solid var(--line)", borderRadius: 8, background: "#fff" }} />
              </div>
            ))}
            {waiting.map((w) => (
              <div key={"w" + w.job_id} className="task">
                <span>{w.contractor} · {money(w.pay_pence)}<br /><small>{w.address || w.title} · waiting for their profile and bank details, then the invoice is made</small></span>
              </div>
            ))}
            {!list.length && !waiting.length && <div className="empty"><b>Nothing to pay</b>An invoice appears here when a contractor presses Job done.</div>}
          </div>
        </div>
      </div>
    </Dialog>
  );
}

function ContractorsDialog({ crew, reload, onClose }: { crew: Contractor[]; reload: () => Promise<void>; onClose: () => void }) {
  const { toast, guard } = useToast();
  const confirm = useConfirm();
  const [f, setF] = useState({ name: "", email: "", phone: "" });
  const [urls, setUrls] = useState<{ customer: string; contractor: string } | null>(null);
  useEffect(() => { api("GET", "/api/portal/contractors").then((r) => setUrls(r.urls)).catch(() => {}); }, []);
  const [docs, setDocs] = useState<{ id: number; account_id: number; label: string; expires: string }[]>([]);
  const [past, setPast] = useState<{ id: number; account_id: number | null; kind: string; address: string; doc_date: string; sent_on: string; has_file: number; filename: string }[]>([]);
  useEffect(() => { api<{ files: typeof past }>("GET", "/api/history").then((r) => setPast(r.files)).catch(() => {}); }, []);
  useEffect(() => { api<{ documents: typeof docs }>("GET", "/api/contractor-documents").then((r) => setDocs(r.documents)).catch(() => {}); }, []);
  const add = guard(async (e?: FormEvent) => {
    e?.preventDefault();
    await api("POST", "/api/portal/contractors", f);
    setF({ name: "", email: "", phone: "" }); await reload(); toast("Contractor added. They sign in with that email.");
  });
  return (
    <Dialog label="Contractors" onClose={onClose}>
      <form className="dlg" onSubmit={add}>
        <header><h2>Contractors</h2><button type="button" className="btn" onClick={onClose}>Close</button></header>
        <div className="body">
          {urls && <p className="sub">Contractors sign in at {urls.contractor}. Customers sign in at {urls.customer} with the email on their job.</p>}
          <div className="sec">
            {crew.length ? crew.map((c) => (
              <div key={c.id} className="task"><span>{c.name || (c.invited ? "Invited, not signed up yet" : "(no name)")} · {c.email}{c.phone ? ` · ${c.phone}` : ""}{c.trade ? ` · ${c.trade}` : ""} {(c.percent ?? 100) < 100 && <span className="chip late">Profile incomplete · {c.percent}%</span>}</span>
                {c.approved ? <small>{c.open_jobs} open</small> : <button type="button" className="btn" onClick={guard(async () => { await api("POST", `/api/portal/contractors/${c.id}/approve`); await reload(); toast(`${c.name || c.email} approved`); })}>Approve</button>}
                <button type="button" title="Remove" aria-label={"Remove " + c.name} onClick={guard(async () => {
                  if (!(await confirm({ title: `Remove ${c.name || c.email}?`, message: c.approved ? "They can no longer sign in, and their jobs become unassigned." : "This turns down their sign-up. They could sign up again.", action: "Remove" }))) return;
                  await api("DELETE", `/api/portal/contractors/${c.id}`); await reload();
                })}>×</button></div>
            )) : <div className="empty"><b>No contractors yet</b>Add one below.</div>}
          </div>
          {!!past.length && (
            <div className="sec"><h3>History from email</h3>
              {([["contractor_report", "Contractor reports"], ["contractor_invoice", "Contractor invoices"], ["sent_report", "Reports sent to clients"]] as const).map(([kind, title]) => {
                const rows = past.filter((r) => r.kind === kind);
                return rows.length ? <details key={kind}><summary>{title} ({rows.length})</summary><ul className="plain">{rows.map((r) => {
                  const text = `${r.doc_date} · ${r.address || r.filename}${r.sent_on && kind === "sent_report" ? ` · emailed ${r.sent_on}` : ""}`;
                  return <li key={r.id}>{r.has_file ? <a href={`${BASE}/api/history/${r.id}`} target="_blank" rel="noreferrer">{text}</a> : text}</li>;
                })}</ul></details> : null;
              })}
            </div>
          )}
          {!!docs.length && (
            <div className="sec"><h3>Their documents</h3>
              <ul className="plain">{docs.map((d) => <li key={d.id}>{crew.find((c) => c.id === d.account_id)?.name || "Contractor"}: <a href={`${BASE}/api/contractor-documents/${d.id}`}>{d.label}</a>
                {d.expires ? <small className="sub"> {d.expires < new Date().toLocaleDateString("en-CA") ? "EXPIRED" : "expires"} {fmtDay(d.expires)}</small> : null}</li>)}</ul>
            </div>
          )}
          <div className="grid">
            <div><label htmlFor="c-name">Name *</label><input id="c-name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} required maxLength={100} /></div>
            <div><label htmlFor="c-email">Email *</label><input id="c-email" type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} required maxLength={200} /></div>
            <div><label htmlFor="c-phone">Phone</label><input id="c-phone" type="tel" value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} maxLength={40} /></div>
          </div>
        </div>
        <footer><span /><button className="btn primary" type="submit">Add contractor</button></footer>
      </form>
    </Dialog>
  );
}

function JobDialog({ board, crew, reloadCrew, jobId, reload, onClose }: { board: Board; crew: Contractor[]; reloadCrew: () => Promise<void>; jobId: number | null; reload: () => Promise<void>; onClose: () => void }) {
  const { toast, guard } = useToast();
  const confirm = useConfirm();
  const isNew = jobId == null;
  const job = isNew ? undefined : board.jobs.find((j) => j.id === jobId);
  const [f, setF] = useState(() => ({ ...BLANK, ...(job ?? {}), due_date: job?.due_date ?? "", contractor: job?.contractor_id ? String(job.contractor_id) : "", price: job?.price_pence ? (job.price_pence / 100).toFixed(2) : "", pay: job?.pay_pence ? (job.pay_pence / 100).toFixed(2) : "" }));
  const [invite, setInvite] = useState("");
  const [extras, setExtras] = useState<PortalExtras | null>(null);
  useEffect(() => { if (jobId != null) api<PortalExtras>("GET", `/api/jobs/${jobId}/portal`).then(setExtras).catch(() => {}); }, [jobId]);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((p) => ({ ...p, [k]: e.target.value }));
  const titleRef = useRef<HTMLInputElement>(null);
  useEffect(() => titleRef.current?.focus(), []);

  // tasks
  const [taskTitle, setTaskTitle] = useState("");
  const [taskDue, setTaskDue] = useState("");
  const taskRef = useRef<HTMLInputElement>(null);
  // email
  const [msg, setMsg] = useState("");
  const [sending, setSending] = useState(false);
  const [log, setLog] = useState<EmailLogRow[] | null>(null);
  const loadLog = useCallback(async () => { if (jobId != null) setLog(await api<EmailLogRow[]>("GET", `/api/jobs/${jobId}/emails`)); }, [jobId]);
  useEffect(() => { loadLog().catch((e) => toast(e.message, true)); }, [loadLog, toast]);

  if (!isNew && !job) return null;

  const save = guard(async (e?: FormEvent) => {
    e?.preventDefault();
    const price_pence = f.price.trim() ? toPence(f.price) : 0;
    if (Number.isNaN(price_pence)) return toast("Enter the price in pounds, e.g. 140 or 140.00", true);
    const pay_pence = f.pay.trim() ? toPence(f.pay) : 0;
    if (Number.isNaN(pay_pence)) return toast("Enter the contractor pay in pounds, e.g. 90 or 90.00", true);
    const body = { title: f.title, customer_name: f.customer_name, customer_phone: f.customer_phone, customer_email: f.customer_email, address: f.address, description: f.description, due_date: f.due_date, priority: f.priority,
      contractor_id: f.contractor && f.contractor !== "invite" ? Number(f.contractor) : null, price_pence, pay_pence, access: f.access, repeat_weeks: Number(f.repeat_weeks || 0),
      ...(f.contractor === "invite" ? { contractor_id: null, invite_email: invite } : {}) };
    if (isNew) {
      const j = await api<{ id: number }>("POST", "/api/jobs", body);
      toast("Job created");
      if (f.status !== "new") await api("POST", `/api/jobs/${j.id}/move`, { status: f.status });
    } else {
      await api("PATCH", `/api/jobs/${job!.id}`, body);
      if (f.status !== job!.status) await api("POST", `/api/jobs/${job!.id}/move`, { status: f.status });
      toast("Saved");
    }
    onClose();
    await reload();
  });

  const addTask = guard(async () => {
    if (!taskTitle.trim()) return;
    await api("POST", `/api/jobs/${job!.id}/tasks`, { title: taskTitle, due_date: taskDue });
    setTaskTitle(""); setTaskDue(""); await reload(); taskRef.current?.focus();
  });

  const sendEmail = guard(async () => {
    if (!msg.trim()) return toast("Write a message first", true);
    setSending(true);
    try {
      const r = await apiResult<{ detail?: string }>("POST", `/api/jobs/${job!.id}/email`, { message: msg });
      if (r.ok) { toast("Email sent to customer"); setMsg(""); } else toast(r.data.detail || "Email not sent", true);
    } finally { setSending(false); loadLog().catch(() => {}); }
  });

  const remove = guard(async () => {
    const n = job!.tasks.length;
    if (!(await confirm({ title: `Delete “${job!.title}”?`, message: `This permanently deletes the job${n ? ` and its ${n} task${n === 1 ? "" : "s"}` : ""}. It can’t be undone.`, action: "Delete job" }))) return;
    await api("DELETE", `/api/jobs/${job!.id}`);
    onClose(); await reload(); toast("Job deleted");
  });

  return (
    <Dialog label={isNew ? "New job" : "Edit job"} onClose={onClose}>
      <form className="dlg" onSubmit={save}>
        <header>
          <h2>{isNew ? "New job" : "Job #" + job!.id}</h2>
          <button type="button" className="btn" onClick={onClose}>Close</button>
        </header>
        <div className="body">
          <div className="grid">
            <div className="full"><label htmlFor="f-title">Job title *</label><input id="f-title" ref={titleRef} value={f.title} onChange={set("title")} required maxLength={140} placeholder="e.g. Fix leaking tap, 12 High St" /></div>
            <div><label htmlFor="f-customer_name">Customer name</label><input id="f-customer_name" value={f.customer_name} onChange={set("customer_name")} maxLength={120} autoComplete="off" /></div>
            <div><label htmlFor="f-customer_phone">Phone</label><input id="f-customer_phone" type="tel" value={f.customer_phone} onChange={set("customer_phone")} maxLength={40} /></div>
            <div><label htmlFor="f-customer_email">Customer email</label><input id="f-customer_email" type="email" value={f.customer_email} onChange={set("customer_email")} maxLength={200} /></div>
            <div><label htmlFor="f-address">Address / postcode</label><input id="f-address" value={f.address} onChange={set("address")} maxLength={300} /></div>
            <div><label htmlFor="f-status">Status</label>
              <select id="f-status" value={f.status} onChange={set("status")}>{board.statuses.map((s) => <option key={s} value={s}>{LABELS[s]}</option>)}</select></div>
            <div><label htmlFor="f-priority">Priority</label>
              <select id="f-priority" value={f.priority} onChange={set("priority")}>{[["low", "Low"], ["normal", "Normal"], ["high", "High"], ["urgent", "Urgent"]].map(([v, t]) => <option key={v} value={v}>{t}</option>)}</select></div>
            <div><label htmlFor="f-due_date">Due date (shows in calendars)</label><input id="f-due_date" type="date" value={f.due_date ?? ""} onChange={set("due_date")} /></div>
            <div><label htmlFor="f-repeat">Repeats</label>
              <select id="f-repeat" value={String(f.repeat_weeks ?? 0)} onChange={(e) => setF((p) => ({ ...p, repeat_weeks: Number(e.target.value) }))}>
                {[0, 1, 2, 3, 4, 6, 8, 12, 26, 52].map((w) => <option key={w} value={w}>{w === 0 ? "Doesn’t repeat" : w === 1 ? "Every week" : `Every ${w} weeks`}</option>)}</select>
              {!!f.repeat_weeks && <small className="sub">Dated from when the last report was emailed. The next visit is added by itself.</small>}</div>
            <div><label htmlFor="f-contractor">Contractor</label>
              <select id="f-contractor" value={f.contractor} onChange={set("contractor")}><option value="">Not assigned</option>{crew.map((c) => <option key={c.id} value={c.id}>{c.name || c.email}{c.approved ? "" : " (new sign-up)"}{(c.percent ?? 100) < 100 ? ` · profile ${c.percent}%` : ""}</option>)}<option value="invite">Invite someone by email…</option></select>
              {f.contractor === "invite" && (
                <><label htmlFor="f-invite">Their email</label><input id="f-invite" type="email" required value={invite} onChange={(e) => setInvite(e.target.value)} maxLength={200} />
                  <small className="sub">They’re emailed to sign up and fill in their own details.</small></>
              )}
              {crew.filter((c) => String(c.id) === f.contractor && !c.approved).map((c) => (
                <p key={c.id} className="sub">{c.email}{c.phone ? `, ${c.phone}` : ""}{c.trade ? `, ${c.trade}` : ""}. Approve them before saving.{" "}
                  <button type="button" className="btn" onClick={guard(async () => { await api("POST", `/api/portal/contractors/${c.id}/approve`); await reloadCrew(); toast(`${c.name || c.email} approved`); })}>Approve</button></p>
              ))}</div>
            <div><label htmlFor="f-price">Price to invoice (£)</label><input id="f-price" inputMode="decimal" value={f.price} onChange={set("price")} placeholder="Invoiced when the report is uploaded" maxLength={12} /></div>
            <div><label htmlFor="f-pay">Contractor pay (£)</label><input id="f-pay" inputMode="decimal" value={f.pay} onChange={set("pay")} placeholder="Their invoice is made at Job done" maxLength={12} />
              {!!job?.pay_pence && extras && <small className="sub">{extras.accepted_at ? "Accepted by the contractor" : "Not accepted yet"}</small>}</div>
            <div className="full"><label htmlFor="f-access">Getting in (key safe, parking). Only the contractor sees this</label><textarea id="f-access" value={f.access ?? ""} onChange={set("access")} maxLength={600} rows={2} /></div>
            <div className="full"><label htmlFor="f-description">Notes</label><textarea id="f-description" value={f.description} onChange={set("description")} maxLength={4000} rows={4} /></div>
            {!!extras?.updates.length && (
              <div className="full"><b>Activity and contractor notes</b>
                <ul className="plain">{extras.updates.map((u) => <li key={u.id}>{u.text} <small className="sub">{u.author} · {fmtDay(u.created_at.slice(0, 10))}</small></li>)}</ul></div>
            )}
          </div>

          {!isNew && job && (
            <>
              <div className="sec">
                <h3>Tasks</h3>
                <div>
                  {job.tasks.length ? job.tasks.map((t) => (
                    <div key={t.id} className={"task" + (t.done ? " done" : "")}>
                      <input type="checkbox" checked={!!t.done} aria-label={"Done: " + t.title} onChange={guard(async (e) => { await api("PATCH", `/api/tasks/${t.id}`, { done: e.target.checked }); await reload(); })} />
                      <span>{t.title}</span>
                      {t.due_date && <small>due {fmtDay(t.due_date)}</small>}
                      <button type="button" title="Delete task" aria-label={"Delete task " + t.title} onClick={guard(async () => { await api("DELETE", `/api/tasks/${t.id}`); await reload(); })}>×</button>
                    </div>
                  )) : <div className="empty"><b>No tasks yet</b>Add the first step below.</div>}
                </div>
                <div className="add">
                  <input ref={taskRef} placeholder="Add a task…" aria-label="New task" value={taskTitle} onChange={(e) => setTaskTitle(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); addTask(); } }} />
                  <input type="date" aria-label="Task due date" value={taskDue} onChange={(e) => setTaskDue(e.target.value)} />
                  <button type="button" className="btn" onClick={addTask}>Add</button>
                </div>
              </div>

              {job.reports && job.reports.length > 0 && (
                <div className="sec">
                  <h3>Reports</h3>
                  {job.reports.map((r) => (
                    <p key={r.id}><a className="btn" href={`${BASE}/api/inspections/${r.id}/download`} download={r.filename}>Download report {r.iteration}</a><small> dated {r.date_text}</small></p>
                  ))}
                </div>
              )}

              <ReportSection job={job} extras={extras} reloadExtras={async () => setExtras(await api<PortalExtras>("GET", `/api/jobs/${job.id}/portal`))} reload={reload} />

              <div className="sec">
                <h3>Email</h3>
                <p className="sub">{board.notifyTo ? `You’re alerted at ${board.notifyTo} when this job moves or its tasks change.` : "Set NOTIFY_TO to get alert emails."}</p>
                <textarea id="em" placeholder="Write an update for the customer…" value={msg} onChange={(e) => setMsg(e.target.value)} />
                <div className="add">
                  <button type="button" className="btn" disabled={!job.customer_email || sending} onClick={sendEmail}>Email customer</button>
                  {!job.customer_email && <small>Add a customer email above, then save, to enable.</small>}
                </div>
                <ul className="log">
                  {log && log.length ? log.map((r, i) => (
                    <li key={i}><span className={"st-" + r.status}>{r.status.toUpperCase()}</span>{` · ${r.subject} → ${r.to_addr} · ${r.created_at}`}{r.status !== "sent" && r.detail ? ` (${r.detail})` : ""}</li>
                  )) : <li>Nothing sent yet</li>}
                </ul>
              </div>
            </>
          )}
        </div>
        <footer>
          {!isNew ? <button type="button" className="btn danger" onClick={remove}>Delete job</button> : <span />}
          <button className="btn primary" type="submit">{isNew ? "Create job" : "Save changes"}</button>
        </footer>
      </form>
    </Dialog>
  );
}

