import { useCallback, useEffect, useState, type DragEvent } from "react";
import { Field, useConfirm } from "../components/Dialog";
import { Shell } from "../components/Shell";
import { api, BASE, errMsg, fmtDate, upload } from "../lib";
import { useToast } from "../toast";
import type { InspectionReport, Scan } from "../types";

const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, "");

export default function InspectionsPage() {
  const { toast, guard } = useToast();
  const [file, setFile] = useState<File | null>(null);
  const [scan, setScan] = useState<Scan | null>(null);
  const [reading, setReading] = useState<string | null>(null);
  const [startError, setStartError] = useState("");
  const [history, setHistory] = useState<InspectionReport[] | null>(null);

  const loadHistory = useCallback(async () => setHistory((await api<{ reports: InspectionReport[] }>("GET", "/api/inspections")).reports), []);
  useEffect(() => { loadHistory().catch((e) => toast(e.message, true)); }, [loadHistory, toast]);

  async function readPdf(f: File) {
    if (!/\.pdf$/i.test(f.name) && f.type !== "application/pdf") throw new Error("That isn’t a PDF.");
    setFile(f); setStartError(""); setReading(f.name);
    try { setScan(await upload<Scan>("/api/inspections/inspect", f, "application/pdf")); }
    catch (e) { setScan(null); setStartError(errMsg(e)); }
    finally { setReading(null); }
  }

  return (
    <Shell title="Inspection reports" sub="Upload the PDF from the inspection app and get the Word report back.">
      <title>Inspection reports</title>
      <main id="main" className="page" tabIndex={-1}>
        <h2 className="pagehead">New report</h2>
        <div>
          {reading ? <p className="muted" role="status">Reading {reading}…</p>
            : scan ? <Review scan={scan} file={file!} readPdf={guard(readPdf)} onDone={async () => { setScan(null); await loadHistory(); }} onReset={() => setScan(null)} />
            : <Start message={startError} onFile={guard(readPdf)} />}
        </div>
        <h2 className="pagehead">Past reports</h2>
        <History reports={history} reload={loadHistory} />
      </main>
    </Shell>
  );
}

/* ---------- step 1: choose the PDF ---------- */
function Start({ message, onFile }: { message: string; onFile: (f: File) => void }) {
  const [over, setOver] = useState(false);
  const onDrop = (e: DragEvent) => { e.preventDefault(); setOver(false); const f = e.dataTransfer.files[0]; if (f) onFile(f); };
  return (
    <div className={"drop" + (over ? " over" : "")} onDragOver={(e) => { e.preventDefault(); setOver(true); }} onDragLeave={() => setOver(false)} onDrop={onDrop}>
      <p><b>Drop the PDF here</b> or choose it:</p>
      <Field id="pdf-file" label="Inspection report (PDF)">
        <input id="pdf-file" type="file" accept="application/pdf,.pdf" onChange={(e) => { const f = e.target.files?.[0]; if (f) onFile(f); }} />
      </Field>
      {message && <p className="err" role="alert">{message}</p>}
    </div>
  );
}

