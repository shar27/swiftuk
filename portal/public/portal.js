// Customer and contractor portal. Everything is built with DOM nodes (never innerHTML), so nothing typed by anyone can run as code.
const app = document.getElementById("app");
const { role, base, name, google } = app.dataset;
const failedGoogle = new URLSearchParams(location.search).get("signin") === "failed";
if (failedGoogle) history.replaceState(null, "", location.pathname);
const API = `${base}/api/p/${role}`;

const h = (tag, props = {}, ...kids) => {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else el.setAttribute(k, v === true ? "" : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) el.append(k instanceof Node ? k : String(k));
  return el;
};
const gbp = (p) => "£" + (p / 100).toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const day = (iso) => (iso ? new Date(iso.slice(0, 10) + "T00:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "");
const when = (s) => new Date(s.replace(" ", "T") + "Z").toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

async function call(method, path, body, raw) {
  const r = await fetch(API + path, { method, headers: { "Content-Type": raw ? "application/pdf" : "application/json" }, body: method === "GET" ? undefined : raw || JSON.stringify(body || {}) });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && path === "/home") return null;
  if (!r.ok) throw new Error(data.error || `Something went wrong (${r.status})`);
  return data;
}
const busy = (btn, fn) => async (e) => {
  e?.preventDefault?.();
  const msg = btn.parentElement.querySelector(".err") || btn.insertAdjacentElement("afterend", h("p", { class: "err", role: "alert" }));
  msg.textContent = ""; btn.disabled = true;
  try { await fn(); } catch (x) { msg.textContent = x.message; } finally { btn.disabled = false; }
};
const top = (me) => h("header", { class: "top" }, h("div", {}, h("strong", {}, name, role === "customer" ? " · Your account" : " · Contractors"),
  me ? h("button", { type: "button", onclick: async () => { await call("POST", "/logout"); location.reload(); } }, "Sign out") : null));

/* ---------- sign in ---------- */
const googleButton = (text) => google ? [h("a", { class: "btn google", href: `${API}/google` }, text), h("p", { class: "or" }, "or")] : [];
function askCode(email, challenge) {
  const code = h("input", { id: "code", inputmode: "numeric", autocomplete: "one-time-code", maxlength: "7", required: true });
  const ok = h("button", { class: "btn", type: "submit" }, "Sign in");
  const f2 = h("form", { class: "box narrow" }, h("h1", {}, "Check your email"),
    h("p", { class: "muted" }, `If ${email} has an account, a code is on its way. It expires in 10 minutes.`),
    h("label", { for: "code" }, "6-digit code"), code, ok, " ", h("button", { class: "btn alt", type: "button", onclick: () => render() }, "Start again"));
  f2.addEventListener("submit", busy(ok, async () => { await call("POST", "/verify", { challenge, code: code.value }); render(); }));
  app.replaceChildren(top(), h("main", {}, f2)); code.focus();
}
function signUp() {
  const f = { name: h("input", { id: "s-name", autocomplete: "organization", required: true }), trade: h("input", { id: "s-trade", placeholder: "e.g. plumber, electrician, inspector" }),
    phone: h("input", { id: "s-phone", type: "tel", autocomplete: "tel", required: true }), email: h("input", { id: "s-email", type: "email", autocomplete: "email", required: true }) };
  const go = h("button", { class: "btn", type: "submit" }, "Sign up");
  const form = h("form", { class: "box narrow" }, h("h1", {}, "Join as a contractor"), ...googleButton("Sign up with Google"),
    h("label", { for: "s-name" }, "Your name or business name"), f.name, h("label", { for: "s-trade" }, "Your trade"), f.trade,
    h("label", { for: "s-phone" }, "Phone"), f.phone, h("label", { for: "s-email" }, "Email address"), f.email,
    h("p", { class: "muted" }, "We'll email you a code to confirm it's you. We check every new contractor before sending work."),
    go, " ", h("button", { class: "btn alt", type: "button", onclick: () => signIn() }, "I already have an account"));
  form.addEventListener("submit", busy(go, async () => {
    const body = Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value]));
    askCode(body.email, (await call("POST", "/signup", body)).challenge);
  }));
  app.replaceChildren(top(), h("main", {}, form)); f.name.focus();
}
function signIn() {
  const email = h("input", { id: "email", type: "email", autocomplete: "email", required: true });
  const go = h("button", { class: "btn", type: "submit" }, "Email me a code");
  const form = h("form", { class: "box narrow" }, h("h1", {}, "Sign in"),
    failedGoogle ? h("p", { class: "err" }, "Google sign-in didn't work. Please try again, or use your email.") : null, ...googleButton("Continue with Google"),
    h("p", { class: "muted" }, role === "customer" ? "Use the email address you gave us. We'll email you a 6-digit code: no password needed." : "Use the email address we registered for you. We'll email you a 6-digit code."),
    h("label", { for: "email" }, "Email address"), email, go,
    role === "contractor" ? h("p", { class: "muted" }, "New contractor? ", h("a", { href: "#", onclick: (e) => { e.preventDefault(); signUp(); } }, "Sign up here")) : null);
  form.addEventListener("submit", busy(go, async () => askCode(email.value, (await call("POST", "/login", { email: email.value })).challenge)));
  app.replaceChildren(top(), h("main", {}, form)); email.focus();
}

