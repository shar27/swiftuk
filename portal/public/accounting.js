import { BASE, h, toast, api, guard, money, parsePounds, poundsText, todayIso, fmtDate, modal, confirmBox, field } from "./ui.js";

const S = { settings: {}, categories: [], invoices: [], jobs: [], user: "", tab: "overview", txFilter: null };
const root = document.getElementById("app");
const TABS = [["overview", "Overview"], ["invoices", "Invoices"], ["transactions", "Transactions"], ["reports", "Reports"], ["settings", "Settings"]];
const STATE_LABEL = { draft: "Draft", due: "Awaiting payment", part_paid: "Part paid", overdue: "Overdue", paid: "Paid", void: "Void" };
const vatOn = () => S.settings.vat_registered === "1";
const chip = (state) => h("span", { class: `chip st-${state}` }, STATE_LABEL[state] || state);
const iso = (d) => d.toLocaleDateString("en-CA");

/* ---------- financial-year and range helpers ---------- */
function fyRange(offset = 0) {
  const [m, d] = (S.settings.year_end || "03-31").split("-").map(Number);
  const t = new Date(); t.setHours(0, 0, 0, 0);
  const end = new Date(t.getFullYear(), m - 1, d);
  if (end < t) end.setFullYear(end.getFullYear() + 1);
  end.setFullYear(end.getFullYear() + offset);
  const start = new Date(end); start.setFullYear(start.getFullYear() - 1); start.setDate(start.getDate() + 1);
  return [iso(start), iso(end)];
}
function presetRange(p) {
  const t = new Date();
  if (p === "fy") return fyRange(0);
  if (p === "lastfy") return fyRange(-1);
  if (p === "month") return [iso(new Date(t.getFullYear(), t.getMonth(), 1)), iso(new Date(t.getFullYear(), t.getMonth() + 1, 0))];
  if (p === "lastmonth") return [iso(new Date(t.getFullYear(), t.getMonth() - 1, 1)), iso(new Date(t.getFullYear(), t.getMonth(), 0))];
  if (p === "3m") return [iso(new Date(t.getFullYear(), t.getMonth() - 2, 1)), iso(new Date(t.getFullYear(), t.getMonth() + 1, 0))];
  return null;
}
const PRESETS = [["fy", "This financial year"], ["lastfy", "Last financial year"], ["month", "This month"], ["lastmonth", "Last month"], ["3m", "Last 3 months"], ["custom", "Custom dates"]];

/* ---------- shell ---------- */
function shell(view) {
  root.replaceChildren(
    h("a", { class: "skip", href: "#view" }, "Skip to content"),
    h("div", { class: "bar" }, h("h1", {}, "Accounting"),
      h("nav", { "aria-label": "Accounting sections", class: "tabs" }, TABS.map(([id, label]) => h("a", { href: "#" + id, "aria-current": S.tab === id ? "page" : null }, label))),
      h("span", { class: "grow" }), h("a", { class: "btn", href: BASE + "/inspections" }, "Inspections"), h("a", { class: "btn", href: BASE + "/" }, "Job board"), ...(BASE ? [h("a", { class: "btn", href: "/" }, "Website")] : []), 
      h("button", { class: "btn", onclick: guard(async () => { await api("POST", "/api/logout"); location.replace(BASE + "/login"); }) }, "Sign out")),
    h("main", { id: "view", class: "accmain", tabindex: "-1" }, view));
}

async function loadAll() {
  const [meta, inv, board] = await Promise.all([api("GET", "/api/acc/meta"), api("GET", "/api/acc/invoices"), api("GET", "/api/board")]);
  S.settings = meta.settings; S.categories = meta.categories; S.invoices = inv.invoices; S.jobs = board.jobs;
}
async function refreshInvoices() { S.invoices = (await api("GET", "/api/acc/invoices")).invoices; }

async function route() {
  const id = location.hash.slice(1);
  S.tab = TABS.some(([t]) => t === id) ? id : "overview";
  document.title = `${TABS.find(([t]) => t === S.tab)[1]} | Accounting`;
  const view = h("div", {}, h("p", { class: "muted" }, "Loading…"));
  shell(view);
  try {
    const content = await ({ overview: viewOverview, invoices: viewInvoices, transactions: viewTransactions, reports: viewReports, settings: viewSettings }[S.tab])();
    document.getElementById("view").replaceChildren(content);
    if (document.activeElement === document.body || !document.getElementById("view").contains(document.activeElement)) document.getElementById("view").focus({ preventScroll: true });
  } catch (e) { document.getElementById("view").replaceChildren(h("p", { class: "err" }, e.message)); }
}
const rerender = () => route();

