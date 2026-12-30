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
/* ---------- install as a phone app ---------- */
navigator.serviceWorker?.register(`${base}/sw.js`).catch(() => {});
let installPrompt = null; // Android and desktop Chrome offer a real install button; iPhones only have the Share menu.
addEventListener("beforeinstallprompt", (e) => { e.preventDefault(); installPrompt = e; });
async function addToPhone() {
  if (installPrompt) { installPrompt.prompt(); await installPrompt.userChoice; installPrompt = null; return; }
  alert(/iPhone|iPad|iPod/.test(navigator.userAgent) ? "On your iPhone: open this page in Safari, tap the Share button, then “Add to Home Screen”."
    : "Open your browser's menu (⋮), then choose “Add to Home screen” or “Install app”.");
}

const signOut = async () => { await call("POST", "/logout"); location.reload(); };
// With pages, phones also get a ☰ menu, so nothing depends on fitting tabs across a small screen.
function top(me, pages = [], go) {
  const bar = h("div", {}, brand());
  const header = h("header", { class: "top" }, bar);
  if (!me) return header;
  bar.append(h("button", { type: "button", class: pages.length ? "wide" : null, onclick: signOut }, "Sign out"));
  if (!pages.length) return header;
  const item = (text, run) => h("button", { type: "button", onclick: () => { open(false); run(); } }, text);
  const menu = h("nav", { id: "menu", class: "menu", hidden: true, "aria-label": "Menu" },
    pages.map(([id, text]) => item(text, () => go(id))), item("Add to your phone", addToPhone), item("Sign out", signOut));
  const burger = h("button", { type: "button", class: "burger", "aria-label": "Menu", "aria-controls": "menu", "aria-expanded": "false", onclick: () => open(menu.hidden) }, "☰");
  function open(yes) { menu.hidden = !yes; burger.setAttribute("aria-expanded", String(yes)); }
  bar.append(burger);
  header.append(menu);
  return header;
}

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
  const pages = [["jobs", `Jobs (${d.jobs.length})`], ["invoices", `Invoices${d.owed_pence ? ` · ${gbp(d.owed_pence)} to pay` : ""}`], ["book", "Book a visit"]];
  const show = () => {
    tabs.replaceChildren(...pages
      .map(([k, t]) => h("button", { type: "button", role: "tab", "aria-selected": String(tab === k), onclick: () => { tab = k; show(); } }, t)));
    body.replaceChildren(...(tab === "jobs" ? jobsList(d) : tab === "invoices" ? invoiceList(d) : [bookForm(d)]));
  };
  show();
  app.replaceChildren(top(d.me, pages, (id) => { tab = id; show(); }), h("main", {}, h("p", { class: "muted" }, `Signed in as ${d.me.email}`), tabs, body));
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
// Someone we invited by email fills in their own details the first time.
function detailsForm(d) {
  const f = { name: h("input", { id: "d-name", autocomplete: "organization", required: true }), trade: h("input", { id: "d-trade", placeholder: "e.g. inspector, plumber, refurbishments" }),
    phone: h("input", { id: "d-phone", type: "tel", autocomplete: "tel", required: true }) };
  const go = h("button", { class: "btn", type: "submit" }, "Save and see my job");
  const form = h("form", { class: "box narrow" }, h("h1", {}, "Tell us about you"), h("p", { class: "muted" }, `Signed in as ${d.me.email}`),
    h("label", { for: "d-name" }, "Your name or business name"), f.name, h("label", { for: "d-trade" }, "Your trade"), f.trade, h("label", { for: "d-phone" }, "Phone"), f.phone, go);
  form.addEventListener("submit", busy(go, async () => { await call("POST", "/details", Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value]))); await render(); }));
  app.replaceChildren(top(d.me), h("main", {}, form)); f.name.focus();
}
function contractor(d) {
  if (d.needs_details) return detailsForm(d);
  if (d.pending) return app.replaceChildren(top(d.me), h("main", {}, h("div", { class: "box narrow" }, h("h1", {}, "Thanks for signing up"),
    h("p", {}, `You're signed in as ${d.me.email}. We check every new contractor before sending work, and we'll be in touch soon.`),
    h("p", { class: "muted" }, "Once you're approved, the jobs we give you will appear here."))));
  const waiting = (j) => !j.sent && j.status !== "done";
  const panel = h("div", {});
  const views = {
    jobs: () => { const todo = d.jobs.filter(waiting), sent = d.jobs.filter((j) => !waiting(j)); return [calendarBox(d), h("h1", {}, `Your jobs (${todo.length})`), todo.length ? todo.map((j) => workCard(j, d, show)) : h("div", { class: "box" }, h("p", {}, "No jobs waiting for photos.")),
      sent.length ? [h("h1", {}, "Sent"), sent.map((j) => workCard(j, d, show))] : null]; },
    invoices: () => invoicesView(d, show),
    past: () => pastWork(d),
    profile: () => profileView(d, showProgress),
  };
  const pages = [["jobs", "Jobs"], ["invoices", "Invoices"], ...(d.history?.length ? [["past", "Past work"]] : []), ["profile", "Profile"]];
  const tabs = pages.map(([id, text]) => h("button", { type: "button", role: "tab", id: `tab-${id}`, onclick: () => show(id) }, text));
  const progressBox = h("div", {});
  const showProgress = () => progressBox.replaceChildren(...(d.profile.percent < 100 ? [h("div", { class: "box" },
    h("strong", {}, `Profile incomplete: ${d.profile.percent}%`), h("progress", { max: "100", value: d.profile.percent, "aria-label": "Profile completed" }),
    h("p", { class: "muted" }, `Still needed: ${d.profile.missing.join(", ")}.`), h("button", { type: "button", class: "btn alt", onclick: () => show("profile") }, "Complete my profile"))] : []));
  function show(id) {
    tab = id;
    showProgress();
    tabs.forEach((b) => b.setAttribute("aria-selected", String(b.id === `tab-${id}`)));
    panel.replaceChildren(...views[id]().flat(2).filter(Boolean));
  }
  app.replaceChildren(top(d.me, pages, show), h("main", {}, h("p", { class: "muted" }, `Signed in as ${d.me.name || d.me.email}`), progressBox, h("div", { class: "tabs", role: "tablist" }, tabs), panel));
  show(tab);
}
let tab = "jobs";
const pdfLink = (i) => h("a", { href: `${API}/invoices/${i.id}/pdf`, download: true }, "Download PDF");
const preview = (i) => h("iframe", { class: "invoice", src: `${API}/invoices/${i.id}/view`, title: `Invoice ${i.number}`, loading: "lazy" });
// "I've been paid" takes it off the office's to-pay list. Only their own mark can be undone.
function paidButton(i, d, openTab) {
  if (i.paid_at && i.paid_by !== "contractor") return null;
  const b = h("button", { class: "btn alt", type: "button" }, i.paid_at ? "Undo paid" : "Mark as paid");
  b.addEventListener("click", busy(b, async () => {
    if (!i.paid_at && !confirm(`Have you received ${gbp(i.total_pence)} for invoice ${i.number}?`)) return;
    d.invoices = (await call("POST", `/invoices/${i.id}/paid`, { paid: !i.paid_at })).invoices;
    openTab("invoices");
  }));
  return b;
}
function invoicesView(d, openTab) {
  return [h("h1", {}, "Your invoices"), d.invoices.length ? d.invoices.map((i) => h("div", { class: "box" },
    h("div", { class: "row" }, h("span", {}, h("strong", {}, i.number), ` · ${gbp(i.total_pence)} · ${day(i.issue_date)}`),
      h("span", {}, h("span", { class: `chip ${i.paid_at ? "paid" : "due"}` }, i.paid_at ? "Paid" : "Awaiting payment"), " ", pdfLink(i))),
    preview(i), paidButton(i, d, openTab)))
    : h("div", { class: "box" }, h("p", {}, "No invoices yet. One is made for you each time you press Job done."))];
}
// Whatever picture they choose is redrawn as a small PNG here, so a huge phone photo is fine.
async function asLogo(file) {
  const img = await createImageBitmap(file).catch(() => { throw new Error("We couldn't read that picture. Try a JPEG or PNG."); });
  const k = Math.min(1, 600 / img.width, 300 / img.height);
  const c = h("canvas", { width: Math.max(1, Math.round(img.width * k)), height: Math.max(1, Math.round(img.height * k)) });
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  return new Promise((done) => c.toBlob(done, "image/png"));
}
function profileView(d, onSaved) {
  const p = d.profile, f = {};
  const field = (key, text, props = {}, tag = "input") => {
    f[key] = h(tag, { id: `pf-${key}`, ...props });
    f[key].value = p[key] || (key === "email" ? d.me.email : "");
    return h("div", {}, h("label", { for: `pf-${key}` }, text), f[key]);
  };
  const logo = h("div", {});
  const pick = h("input", { id: "pf-logo", type: "file", accept: "image/*", class: "visually-hidden" });
  const logoMsg = h("p", { class: "err", role: "alert" });
  const showLogo = () => logo.replaceChildren(...(d.profile.has_logo
    ? [h("img", { class: "mylogo", src: `${API}/logo?v=${Date.now()}`, alt: "Your logo" }), h("button", { type: "button", class: "linkish", onclick: async () => {
        try { d.profile = (await call("DELETE", "/logo")).profile; showLogo(); } catch (x) { logoMsg.textContent = x.message; } } }, "Remove logo")]
    : [h("p", { class: "muted" }, "No logo yet (optional).")]));
  pick.addEventListener("change", async () => {
    const file = pick.files[0]; pick.value = ""; logoMsg.textContent = "";
    if (!file) return;
    try {
      const r = await fetch(`${API}/logo`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: await asLogo(file) });
      const body = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(body.error || `error ${r.status}`);
      d.profile = body.profile; showLogo();
    } catch (x) { logoMsg.textContent = x.message; }
  });
  showLogo();
  const save = h("button", { class: "btn", type: "submit" }, "Save profile");
  const saved = h("p", { class: "ok", role: "status" });
  const form = h("form", { class: "box" }, h("p", { class: "muted" }, "These details go on your invoices to us, which are made for you."),
    logo, pick, h("label", { for: "pf-logo", class: "btn alt" }, "Choose logo"), logoMsg,
    field("business_name", "Business name (or your full name) *", { maxlength: "120", required: true }),
    field("address", "Address *", { maxlength: "300", required: true, autocomplete: "street-address" }, "textarea"),
    h("div", { class: "grid" }, field("email", "Email", { type: "email", maxlength: "200" }), field("phone", "Phone", { type: "tel", maxlength: "40" }),
      field("company_number", "Company number (if a limited company)", { maxlength: "20" }), field("vat_number", "VAT number (only if VAT registered)", { maxlength: "20" })),
    h("h2", {}, "Where we pay you"),
    h("div", { class: "grid" }, field("bank_name", "Name on the account *", { maxlength: "100", required: true }),
      field("sort_code", "Sort code *", { inputmode: "numeric", maxlength: "8", required: true }),
      field("account_number", "Account number *", { inputmode: "numeric", maxlength: "8", required: true })),
    save, saved);
  form.addEventListener("submit", busy(save, async () => {
    saved.textContent = "";
    const r = await call("POST", "/profile", Object.fromEntries(Object.entries(f).map(([k, el]) => [k, el.value])));
    d.profile = r.profile; d.invoices = r.invoices;
    saved.textContent = "Saved.";
    onSaved();
  }));
  return [h("h1", {}, "Your profile"), form, documentsBox(d)];
}
function invoiceBox(j, d, openTab) {
  const made = d.invoices.find((i) => i.job_id === j.id);
  if (made) return h("p", {}, `Your invoice ${made.number} for ${gbp(made.total_pence)}: ${made.paid_at ? "paid" : "we've got it"}. `, pdfLink(made));
  if (j.pay_pence > 0 && !d.profile.complete) return h("p", {}, "Your invoice is made as soon as you ", h("button", { type: "button", class: "linkish plainlink", onclick: () => openTab("profile") }, "fill in your profile"), ".");
  return null;
}
function calendarBox(d) {
  const box = h("details", { class: "box" }, h("summary", {}, h("strong", {}, "See your jobs in your calendar")));
  const go = h("button", { class: "btn", type: "button" }, d.calendar ? "Get a new calendar link" : "Get my calendar link");
  const intro = h("p", { class: "muted" }, "Your jobs appear in Google, Apple or Outlook Calendar on their dates and update by themselves. Jobs without a date don't show.",
    d.calendar ? " You already have a link: making a new one stops the old one working, so add the new one to your calendar again." : "");
  go.addEventListener("click", busy(go, async () => {
    const l = await call("POST", "/calendar");
    const url = h("input", { readonly: true, value: l.url, onfocus: (e) => e.target.select() });
    // Calendars without a one-press link (Proton, Samsung and others): copy the address and add it by hand.
    const help = h("div", { hidden: true },
      h("p", {}, h("strong", {}, "Proton Calendar: "), "on calendar.proton.me, choose Add calendar, then Add calendar from URL, and paste the link below."),
      h("p", {}, h("strong", {}, "Samsung Calendar: "), "it shows your Google calendars, so use the Google Calendar button, then switch that calendar on in Samsung Calendar."),
      h("p", {}, h("strong", {}, "Anything else: "), "look for “subscribe” or “add calendar from URL” and paste the link below."));
    const other = h("button", { class: "btn alt", type: "button", "aria-expanded": "false", onclick: () => { help.hidden = !help.hidden; other.setAttribute("aria-expanded", String(!help.hidden)); } }, "Other (Proton, Samsung…)");
    const copy = h("button", { class: "btn alt", type: "button", onclick: async () => {
      try { await navigator.clipboard.writeText(l.url); copy.textContent = "Copied"; } catch { url.select(); copy.textContent = "Select and copy the link above"; } } }, "Copy link");
    box.replaceChildren(h("summary", {}, h("strong", {}, "See your jobs in your calendar")),
      h("p", {}, "Choose your calendar:"),
      h("p", {}, h("a", { class: "btn", href: l.google, target: "_blank", rel: "noopener" }, "Google Calendar"), " ",
        h("a", { class: "btn alt", href: l.apple }, "Apple Calendar (iPhone, Mac)"), " ",
        h("a", { class: "btn alt", href: l.outlook, target: "_blank", rel: "noopener" }, "Outlook"), " ", other),
      help,
      h("label", {}, "Your calendar link"), url, copy,
      h("p", { class: "muted" }, "Keep this link private: anyone with it can see your jobs. Google can take a few hours to show changes; Apple and Outlook are quicker."));
    box.open = true;
  }));
  box.append(intro, go);
  return box;
}
const kb = (n) => (n > 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.ceil(n / 1024)} KB`);
// Change the date, and notes to the office.
function jobExtras(j, redraw) {
  const out = [];
  if (!j.sent && j.status !== "done") {
    const date = h("input", { id: `rd${j.id}`, type: "date", required: true, min: new Date().toLocaleDateString("en-CA"), value: j.due_date });
    const reason = h("input", { id: `rr${j.id}`, maxlength: "500", placeholder: "Optional" });
    const go = h("button", { class: "btn alt", type: "submit" }, "Change date");
    const form = h("form", {}, h("div", { class: "grid" }, h("div", {}, h("label", { for: date.id }, "New date"), date), h("div", {}, h("label", { for: reason.id }, "Reason"), reason)), go);
    form.addEventListener("submit", busy(go, async () => redraw((await call("POST", `/jobs/${j.id}/schedule`, { date: date.value, reason: reason.value })).job)));
    out.push(h("details", {}, h("summary", {}, "Reschedule"), form));
  }
  const text = h("textarea", { id: `nt${j.id}`, maxlength: "2000", required: true });
  const add = h("button", { class: "btn alt", type: "submit" }, "Save note");
  const form = h("form", {}, h("label", { for: text.id }, "Note for the office"), text, add);
  form.addEventListener("submit", busy(add, async () => redraw((await call("POST", `/jobs/${j.id}/note`, { text: text.value })).job)));
  out.push(h("details", {}, h("summary", {}, j.notes.length ? `Your notes (${j.notes.length})` : "Add a note"),
    j.notes.length ? h("ul", { class: "plain" }, j.notes.map((n) => h("li", {}, n.text, " ", h("span", { class: "muted" }, when(n.created_at))))) : null, form));
  return out;
}
function workCard(j, d, openTab) {
  const card = h("div", { class: "box" });
  const redraw = (nj) => card.replaceWith(workCard(Object.assign(j, nj), d, openTab)); // keep the job in d current, for the other tabs
  const where = [h("div", { class: "row" }, h("h2", {}, j.address || j.title), j.sent ? h("span", { class: "chip done" }, "Sent") : j.due_date ? h("span", { class: "chip" }, day(j.due_date)) : null),
    h("p", {}, h("strong", {}, j.title), j.pay_pence > 0 ? ` · you're paid ${gbp(j.pay_pence)}${d.profile.vat_number ? " plus VAT" : ""}` : ""), j.description ? h("p", { class: "muted" }, j.description) : null,
    !j.sent && j.status !== "done" && j.access ? h("p", { class: "access" }, h("strong", {}, "Getting in: "), j.access) : null,
    !j.sent && j.status !== "done" ? h("p", { class: "quick" },
      d.office_phone ? h("a", { class: "btn alt", href: `tel:${d.office_phone.replace(/[^+\d]/g, "")}` }, "Call the office") : null,
      j.address ? h("a", { class: "btn alt", href: `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(j.address)}`, target: "_blank", rel: "noopener" }, "Directions") : null) : null].filter(Boolean);
  const extras = jobExtras(j, redraw);
  if (j.sent || j.status === "done") {
    card.append(...where, h("p", { class: "ok" }, `${j.photos.length} photo${j.photos.length === 1 ? "" : "s"} sent${j.sent_at ? ` on ${day(j.sent_at)}` : ""}. Thank you.`), ...[invoiceBox(j, d, openTab)].filter(Boolean), ...extras);
    return card;
  }
  if (j.pay_pence > 0 && !j.accepted) {
    const accept = h("button", { class: "btn", type: "button" }, "Accept job");
    accept.addEventListener("click", busy(accept, async () => redraw((await call("POST", `/jobs/${j.id}/accept`)).job)));
    card.append(...where, accept, ...extras);
    return card;
  }
  const list = h("ul", { class: "plain rooms" });
  const count = h("p", { class: "muted" });
  const missing = h("p", { class: "muted" });
  const done = h("button", { class: "btn", type: "button" }, "Job done");
  const tick = h("input", { id: `ok${j.id}`, type: "checkbox", onchange: () => ready() });
  const check = h("label", { class: "check", for: tick.id }, tick, " I've checked every room is detailed correctly");
  const fillMsg = h("p", { class: "muted", role: "status" });
  const fill = h("button", { class: "btn alt", type: "button", onclick: () => fillIn() }, "Fill in the rooms for me");
  const filled = () => j.photos.some((p) => p.source);
  const ready = () => { check.hidden = !filled(); done.disabled = !j.photos.length || (filled() && !tick.checked); };
  let filling = false;
  // A few photos at a time, so headings appear as they're written.
  async function fillIn() {
    if (filling || !d.ai) return;
    filling = true; fill.disabled = true; fillMsg.className = "muted";
    try {
      let left = j.photos.filter((p) => !p.source).length;
      while (left > 0) {
        fillMsg.textContent = `Filling in the rooms… ${left} to go. You can wait or come back.`;
        const r = await call("POST", `/jobs/${j.id}/describe`);
        Object.assign(j, r.job); left = r.left; tick.checked = false; show();
      }
      fillMsg.textContent = j.photos.length ? "Please check every room is detailed correctly. Press Edit to change one." : "";
    } catch (x) { fillMsg.className = "err"; fillMsg.textContent = x.message; }
    finally { filling = false; fill.disabled = false; show(); }
  }
  function roomRow(p) {
    const li = h("li", { class: "room" });
    const img = h("img", { src: `${API}/files/${p.id}`, alt: p.title || "Photo", loading: "lazy", width: "96", height: "72" });
    const view = () => li.replaceChildren(img, h("div", {},
      h("strong", {}, p.title || "Not named yet"), p.unsure ? h("span", { class: "chip due" }, "Please check") : null,
      p.notes ? h("p", {}, p.notes) : null,
      h("button", { type: "button", class: "linkish plainlink", onclick: edit }, "Edit"), " ",
      h("button", { type: "button", class: "linkish", "aria-label": `Remove photo ${p.title || p.filename}`, onclick: async () => {
        if (!confirm("Remove this photo?")) return;
        try { Object.assign(j, (await call("DELETE", `/jobs/${j.id}/photos/${p.id}`)).job); show(); } catch (x) { alert(x.message); } } }, "Remove")));
    function edit() {
      const title = h("input", { id: `t${p.id}`, maxlength: "80", required: true, value: p.title, list: `rooms${j.id}` });
      const notes = h("textarea", { id: `n${p.id}`, maxlength: "600" }); notes.value = p.notes;
      const save = h("button", { class: "btn", type: "submit" }, "Save");
      const form = h("form", {}, h("label", { for: title.id }, "Room or item"), title, h("label", { for: notes.id }, "Description"), notes, save, " ",
        h("button", { class: "btn alt", type: "button", onclick: view }, "Cancel"));
      form.addEventListener("submit", busy(save, async () => {
        Object.assign(j, (await call("PUT", `/jobs/${j.id}/photos/${p.id}`, { title: title.value, notes: notes.value })).job); show();
      }));
      li.replaceChildren(img, form); title.focus();
    }
    view();
    return li;
  }
  const show = () => {
    list.replaceChildren(...j.photos.map(roomRow));
    count.textContent = j.photos.length ? `${j.photos.length} photo${j.photos.length === 1 ? "" : "s"} added.` : "No photos added yet.";
    const have = new Set(j.photos.map((p) => p.title.toUpperCase()));
    const want = [...(j.expected || [])];
    for (const t of j.photos.map((p) => p.title.toUpperCase())) { const i = want.findIndex((w) => w.toUpperCase() === t); if (i >= 0) want.splice(i, 1); }
    missing.textContent = !want.length ? "" : have.size && !(have.size === 1 && have.has("")) ? `From last time, not photographed yet: ${want.join(", ")}.` : `Last time we photographed: ${want.join(", ")}.`;
    fill.hidden = !d.ai || !j.photos.some((p) => !p.source);
    ready();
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
        const r = await fetch(`${API}/jobs/${j.id}/photos?filename=${encodeURIComponent(f.name)}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: await asPhoto(f) });
        const body = await r.json().catch(() => ({}));
        if (!r.ok) throw new Error(body.error || `error ${r.status}`);
        j.photos.push({ ...body, title: "", notes: "", source: "", created_at: "" }); show();
      } catch (x) { failed.push(`${f.name} (${x.message})`); }
    }
    status.textContent = failed.length ? `Couldn't upload: ${failed.join(", ")}. Try those again.` : files.length ? "All uploaded. Add more, or press Job done when you've finished." : "";
    if (files.length > failed.length) await fillIn();
  });
  done.addEventListener("click", busy(done, async () => {
    if (!confirm(`Send ${j.photos.length} photo${j.photos.length === 1 ? "" : "s"} for ${j.address}? You can't add more after this.`)) return;
    await call("POST", `/jobs/${j.id}/done`, { checked: tick.checked });
    await render(); // picks up the invoice just made
  }));
  show();
  card.append(...where, h("p", {}, d.ai ? "Add the photos from your visit (you can pick lots at once). We fill in each room for you to check, then press Job done."
      : "Add the photos from your visit (you can pick lots at once), name each room, then press Job done."),
    h("datalist", { id: `rooms${j.id}` }, [...new Set(j.expected || [])].map((t) => h("option", { value: t }))),
    pick, add, " ", fill, status, fillMsg, count, list, missing, check, done, ...extras);
  return card;
}

