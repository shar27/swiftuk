import { BASE, h, toast, api, upload, guard, fmtDate, field, confirmBox } from "./ui.js";

const root = document.getElementById("app");
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const S = { scan: null, address: "", busy: false, client: undefined, date: undefined, iter: undefined };
const holder = h("div", {}), history = h("div", {});

function shell() {
  root.replaceChildren(
    h("a", { class: "skip", href: "#main" }, "Skip to content"),
    h("div", { class: "bar" }, h("h1", {}, "Inspection reports"), h("span", { class: "grow" }),
      h("a", { class: "btn", href: BASE + "/" }, "Job board"), h("a", { class: "btn", href: BASE + "/accounting" }, "Accounting"), ...(BASE ? [h("a", { class: "btn", href: "/" }, "Website")] : []), 
      h("button", { class: "btn", onclick: guard(async () => { await api("POST", "/api/logout"); location.replace(BASE + "/login"); }) }, "Sign out")),
    h("main", { id: "main", class: "accmain", tabindex: "-1" },
      h("h2", { class: "pagehead" }, "New report", h("small", {}, "Upload the PDF from the inspection app and get the Word report back")), holder,
      h("h2", { class: "pagehead" }, "Past reports"), history));
}

/* ---------- step 1: choose the PDF ---------- */
function drawStart(message) {
  const file = h("input", { id: "pdf-file", type: "file", accept: "application/pdf,.pdf", onchange: guard(async (e) => { const f = e.target.files[0]; if (f) await readPdf(f); }) });
  const drop = h("div", { class: "drop", ondragover: (e) => { e.preventDefault(); drop.classList.add("over"); }, ondragleave: () => drop.classList.remove("over"),
    ondrop: guard(async (e) => { e.preventDefault(); drop.classList.remove("over"); const f = e.dataTransfer.files[0]; if (f) await readPdf(f); }) },
    h("p", {}, h("b", {}, "Drop the PDF here"), " or choose it:"), field("pdf-file", "Inspection report (PDF)", file),
    message && h("p", { class: "err", role: "alert" }, message));
  holder.replaceChildren(drop);
}
async function readPdf(f) {
  if (!/\.pdf$/i.test(f.name) && f.type !== "application/pdf") throw new Error("That isn’t a PDF.");
  S.file = f;
  holder.replaceChildren(h("p", { class: "muted", role: "status" }, `Reading ${f.name}…`));
  try { S.scan = await upload("/api/inspections/inspect", f, "application/pdf"); S.address = S.scan.address || ""; drawReview(); }
  catch (e) { drawStart(e.message); }
}