/* ---------- Overview ---------- */
async function viewOverview() {
  const [from, to] = fyRange(0), { report: r } = await api("GET", `/api/acc/report?from=${from}&to=${to}`);
  const overdue = S.invoices.filter((i) => i.state === "overdue");
  const stat = (label, value, sub, cls = "") => h("div", { class: "stat " + cls }, h("small", {}, label), h("b", {}, value), sub && h("span", {}, sub));
  const needsSetup = !S.settings.business_name || !S.settings.business_address;
  return h("div", {},
    h("h2", { class: "pagehead" }, "Overview", h("small", {}, `Financial year ${fmtDate(from)} to ${fmtDate(to)}`)),
    needsSetup && h("div", { class: "banner" }, "Add your business name and address in ", h("a", { href: "#settings" }, "Settings"), " before you issue your first invoice. They must appear on every invoice."),
    h("div", { class: "stats" },
      stat("Owed to you", money(r.owed.total), `${r.owed.count} unpaid invoice${r.owed.count === 1 ? "" : "s"}`),
      stat("Overdue", money(r.owed.overdue), overdue.length ? `${overdue.length} invoice${overdue.length === 1 ? "" : "s"}` : "Nothing overdue", r.owed.overdue ? "bad" : ""),
      stat("Income this year", money(r.income.total), "Before VAT"),
      stat("Expenses this year", money(r.expenses.total), "Before VAT"),
      stat("Profit so far", money(r.profit), r.profit > 0 ? `Tax set-aside estimate ${money(r.corporation_tax_estimate)}` : "", r.profit < 0 ? "bad" : "")),
    r.uncategorised.count > 0 && h("div", { class: "banner" }, `${r.uncategorised.count} bank transaction${r.uncategorised.count === 1 ? " needs" : "s need"} a category. `, h("a", { href: "#transactions", onclick: () => { S.txFilter = { uncategorised: true }; } }, "Sort them out"), " so your profit figure is right."),
    h("div", { class: "actions" }, h("button", { class: "btn primary", onclick: () => openInvoice(null) }, "+ New invoice"), h("button", { class: "btn", onclick: () => openAddTx() }, "+ Add transaction"), h("button", { class: "btn", onclick: () => openImport() }, "Import bank CSV")),
    overdue.length > 0 && h("section", { class: "card" }, h("h3", {}, "Overdue invoices"), invoiceTable(overdue)));
}

/* ---------- Invoices ---------- */
function invoiceTable(list) {
  if (!list.length) return h("div", { class: "empty" }, h("b", {}, "No invoices here"), "Create one with “New invoice”.");
  return h("div", { class: "tablewrap" }, h("table", {},
    h("thead", {}, h("tr", {}, ["Number", "Customer", "Date", "Due", "Total", "Balance", "Status"].map((t, i) => h("th", { scope: "col", class: i >= 4 && i < 6 ? "n" : "" }, t)))),
    h("tbody", {}, list.map((i) => h("tr", {},
      h("th", { scope: "row" }, h("button", { class: "link", onclick: () => openInvoice(i.id) }, i.number || "Draft")),
      h("td", {}, i.customer_name), h("td", {}, fmtDate(i.issue_date)), h("td", {}, fmtDate(i.due_date)),
      h("td", { class: "n" }, money(i.total_pence)), h("td", { class: "n" }, i.status === "issued" ? money(i.balance_pence) : ""), h("td", {}, chip(i.state)))))));
}
async function viewInvoices() {
  await refreshInvoices();
  let filter = "all";
  const holder = h("div", {});
  const draw = () => holder.replaceChildren(invoiceTable(S.invoices.filter((i) => filter === "all" || (filter === "open" ? ["due", "part_paid", "overdue"].includes(i.state) : i.state === filter))));
  const sel = h("select", { id: "inv-filter", onchange: (e) => { filter = e.target.value; draw(); } },
    [["all", "All invoices"], ["open", "Unpaid"], ["overdue", "Overdue"], ["paid", "Paid"], ["draft", "Drafts"], ["void", "Void"]].map(([v, l]) => h("option", { value: v }, l)));
  draw();
  return h("div", {}, h("h2", { class: "pagehead" }, "Invoices"),
    h("div", { class: "toolbar" }, field("inv-filter", "Show", sel), h("span", { class: "grow" }),
      h("a", { class: "btn", href: BASE + "/api/acc/export/invoices", download: "invoices.csv" }, "Export CSV"), h("button", { class: "btn primary", onclick: () => openInvoice(null) }, "+ New invoice")), holder);
}

