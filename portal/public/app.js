import { appShell, icon } from "./ui.js";
const BASE = document.querySelector('meta[name="base"]')?.content || "";
const LABELS = { new: "New enquiry", quoted: "Quoted", booked: "Booked", in_progress: "In progress", done: "Done" };
const state = { user: "", jobs: [], statuses: [], emailEnabled: false, notifyTo: "", filter: "" };
const root = document.getElementById("app");

/* ---------- tiny DOM helper (no innerHTML anywhere: everything is text, so no XSS) ---------- */
function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k in el && k !== "list") el[k] = v;
    else el.setAttribute(k, v);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) el.append(kid.nodeType ? kid : document.createTextNode(kid));
  return el;
}

let toastTimer;
function toast(msg, bad = false) {
  const t = document.getElementById("toast");
  clearTimeout(toastTimer);
  const hide = () => { t.className = ""; t.replaceChildren(); };
  // Errors stay until dismissed (WCAG 2.2.1); routine confirmations clear themselves.
  t.replaceChildren(...[h("span", {}, msg), bad ? h("button", { type: "button", onclick: hide }, "Dismiss") : null].filter(Boolean));
  t.className = "show" + (bad ? " bad" : "");
  if (!bad) toastTimer = setTimeout(hide, 4000);
}

async function api(method, url, body) {
  const r = await fetch(BASE + url, { method, headers: { "Content-Type": "application/json" }, body: method === "GET" ? undefined : JSON.stringify(body || {}) });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401) { toLogin(); throw new Error("Please sign in"); }
  if (!r.ok && !data.status) throw new Error(data.error || `Error ${r.status}`);
  return Object.assign(data, { _ok: r.ok });
}
const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };

const toLogin = () => location.replace(BASE + "/login");

/* ---------- board ---------- */
async function loadBoard() {
  const d = await api("GET", "/api/board");
  Object.assign(state, { jobs: d.jobs, statuses: d.statuses, emailEnabled: d.emailEnabled, notifyTo: d.notifyTo });
  renderBoard();
}

