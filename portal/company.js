// Our own public record, read from Companies House (the free public pages, no key needed) and kept so it shows instantly.
import { db } from "./db.js";

db.exec("CREATE TABLE IF NOT EXISTS company_record (id INTEGER PRIMARY KEY CHECK (id = 1), data TEXT NOT NULL, fetched_at TEXT NOT NULL)");
const HOME = "https://find-and-update.company-information.service.gov.uk/company/";
export const DEFAULT_NUMBER = "15244665";
export const url = (number) => HOME + encodeURIComponent(number);

const ENTITY = { amp: "&", lt: "<", gt: ">", quot: '"', nbsp: " ", "#39": "'", "#x27": "'" };
const text = (h) => String(h ?? "").replace(/<[^>]*>/g, " ").replace(/&(#x?\w+|\w+);/g, (m, e) => ENTITY[e] ?? m).replace(/\s+/g, " ").trim();
const byId = (html, id) => text(new RegExp(`<(\\w+)[^>]*\\bid="${id}"[^>]*>([\\s\\S]*?)</\\1>`).exec(html)?.[2]);
const first = (html, re) => text(re.exec(html)?.[1]);
/** Numbered blocks on the officers and control pages: officer-name-1, officer-name-2... */
const numbered = (html, prefix, read) => { const out = []; for (let n = 1; n <= 50 && byId(html, `${prefix}-name-${n}`); n++) out.push(read(n)); return out; };

export function parse(number, overview, officers = "", control = "") {
  const pair = (after) => { const m = new RegExp(`${after}\\s*<strong>([^<]*)</strong>[\\s\\S]{0,120}?due by\\s*<strong>([^<]*)</strong>`).exec(overview); return { next: text(m?.[1]), due: text(m?.[2]) }; };
  const sic = []; for (let n = 0; n < 4 && byId(overview, `sic${n}`); n++) sic.push(byId(overview, `sic${n}`));
  const out = {
    number, name: first(overview, /<h1[^>]*>([\s\S]*?)<\/h1>/), status: byId(overview, "company-status"), type: byId(overview, "company-type"),
    incorporated: byId(overview, "company-creation-date"), address: first(overview, /Registered office address<\/dt>\s*<dd[^>]*>([\s\S]*?)<\/dd>/),
    accounts: pair("Next accounts made up to"), confirmation: pair("Next statement date"), sic,
    officers: numbered(officers, "officer", (n) => ({ name: byId(officers, `officer-name-${n}`), role: byId(officers, `officer-role-${n}`),
      appointed: byId(officers, `officer-appointed-on-${n}`), resigned: byId(officers, `officer-resigned-on-${n}`) })),
    control: numbered(control, "psc", (n) => ({ name: byId(control, `psc-name-${n}`), ceased: byId(control, `psc-ceased-on-${n}`),
      nature: [...control.matchAll(new RegExp(`id="psc-noc-${n}-[\\w-]+"[^>]*>([\\s\\S]*?)</dd>`, "g"))].map((m) => text(m[1])) })),
  };
  if (!out.name || !out.status) throw new Error("Companies House sent a page we couldn’t read");
  return out;
}

export function saved() {
  const r = db.prepare("SELECT data, fetched_at FROM company_record WHERE id = 1").get();
  return r ? { ...JSON.parse(r.data), fetched_at: r.fetched_at } : null;
}

export async function refresh(number = DEFAULT_NUMBER, get = fetch) {
  // Their pages are sometimes very slow, so each one gets a second go.
  const page = async (path) => {
    const load = () => get(url(number) + path, { signal: AbortSignal.timeout(30000), headers: { "User-Agent": "company-record/1.0" } });
    let res;
    try { res = await load().catch(load); } catch { throw new Error("Companies House didn’t answer. Try again later."); }
    if (!res.ok) throw new Error(res.status === 404 ? "Companies House has no company with that number" : "Companies House didn’t answer. Try again later.");
    return res.text();
  };
  const data = parse(number, await page(""), await page("/officers"), await page("/persons-with-significant-control"));
  db.prepare("INSERT OR REPLACE INTO company_record (id, data, fetched_at) VALUES (1, ?, datetime('now'))").run(JSON.stringify(data));
  return saved();
}