const blankLine = () => ({ description: "", qty: 1, unit_pence: 0 });
async function openInvoice(id, preset = {}) {
  let inv = null;
  if (id) inv = (await api("GET", `/api/acc/invoices/${id}`)).invoice;
  const body = h("div", {});
  const m = modal({ title: inv ? (inv.number || "Draft invoice") : "New invoice", body, wide: true, onclose: () => { if (S.tab === "invoices" || S.tab === "overview") rerender(); } });
  const show = (i) => { inv = i; m.el.querySelector("#dlg-title").textContent = i?.number || (i ? "Draft invoice" : "New invoice"); (i && i.status !== "draft" ? renderView : renderEdit)(); };

  function renderEdit() {
    const lines = (inv?.lines?.length ? inv.lines : [blankLine()]).map((l) => ({ ...l }));
    const jobSel = h("select", { id: "iv-job", onchange: (e) => { const j = S.jobs.find((x) => String(x.id) === e.target.value); if (j) { if (!name.value) name.value = j.customer_name || ""; if (!email.value) email.value = j.customer_email || ""; if (!addr.value) addr.value = j.address || ""; } } },
      h("option", { value: "" }, "None"), S.jobs.map((j) => h("option", { value: j.id, selected: inv?.job_id === j.id || preset.job_id === j.id }, `${j.title}${j.customer_name ? " (" + j.customer_name + ")" : ""}`)));
    const name = h("input", { id: "iv-name", value: inv?.customer_name || preset.customer_name || "", required: true, autocomplete: "off" });
    const email = h("input", { id: "iv-email", type: "email", value: inv?.customer_email || preset.customer_email || "", placeholder: "name@example.com" });
    const addr = h("textarea", { id: "iv-addr", rows: 3 }, inv?.customer_address || preset.customer_address || "");
    const date = h("input", { id: "iv-date", type: "date", value: inv?.issue_date || todayIso() });
    const due = h("input", { id: "iv-due", type: "date", value: inv?.due_date || "" });
    const vat = vatOn() ? h("select", { id: "iv-vat", onchange: totalsRow }, [20, 5, 0].map((r) => h("option", { value: r, selected: (inv?.vat_rate ?? 20) === r }, `${r}%`))) : null;
    const notes = h("textarea", { id: "iv-notes", rows: 2 }, inv?.notes || "");
    const linesBox = h("div", { class: "lines" }), sums = h("div", { class: "sums", "aria-live": "polite" });
    const net = () => lines.reduce((a, l) => a + Math.round((Number(l.qty) || 0) * (l.unit_pence || 0)), 0);
    function totalsRow() { const n = net(), r = vat ? Number(vat.value) : 0, v = Math.round(n * r / 100); sums.replaceChildren(h("div", {}, "Subtotal ", h("b", {}, money(n))), r ? h("div", {}, `VAT ${r}% `, h("b", {}, money(v))) : null, h("div", { class: "tot" }, "Total ", h("b", {}, money(n + v)))); }
    function drawLines() {
      linesBox.replaceChildren(h("div", { class: "lhead", "aria-hidden": "true" }, h("span", {}, "Description"), h("span", {}, "Qty"), h("span", {}, "Price"), h("span", {}, "Amount"), h("span", {})),
        ...lines.map((l, i) => {
          const amt = h("span", { class: "n lamt" }, money(Math.round((Number(l.qty) || 0) * (l.unit_pence || 0))));
          const upd = () => { amt.textContent = money(Math.round((Number(l.qty) || 0) * (l.unit_pence || 0))); totalsRow(); };
          return h("div", { class: "line" },
            h("input", { "aria-label": `Line ${i + 1} description`, value: l.description, placeholder: "e.g. Replace kitchen tap", oninput: (e) => (l.description = e.target.value) }),
            h("input", { "aria-label": `Line ${i + 1} quantity`, inputmode: "decimal", value: l.qty, oninput: (e) => { l.qty = e.target.value; upd(); } }),
            h("input", { "aria-label": `Line ${i + 1} price each in pounds`, inputmode: "decimal", value: l.unit_pence ? poundsText(l.unit_pence) : "", placeholder: "0.00", oninput: (e) => { const p = parsePounds(e.target.value); l.unit_pence = Number.isNaN(p) ? 0 : p; upd(); } }),
            amt, h("button", { type: "button", class: "x", "aria-label": `Remove line ${i + 1}`, onclick: () => { if (lines.length > 1) { lines.splice(i, 1); drawLines(); } else { lines[0] = blankLine(); drawLines(); } } }, "×"));
        }), h("button", { type: "button", class: "link", onclick: () => { lines.push(blankLine()); drawLines(); linesBox.querySelectorAll(".line")[lines.length - 1].querySelector("input").focus(); } }, "+ Add line"));
      totalsRow();
    }
    drawLines();
    const collect = () => ({ job_id: jobSel.value || null, customer_name: name.value, customer_email: email.value, customer_address: addr.value, issue_date: date.value, due_date: due.value, vat_rate: vat ? Number(vat.value) : 0, notes: notes.value,
      lines: lines.filter((l) => l.description.trim() || l.unit_pence).map((l) => ({ description: l.description, qty: Number(l.qty), unit_pence: l.unit_pence })) });
    const save = async () => { const b = collect(); const r = inv ? await api("PATCH", `/api/acc/invoices/${inv.id}`, b) : await api("POST", "/api/acc/invoices", b); inv = r.invoice; return inv; };
    const buttons = h("div", { class: "foot" },
      inv && h("button", { class: "btn danger", type: "button", onclick: guard(async () => { if (!(await confirmBox({ title: "Delete this draft?", message: "The draft is removed. Nothing has been sent to the customer.", action: "Delete draft" }))) return; await api("DELETE", `/api/acc/invoices/${inv.id}`); toast("Draft deleted"); m.close(); }) }, "Delete draft"),
      h("span", { class: "grow" }),
      h("button", { class: "btn", type: "button", onclick: guard(async () => { await save(); toast("Draft saved"); }) }, "Save draft"),
      h("button", { class: "btn", type: "button", onclick: guard(async () => { const i = await save(); window.open(`${BASE}/i/${i.token}`, "_blank", "noopener"); }) }, "Preview"),
      h("button", { class: "btn", type: "button", onclick: guard(async () => { const i = await save(); const r = await api("POST", `/api/acc/invoices/${i.id}/issue`); toast(`Issued ${r.invoice.number}`); show(r.invoice); }) }, "Issue"),
      h("button", { class: "btn primary", type: "button", onclick: guard(async () => { if (!email.value.trim()) { email.focus(); throw new Error("Add the customer’s email to send it, or use Issue to just number it"); } const i = await save(); const r = await api("POST", `/api/acc/invoices/${i.id}/send`); reportEmail(r); show(r.invoice); }) }, "Issue & email"));
    body.replaceChildren(
      !vatOn() && h("p", { class: "hint" }, "VAT is off because you’re not marked as VAT registered in Settings."),
      h("div", { class: "grid2" }, field("iv-name", "Customer name", name), field("iv-email", "Customer email", email), field("iv-addr", "Customer address", addr), h("div", {}, field("iv-job", "Linked job (optional)", jobSel), field("iv-date", "Invoice date", date), field("iv-due", "Due date", due, `Blank means ${S.settings.payment_terms_days} days after the invoice date`))),
      vat && field("iv-vat", "VAT rate", vat), h("h3", {}, "Items"), linesBox, sums, field("iv-notes", "Notes shown on the invoice", notes), buttons);
    name.focus();
  }

  function renderView() {
    const pays = inv.payments || [];
    const date = h("input", { id: "pay-date", type: "date", value: todayIso() }), amt = h("input", { id: "pay-amt", inputmode: "decimal", value: poundsText(inv.balance_pence) });
    const method = h("select", { id: "pay-method" }, ["Bank transfer", "Card", "Cash", "Cheque"].map((x) => h("option", {}, x)));
    const rows = inv.lines.map((l) => h("tr", {}, h("td", {}, l.description), h("td", { class: "n" }, String(+l.qty)), h("td", { class: "n" }, money(l.unit_pence)), h("td", { class: "n" }, money(Math.round(l.qty * l.unit_pence)))));
    body.replaceChildren(
      h("div", { class: "viewhead" }, chip(inv.state), h("span", {}, `${inv.customer_name}${inv.customer_email ? " · " + inv.customer_email : ""}`), h("span", {}, `Issued ${fmtDate(inv.issue_date)} · Due ${fmtDate(inv.due_date)}`)),
      h("div", { class: "tablewrap" }, h("table", {}, h("thead", {}, h("tr", {}, ["Item", "Qty", "Price", "Amount"].map((t, i) => h("th", { scope: "col", class: i ? "n" : "" }, t)))), h("tbody", {}, rows))),
      h("div", { class: "sums" }, h("div", {}, "Subtotal ", h("b", {}, money(inv.net_pence))), inv.vat_rate ? h("div", {}, `VAT ${inv.vat_rate}% `, h("b", {}, money(inv.vat_pence))) : null, h("div", { class: "tot" }, "Total ", h("b", {}, money(inv.total_pence))),
        h("div", {}, "Paid ", h("b", {}, money(inv.paid_pence))), h("div", { class: "tot" }, "Balance ", h("b", {}, money(inv.balance_pence)))),
      pays.length > 0 && h("div", {}, h("h3", {}, "Payments"), h("ul", { class: "plain" }, pays.map((p) => h("li", {}, `${fmtDate(p.date)}: ${money(p.amount_pence)}`)))),
      inv.status === "issued" && inv.balance_pence > 0 && h("div", { class: "card" }, h("h3", {}, "Record a payment"),
        h("div", { class: "grid3" }, field("pay-date", "Date received", date), field("pay-amt", "Amount (£)", amt), field("pay-method", "Method", method)),
        h("button", { class: "btn primary", type: "button", onclick: guard(async () => { const p = parsePounds(amt.value); if (!(p > 0)) throw new Error("Enter the amount received"); const r = await api("POST", `/api/acc/invoices/${inv.id}/payments`, { date: date.value, amount_pence: p, method: method.value }); toast("Payment recorded"); show(r.invoice); }) }, "Record payment")),
      h("div", { class: "foot" },
        inv.status === "issued" && h("button", { class: "btn danger", type: "button", onclick: guard(async () => { if (!(await confirmBox({ title: `Void ${inv.number}?`, message: "The invoice stays on record as void, and its number is never reused. This can’t be undone.", action: "Void invoice" }))) return; const r = await api("POST", `/api/acc/invoices/${inv.id}/void`); toast(`${inv.number} voided`); show(r.invoice); }) }, "Void invoice"),
        h("span", { class: "grow" }),
        h("a", { class: "btn", href: `${BASE}/i/${inv.token}`, target: "_blank", rel: "noopener" }, "Open / print"),
        h("button", { class: "btn", type: "button", onclick: guard(async () => { await navigator.clipboard.writeText(inv.link); toast("Link copied"); }) }, "Copy customer link"),
        inv.status === "issued" && h("button", { class: "btn primary", type: "button", onclick: guard(async () => { const r = await api("POST", `/api/acc/invoices/${inv.id}/send`); reportEmail(r); show(r.invoice); }) }, inv.customer_email ? "Email to customer" : "Email (add address first)")));
  }
  show(inv);
}
function reportEmail(r) {
  const e = r.email;
  if (e.ok) toast(`${r.invoice.number} emailed to ${r.invoice.customer_email}`);
  else if (e.status === "skipped") toast(`${r.invoice.number} issued, but the email wasn’t sent: ${e.detail}`, true);
  else toast(`${r.invoice.number} issued, but the email failed: ${e.detail}`, true);
}