const today = () => new Date().toISOString().slice(0, 10);
const fmtDate = (d) => (d ? new Date(d + "T00:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "");

function matches(j) {
  const q = state.filter.toLowerCase();
  return !q || [j.title, j.customer_name, j.address, j.customer_phone, j.description].some((s) => (s || "").toLowerCase().includes(q));
}

function cardEl(j) {
  const done = j.tasks.filter((t) => t.done).length;
  const meta = h("div", { class: "meta" });
  if (j.priority !== "normal") meta.append(h("span", { class: `chip ${j.priority}` }, j.priority));
  if (j.due_date) meta.append(h("span", { class: `chip ${j.status !== "done" && j.due_date < today() ? "late" : ""}` }, "Due " + fmtDate(j.due_date)));
  if (j.tasks.length) meta.append(h("span", { class: `chip ${done === j.tasks.length ? "ok" : ""}` }, `✓ ${done}/${j.tasks.length}`));
  const el = h("button", { class: "job", type: "button", draggable: true, "data-id": j.id, onclick: () => openJob(j.id),
    ondragstart: (e) => { e.dataTransfer.setData("text/plain", String(j.id)); e.dataTransfer.effectAllowed = "move"; requestAnimationFrame(() => el.classList.add("dragging")); },
    ondragend: () => { el.classList.remove("dragging"); document.querySelectorAll(".over").forEach((x) => x.classList.remove("over")); } },
    h("b", {}, j.title), (j.customer_name || j.address) && h("div", { class: "sub" }, j.customer_name && h("i", { class: "av", "aria-hidden": "true" }, j.customer_name.trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase()), h("span", {}, [j.customer_name, j.address].filter(Boolean).join(" · "))), meta);
  return el;
}

function stats() {
  const open = state.jobs.filter((j) => j.status !== "done"), t = today(), wk = new Date(Date.now() + 7 * 864e5).toLocaleDateString("en-CA");
  const late = open.filter((j) => j.due_date && j.due_date < t).length, soon = open.filter((j) => j.due_date && j.due_date >= t && j.due_date <= wk).length;
  const cell = (label, n, tone) => h("div", { class: "stat " + (tone || "") }, h("small", {}, label), h("b", {}, String(n)));
  return h("div", { class: "stats" }, cell("Open jobs", open.length), cell("In progress", state.jobs.filter((j) => j.status === "in_progress").length), cell("Due in 7 days", soon, soon ? "warn" : ""), cell("Overdue", late, late ? "bad" : ""));
}

function renderBoard() {
  const search = h("label", { class: "search" }, icon("search"), h("input", { type: "search", placeholder: "Search jobs…", "aria-label": "Search jobs", value: state.filter, oninput: (e) => { state.filter = e.target.value; renderColumns(); } }));
  const cols = h("div", { class: "board", id: "cols" });
  root.replaceChildren(...appShell({
    active: "jobs", title: "Jobs", sub: "Drag a card to move it along.", user: state.user,
    actions: [search, h("button", { class: "btn primary", onclick: () => openJob(null) }, icon("plus"), "New job")],
    logout: guard(async () => { await api("POST", "/api/logout"); toLogin(); }),
    banner: !state.emailEnabled && h("div", { class: "banner" }, "Email is OFF: set RESEND_API_KEY to send notifications. Events are logged as “skipped” until then."),
    main: h("main", { id: "main", class: "page wideboard", tabindex: "-1" }, stats(), cols) }));
  renderColumns();
}

function renderColumns() {
  const cols = document.getElementById("cols"); if (!cols) return;
  cols.replaceChildren(...state.statuses.map((s) => {
    const jobs = state.jobs.filter((j) => j.status === s && matches(j));
    const body = h("div", { class: "cards", "data-status": s,
      ondragover: (e) => { e.preventDefault(); body.classList.add("over"); },
      ondragleave: (e) => { if (!body.contains(e.relatedTarget)) body.classList.remove("over"); },
      ondrop: guard(async (e) => {
        e.preventDefault(); body.classList.remove("over");
        const id = Number(e.dataTransfer.getData("text/plain")); if (!id) return;
        const others = [...body.querySelectorAll(".job:not(.dragging)")];
        let index = others.findIndex((c) => { const r = c.getBoundingClientRect(); return e.clientY < r.top + r.height / 2; });
        if (index < 0) index = others.length;
        await api("POST", `/api/jobs/${id}/move`, { status: s, index });
        await loadBoard();
      }) },
      jobs.length ? jobs.map(cardEl) : h("div", { class: "empty" }, state.filter ? `No jobs match “${state.filter}”` : h("b", {}, "Nothing here yet"), !state.filter && "Drag a job here, or open one and change its status."));
    return h("section", { class: "col s-" + s, "aria-label": LABELS[s] }, h("h2", {}, LABELS[s], h("span", {}, jobs.length)), body);
  }));
  if (!dlg) restoreFocus();
}

/* ---------- job dialog ---------- */
let dlg, opener = null;
function restoreFocus() {
  if (opener == null) return;
  const el = opener === "new" ? document.querySelector(".top-actions .btn.primary") : document.querySelector(`.job[data-id="${opener}"]`) || document.querySelector(".top-actions .btn.primary");
  if (el) { el.focus(); opener = null; }
}
function closeDlg() { if (dlg) { dlg.close(); dlg.remove(); dlg = null; } restoreFocus(); }

/** Names the action and the object, says what is lost, verb-first buttons (no "Are you sure?"). */
function confirmDelete(job) {
  return new Promise((resolve) => {
    const n = job.tasks.length, d = h("dialog", { class: "confirm", "aria-labelledby": "cd-t", onclose: () => { d.remove(); resolve(d.returnValue === "delete"); } },
      h("form", { method: "dialog", class: "dlg" },
        h("header", {}, h("h2", { id: "cd-t" }, `Delete “${job.title}”?`)),
        h("div", { class: "body" }, h("p", {}, `This permanently deletes the job${n ? ` and its ${n} task${n === 1 ? "" : "s"}` : ""}. It can’t be undone.`)),
        h("footer", {}, h("button", { class: "btn", value: "cancel", autofocus: true }, "Cancel"), h("button", { class: "btn danger solid", value: "delete" }, "Delete job"))));
    document.body.append(d); d.showModal();
  });
}

async function openJob(id) {
  closeDlg(); opener = id == null ? "new" : id;
  const isNew = id == null;
  let job = isNew ? { title: "", customer_name: "", customer_phone: "", customer_email: "", address: "", description: "", due_date: "", priority: "normal", status: "new", tasks: [] } : state.jobs.find((j) => j.id === id);
  if (!job) return;

  const f = {};
  const field = (key, label, props = {}, tag = "input", full = false) => {
    const el = h(tag, { id: "f-" + key, value: job[key] ?? "", ...props }); f[key] = el;
    return h("div", { class: full ? "full" : "" }, h("label", { for: "f-" + key }, label), el);
  };
  const sel = (key, label, opts) => { const el = h("select", { id: "f-" + key }, opts.map(([v, t]) => h("option", { value: v, selected: v === job[key] }, t))); f[key] = el; return h("div", {}, h("label", { for: "f-" + key }, label), el); };

  const taskBox = h("div"), logBox = h("ul", { class: "log" }), emailMsg = h("textarea", { id: "em", placeholder: "Write an update for the customer…" });

  function drawTasks() {
    const cur = state.jobs.find((j) => j.id === job.id); if (!cur) return;
    taskBox.replaceChildren(...(cur.tasks.length ? cur.tasks.map((t) =>
      h("div", { class: "task" + (t.done ? " done" : "") },
        h("input", { type: "checkbox", checked: t.done, "aria-label": "Done: " + t.title, onchange: guard(async (e) => { await api("PATCH", `/api/tasks/${t.id}`, { done: e.target.checked }); await loadBoard(); drawTasks(); }) }),
        h("span", {}, t.title), t.due_date && h("small", {}, "due " + fmtDate(t.due_date)),
        h("button", { type: "button", title: "Delete task", "aria-label": "Delete task " + t.title, onclick: guard(async () => { await api("DELETE", `/api/tasks/${t.id}`); await loadBoard(); drawTasks(); }) }, "×"))
    ) : [h("div", { class: "empty" }, h("b", {}, "No tasks yet"), "Add the first step below.")]));
  }
  const drawLog = guard(async () => {
    const rows = await api("GET", `/api/jobs/${job.id}/emails`);
    logBox.replaceChildren(...(Array.isArray(rows) && rows.length ? rows.map((r) => h("li", {}, h("span", { class: "st-" + r.status }, r.status.toUpperCase()), ` · ${r.subject} → ${r.to_addr} · ${r.created_at}`, r.status !== "sent" && r.detail ? ` (${r.detail})` : "")) : [h("li", {}, "Nothing sent yet")]));
  });

  const taskTitle = h("input", { placeholder: "Add a task…", "aria-label": "New task", onkeydown: (e) => { if (e.key === "Enter") { e.preventDefault(); addBtn.click(); } } });
  const taskDue = h("input", { type: "date", "aria-label": "Task due date" });
  const addBtn = h("button", { type: "button", class: "btn", onclick: guard(async () => {
    if (!taskTitle.value.trim()) return;
    await api("POST", `/api/jobs/${job.id}/tasks`, { title: taskTitle.value, due_date: taskDue.value });
    taskTitle.value = ""; taskDue.value = ""; await loadBoard(); drawTasks(); taskTitle.focus();
  }) }, "Add");

  const sendBtn = h("button", { type: "button", class: "btn", disabled: !job.customer_email, onclick: guard(async () => {
    if (!emailMsg.value.trim()) return toast("Write a message first", true);
    sendBtn.disabled = true;
    try {
      const r = await api("POST", `/api/jobs/${job.id}/email`, { message: emailMsg.value });
      if (r._ok) { toast("Email sent to customer"); emailMsg.value = ""; } else toast(r.detail || "Email not sent", true);
    } finally { sendBtn.disabled = !job.customer_email; drawLog(); }
  }) }, "Email customer");

  const save = guard(async () => {
    const body = {}; for (const k of ["title", "customer_name", "customer_phone", "customer_email", "address", "description", "due_date", "priority"]) body[k] = f[k].value;
    if (isNew) { const j = await api("POST", "/api/jobs", body); toast("Job created"); const st = f.status.value; if (st !== "new") await api("POST", `/api/jobs/${j.id}/move`, { status: st }); }
    else { await api("PATCH", `/api/jobs/${job.id}`, body); if (f.status.value !== job.status) await api("POST", `/api/jobs/${job.id}/move`, { status: f.status.value }); toast("Saved"); }
    closeDlg(); await loadBoard();
  });

  dlg = h("dialog", { "aria-label": isNew ? "New job" : "Edit job", onclose: () => { dlg?.remove(); dlg = null; restoreFocus(); } },
    h("form", { class: "dlg", onsubmit: (e) => { e.preventDefault(); save(); } },
      h("header", {}, h("h2", {}, isNew ? "New job" : "Job #" + job.id), h("button", { type: "button", class: "btn", onclick: closeDlg }, "Close")),
      h("div", { class: "body" },
        h("div", { class: "grid" },
          field("title", "Job title *", { required: true, maxLength: 140, placeholder: "e.g. Fix leaking tap, 12 High St" }, "input", true),
          field("customer_name", "Customer name", { maxLength: 120, autocomplete: "off" }),
          field("customer_phone", "Phone", { type: "tel", maxLength: 40 }),
          field("customer_email", "Customer email", { type: "email", maxLength: 200 }),
          field("address", "Address / postcode", { maxLength: 300 }),
          sel("status", "Status", state.statuses.map((s) => [s, LABELS[s]])),
          sel("priority", "Priority", [["low", "Low"], ["normal", "Normal"], ["high", "High"], ["urgent", "Urgent"]]),
          field("due_date", "Due date", { type: "date" }),
          field("description", "Notes", { maxLength: 4000, rows: 4 }, "textarea", true)),
        !isNew && h("div", { class: "sec" }, h("h3", {}, "Tasks"), taskBox, h("div", { class: "add" }, taskTitle, taskDue, addBtn)),
        !isNew && job.reports?.length > 0 && h("div", { class: "sec" }, h("h3", {}, "Reports"),
          job.reports.map((r) => h("p", {}, h("a", { class: "btn", href: `${BASE}/api/inspections/${r.id}/download`, download: r.filename }, `Download report ${r.iteration}`), h("small", {}, ` dated ${r.date_text}`)))),
        !isNew && h("div", { class: "sec" }, h("h3", {}, "Email"),
          h("p", { class: "sub" }, state.notifyTo ? `You’re alerted at ${state.notifyTo} when this job moves or its tasks change.` : "Set NOTIFY_TO to get alert emails."),
          emailMsg, h("div", { class: "add" }, sendBtn, !job.customer_email && h("small", {}, "Add a customer email above, then save, to enable.")), logBox)),
      h("footer", {}, !isNew ? h("button", { type: "button", class: "btn danger", onclick: guard(async () => { if (!(await confirmDelete(job))) return; await api("DELETE", `/api/jobs/${job.id}`); closeDlg(); await loadBoard(); toast("Job deleted"); }) }, "Delete job") : h("span"),
        h("button", { class: "btn primary", type: "submit" }, isNew ? "Create job" : "Save changes"))));
  document.body.append(dlg);
  dlg.showModal();
  if (!isNew) { drawTasks(); drawLog(); }
  f.title.focus();
}

/* ---------- boot ---------- */
(async () => {
  try { const me = await api("GET", "/api/me"); if (!me.authenticated) return toLogin(); state.user = me.username; await loadBoard(); } catch { /* api() already redirected on 401 */ }
})();
