// Shared browser helpers for the accounting pages. No innerHTML anywhere: everything is text, so no XSS.
export const BASE = document.querySelector('meta[name="base"]')?.content || "";

export function h(tag, props = {}, ...kids) {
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
export function toast(msg, bad = false) {
  const t = document.getElementById("toast");
  clearTimeout(toastTimer);
  const hide = () => { t.className = ""; t.replaceChildren(); };
  t.replaceChildren(...[h("span", {}, msg), bad ? h("button", { type: "button", onclick: hide }, "Dismiss") : null].filter(Boolean));
  t.className = "show" + (bad ? " bad" : "");
  if (!bad) toastTimer = setTimeout(hide, 4000);
}

export async function api(method, url, body) {
  const r = await fetch(BASE + url, { method, headers: { "Content-Type": "application/json" }, body: method === "GET" || method === "DELETE" ? undefined : JSON.stringify(body || {}) });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401) { location.replace(BASE + "/login"); throw new Error("Please sign in"); }
  if (!r.ok) throw new Error(data.error || `Error ${r.status}`);
  return data;
}
export const guard = (fn) => async (...a) => { try { await fn(...a); } catch (e) { toast(e.message, true); } };

const GBP = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" });
export const money = (pence) => GBP.format(pence / 100);
/** "1,234.5" -> 123450. NaN when it isn't a clean amount. Done on the text, so there's no float rounding. */
export function parsePounds(text) {
  const t = String(text).replace(/[£,\s]/g, "");
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return NaN;
  const p = Number(m[2]) * 100 + Number((m[3] || "").padEnd(2, "0") || 0);
  return m[1] ? -p : p;
}
export const poundsText = (pence) => (pence / 100).toFixed(2);
export const todayIso = () => new Date().toLocaleDateString("en-CA");
export const fmtDate = (iso) => (iso ? new Date(iso + "T00:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "");

/** Modal dialog: returns { close }. Focus goes back to whatever opened it. */
export function modal({ title, body, footer = [], wide = false, onclose }) {
  const opener = document.activeElement;
  const d = h("dialog", { class: wide ? "wide" : "", "aria-labelledby": "dlg-title", onclose: () => { d.remove(); opener?.focus?.(); onclose?.(); } },
    h("div", { class: "dlg" }, h("header", {}, h("h2", { id: "dlg-title" }, title), h("button", { class: "btn", type: "button", onclick: () => d.close() }, "Close")),
      h("div", { class: "body" }, body), footer.length ? h("footer", {}, footer) : null));
  document.body.append(d); d.showModal();
  return { close: () => d.close(), el: d };
}
export function confirmBox({ title, message, action, danger = true }) {
  return new Promise((resolve) => {
    const d = h("dialog", { class: "confirm", "aria-labelledby": "cf-t", onclose: () => { d.remove(); resolve(d.returnValue === "yes"); } },
      h("form", { method: "dialog", class: "dlg" }, h("header", {}, h("h2", { id: "cf-t" }, title)), h("div", { class: "body" }, h("p", {}, message)),
        h("footer", {}, h("button", { class: "btn", value: "no", autofocus: true }, "Cancel"), h("button", { class: "btn " + (danger ? "danger solid" : "primary"), value: "yes" }, action))));
    document.body.append(d); d.showModal();
  });
}
export const field = (id, label, input, hint) => h("div", { class: "fld" }, h("label", { for: id }, label), input, hint && h("small", { class: "hint" }, hint));

/** Upload a file as the raw request body (used for PDFs and Word documents). */
export async function upload(url, file, type) {
  const r = await fetch(BASE + url, { method: "POST", headers: { "Content-Type": type }, body: file });
  const data = await r.json().catch(() => ({}));
  if (r.status === 401) { location.replace(BASE + "/login"); throw new Error("Please sign in"); }
  if (!r.ok) throw new Error(data.error || `Error ${r.status}`);
  return data;
}

/* ---------- app shell: sidebar + page header, shared by every admin page ---------- */
const NS = "http://www.w3.org/2000/svg";
const ICONS = {
  jobs: "M3 3h7v9H3zM14 3h7v5h-7zM14 12h7v9h-7zM3 16h7v5H3z",
  insp: "M9 12l2 2 4-4M7 3h10a2 2 0 012 2v14a2 2 0 01-2 2H7a2 2 0 01-2-2V5a2 2 0 012-2z",
  acc: "M3 20h18M5 20V10M9.5 20V10M14.5 20V10M19 20V10M12 3l9 5H3z",
  web: "M12 3a9 9 0 100 18 9 9 0 000-18zM3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z",
  out: "M9 21H5a2 2 0 01-2-2V5a2 2 0 012-2h4M16 17l5-5-5-5M21 12H9",
  plus: "M12 5v14M5 12h14",
  search: "M11 4a7 7 0 100 14 7 7 0 000-14zM21 21l-4.3-4.3",
};
const svgEl = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v); return e; };
export function icon(name) { const s = svgEl("svg", { viewBox: "0 0 24 24", class: "ico", "aria-hidden": "true" }); s.append(svgEl("path", { d: ICONS[name] })); return s; }
function logoMark() {
  const s = svgEl("svg", { viewBox: "0 0 40 40", class: "mark", "aria-hidden": "true" });
  s.append(svgEl("rect", { x: 3, y: 2, width: 27, height: 33, rx: 4.5, fill: "#fff" }),
    ...[[8, 17], [14.5, 12], [21, 8]].map(([y, w]) => svgEl("rect", { x: 8, y, width: w, height: 3.2, rx: 1.6, fill: "#0B1B3A" })),
    svgEl("circle", { cx: 29, cy: 29, r: 9.5, fill: "#FF6A1A", stroke: "#0B1B3A", "stroke-width": 3.2 }),
    svgEl("path", { d: "M24.3 29.4l3.3 3.3 6.1-6.7", fill: "none", stroke: "#fff", "stroke-width": 2.9, "stroke-linecap": "round", "stroke-linejoin": "round" }));
  return s;
}
/** Page frame. Pass the page's own <main> as `main`. */
export function appShell({ active, title, sub, actions = [], tabs, banner, user, logout, main }) {
  const nav = [["jobs", "Jobs", BASE + "/"], ["insp", "Inspections", BASE + "/inspections"], ["acc", "Accounting", BASE + "/accounting"]];
  return [
    h("a", { class: "skip", href: "#main" }, "Skip to content"),
    h("div", { class: "app" },
      h("aside", { class: "side" },
        h("a", { class: "logo", href: BASE + "/", "aria-label": "Job board" }, logoMark(), h("span", {}, h("b", {}, "Property Inspections"), h("small", {}, "UK · admin"))),
        h("nav", { "aria-label": "Main", class: "sidenav" }, nav.map(([id, label, href]) => h("a", { href, "aria-current": active === id ? "page" : null }, icon(id), h("span", {}, label)))),
        h("div", { class: "side-foot" },
          ...(BASE ? [h("a", { href: "/", class: "navlink" }, icon("web"), h("span", {}, "Website"))] : []),
          user && h("div", { class: "who" }, h("i", { "aria-hidden": "true" }, user.slice(0, 1).toUpperCase()), h("span", {}, user)),
          h("button", { class: "navlink", type: "button", onclick: logout }, icon("out"), h("span", {}, "Sign out")))),
      h("div", { class: "content" }, banner,
        h("header", { class: "top" }, h("div", { class: "titles" }, h("h1", {}, title), sub && h("p", {}, sub)), h("div", { class: "top-actions" }, actions)),
        tabs, main)),
  ];
}
