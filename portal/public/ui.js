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