/* ---------- Transactions ---------- */
function catSelect(value, onchange, { includeBlank = true } = {}) {
  const groups = { income: "Money in", expense: "Money out (expenses)", other: "Not profit or loss" };
  return h("select", { onchange }, includeBlank && h("option", { value: "" }, "Choose category…"),
    Object.entries(groups).map(([k, label]) => h("optgroup", { label }, S.categories.filter((c) => c.kind === k).map((c) => h("option", { value: c.id, selected: c.id === value }, c.label)))));
}
async function viewTransactions() {
  await refreshInvoices();
  const [fy0, fy1] = fyRange(0);
  const f = S.txFilter || {}; S.txFilter = null;
  const st = { from: f.from || fy0, to: f.to || fy1, unc: !!f.uncategorised };
  const holder = h("div", {});
  const open = () => S.invoices.filter((i) => i.status === "issued");
  async function load() {
    const { transactions } = await api("GET", `/api/acc/transactions?from=${st.from}&to=${st.to}${st.unc ? "&uncategorised=1" : ""}`);
    if (!transactions.length) return holder.replaceChildren(h("div", { class: "empty" }, h("b", {}, st.unc ? "Nothing needs attention" : "No transactions in this period"), st.unc ? "Every bank line has a category." : "Import your bank statement CSV, or add one by hand."));
    holder.replaceChildren(h("div", { class: "tablewrap" }, h("table", { class: "tx" },
      h("thead", {}, h("tr", {}, ["Date", "Description", "Amount", "Category", vatOn() ? "VAT in amount" : null, "Matched invoice", ""].map((t, i) => t === null ? null : h("th", { scope: "col", class: i === 2 ? "n" : "" }, t || h("span", { class: "sr" }, "Delete"))))),
      h("tbody", {}, transactions.map((t) => {
        const upd = (patch) => guard(async () => { await api("PATCH", `/api/acc/transactions/${t.id}`, patch); await refreshInvoices(); await load(); })();
        const matched = t.invoice_id ? S.invoices.find((i) => i.id === t.invoice_id) : null;
        const matchSel = t.amount_pence > 0 ? h("select", { "aria-label": `Match “${t.description}” to an invoice`, onchange: (e) => upd({ invoice_id: e.target.value || null }) },
          h("option", { value: "" }, "Not an invoice"), open().filter((i) => i.id === t.invoice_id || i.balance_pence > 0).map((i) => h("option", { value: i.id, selected: i.id === t.invoice_id }, `${i.number} · ${i.customer_name} · ${money(i.balance_pence)} due`))) : null;
        const vat = vatOn() && t.amount_pence < 0 ? h("input", { class: "vatin", "aria-label": `VAT included in “${t.description}”`, inputmode: "decimal", value: t.vat_pence ? poundsText(t.vat_pence) : "", placeholder: "0.00", onchange: (e) => { const p = e.target.value.trim() ? parsePounds(e.target.value) : 0; if (Number.isNaN(p)) return toast("Enter VAT as an amount like 12.50", true); upd({ vat_pence: p }); } }) : null;
        return h("tr", { class: !t.category && !t.invoice_id ? "attn" : "" },
          h("td", {}, fmtDate(t.date)), h("td", { class: "desc" }, t.description || h("i", {}, "(no description)")),
          h("td", { class: "n " + (t.amount_pence > 0 ? "in" : "out") }, (t.amount_pence > 0 ? "+" : "") + money(t.amount_pence)),
          h("td", {}, matched ? h("span", {}, "Sales") : catSelect(t.category, (e) => upd({ category: e.target.value }))),
          vatOn() ? h("td", {}, vat) : null, h("td", {}, matchSel),
          h("td", {}, h("button", { class: "x", "aria-label": `Delete “${t.description}”`, onclick: guard(async () => { if (!(await confirmBox({ title: "Delete this transaction?", message: `${fmtDate(t.date)}, ${money(t.amount_pence)}, ${t.description || "no description"}.${t.invoice_id ? " The invoice it was matched to will show as unpaid again." : ""}`, action: "Delete transaction" }))) return; await api("DELETE", `/api/acc/transactions/${t.id}`); await refreshInvoices(); await load(); }) }, "×")));
      })))));
  }
  const from = h("input", { id: "tx-from", type: "date", value: st.from, onchange: (e) => { st.from = e.target.value; guard(load)(); } });
  const to = h("input", { id: "tx-to", type: "date", value: st.to, onchange: (e) => { st.to = e.target.value; guard(load)(); } });
  const unc = h("input", { id: "tx-unc", type: "checkbox", checked: st.unc, onchange: (e) => { st.unc = e.target.checked; guard(load)(); } });
  await load();
  return h("div", {}, h("h2", { class: "pagehead" }, "Transactions", h("small", {}, "Bank lines, payments and expenses")),
    h("div", { class: "toolbar" }, field("tx-from", "From", from), field("tx-to", "To", to), h("div", { class: "fld chk" }, unc, h("label", { for: "tx-unc" }, "Only ones that need a category")), h("span", { class: "grow" }),
      h("button", { class: "btn", onclick: () => openImport() }, "Import bank CSV"), h("button", { class: "btn", onclick: () => openAddTx() }, "+ Add"),
      h("a", { class: "btn", href: `${BASE}/api/acc/export/transactions?from=${st.from}&to=${st.to}`, download: "transactions.csv" }, "Export CSV")), holder);
}

