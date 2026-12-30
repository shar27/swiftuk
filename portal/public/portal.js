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
const brand = () => h("span", { class: "brand" }, h("img", { src: `${base}/logo.svg`, alt: "", width: "42", height: "42" }),
  h("span", {}, h("b", {}, name.replace(/ UK$/, "")), h("small", {}, "UK")),
  h("span", { class: "area" }, role === "customer" ? "Your account" : "Contractors"));
const top = (me) => h("header", { class: "top" }, h("div", {}, brand(),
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
  const todo = d.jobs.filter((j) => !j.sent && j.status !== "done"), sent = d.jobs.filter((j) => j.sent || j.status === "done");
  app.replaceChildren(top(d.me), h("main", {}, h("p", { class: "muted" }, `Signed in as ${d.me.name || d.me.email}`),
    calendarBox(d), h("h1", {}, `Your jobs (${todo.length})`), todo.length ? todo.map(workCard) : h("div", { class: "box" }, h("p", {}, "No jobs waiting for photos.")),
    sent.length ? [h("h1", {}, "Sent"), sent.map(workCard)] : null));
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
const kb = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`);
function workCard(j) {
  const card = h("div", { class: "box" });
  const redraw = (nj) => card.replaceWith(workCard(nj));
  const where = [h("div", { class: "row" }, h("h2", {}, j.address || j.title), j.sent ? h("span", { class: "chip done" }, "Sent") : j.due_date ? h("span", { class: "chip" }, day(j.due_date)) : null),
    h("p", {}, h("strong", {}, j.title)), j.description ? h("p", { class: "muted" }, j.description) : null];
  if (j.sent || j.status === "done") {
    card.append(...where, h("p", { class: "ok" }, `${j.photos.length} photo${j.photos.length === 1 ? "" : "s"} sent${j.sent_at ? ` on ${day(j.sent_at)}` : ""}. Thank you.`));
    return card;
  }
  const list = h("ul", { class: "plain" });
  const count = h("p", { class: "muted" });
  const done = h("button", { class: "btn", type: "button" }, "Done: send photos");
  const show = () => {
    list.replaceChildren(...j.photos.map((p) => h("li", { class: "row" }, h("span", {}, p.filename, " ", h("span", { class: "muted" }, kb(p.size))),
      h("button", { class: "linkish", type: "button", "aria-label": `Remove ${p.filename}`, onclick: async () => {
        if (!confirm(`Remove ${p.filename}?`)) return;
        try { j = (await call("DELETE", `/jobs/${j.id}/photos/${p.id}`)).job; show(); } catch (x) { alert(x.message); } } }, "Remove"))));
    count.textContent = j.photos.length ? `${j.photos.length} photo${j.photos.length === 1 ? "" : "s"} added.` : "No photos added yet.";
    done.disabled = !j.photos.length;
  };
  const pick = h("input", { id: `p${j.id}`, type: "file", accept: "image/*", multiple: true, class: "visually-hidden" });
  const add = h("label", { for: pick.id, class: "btn alt" }, "Add photos");
  const status = h("p", { class: "muted", role: "status" });
  pick.addEventListener("change", async () => {
    const files = [...pick.files]; pick.value = "";
    const failed = [];
    for (const [i, f] of files.entries()) {
      status.textContent = `Uploading ${i + 1} of ${files.length}…`;
      try {
        if (f.size > 25e6) throw new Error("over 25 MB");
        const r = await fetch(`${API}/jobs/${j.id}/photos?filename=${encodeURIComponent(f.name)}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: f });
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body.error || `error ${r.status}`);
        j.photos.push({ ...body, created_at: "" }); show();
      } catch (x) { failed.push(`${f.name} (${x.message})`); }
    }
    status.textContent = failed.length ? `Couldn't upload: ${failed.join(", ")}. Try those again.` : files.length ? "All uploaded. Add more, or press Done when you've finished." : "";
  });
  done.addEventListener("click", busy(done, async () => {
    if (!confirm(`Send ${j.photos.length} photo${j.photos.length === 1 ? "" : "s"} for ${j.address}? You can't add more after this.`)) return;
    redraw((await call("POST", `/jobs/${j.id}/done`)).job);
  }));
  show();
  card.append(...where, h("p", {}, "Add the photos from your visit (you can pick lots at once), then press Done. We write the report."),
    pick, add, status, count, list, done);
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
