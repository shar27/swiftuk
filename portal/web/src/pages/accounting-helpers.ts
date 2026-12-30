import type { Settings } from "../types";

export const TABS = [["overview", "Overview"], ["invoices", "Invoices"], ["transactions", "Transactions"], ["square", "Square"], ["reports", "Reports"], ["settings", "Settings"]] as const;
export type Tab = (typeof TABS)[number][0];
export const STATE_LABEL: Record<string, string> = { draft: "Draft", due: "Awaiting payment", part_paid: "Part paid", overdue: "Overdue", paid: "Paid", void: "Void" };
export const PRESETS = [["fy", "This financial year"], ["lastfy", "Last financial year"], ["month", "This month"], ["lastmonth", "Last month"], ["3m", "Last 3 months"], ["custom", "Custom dates"]] as const;

export const iso = (d: Date) => d.toLocaleDateString("en-CA");
export const vatOn = (s: Settings) => s.vat_registered === "1";

/** The financial year containing today (offset 0), or the one before (-1), from the saved year-end. */
export function fyRange(s: Settings, offset = 0): [string, string] {
  const [m, d] = (s.year_end || "03-31").split("-").map(Number);
  const t = new Date(); t.setHours(0, 0, 0, 0);
  const end = new Date(t.getFullYear(), m - 1, d);
  if (end < t) end.setFullYear(end.getFullYear() + 1);
  end.setFullYear(end.getFullYear() + offset);
  const start = new Date(end); start.setFullYear(start.getFullYear() - 1); start.setDate(start.getDate() + 1);
  return [iso(start), iso(end)];
}
export function presetRange(s: Settings, p: string): [string, string] | null {
  const t = new Date();
  if (p === "fy") return fyRange(s, 0);
  if (p === "lastfy") return fyRange(s, -1);
  if (p === "month") return [iso(new Date(t.getFullYear(), t.getMonth(), 1)), iso(new Date(t.getFullYear(), t.getMonth() + 1, 0))];
  if (p === "lastmonth") return [iso(new Date(t.getFullYear(), t.getMonth() - 1, 1)), iso(new Date(t.getFullYear(), t.getMonth(), 0))];
  if (p === "3m") return [iso(new Date(t.getFullYear(), t.getMonth() - 2, 1)), iso(new Date(t.getFullYear(), t.getMonth() + 1, 0))];
  return null;
}

/* ---------- bank CSV parsing ---------- */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [], cell = "", q = false;
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (q) { if (c === '"') { if (text[i + 1] === '"') { cell += '"'; i++; } else q = false; } else cell += c; }
    else if (c === '"') q = true;
    else if (c === ",") { row.push(cell); cell = ""; }
    else if (c === "\n" || c === "\r") { if (c === "\r" && text[i + 1] === "\n") i++; row.push(cell); if (row.some((x) => x.trim())) rows.push(row); row = []; cell = ""; }
    else cell += c;
  }
  row.push(cell);
  if (row.some((x) => x.trim())) rows.push(row);
  return rows;
}
export function parseDate(s: string): string | null {
  s = String(s).trim().replace(/^\uFEFF/, "");
  let m = /^(\d{4})-(\d{2})-(\d{2})/.exec(s);
  if (m) return `${m[1]}-${m[2]}-${m[3]}`;
  m = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/.exec(s); // UK banks: day first
  if (m) { const y = m[3].length === 2 ? "20" + m[3] : m[3]; return `${y}-${m[2].padStart(2, "0")}-${m[1].padStart(2, "0")}`; }
  const t = Date.parse(s + " UTC");
  return Number.isNaN(t) ? null : new Date(t).toISOString().slice(0, 10);
}