function openAddTx() {
  const dir = h("select", { id: "t-dir" }, h("option", { value: "out" }, "Money out (an expense)"), h("option", { value: "in" }, "Money in"));
  const date = h("input", { id: "t-date", type: "date", value: todayIso() }), desc = h("input", { id: "t-desc", placeholder: "e.g. Screwfix, taps and fittings" }), amt = h("input", { id: "t-amt", inputmode: "decimal", placeholder: "0.00" });
  const cat = catSelect("", () => {}); cat.id = "t-cat"; const vat = h("input", { id: "t-vat", inputmode: "decimal", placeholder: "0.00" });
  const m = modal({ title: "Add a transaction", body: h("div", {}, h("div", { class: "grid2" }, field("t-date", "Date", date), field("t-dir", "Type", dir), field("t-desc", "Description", desc), field("t-amt", "Amount (£)", amt), field("t-cat", "Category", cat), vatOn() && field("t-vat", "VAT included (£)", vat, "From the receipt. Leave blank if none.")),
    h("div", { class: "foot" }, h("span", { class: "grow" }), h("button", { class: "btn primary", onclick: guard(async () => {
      let p = parsePounds(amt.value); if (!(p > 0)) throw new Error("Enter the amount as a positive number, like 24.50");
      const v = vat.value.trim() ? parsePounds(vat.value) : 0; if (Number.isNaN(v)) throw new Error("Enter VAT as an amount like 4.08");
      await api("POST", "/api/acc/transactions", { date: date.value, description: desc.value, amount_pence: dir.value === "out" ? -p : p, category: cat.value, vat_pence: dir.value === "out" ? v : 0 });
      toast("Transaction added"); m.close(); rerender(); }) }, "Add transaction"))) });
  date.focus();
}