/* ---------- step 2: check and create ---------- */
function Review({ scan: s, file, readPdf, onDone, onReset }: { scan: Scan; file: File; readPdf: (f: File) => void; onDone: () => Promise<void>; onReset: () => void }) {
  const { toast, guard } = useToast();
  const [address, setAddress] = useState(s.address || "");
  const same = s.knownAddresses.find((k) => norm(k.address) === norm(address));
  const newProperty = !!address && !same;
  const [date, setDate] = useState(s.createdIso || s.dateIso || "");
  const [iterEdited, setIterEdited] = useState<string | null>(null);
  const iter = iterEdited ?? String(same ? same.iteration + 1 : 1);
  const cl = s.client || { name: "", email: "", phone: "" };
  const [client, setClient] = useState(cl);
  const [creating, setCreating] = useState(false);

  const create = guard(async () => {
    setCreating(true);
    try {
      const r = (await api<{ report: InspectionReport }>("POST", "/api/inspections/generate", { token: s.token, address, date_iso: date, iteration: Number(iter), client })).report;
      toast(`Created iteration ${r.iteration}`);
      location.href = `${BASE}/api/inspections/${r.id}/download`;
      await onDone();
    } finally { setCreating(false); }
  });

  const lf = s.layoutFrom;
  return (
    <div className="card">
      <div className="grid2">
        <div>
          <Field id="r-addr" label="Property address">
            <input id="r-addr" list="r-known" value={address} autoComplete="off"
              onChange={(e) => { setAddress(e.target.value); setIterEdited(null); }} />
          </Field>
          <datalist id="r-known">{s.knownAddresses.map((k) => <option key={k.address} value={k.address} />)}</datalist>
          {!s.address && <p className="hint">I couldn’t read the address from the cover page, so type it here.</p>}
        </div>
        <div>
          <p className="hint">{`${s.photos.length} photos found${s.createdIso ? " · PDF received " + s.createdIso.split("-").reverse().join("/") : ""}${s.dateText ? " · cover date: " + s.dateText : ""}${s.preparedFor ? " · prepared for " + s.preparedFor : ""}`}</p>
        </div>
      </div>
      {s.warnings.map((w, i) => <div key={i} className="banner">{w}</div>)}
      {!s.hasTemplate ? <TemplateBox onSaved={() => readPdf(file)} /> : (
        <div>
          <p>
            {same ? `Based on your last report for this address: iteration ${same.iteration}. Everything stays the same except the photos, the date and the iteration number.`
              : address ? `New property. I’ll use the layout of your latest report (${lf?.address}, iteration ${lf?.iteration}) with this address, and start at iteration 1.`
              : "Enter the property address to continue."}
          </p>
          {newProperty && <div className="banner">Check the client details below. They are copied from your last report, so change them if this report is for a different client.</div>}
          {newProperty && (
            <div className="grid3">
              <Field id="c-name" label="Client name"><input id="c-name" value={client.name} onChange={(e) => setClient({ ...client, name: e.target.value })} /></Field>
              <Field id="c-email" label="Client email"><input id="c-email" type="email" value={client.email} onChange={(e) => setClient({ ...client, email: e.target.value })} /></Field>
              <Field id="c-phone" label="Client phone"><input id="c-phone" type="tel" value={client.phone} onChange={(e) => setClient({ ...client, phone: e.target.value })} /></Field>
            </div>
          )}
          <div className="grid3">
            <Field id="r-date" label="Report date"><input id="r-date" type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
            <Field id="r-iter" label="Iteration"><input id="r-iter" type="number" min={1} step={1} value={iter} onChange={(e) => setIterEdited(e.target.value)} /></Field>
          </div>
          <div className="foot">
            <button className="btn primary" type="button" disabled={!address || creating} onClick={create}>{creating ? "Creating…" : "Create Word report"}</button>
            <button className="btn" type="button" onClick={onReset}>Start again</button>
          </div>
        </div>
      )}
      <h3>Check the photos are under the right headings</h3>
      <div className="thumbs">
        {s.photos.map((p) => (
          <figure key={p.n}>
            <img src={p.thumb} alt={`Photo ${p.n}${p.caption ? ": " + p.caption : ""}`} width={p.width > p.height ? 160 : 120} height={p.width > p.height ? 120 : 160} />
            <figcaption><b>{p.n}. </b>{p.caption || "(no heading found)"}</figcaption>
          </figure>
        ))}
      </div>
    </div>
  );
}

function TemplateBox({ onSaved }: { onSaved: () => void }) {
  const { toast, guard } = useToast();
  return (
    <div className="card">
      <h3>First time for this property</h3>
      <p>I need your most recent Word report for it as the model to copy (with your header, logo and client details). Upload it once, and after that each new report is built from the last.</p>
      <Field id="tpl-file" label="Previous Word report (.docx)">
        <input id="tpl-file" type="file" accept=".docx" onChange={guard(async (e) => {
          const f = e.target.files?.[0]; if (!f) return;
          const r = await upload<{ address: string; iteration: number }>("/api/inspections/template", f, DOCX);
          toast(`Saved as the starting point: ${r.address}, iteration ${r.iteration}`);
          onSaved(); // read the PDF again, now that there is a report to copy: fills in headings and the iteration
        })} />
      </Field>
    </div>
  );
}

/* ---------- history ---------- */
function History({ reports, reload }: { reports: InspectionReport[] | null; reload: () => Promise<void> }) {
  const { guard } = useToast();
  const confirm = useConfirm();
  if (!reports) return null;
  if (!reports.length) return <div className="empty"><b>No reports yet</b>Upload a PDF above to create the first one.</div>;
  return (
    <div className="tablewrap">
      <table>
        <thead>
          <tr>
            {["Property", "Iteration", "Date", "Created", "", ""].map((t, i) => (
              <th key={i} scope="col" className={i === 1 ? "n" : ""}>{t || <span className="sr">Actions</span>}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {reports.map((r) => (
            <tr key={r.id}>
              <th scope="row">{r.address}</th>
              <td className="n">{r.iteration}</td>
              <td>{r.date_text}</td>
              <td>{fmtDate(r.created_at.slice(0, 10)) + (r.source === "imported" ? " (uploaded)" : "")}</td>
              <td><a className="btn" href={`${BASE}/api/inspections/${r.id}/download`} download={r.filename}>Download</a></td>
              <td>
                <button className="x" aria-label={`Delete iteration ${r.iteration} for ${r.address}`} onClick={guard(async () => {
                  if (!(await confirm({ title: `Delete iteration ${r.iteration}?`, message: `${r.address}, ${r.date_text}. If it’s your latest, the next report will be built from the one before it.`, action: "Delete report" }))) return;
                  await api("DELETE", `/api/inspections/${r.id}`);
                  await reload();
                })}>×</button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
