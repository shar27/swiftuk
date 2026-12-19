export const BASE = document.querySelector<HTMLMetaElement>('meta[name="base"]')?.content.replace("__BASE__", "") || "";

export class ApiError extends Error {
  constructor(message: string, public status: number, public restart = false) {
    super(message);
  }
}

const toLogin = () => location.replace(BASE + "/login");

async function parse(r: Response) {
  const data = await r.json().catch(() => ({}));
  return data as Record<string, any>;
}

/** JSON call to the portal API. Throws ApiError with the server's message; a 401 sends you to the sign-in page. */
export async function api<T = any>(method: string, url: string, body?: unknown, { signInOn401 = true } = {}): Promise<T> {
  const r = await fetch(BASE + url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: method === "GET" || method === "DELETE" ? undefined : JSON.stringify(body ?? {}),
  });
  const data = await parse(r);
  if (r.status === 401 && signInOn401) {
    toLogin();
    throw new ApiError("Please sign in", 401);
  }
  if (!r.ok) throw new ApiError(data.error || `Error ${r.status}`, r.status, !!data.restart);
  return data as T;
}

/** Like api() but hands back non-2xx answers that carry a result, such as a failed email send. */
export async function apiResult<T = any>(method: string, url: string, body?: unknown): Promise<{ ok: boolean; data: T }> {
  const r = await fetch(BASE + url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });
  const data = await parse(r);
  if (r.status === 401) {
    toLogin();
    throw new ApiError("Please sign in", 401);
  }
  if (!r.ok && !data.status) throw new ApiError(data.error || `Error ${r.status}`, r.status);
  return { ok: r.ok, data: data as T };
}

/** Upload a file as the raw request body (PDFs and Word documents). */
export async function upload<T = any>(url: string, file: File, type: string): Promise<T> {
  const r = await fetch(BASE + url, { method: "POST", headers: { "Content-Type": type }, body: file });
  const data = await parse(r);
  if (r.status === 401) {
    toLogin();
    throw new ApiError("Please sign in", 401);
  }
  if (!r.ok) throw new ApiError(data.error || `Error ${r.status}`, r.status);
  return data as T;
}

const GBP = new Intl.NumberFormat("en-GB", { style: "currency", currency: "GBP" });
export const money = (pence: number) => GBP.format(pence / 100);

/** "1,234.5" -> 123450. NaN when it isn't a clean amount. Done on the text, so there's no float rounding. */
export function parsePounds(text: string): number {
  const t = String(text).replace(/[£,\s]/g, "");
  const m = /^(-?)(\d+)(?:\.(\d{1,2}))?$/.exec(t);
  if (!m) return NaN;
  const p = Number(m[2]) * 100 + Number((m[3] || "").padEnd(2, "0") || 0);
  return m[1] ? -p : p;
}
export const poundsText = (pence: number) => (pence / 100).toFixed(2);
export const todayIso = () => new Date().toLocaleDateString("en-CA");
export const fmtDate = (iso?: string | null) =>
  iso ? new Date(iso + "T00:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" }) : "";
export const fmtDay = (iso?: string | null) =>
  iso ? new Date(iso + "T00:00:00").toLocaleDateString("en-GB", { day: "numeric", month: "short" }) : "";

export const errMsg = (e: unknown) => (e instanceof Error ? e.message : String(e));
