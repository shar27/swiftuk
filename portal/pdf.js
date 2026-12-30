// PDF copies of an invoice and an inspection report, for attaching to emails.
import PDFDocument from "pdfkit";
import { readZip } from "./zip.js";
import { parse, kid, val, all } from "./report-view.js";

const MARGIN = 36;
function collect(doc) {
  const chunks = [];
  return new Promise((resolve, reject) => { doc.on("data", (c) => chunks.push(c)); doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject); });
}

/* ---------- invoice ---------- */
export function invoicePdf(inv, s, { gbp, date }) {
  const doc = new PDFDocument({ size: "A4", margin: MARGIN + 10 }), done = collect(doc);
  const L = doc.page.margins.left, W = doc.page.width - L * 2, vat = s.vat_registered === "1";
  const bold = (t, size = 10) => doc.font("Helvetica-Bold").fontSize(size).text(t, { width: W });
  const plain = (t, opts = {}) => doc.font("Helvetica").fontSize(10).text(t, { width: W, ...opts });
  if (s.logo) { doc.image(s.logo, L, doc.page.margins.top, { fit: [180, 70] }); doc.x = L; doc.y = doc.page.margins.top + 84; }
  bold(vat ? "VAT invoice" : "Invoice", 22); plain(inv.number || ""); doc.moveDown();
  // Who it's from on the left, who it's to on the right.
  const top = doc.y, half = W / 2 - 12;
  const column = (x, align, name, lines) => {
    doc.font("Helvetica-Bold").fontSize(10).text(name, x, top, { width: half, align });
    doc.font("Helvetica").text(lines.filter(Boolean).join("\n"), x, doc.y, { width: half, align });
    return doc.y;
  };
  const end = Math.max(
    column(L, "left", s.business_name || "", [s.business_address, s.company_number && `Company no. ${s.company_number}`, vat && s.vat_number && `VAT no. ${s.vat_number}`, s.business_email, s.business_phone]),
    column(L + W - half, "right", "Bill to", [inv.customer_name, inv.customer_address]));
  doc.x = L; doc.y = end;
  doc.moveDown(); plain(`Invoice date: ${date(inv.issue_date)}\nDue date: ${date(inv.due_date)}`); doc.moveDown(1.5);

  const cols = [W - 210, 40, 80, 90];
  const row = (cells, font = "Helvetica") => {
    doc.font(font).fontSize(10);
    const h = Math.max(...cells.map((c, i) => doc.heightOfString(c, { width: cols[i] - 8 }))) + 10;
    if (doc.y + h > doc.page.height - doc.page.margins.bottom) doc.addPage();
    const y = doc.y; let x = L;
    cells.forEach((c, i) => { doc.text(c, x + 4, y + 5, { width: cols[i] - 8, align: i ? "right" : "left" }); x += cols[i]; });
    doc.moveTo(L, y + h).lineTo(L + W, y + h).lineWidth(0.5).strokeColor("#999999").stroke();
    doc.x = L; doc.y = y + h;
  };
  row(["Description", "Qty", "Price", "Amount"], "Helvetica-Bold");
  for (const l of inv.lines) row([l.description, String(+l.qty), gbp(l.unit_pence), gbp(Math.round(l.qty * l.unit_pence))]);
  doc.moveDown(0.5);
  const sum = (k, v, font = "Helvetica") => { const y = doc.y; doc.font(font).fontSize(10).text(k, L + W - 220, y, { width: 120, align: "right" }).text(v, L + W - 94, y, { width: 90, align: "right" }); doc.x = L; };
  sum("Subtotal", gbp(inv.net_pence));
  if (vat) sum(`VAT at ${inv.vat_rate}%`, gbp(inv.vat_pence));
  sum("Total", gbp(inv.total_pence), "Helvetica-Bold");
  if (inv.paid_pence) { sum("Paid", `-${gbp(inv.paid_pence)}`); sum("Balance due", gbp(inv.balance_pence), "Helvetica-Bold"); }
  for (const [title, body] of [["How to pay", s.payment_details], ["Notes", inv.notes], ["", s.invoice_footer]]) if (body) { doc.moveDown(1.5); if (title) bold(title); plain(body); }
  doc.end();
  return done;
}