// Shrunk on the phone before sending: quicker on a weak signal, and always a JPEG the report can use.
async function asPhoto(file) {
  try {
    const img = await createImageBitmap(file, { imageOrientation: "from-image" });
    const k = Math.min(1, 1600 / Math.max(img.width, img.height));
    const c = h("canvas", { width: Math.round(img.width * k), height: Math.round(img.height * k) });
    c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
    return await new Promise((done, no) => c.toBlob((b) => (b ? done(b) : no()), "image/jpeg", 0.85));
  } catch { return file; }
}

// Optional paperwork: insurance, certificates.
// Reports and invoices they sent us by email before the portal.
function pastWork(d) {
  const day = (iso) => (iso ? new Date(`${iso}T00:00:00Z`).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }) : "");
  const list = (kind, title, label) => {
    const rows = d.history.filter((r) => r.kind === kind);
    return rows.length ? h("div", { class: "box" }, h("h2", {}, `${title} (${rows.length})`), h("ul", { class: "past" }, rows.map((r) =>
      h("li", {}, h("a", { href: `/api/p/contractor/history/${r.id}`, target: "_blank", rel: "noopener" }, label(r)))))) : null;
  };
  return [h("h1", {}, "Past work"),
    list("contractor_report", "Your reports", (r) => `${day(r.doc_date)} · ${r.address || r.filename}`),
    list("contractor_invoice", "Invoices you sent", (r) => `${day(r.doc_date)} · ${r.number || "Invoice"} · £${(r.amount_pence / 100).toFixed(2)}`)].filter(Boolean);
}