/* ---------- shared pieces ---------- */
const ORDER = ["new", "quoted", "booked", "in_progress", "done"];
const progress = (j) => h("div", { class: "steps", "aria-label": `Stage: ${j.stage}` }, ORDER.map((s, i) => h("span", { class: i <= ORDER.indexOf(j.status) ? "on" : "" })));
const files = (j) => j.files.length ? h("div", {}, h("h3", {}, "Reports"), h("ul", { class: "plain" }, j.files.map((f) =>
  h("li", {}, h("a", { href: `${API}/files/${f.id}` }, f.filename), " ", h("span", { class: "muted" }, `${Math.ceil(f.size / 1024)} KB · ${day(f.created_at)}`))))) : null;
const updates = (j) => j.updates.length ? h("div", {}, h("h3", {}, "Updates"), h("ul", { class: "plain" }, j.updates.map((u) =>
  h("li", {}, h("span", { class: "muted" }, `${when(u.created_at)} · ${u.author}: `), u.text)))) : null;
const tasksDone = (j) => j.tasks.length ? `${j.tasks.filter((t) => t.done).length} of ${j.tasks.length} tasks done` : "";

/* ---------- customer ---------- */
function customer(d) {
  let tab = d.owed_pence > 0 ? "invoices" : "jobs";
  const body = h("div");
  const tabs = h("div", { class: "tabs", role: "tablist" });
  const show = () => {
    tabs.replaceChildren(...[["jobs", `Jobs (${d.jobs.length})`], ["invoices", `Invoices${d.owed_pence ? ` · ${gbp(d.owed_pence)} to pay` : ""}`], ["book", "Book a visit"]]
      .map(([k, t]) => h("button", { type: "button", role: "tab", "aria-selected": String(tab === k), onclick: () => { tab = k; show(); } }, t)));
    body.replaceChildren(...(tab === "jobs" ? jobsList(d) : tab === "invoices" ? invoiceList(d) : [bookForm(d)]));
  };
  show();
  app.replaceChildren(top(d.me), h("main", {}, h("p", { class: "muted" }, `Signed in as ${d.me.email}`), tabs, body));
}
function jobsList(d) {
  const visits = d.bookings.map((b) => h("div", { class: "box" }, h("div", { class: "row" }, h("h2", {}, `Inspection visits · ${b.address}, ${b.postcode}`), h("span", { class: `chip ${b.status === "active" ? "" : "done"}` }, b.status === "active" ? "Active" : "Stopped")),
    h("p", { class: "muted" }, `From ${day(b.first_date)} · ${b.frequency === "once" ? "one visit" : b.frequency} · ${b.visits} visit${b.visits === 1 ? "" : "s"} invoiced`),
    b.status === "active" && b.frequency !== "once" ? h("a", { href: `${base}/b/${b.token}` }, "Stop future visits") : null));
  const jobs = d.jobs.map((j) => h("div", { class: "box" }, h("div", { class: "row" }, h("h2", {}, j.title), h("span", { class: `chip ${j.status === "done" ? "done" : ""}` }, j.stage)),
    h("p", { class: "muted" }, [j.address, j.due_date && j.status !== "done" ? `planned for ${day(j.due_date)}` : "", j.contractor ? `with ${j.contractor}` : "", tasksDone(j)].filter(Boolean).join(" · ")),
    progress(j), files(j), updates(j)));
  return jobs.length || visits.length ? [...visits, ...jobs] : [h("div", { class: "box" }, h("p", {}, "No jobs for this email address yet. Book a visit, or ask us to add this email to your job."))];
}
function invoiceList(d) {
  if (!d.invoices.length) return [h("div", { class: "box" }, h("p", {}, "No invoices yet."))];
  const label = { paid: "Paid", due: "To pay", part_paid: "Part paid", overdue: "Overdue", void: "Cancelled" };
  return d.invoices.map((i) => h("div", { class: "box" }, h("div", { class: "row" }, h("h2", {}, `Invoice ${i.number}`), h("span", { class: `chip ${i.state}` }, label[i.state] || i.state)),
    h("p", {}, i.lines.join("; ")),
    h("p", { class: "muted" }, `${gbp(i.total_pence)} · issued ${day(i.issue_date)} · due ${day(i.due_date)}${i.balance_pence > 0 && i.state !== "void" ? ` · ${gbp(i.balance_pence)} to pay` : ""}`),
    h("a", { class: "btn" + (i.balance_pence > 0 && i.state !== "void" ? "" : " alt"), href: i.link }, i.balance_pence > 0 && i.state !== "void" ? "View and pay" : "View invoice")));
}
function bookForm(d) {
  const c = d.booking;
  if (!c || !window.Square) return h("div", { class: "box" }, h("p", {}, "Online booking isn't available just now. Please call or email us to book."));
  const min = new Date(Date.now() + c.noticeDays * 864e5).toLocaleDateString("en-CA", { timeZone: "Europe/London" });
  const f = {
    name: h("input", { id: "b-name", value: d.me.name || "", autocomplete: "name", required: true }), phone: h("input", { id: "b-phone", type: "tel", autocomplete: "tel", required: true }),
    address: h("input", { id: "b-address", autocomplete: "street-address", required: true }), postcode: h("input", { id: "b-postcode", autocomplete: "postal-code", required: true }),
    frequency: h("select", { id: "b-frequency" }, Object.entries(c.frequencies).map(([v, t]) => h("option", { value: v }, t))),
    first_date: h("input", { id: "b-first_date", type: "date", min, required: true }),
    key_method: h("select", { id: "b-key_method" }, Object.entries(c.keyMethods).map(([v, t]) => h("option", { value: v }, t))),
    key_details: h("textarea", { id: "b-key_details", maxlength: "400" }),
  };
  const field = (k, t) => h("div", {}, h("label", { for: `b-${k}` }, t), f[k]);
  const pay = h("button", { class: "btn", type: "submit", disabled: true }, `Pay ${gbp(c.pricePence)} and book`);
  const form = h("form", { class: "box" }, h("h2", {}, "Book an inspection visit"), h("p", { class: "muted" }, `${gbp(c.pricePence)} per visit. You pay for the first visit now; we invoice later visits a week before each one. Greater Manchester only.`),
    h("div", { class: "grid" }, field("name", "Your name"), field("phone", "Phone"), field("address", "Property address"), field("postcode", "Postcode"), field("frequency", "How often"), field("first_date", "First visit")),
    field("key_method", "Keys"), h("div", {}, h("label", { for: "b-key_details" }, "Key details (where to collect, or lock box location and code)"), f.key_details),
    h("div", { id: "card-container" }), pay);
  let key = crypto.randomUUID(), card;
  queueMicrotask(async () => {
    try { card = await window.Square.payments(c.square.applicationId, c.square.locationId).card(); await card.attach("#card-container"); pay.disabled = false; }
    catch { form.append(h("p", { class: "err" }, "The card form couldn't load. Please refresh the page.")); }
  });
  form.addEventListener("submit", busy(pay, async () => {
    const t = await card.tokenize({ amount: (c.pricePence / 100).toFixed(2), currencyCode: "GBP", intent: "CHARGE", customerInitiated: true, sellerKeyedIn: false, billingContact: {} });
    if (t.status !== "OK") throw new Error("Please check your card details.");
    const body = Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value]));
    try { const r = await call("POST", "/book", { ...body, key, source_id: t.token }); form.replaceChildren(h("h2", {}, "Booked"), h("p", { class: "ok" }, `Reference ${r.reference}. We've emailed your confirmation and receipt.`), h("button", { class: "btn", type: "button", onclick: render }, "Back to your account")); }
    catch (e) { if (/declined/i.test(e.message)) key = crypto.randomUUID(); throw e; }
  }));
  return form;
}

