import { test } from "node:test";
import assert from "node:assert/strict";

process.env.DB_PATH = ":memory:";
const { db } = await import("../db.js");
const quotes = await import("../quotes.js");
const assist = await import("../assist.js");

test("only real sales are priced, and the AI can't cite an invoice that doesn't exist", async () => {
  const add = (number, status, pence) => {
    const id = Number(db.prepare("INSERT INTO invoices (number, token, status, customer_name, issue_date, due_date) VALUES (?, ?, ?, 'Ann', '2026-01-02', '2026-01-16')").run(number, "t" + number, status).lastInsertRowid);
    db.prepare("INSERT INTO invoice_lines (invoice_id, position, description, qty, unit_pence) VALUES (?, 0, 'Drain down', 1, ?)").run(id, pence);
  };
  add("T1", "issued", 30000); add("T2", "draft", 99900);
  const sales = quotes.sales().filter((s) => s.number.startsWith("T"));
  assert.deepEqual(sales.map((s) => [s.number, s.total_pence]), [["T1", 30000]]);
  assist.useClientForTests({ beta: { messages: { create: async (req) => {
    assert.match(req.messages[0].content, /Drain down/);
    return { stop_reason: "end_turn", content: [{ type: "text", text: JSON.stringify({ answer: "£300", invoices: ["T1", "NOPE"], suggested_pence: 30000 }) }] };
  } } } });
  assert.deepEqual(await assist.askPrices("drain down?", sales, quotes.costs()), { answer: "£300", invoices: ["T1"], suggested_pence: 30000 });
});
