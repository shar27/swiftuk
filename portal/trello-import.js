// Brings cards from a Trello board export (.json) onto the job board.
// Safe to run twice: each card is remembered by its Trello id, so nothing is duplicated.
// It writes straight to the database, so it never sends customer or alert emails.
import { db } from "./db.js";

const LIST_TO_STATUS = [[/^(to ?do|inbox|new|backlog)/i, "new"], [/^(doing|in progress|working)/i, "in_progress"], [/^(done|complete|completed|finished)/i, "done"]];
const statusFor = (listName) => LIST_TO_STATUS.find(([re]) => re.test(String(listName).trim()))?.[1] || "new";
const stamp = (d) => new Date(d).toISOString().slice(0, 19).replace("T", " ");                       // SQLite's own datetime format (UTC)
const ukDate = (d) => (d ? new Date(d).toLocaleDateString("en-CA", { timeZone: "Europe/London" }) : "");   // YYYY-MM-DD as the customer sees it
const createdAt = (cardId) => stamp(parseInt(String(cardId).slice(0, 8), 16) * 1000);                // a Trello id starts with its creation time

/** @param board the parsed Trello export  @param opts { dryRun } */
export function importTrello(board, { dryRun = false } = {}) {
  if (!board || !Array.isArray(board.cards) || !Array.isArray(board.lists)) throw new Error("That doesn’t look like a Trello board export (no cards or lists found).");
  const lists = new Map(board.lists.map((l) => [l.id, l.name]));
  const comments = new Map();
  for (const a of board.actions || []) if (a.type === "commentCard" && a.data?.card?.id && a.data.text) (comments.get(a.data.card.id) || comments.set(a.data.card.id, []).get(a.data.card.id)).push({ date: a.date, text: String(a.data.text) });

  const have = new Set(db.prepare("SELECT source_ref FROM jobs WHERE source_ref LIKE 'trello:%'").all().map((r) => r.source_ref));
  const summary = { cards: board.cards.length, imported: 0, alreadyThere: 0, archived: 0, byStatus: { new: 0, in_progress: 0, done: 0 }, skippedAttachments: 0 };
  const rows = [];
  for (const c of board.cards) {
    const ref = `trello:${c.id}`;
    if (have.has(ref)) { summary.alreadyThere++; continue; }
    const status = c.closed ? "done" : statusFor(lists.get(c.idList));                               // archived cards are finished business
    const name = String(c.name || "").replace(/\s+/g, " ").trim() || "(no title)";
    const notes = [];
    if (name.length > 140) notes.push(`Full title: ${name}`);
    if (String(c.desc || "").trim()) notes.push(String(c.desc).trim());
    const cm = (comments.get(c.id) || []).sort((a, b) => a.date.localeCompare(b.date));
    if (cm.length) notes.push("Comments from Trello:\n" + cm.map((x) => `${ukDate(x.date)}: ${x.text}`).join("\n"));
    for (const at of c.attachments || []) { notes.push(`(Trello attachment not copied: ${at.name || "file"})`); summary.skippedAttachments++; }
    if (c.closed) { notes.push("(Archived in Trello)"); summary.archived++; }
    rows.push({ ref, status, title: name.slice(0, 140), notes: notes.join("\n\n").slice(0, 4000), due: ukDate(c.due), created: createdAt(c.id), updated: c.dateLastActivity ? stamp(c.dateLastActivity) : createdAt(c.id), pos: Number(c.pos) || 0, activity: c.dateLastActivity || "" });
    summary.imported++; summary.byStatus[status]++;
  }
  if (dryRun || !rows.length) return summary;

  // Newest activity first in Done (so the latest finished jobs are at the top); Trello's own order elsewhere.
  rows.sort((a, b) => (a.status === "done" && b.status === "done" ? b.activity.localeCompare(a.activity) : a.pos - b.pos));
  const ins = db.prepare(`INSERT INTO jobs (title, description, status, due_date, priority, source_ref, created_at, updated_at, position) VALUES (?,?,?,?,?,?,?,?,?)`);
  db.exec("BEGIN");
  try {
    const next = Object.fromEntries(["new", "in_progress", "done"].map((s) => [s, db.prepare("SELECT COALESCE(MAX(position), -1) + 1 AS n FROM jobs WHERE status = ?").get(s).n]));
    for (const r of rows) ins.run(r.title, r.notes, r.status, r.due, "normal", r.ref, r.created, r.updated, next[r.status]++);
    db.exec("COMMIT");
  } catch (e) { db.exec("ROLLBACK"); throw e; }
  return summary;
}