/* ---------- contractor ---------- */
function contractor(d) {
  if (d.pending) return app.replaceChildren(top(d.me), h("main", {}, h("div", { class: "box narrow" }, h("h1", {}, "Thanks for signing up"),
    h("p", {}, `You're signed in as ${d.me.email}. We check every new contractor before sending work, and we'll be in touch soon.`),
    h("p", { class: "muted" }, "Once you're approved, the jobs we give you will appear here."))));
  const open = d.jobs.filter((j) => j.status !== "done"), done = d.jobs.filter((j) => j.status === "done");
  app.replaceChildren(top(d.me), h("main", {}, h("p", { class: "muted" }, `Signed in as ${d.me.name || d.me.email}`),
    calendarBox(d), h("h1", {}, `Your jobs (${open.length})`), open.length ? open.map(workCard) : h("div", { class: "box" }, h("p", {}, "No open jobs assigned to you.")),
    done.length ? [h("h1", {}, "Finished"), done.map(workCard)] : null));
}
function calendarBox(d) {
  const box = h("details", { class: "box" }, h("summary", {}, h("strong", {}, "See your jobs in your calendar")));
  const go = h("button", { class: "btn", type: "button" }, d.calendar ? "Get a new calendar link" : "Get my calendar link");
  const intro = h("p", { class: "muted" }, "Your jobs appear in Google, Apple or Outlook Calendar on their dates and update by themselves. Jobs without a date don't show.",
    d.calendar ? " You already have a link: making a new one stops the old one working, so add the new one to your calendar again." : "");
  go.addEventListener("click", busy(go, async () => {
    const l = await call("POST", "/calendar");
    const url = h("input", { readonly: true, value: l.url, onfocus: (e) => e.target.select() });
    box.replaceChildren(h("summary", {}, h("strong", {}, "See your jobs in your calendar")),
      h("p", {}, "Choose your calendar:"),
      h("p", {}, h("a", { class: "btn", href: l.google, target: "_blank", rel: "noopener" }, "Google Calendar"), " ",
        h("a", { class: "btn alt", href: l.apple }, "Apple Calendar (iPhone, Mac)"), " ",
        h("a", { class: "btn alt", href: l.outlook, target: "_blank", rel: "noopener" }, "Outlook")),
      h("label", {}, "Or copy this link into any calendar app (\"subscribe by URL\")"), url,
      h("p", { class: "muted" }, "Keep this link private: anyone with it can see your jobs. Google can take a few hours to show changes; Apple and Outlook are quicker."));
    box.open = true;
  }));
  box.append(intro, go);
  return box;
}
function workCard(j) {
  const card = h("div", { class: "box" });
  const redraw = (nj) => card.replaceWith(workCard(nj));
  const head = [h("div", { class: "row" }, h("h2", {}, j.address || j.title), h("span", { class: `chip ${j.status === "done" ? "done" : ""}` }, j.stage)),
    h("p", {}, h("strong", {}, j.title), j.due_date ? ` · due ${day(j.due_date)}` : ""),
    h("p", { class: "muted" }, [j.customer_name, j.customer_phone].filter(Boolean).join(" · ")), j.description ? h("p", {}, j.description) : null];
  if (j.status === "done") { card.append(...head, files(j), updates(j), h("p", { class: "muted" }, j.invoiced ? "Invoiced to the customer." : "")); return card; }
  const tasks = j.tasks.length ? h("ul", { class: "plain" }, j.tasks.map((t) => h("li", {}, h("label", { class: "check" },
    h("input", { type: "checkbox", checked: t.done, onchange: async (e) => { try { redraw((await call("PATCH", `/jobs/${j.id}`, { task_id: t.id, done: e.target.checked })).job); } catch (x) { alert(x.message); } } }), t.title)))) : null;
  const start = h("button", { class: "btn alt", type: "button" }, j.status === "in_progress" ? "Mark as not started" : "Start work");
  start.addEventListener("click", busy(start, async () => redraw((await call("PATCH", `/jobs/${j.id}`, { status: j.status === "in_progress" ? "booked" : "in_progress" })).job)));
  const note = h("textarea", { id: `n${j.id}`, maxlength: "2000", placeholder: "What's been done, anything the customer should know" });
  const post = h("button", { class: "btn alt", type: "button" }, "Post update");
  post.addEventListener("click", busy(post, async () => redraw((await call("PATCH", `/jobs/${j.id}`, { note: note.value })).job)));
  const file = h("input", { id: `f${j.id}`, type: "file", accept: "application/pdf,.pdf" });
  const addr = h("input", { id: `a${j.id}`, autocomplete: "off", placeholder: (j.address || "").split(",")[0] });
  const up = h("button", { class: "btn", type: "button" }, "Upload report and finish job");
  up.addEventListener("click", busy(up, async () => {
    const pdf = file.files[0];
    if (!pdf) throw new Error("Choose the report PDF first");
    if (pdf.size > 40e6) throw new Error("That file is over 40 MB");
    if (!confirm(`Upload ${pdf.name} to ${j.address}? This finishes the job and invoices the customer.`)) return;
    const r = await call("POST", `/jobs/${j.id}/report?filename=${encodeURIComponent(pdf.name)}&address=${encodeURIComponent(addr.value)}`, null, pdf);
    redraw(r.job);
  }));
  card.append(...head, progress(j), tasks, start, h("label", { for: note.id }, "Progress update (the customer sees this)"), note, post,
    h("hr", { class: "sep" }), h("h3", {}, "Finish: upload the report"),
    h("label", { for: file.id }, "Report (PDF)"), file, h("label", { for: addr.id }, "Type the start of the address to confirm the property"), addr, up, files(j), updates(j));
  return card;
}

async function render() {
  try {
    const d = await call("GET", "/home");
    if (!d) return signIn();
    (role === "customer" ? customer : contractor)(d);
  } catch (e) {
    app.replaceChildren(top(), h("main", {}, h("div", { class: "box narrow" }, h("p", { class: "err" }, e.message), h("button", { class: "btn", type: "button", onclick: render }, "Try again"))));
  }
}
render();