/* ---------- bank CSV import ---------- */
function parseCsv(text) {
  const rows = []; let row = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); if (row.some((x) => x.trim())) rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  row.push(cell); if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}
function parseDate(s) {
  s = String(s).trim().replace(/^\uFEFF/, "");
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s); if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/.exec(s);           // UK banks: day first
  if (m) { const y = m[3].length === 2 ? "20" + m[3] : m[3]; return `${y}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`; }
  const t = Date.parse(s + " UTC"); return Number.isNaN(t) ? null : new Date(t).toISOString().slice(0, 10);
}
function parseAmount(s) {
  let t = String(s ?? "").trim(); if (!t) return null;
  const neg = /^\(.*\)$/.test(t) || t.startsWith("-"); t = t.replace(/[()£,\s-]/g, "");
  const p = parsePounds(t); return Number.isNaN(p) ? null : (neg ? -p : p);
}
function openImport() {
  let rows = [], head = [];
  const file = h("input", { id: "imp-file", type: "file", accept: ".csv,text/csv" });
  const mapBox = h("div", {}), out = h("div", { "aria-live": "polite" });
  const colSel = (id, label, guess, optional = true) => field(id, label, h("select", { id }, optional && h("option", { value: "-1" }, "(none)"), head.map((c, i) => h("option", { value: i, selected: i === guess }, c || `Column ${i + 1}`))));
  const find = (...names) => head.findIndex((c) => names.some((n) => c.toLowerCase().includes(n)));
  function build() {
    const sel = (id) => Number(document.getElementById(id).value);
    const items = [], bad = [];
    rows.forEach((r, i) => {
      const date = parseDate(r[sel("m-date")]), desc = (r[sel("m-desc")] || "").trim();
      let amt = sel("m-amt") >= 0 ? parseAmount(r[sel("m-amt")]) : null;
      if (amt == null && (sel("m-in") >= 0 || sel("m-out") >= 0)) { const a = sel("m-in") >= 0 ? parseAmount(r[sel("m-in")]) : null, b = sel("m-out") >= 0 ? parseAmount(r[sel("m-out")]) : null; amt = (a || 0) - Math.abs(b || 0); if (!amt) amt = null; }
      if (!date || amt == null || amt === 0) bad.push(i + 2); else items.push({ date, description: desc, amount_pence: amt });
    });
    const inn = items.filter((x) => x.amount_pence > 0).reduce((a, x) => a + x.amount_pence, 0), outt = items.filter((x) => x.amount_pence < 0).reduce((a, x) => a - x.amount_pence, 0);
    out.replaceChildren(h("p", {}, h("b", {}, `${items.length} transactions ready`), ` · money in ${money(inn)} · money out ${money(outt)}`, bad.length ? ` · ${bad.length} row${bad.length === 1 ? "" : "s"} skipped (no usable date or amount)` : ""),
      h("p", { class: "hint" }, "Check these against your bank statement. Money in should be positive and money out negative. If it’s the wrong way round, pick the other column setup above."),
      h("div", { class: "tablewrap" }, h("table", {}, h("tbody", {}, items.slice(0, 5).map((x) => h("tr", {}, h("td", {}, fmtDate(x.date)), h("td", {}, x.description), h("td", { class: "n" }, money(x.amount_pence))))))),
      h("button", { class: "btn primary", disabled: !items.length, onclick: guard(async () => { const r = await api("POST", "/api/acc/transactions/import", { rows: items }); toast(`Imported ${r.added}${r.skipped ? `, skipped ${r.skipped} already imported` : ""}`); m.close(); rerender(); }) }, `Import ${items.length}`));
  }
  file.addEventListener("change", guard(async () => {
    const f = file.files[0]; if (!f) return; if (f.size > 1_500_000) throw new Error("That file is too big. Try a shorter date range.");
    const all = parseCsv(await f.text()); if (all.length < 2) throw new Error("That doesn’t look like a bank CSV (no rows found)");
    head = all[0].map((x) => x.trim().replace(/^\uFEFF/, "")); rows = all.slice(1);
    const d = find("date"), ds = find("description", "details", "memo", "narrative", "reference", "name"), am = find("amount", "value"), ci = find("paid in", "money in", "credit"), co = find("paid out", "money out", "debit", "withdraw");
    mapBox.replaceChildren(h("p", { class: "hint" }, `${rows.length} rows found. Tell me which column is which. Use either “Amount” (money out negative) or separate “Money in” and “Money out” columns.`),
      h("div", { class: "grid3" }, colSel("m-date", "Date", d, false), colSel("m-desc", "Description", ds), colSel("m-amt", "Amount", am), colSel("m-in", "Money in", am >= 0 ? -1 : ci), colSel("m-out", "Money out", am >= 0 ? -1 : co)));
    mapBox.querySelectorAll("select").forEach((s) => s.addEventListener("change", build)); build();
  }));
  const m = modal({ title: "Import bank transactions", wide: true, body: h("div", {}, h("p", {}, "Download a CSV from your online banking, then choose it here. Anything already imported is skipped, so overlapping files are safe."), field("imp-file", "Bank CSV file", file), mapBox, out) });
}