function documentsBox(d) {
  const list = h("ul", { class: "plain" });
  const label = h("input", { id: "doc-label", maxlength: "80", required: true, placeholder: "e.g. Public liability insurance" });
  const expires = h("input", { id: "doc-expires", type: "date" });
  const file = h("input", { id: "doc-file", type: "file", accept: "application/pdf,image/jpeg,image/png", required: true });
  const up = h("button", { class: "btn alt", type: "submit" }, "Upload");
  const today = new Date().toLocaleDateString("en-CA");
  const show = () => list.replaceChildren(...(d.documents || []).map((x) => h("li", { class: "row" },
    h("span", {}, h("a", { href: `${API}/documents/${x.id}` }, x.label), x.expires ? h("span", { class: x.expires < today ? "err" : "muted" }, ` · ${x.expires < today ? "expired" : "expires"} ${day(x.expires)}`) : null),
    h("button", { type: "button", class: "linkish", onclick: async () => { if (!confirm(`Remove ${x.label}?`)) return; try { d.documents = (await call("DELETE", `/documents/${x.id}`)).documents; show(); } catch (e) { alert(e.message); } } }, "Remove"))));
  const form = h("form", { class: "box" }, h("h2", {}, "Your documents (optional)"), list,
    h("div", { class: "grid" }, h("div", {}, h("label", { for: label.id }, "What is it?"), label), h("div", {}, h("label", { for: expires.id }, "Expires"), expires), h("div", {}, h("label", { for: file.id }, "File (PDF or photo)"), file)), up);
  form.addEventListener("submit", busy(up, async () => {
    const f = file.files[0];
    if (f.size > 10e6) throw new Error("That file is over 10 MB");
    const r = await fetch(`${API}/documents?label=${encodeURIComponent(label.value)}&expires=${expires.value}`, { method: "POST", headers: { "Content-Type": "application/octet-stream" }, body: f });
    const body = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(body.error || `error ${r.status}`);
    d.documents = body.documents; form.reset(); show();
  }));
  show();
  return form;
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