/* ---------- step 2: check and create ---------- */
function drawReview() {
  const s = S.scan, same = s.knownAddresses.find((k) => k.address.toLowerCase().replace(/[^a-z0-9]/g, "") === S.address.toLowerCase().replace(/[^a-z0-9]/g, ""));
  const newProperty = !!S.address && !same;
  const date = h("input", { id: "r-date", type: "date", value: S.date ?? (s.createdIso || s.dateIso || "") }), iter = h("input", { id: "r-iter", type: "number", min: 1, step: 1, value: String(S.iter ?? (same ? same.iteration + 1 : 1)) });
  const addr = h("input", { id: "r-addr", list: "r-known", value: S.address, autocomplete: "off", onchange: (e) => { S.address = e.target.value.trim(); S.date = date.value; S.iter = undefined; drawReview(); } });
  const known = h("datalist", { id: "r-known" }, s.knownAddresses.map((k) => h("option", { value: k.address })));
  const cl = s.client || { name: "", email: "", phone: "" };
  const cName = h("input", { id: "c-name", value: S.client?.name ?? cl.name }), cEmail = h("input", { id: "c-email", type: "email", value: S.client?.email ?? cl.email }), cPhone = h("input", { id: "c-phone", type: "tel", value: S.client?.phone ?? cl.phone });
  const create = h("button", { class: "btn primary", type: "button", disabled: !S.address || !s.hasTemplate, onclick: guard(async (e) => {
    e.target.disabled = true; e.target.textContent = "Creating…";
    try {
      const r = (await api("POST", "/api/inspections/generate", { token: s.token, address: S.address, date_iso: date.value, iteration: Number(iter.value), client: { name: cName.value, email: cEmail.value, phone: cPhone.value } })).report;
      toast(`Created iteration ${r.iteration}`); location.href = `${BASE}/api/inspections/${r.id}/download`;
      S.scan = null; S.client = undefined; S.date = undefined; S.iter = undefined; drawStart(); await loadHistory();
    } finally { e.target.disabled = false; e.target.textContent = "Create Word report"; }
  }) }, "Create Word report");
  const lf = s.layoutFrom;
  holder.replaceChildren(h("div", { class: "card" },
    h("div", { class: "grid2" }, h("div", {}, field("r-addr", "Property address", addr), known, !s.address && h("p", { class: "hint" }, "I couldn’t read the address from the cover page, so type it here.")),
      h("div", {}, h("p", { class: "hint" }, `${s.photos.length} photos found${s.createdIso ? " · PDF received " + s.createdIso.split("-").reverse().join("/") : ""}${s.dateText ? " · cover date: " + s.dateText : ""}${s.preparedFor ? " · prepared for " + s.preparedFor : ""}`))),
    s.warnings.map((w) => h("div", { class: "banner" }, w)),
    !s.hasTemplate ? templateBox() : h("div", {},
      h("p", {}, same ? `Based on your last report for this address: iteration ${same.iteration}. Everything stays the same except the photos, the date and the iteration number.`
        : S.address ? `New property. I’ll use the layout of your latest report (${lf.address}, iteration ${lf.iteration}) with this address, and start at iteration 1.` : "Enter the property address to continue."),
      newProperty && h("div", { class: "banner" }, "Check the client details below. They are copied from your last report, so change them if this report is for a different client."),
      newProperty && h("div", { class: "grid3" }, field("c-name", "Client name", cName), field("c-email", "Client email", cEmail), field("c-phone", "Client phone", cPhone)),
      h("div", { class: "grid3" }, field("r-date", "Report date", date), field("r-iter", "Iteration", iter)), h("div", { class: "foot" }, create, h("button", { class: "btn", type: "button", onclick: () => { S.scan = null; drawStart(); } }, "Start again"))),
    h("h3", {}, "Check the photos are under the right headings"),
    h("div", { class: "thumbs" }, s.photos.map((p) => h("figure", {}, h("img", { src: p.thumb, alt: `Photo ${p.n}${p.caption ? ": " + p.caption : ""}`, width: p.width > p.height ? 160 : 120, height: p.width > p.height ? 120 : 160 }), h("figcaption", {}, h("b", {}, p.n + ". "), p.caption || "(no heading found)"))))));
  if (newProperty) for (const el of [cName, cEmail, cPhone]) el.addEventListener("input", () => { S.client = { name: cName.value, email: cEmail.value, phone: cPhone.value }; });
}
function templateBox() {
  const f = h("input", { id: "tpl-file", type: "file", accept: ".docx", onchange: guard(async (e) => {
    const file = e.target.files[0]; if (!file) return;
    const r = await upload("/api/inspections/template", file, DOCX);
    toast(`Saved as the starting point: ${r.address}, iteration ${r.iteration}`);
    await readPdf(S.file);                       // read the PDF again, now that there is a report to copy: fills in headings and the iteration
  }) });
  return h("div", { class: "card" }, h("h3", {}, "First time for this property"),
    h("p", {}, "I need your most recent Word report for it as the model to copy (with your header, logo and client details). Upload it once, and after that each new report is built from the last."), field("tpl-file", "Previous Word report (.docx)", f));
}

/* ---------- history ---------- */
async function loadHistory() {
  const { reports } = await api("GET", "/api/inspections");
  if (!reports.length) return history.replaceChildren(h("div", { class: "empty" }, h("b", {}, "No reports yet"), "Upload a PDF above to create the first one."));
  history.replaceChildren(h("div", { class: "tablewrap" }, h("table", {}, h("thead", {}, h("tr", {}, ["Property", "Iteration", "Date", "Created", "", ""].map((t, i) => h("th", { scope: "col", class: i === 1 ? "n" : "" }, t || h("span", { class: "sr" }, "Actions"))))),
    h("tbody", {}, reports.map((r) => h("tr", {}, h("th", { scope: "row" }, r.address), h("td", { class: "n" }, String(r.iteration)), h("td", {}, r.date_text), h("td", {}, fmtDate(r.created_at.slice(0, 10)) + (r.source === "imported" ? " (uploaded)" : "")),
      h("td", {}, h("a", { class: "btn", href: `${BASE}/api/inspections/${r.id}/download`, download: r.filename }, "Download")),
      h("td", {}, h("button", { class: "x", "aria-label": `Delete iteration ${r.iteration} for ${r.address}`, onclick: guard(async () => { if (!(await confirmBox({ title: `Delete iteration ${r.iteration}?`, message: `${r.address}, ${r.date_text}. If it’s your latest, the next report will be built from the one before it.`, action: "Delete report" }))) return; await api("DELETE", `/api/inspections/${r.id}`); await loadHistory(); }) }, "×"))))))));
}

(async () => {
  try {
    const me = await api("GET", "/api/me"); if (!me.authenticated) return location.replace(BASE + "/login");
    document.title = "Inspection reports"; shell(); drawStart(); await loadHistory();
  } catch (e) { root.replaceChildren(h("p", { class: "err" }, e.message)); }
})();