/* ---------- Reports ---------- */
async function viewReports() {
  const holder = h("div", {});
  const st = { preset: "fy", from: fyRange(0)[0], to: fyRange(0)[1] };
  const preset = h("select", { id: "r-preset", onchange: (e) => { st.preset = e.target.value; const r = presetRange(st.preset); if (r) { [st.from, st.to] = r; from.value = st.from; to.value = st.to; } from.disabled = to.disabled = st.preset !== "custom"; guard(run)(); } }, PRESETS.map(([v, l]) => h("option", { value: v }, l)));
  const from = h("input", { id: "r-from", type: "date", value: st.from, disabled: true, onchange: (e) => { st.from = e.target.value; guard(run)(); } });
  const to = h("input", { id: "r-to", type: "date", value: st.to, disabled: true, onchange: (e) => { st.to = e.target.value; guard(run)(); } });
  async function run() {
    const { report: r } = await api("GET", `/api/acc/report?from=${st.from}&to=${st.to}`);
    const row = (a, b, cls = "") => h("tr", { class: cls }, h("th", { scope: "row" }, a), h("td", { class: "n" }, b));
    holder.replaceChildren(
      r.uncategorised.count > 0 && h("div", { class: "banner" }, `${r.uncategorised.count} bank transaction${r.uncategorised.count === 1 ? " is" : "s are"} still uncategorised in this period, so these figures are incomplete. `, h("a", { href: "#transactions", onclick: () => { S.txFilter = { uncategorised: true, from: st.from, to: st.to }; } }, "Categorise them")),
      h("section", { class: "card" }, h("h3", {}, "Profit and loss"), h("p", { class: "hint" }, `${fmtDate(r.from)} to ${fmtDate(r.to)}. Income counts invoices by the date they were issued, whether or not they’re paid yet.`),
        h("table", { class: "rep" }, h("tbody", {},
          row(`Invoiced (${r.income.invoice_count})`, money(r.income.invoiced_net)), r.income.cash_sales ? row("Sales without an invoice", money(r.income.cash_sales)) : null, r.income.other ? row("Other income", money(r.income.other)) : null,
          row("Total income", money(r.income.total), "sub"),
          r.expenses.by_category.map((c) => row(c.label, money(c.pence))), row("Total expenses", money(r.expenses.total), "sub"),
          row("Profit before tax", money(r.profit), "grand")))),
      h("section", { class: "card" }, h("h3", {}, "Corporation tax set-aside (estimate only)"),
        h("p", { class: "big" }, money(r.corporation_tax_estimate)),
        h("p", { class: "hint" }, "A rough guide based on the profit above using the UK main rates (19% up to £50,000, 25% over £250,000, marginal relief between). It ignores allowable adjustments, capital allowances, losses and associated companies. Your accountant’s figure is the one that counts.")),
      r.vat && h("section", { class: "card" }, h("h3", {}, "VAT worksheet"), h("p", { class: "hint" }, "Matches the boxes on a VAT return. It is a worksheet to check against, not a submission to HMRC."),
        h("table", { class: "rep" }, h("tbody", {}, row("Box 1: VAT due on sales", money(r.vat.box1_output)), row("Box 4: VAT reclaimed on purchases", money(r.vat.box4_input)), row(r.vat.box5_net_due >= 0 ? "Box 5: VAT to pay HMRC" : "Box 5: VAT HMRC owes you", money(Math.abs(r.vat.box5_net_due)), "sub"),
          row("Box 6: Sales excluding VAT", money(r.vat.box6_sales_ex_vat)), row("Box 7: Purchases excluding VAT", money(r.vat.box7_purchases_ex_vat))))),
      h("section", { class: "card" }, h("h3", {}, "Cash and what you’re owed"), h("table", { class: "rep" }, h("tbody", {}, row("Money in (bank)", money(r.cash.in)), row("Money out (bank)", money(r.cash.out)), row("Owed to you now", money(r.owed.total)), row("…of which overdue", money(r.owed.overdue))))),
      h("div", { class: "actions" }, h("a", { class: "btn", href: `${BASE}/api/acc/export/transactions?from=${st.from}&to=${st.to}`, download: "transactions.csv" }, "Export transactions (CSV)"), h("a", { class: "btn", href: BASE + "/api/acc/export/invoices", download: "invoices.csv" }, "Export invoices (CSV)"), h("button", { class: "btn", onclick: () => window.print() }, "Print this report")));
  }
  await run();
  return h("div", {}, h("h2", { class: "pagehead" }, "Reports", h("small", {}, "For your accountant and for tax time")), h("div", { class: "toolbar" }, field("r-preset", "Period", preset), field("r-from", "From", from), field("r-to", "To", to)), holder);
}