/* ---------- inspection report ---------- */
// Lays out the text, tables and pictures of the downloaded Word copy (see report-docx.js).
export function reportPdf(docx) {
  const zip = readZip(docx);
  const part = (file) => {
    const rels = zip.get(`word/_rels/${file}.rels`)?.toString("utf8") || "";
    const targets = new Map([...rels.matchAll(/<Relationship [^>]*>/g)].map((m) => [/Id="([^"]+)"/.exec(m[0])?.[1], /Target="([^"]+)"/.exec(m[0])?.[1]]));
    return { root: parse(zip.get(`word/${file}`).toString("utf8")).kids[0], targets };
  };
  const doc = new PDFDocument({ size: "LETTER", margin: MARGIN, autoFirstPage: false }), done = collect(doc);
  const headers = [...zip.keys()].map((k) => /^word\/(header\d+\.xml)$/.exec(k)?.[1]).filter(Boolean).map(part);
  const W = 612 - MARGIN * 2, BOTTOM = 792 - MARGIN;

  // A paragraph becomes a list of things to draw: its pictures, then its text in the style of its first run.
  function paragraph(p, targets) {
    const items = [];
    for (const d of all(p, "w:drawing")) {
      const file = targets.get(all(d, "a:blip")[0]?.attrs["r:embed"]), data = file && zip.get(`word/${file}`), ext = all(d, "wp:extent")[0]?.attrs;
      if (data && ext) items.push({ image: data, w: Number(ext.cx) / 12700, h: Number(ext.cy) / 12700 });
    }
    const runs = all(p, "w:r").filter((r) => kid(r, "w:t")), text = runs.map((r) => r.kids.filter((k) => k.name === "w:t").map((t) => t.kids.join("")).join("")).join("");
    const pr = kid(runs[0], "w:rPr"), jc = val(kid(p, "w:pPr"), "w:jc");
    if (text.trim() || !items.length) items.push({ text, size: Number(val(pr, "w:sz") || 22) / 2, bold: !!kid(pr, "w:b"), align: jc === "center" || jc === "right" ? jc : "left" });
    return items;
  }
  const style = (i) => doc.font(i.bold ? "Helvetica-Bold" : "Helvetica").fontSize(i.size);
  const fit = (i, w) => Math.min(1, w / i.w);
  const height = (items, w) => items.reduce((n, i) => n + (i.image ? i.h * fit(i, w) : i.text ? style(i).heightOfString(i.text, { width: w }) : i.size * 1.15), 0);
  function draw(items, x, y, w, align) {
    for (const i of items) {
      if (i.image) { const k = fit(i, w), iw = i.w * k; doc.image(i.image, x + (align === "right" ? w - iw : align === "center" ? (w - iw) / 2 : 0), y, { width: iw, height: i.h * k }); y += i.h * k; }
      else if (i.text) { style(i).fillColor("#000000").text(i.text, x, y, { width: w, align: i.align, lineBreak: true }); y += style(i).heightOfString(i.text, { width: w }); }
      else y += i.size * 1.15;
    }
    return y;
  }

  let y = 0;
  const newPage = () => {
    doc.addPage(); y = MARGIN;
    for (const h of headers) for (const p of h.root.kids.filter((k) => k.name === "w:p")) { const items = paragraph(p, h.targets); if (items.every((i) => !i.image && !i.text.trim())) continue; y = draw(items, MARGIN, y, W, val(kid(p, "w:pPr"), "w:jc")); }
    y += 6;
  };
  const room = (h) => { if (y + h > BOTTOM) newPage(); };

  function table(t, targets) {
    const grid = val(kid(t, "w:tblPr"), "w:tblStyle") === "TableGrid";
    for (const tr of t.kids.filter((k) => k.name === "w:tr")) {
      const cells = tr.kids.filter((k) => k.name === "w:tc").map((tc) => {
        const pr = kid(tc, "w:tcPr"), top = kid(kid(pr, "w:tcBorders"), "w:top")?.attrs["w:color"];
        const ps = tc.kids.filter((k) => k.name === "w:p");
        return { w: Number(kid(pr, "w:tcW")?.attrs["w:w"] || 4320) / 20, top, align: val(kid(ps[0], "w:pPr"), "w:jc"), items: ps.flatMap((p) => paragraph(p, targets)) };
      });
      const k = Math.min(1, W / cells.reduce((n, c) => n + c.w, 0));
      const h = Math.max(...cells.map((c) => height(c.items, c.w * k - 8))) + 4;
      room(h);
      let x = MARGIN;
      for (const c of cells) {
        const w = c.w * k;
        if (grid) doc.rect(x, y, w, h).lineWidth(0.5).strokeColor("#000000").stroke();
        else if (c.top) doc.moveTo(x, y).lineTo(x + w, y).lineWidth(1.5).strokeColor(`#${c.top}`).stroke();
        draw(c.items, x + 4, y + 2, w - 8, c.align); x += w;
      }
      y += h;
    }
  }

  const { root, targets } = part("document.xml");
  let fresh = true, blank = true;          // start a page only when there's something to put on it, so no empty sheets
  for (const k of kid(root, "w:body").kids) {
    const items = k.name === "w:p" ? paragraph(k, targets) : null, empty = items && items.every((i) => !i.image && !i.text?.trim());
    if (k.name === "w:tbl" || (items && !empty)) {
      if (fresh) { newPage(); fresh = false; }
      blank = false;
      if (k.name === "w:tbl") table(k, targets);
      else { room(height(items, W)); y = draw(items, MARGIN, y, W, "left"); }
    } else if (empty && !blank) y += 8;
    if (k.name === "w:p" && kid(kid(k, "w:pPr"), "w:sectPr")) { fresh = true; blank = true; }
  }
  if (!doc.bufferedPageRange().count) newPage();
  doc.end();
  return done;
}
