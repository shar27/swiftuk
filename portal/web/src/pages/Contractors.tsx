import { useCallback, useEffect, useState } from "react";
import { Shell } from "../components/Shell";
import { Message } from "../components/Message";
import { api, fmtDate } from "../lib";
import { useToast } from "../toast";
import type { Contractor } from "../types";

const status = (c: Contractor) => (c.invited && !c.name ? "Invited, not signed up yet" : c.approved ? "Signed up" : "Waiting for your approval");

export default function ContractorsPage() {
  const { toast, guard } = useToast();
  const [data, setData] = useState<{ contractors: Contractor[]; urls: { contractor: string } } | null>(null);
  const load = useCallback(async () => setData(await api("GET", "/api/portal/contractors")), []);
  useEffect(() => { guard(load)(); }, [load, guard]);

  return (
    <Shell title="Contractors" sub="Who's signed up, and how complete their profile is">
      <main id="main" className="page">
        {data?.urls.contractor && <p className="sub">Contractors sign in at {data.urls.contractor}. To invite someone, give them a job and choose “Invite someone by email”.</p>}
        {data && !data.contractors.length && <p>No contractors yet.</p>}
        {data?.contractors.map((c) => (
          <section className="card" key={c.id}>
            <h3>{c.name || c.email}</h3>
            <p>{status(c)}{c.created_at ? ` · added ${fmtDate(c.created_at.slice(0, 10))}` : ""} · {c.open_jobs} open {c.open_jobs === 1 ? "job" : "jobs"}</p>
            <p><a href={`mailto:${c.email}`}>{c.email}</a>{c.phone && <> · <a href={`tel:${c.phone.replace(/\s/g, "")}`}>{c.phone}</a></>}{c.trade && ` · ${c.trade}`}</p>
            <Message name={c.name} phone={c.phone} email={c.email} emailUrl={`/api/portal/contractors/${c.id}/email`} />
            <p><strong>Profile {c.percent ?? 0}% complete</strong></p>
            <progress max={100} value={c.percent ?? 0} aria-label={`Profile of ${c.name || c.email}`} style={{ width: "100%" }} />
            {!!c.missing?.length && <p className="sub">Still needed: {c.missing.join(", ")}.</p>}
            {!c.approved && <p><button type="button" className="btn primary" onClick={guard(async () => { await api("POST", `/api/portal/contractors/${c.id}/approve`); await load(); toast(`${c.name || c.email} approved`); })}>Approve</button></p>}
          </section>
        ))}
      </main>
    </Shell>
  );
}