/* ---------- Settings ---------- */
async function viewSettings() {
  const s = S.settings, v = (k) => s[k] ?? "";
  const [m0, d0] = (s.year_end || "03-31").split("-");
  const inp = (id, k, extra = {}) => h("input", { id, value: v(k), ...extra });
  const el = {
    name: inp("s-name", "business_name"), addr: h("textarea", { id: "s-addr", rows: 3 }, v("business_address")), email: inp("s-email", "business_email", { type: "email" }), phone: inp("s-phone", "business_phone"),
    co: inp("s-co", "company_number"), vat: h("input", { id: "s-vat", type: "checkbox", checked: s.vat_registered === "1" }), vatno: inp("s-vatno", "vat_number", { placeholder: "GB123456789" }),
    pay: h("textarea", { id: "s-pay", rows: 4, placeholder: "Account name\nSort code 00-00-00\nAccount number 00000000\nUse the invoice number as the reference" }, v("payment_details")),
    prefix: inp("s-prefix", "invoice_prefix"), pad: inp("s-pad", "number_pad", { inputmode: "numeric" }), next: inp("s-next", "next_number", { inputmode: "numeric" }), terms: inp("s-terms", "payment_terms_days", { inputmode: "numeric" }),
    foot: h("textarea", { id: "s-foot", rows: 2, placeholder: "e.g. Registered in England and Wales. Registered office: …" }, v("invoice_footer")),
    ym: h("select", { id: "s-ym" }, ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"].map((n, i) => h("option", { value: String(i + 1).padStart(2, "0"), selected: String(i + 1).padStart(2, "0") === m0 }, n))),
    yd: inp("s-yd", "", { type: "number", min: 1, max: 31, value: String(Number(d0)) }),
  };
  return h("div", {}, h("h2", { class: "pagehead" }, "Settings"),
    h("form", { class: "card", novalidate: true, onsubmit: guard(async (e) => {
      e.preventDefault();
      const r = await api("PUT", "/api/acc/settings", { business_name: el.name.value, business_address: el.addr.value, business_email: el.email.value, business_phone: el.phone.value, company_number: el.co.value, vat_registered: el.vat.checked, vat_number: el.vatno.value,
        payment_details: el.pay.value, invoice_prefix: el.prefix.value, number_pad: Number(el.pad.value), next_number: Number(el.next.value), payment_terms_days: Number(el.terms.value), invoice_footer: el.foot.value, year_end: `${el.ym.value}-${String(el.yd.value).padStart(2, "0")}` });
      S.settings = r.settings; toast("Settings saved"); rerender(); }) },
      h("h3", {}, "Your business (shown on invoices)"),
      h("div", { class: "grid2" }, field("s-name", "Business name", el.name), field("s-co", "Company number", el.co), field("s-addr", "Address", el.addr), h("div", {}, field("s-email", "Email", el.email), field("s-phone", "Phone", el.phone))),
      h("div", { class: "fld chk" }, el.vat, h("label", { for: "s-vat" }, "We’re VAT registered")), field("s-vatno", "VAT number", el.vatno, "Shown on every VAT invoice."),
      field("s-pay", "How customers pay you", el.pay, "Printed on invoices and in the email."),
      h("h3", {}, "Invoice numbering"),
      h("div", { class: "grid3" }, field("s-prefix", "Prefix", el.prefix, "Can be blank."), field("s-pad", "Digits", el.pad, "3 gives 137; 4 gives 0137."), field("s-next", "Next number", el.next, "Numbers never repeat or go backwards."), field("s-terms", "Payment terms (days)", el.terms)),
      field("s-foot", "Footer on invoices", el.foot),
      h("h3", {}, "Financial year"), h("div", { class: "grid3" }, field("s-ym", "Year ends in", el.ym), field("s-yd", "On day", el.yd, "Your company’s accounting reference date.")),
      h("button", { class: "btn primary", type: "submit" }, "Save settings")),
    h("section", { class: "card" }, h("h3", {}, "What this section doesn’t do"),
      h("ul", { class: "plain" }, ["It does not file anything with HMRC or Companies House. Corporation Tax returns, statutory accounts and VAT submissions need HMRC-recognised software and official credentials.", "Use Reports and the CSV exports to give your accountant, or your filing software, the numbers.", "It doesn’t sync with your bank automatically. Download a CSV from your bank and import it (duplicates are skipped).", "There’s no payroll, no fixed-asset or depreciation tracking and no multi-currency."].map((t) => h("li", {}, t)))),
    h("section", { class: "card" }, h("h3", {}, "Your data"), h("p", {}, "Everything is stored in one file, ", h("code", {}, "portal/data/portal.db"), ". Copy that file somewhere safe regularly. If it’s lost, so are your records.")));
}

/* ---------- start ---------- */
(async () => {
  try {
    const me = await api("GET", "/api/me"); if (!me.authenticated) return location.replace(BASE + "/login");
    S.user = me.username; await loadAll(); await route();
    addEventListener("hashchange", route);
  } catch (e) { root.replaceChildren(h("p", { class: "err" }, e.message)); }
})();
