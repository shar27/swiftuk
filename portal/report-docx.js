// Builds the next inspection report from the previous Word report: same header, logo, client table, wording and layout.
// Only the photos, the date and the iteration number change.
import { readZip, writeZip } from "./zip.js";
import { jpegSize } from "./pdf-extract.js";

const text = (xml) => [...xml.matchAll(/<w:t(?: [^>]*)?>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("")
  .replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'");
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const BLOCK = /<mc:AlternateContent>([\s\S]*?)<\/mc:AlternateContent>/g;
const FALLBACK = /<mc:Fallback>[\s\S]*?<\/mc:Fallback>/g, DRAWING = /<w:drawing>[\s\S]*?<\/w:drawing>/g;
const LONG_SIDE = 1752600, RIGHT_EDGE = 1755775, TOP = 19050;     // the photo frame used by the report layout (EMU)

function loadParts(buf) {
  const zip = readZip(buf), doc = zip.get("word/document.xml");
  if (!doc) throw new Error("That isn’t a Word report I recognise (no document found inside it).");
  return { zip, doc: doc.toString("utf8"), rels: (zip.get("word/_rels/document.xml.rels") || Buffer.alloc(0)).toString("utf8") };
}
/** The photo slots: every drawing that holds a picture (ignoring Word's old-version fallback copies). Works on original and rebuilt reports. */
const photoDrawings = (doc) => [...doc.replace(FALLBACK, "").matchAll(DRAWING)].map((m) => m[0]).filter((d) => d.includes("<pic:pic"));
const choiceOf = (inner) => /<mc:Choice[^>]*>([\s\S]*?)<\/mc:Choice>/.exec(inner)?.[1] ?? inner;

/** The label/value pairs in the report's tables, e.g. "Iteration:" -> "32". */
function tableValue(doc, label) {
  const cells = [...doc.matchAll(/<w:tc>[\s\S]*?<\/w:tc>/g)].map((m) => ({ xml: m[0], text: text(m[0]).trim() }));
  const i = cells.findIndex((c) => c.text.toLowerCase() === label.toLowerCase());
  return i >= 0 && cells[i + 1] ? { cell: cells[i + 1], value: cells[i + 1].text } : null;
}

export function readReportDocx(buf) {
  const { doc } = loadParts(buf);
  if (doc.includes(COPY_MARK)) throw new Error("That is a copy downloaded from this portal. Edit the report here instead (Past reports, Edit).");
  const slots = photoDrawings(doc).map((c) => {
    const box = /<w:txbxContent>([\s\S]*?)<\/w:p>/.exec(c);
    return { caption: box ? text(box[1] + "</w:p>").trim() : "", text: linesOf(c).filter(Boolean).join("\n") };
  });
  const address = tableValue(doc, "ADDRESS:")?.value || null, it = tableValue(doc, "Iteration:")?.value || "", date = tableValue(doc, "Date:")?.value || "";
  const client = { name: tableValue(doc, "NAME:")?.value || "", email: tableValue(doc, "EMAIL:")?.value || "", phone: tableValue(doc, "PHONE:")?.value || "" };   // the first NAME/EMAIL/PHONE boxes are the client's
  return { address, iteration: /^\d+$/.test(it) ? Number(it) : null, dateText: date || null, client, slots };
}

function setCellText(doc, label, value) {
  const found = tableValue(doc, label);
  if (!found) throw new Error(`I couldn’t find the “${label}” box in the previous report.`);
  const old = found.cell.xml;
  let first = true;
  const next = old.replace(/<w:r(?: [^>]*)?>[\s\S]*?<\/w:r>/g, (run) => {         // keep the first run's styling, drop the rest
    if (!first) return ""; first = false;
    return run.replace(/<w:t(?: [^>]*)?>[^<]*<\/w:t>/, `<w:t xml:space="preserve">${esc(value)}</w:t>`);
  });
  if (first) throw new Error(`The “${label}” box in the previous report is empty, so I can’t tell how it should look.`);
  return doc.replace(old, () => next);
}

/** Change the address (its box and the page header) and the client's details. Blank or missing values are left as they are. */
function setDetails(zip, doc, rels, { address, client }) {
  const oldAddress = tableValue(doc, "ADDRESS:")?.value || "", newAddress = String(address || "").trim();
  if (newAddress && newAddress !== oldAddress) {
    doc = setCellText(doc, "ADDRESS:", newAddress);
    for (const k of [...zip.keys()]) if (/^word\/header\d+\.xml$/.test(k)) zip.set(k, Buffer.from(zip.get(k).toString("utf8").split(`>${esc(oldAddress)}<`).join(`>${esc(newAddress)}<`), "utf8"));
    const left = [doc, ...[...zip.keys()].filter((k) => /^word\/(header|footer)\d+\.xml$/.test(k)).map((k) => zip.get(k).toString("utf8"))].some((x) => text(x.replace(FALLBACK, "")).toLowerCase().includes(oldAddress.toLowerCase()));
    // A correction that only extends the old address ("5 High St" -> "5 High St, ST1 1AA") still contains it, which is fine.
    if (left && !newAddress.toLowerCase().includes(oldAddress.toLowerCase())) throw new Error("The previous property’s address appears somewhere I can’t safely change, so I stopped rather than risk the wrong address on a report.");
  }
  // The client's own details (the first NAME / EMAIL / PHONE boxes).
  for (const [label, value] of [["NAME:", client?.name], ["EMAIL:", client?.email], ["PHONE:", client?.phone]]) {
    const v = String(value || "").trim(), cur = tableValue(doc, label);
    if (!v || !cur || v === cur.value) continue;
    if (label === "EMAIL:") { const rid = /r:id="(rId\w+)"/.exec(cur.cell.xml)?.[1]; if (rid) rels = rels.replace(new RegExp(`(<Relationship [^>]*Id="${rid}"[^>]*Target=")[^"]*(")`), (_m, a, b) => `${a}mailto:${esc(v)}${b}`); }   // keep the clickable link pointing at the new address
    doc = setCellText(doc, label, v);
  }
  return { doc, rels };
}

/* ---------- headings and notes under each photo ---------- */
const BOX = /(<w:txbxContent>)([\s\S]*?)(<\/w:txbxContent>)/;
const PARA = /<w:p(?: [^>]*)?>[\s\S]*?<\/w:p>/g;
const linesOf = (drawing) => (BOX.exec(drawing)?.[2].match(PARA) || []).map((p) => text(p).trim());

function withLines(drawing, value) {
  const lines = String(value).split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  return drawing.replace(BOX, (_m, open, inner, close) => {
    const paras = inner.match(PARA) || [];
    if (!paras.length) throw new Error("A photo heading in this report has an unexpected layout.");
    const next = lines.map((line, i) => {          // each line keeps the styling of the line it replaces; extra lines copy the last one
      const p = paras[Math.min(i, paras.length - 1)], run = /<w:r(?: [^>]*)?>(?:(?!<\/w:r>)[\s\S])*?<w:t[ >][\s\S]*?<\/w:r>/.exec(p)?.[0] || "<w:r><w:t></w:t></w:r>";
      const rPr = /<w:rPr>[\s\S]*?<\/w:rPr>/.exec(run)?.[0] || "", pPr = /<w:pPr>[\s\S]*?<\/w:pPr>/.exec(p)?.[0] || "";
      return `<w:p>${pPr}<w:r>${rPr}<w:t xml:space="preserve">${esc(line)}</w:t></w:r></w:p>`;
    });
    return open + (next.join("") || "<w:p/>") + close;
  });
}

/** Edit a stored report in place: details, date, iteration and the text under each photo. Layout and photos are untouched. */
export function editReport(buf, { address, client, dateText, iteration, captions }) {
  let { zip, doc, rels } = loadParts(buf);
  ({ doc, rels } = setDetails(zip, doc, rels, { address, client }));
  doc = setCellText(doc, "Iteration:", String(iteration));
  doc = setCellText(doc, "Date:", dateText);
  if (captions) {
    doc = doc.replace(BLOCK, (whole, inner) => inner.includes("<pic:pic") ? choiceOf(inner) : whole);
    let k = 0;
    doc = doc.replace(DRAWING, (d) => {
      if (!d.includes("<pic:pic")) return d;
      const v = captions[k++];
      return v == null || v.trim() === linesOf(d).filter(Boolean).join("\n") ? d : withLines(d, v);
    });
  }
  zip.set("word/_rels/document.xml.rels", Buffer.from(rels, "utf8"));
  zip.set("word/document.xml", Buffer.from(doc, "utf8"));
  return writeZip(zip);
}

/* ---------- the downloaded copy ---------- */
// The stored layout bundles each photo and its heading into a floating group, which Google Docs, phone previews and other
// viewers don't draw. The downloaded copy holds the same content as ordinary pictures in table rows, which they do.
const PIC_URI = "http://schemas.openxmlformats.org/drawingml/2006/picture";
const COPY_MARK = 'name="PortalPhoto';

function topLevelParagraphs(doc) {                 // [start, end] of each paragraph that isn't inside another one (text boxes nest them)
  const out = []; let depth = 0, start = 0;
  for (const m of doc.matchAll(/<w:p(?=[ >/])[^>]*>|<\/w:p>/g)) {
    if (m[0].startsWith("</")) { if (--depth === 0) out.push([start, m.index + m[0].length]); }
    else if (!m[0].endsWith("/>")) { if (depth++ === 0) start = m.index; }
  }
  return out;
}

function row(drawing, n) {
  const pic = /<pic:pic[\s>][\s\S]*?<\/pic:pic>/.exec(drawing)?.[0], size = pic && /<pic:spPr>[\s\S]*?<a:ext cx="(\d+)" cy="(\d+)"/.exec(pic);
  if (!size) throw new Error("A photo slot in this report has an unexpected layout.");
  const [, cx, cy] = size, colour = /<a:srgbClr val="([0-9A-Fa-f]{6})"/.exec(drawing)?.[1] || "808080";
  const picture = pic.replace(/<a:off x="-?\d+" y="-?\d+"\/>/, '<a:off x="0" y="0"/>');
  const cell = (w, body) => `<w:tc><w:tcPr><w:tcW w:w="${w}" w:type="dxa"/><w:tcBorders><w:top w:val="single" w:sz="16" w:space="0" w:color="${colour}"/></w:tcBorders></w:tcPr>${body}</w:tc>`;
  const inline = `<w:p><w:pPr><w:spacing w:before="0" w:after="200"/><w:jc w:val="right"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${1000 + n}" ${COPY_MARK} ${n}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="${PIC_URI}">${picture}</a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  return `<w:tr><w:trPr><w:cantSplit/></w:trPr>${cell(2900, inline)}${cell(7900, BOX.exec(drawing)?.[2] || "<w:p/>")}</w:tr>`;
}

export function downloadCopy(buf) {
  let { zip, doc } = loadParts(buf);
  doc = doc.replace(BLOCK, (whole, inner) => inner.includes("<pic:pic") ? choiceOf(inner) : whole);
  const blocks = [];                                 // runs of neighbouring photo paragraphs become one table
  for (const [start, end] of topLevelParagraphs(doc)) {
    const p = doc.slice(start, end), drawings = (p.match(DRAWING) || []).filter((d) => d.includes("<pic:pic"));
    if (!drawings.length) continue;
    const y = (d) => Number(/<wp:positionV[^>]*>\s*<wp:posOffset>(-?\d+)/.exec(d)?.[1] ?? -Infinity);
    drawings.sort((a, b) => (y(a) === y(b) ? 0 : y(a) - y(b)));
    const last = blocks.at(-1);
    if (last && !doc.slice(last.end, start).trim()) { last.end = end; last.drawings.push(...drawings); } else blocks.push({ start, end, drawings });
  }
  let n = 0, out = "", at = 0;
  for (const b of blocks) {
    const none = ["top", "left", "bottom", "right", "insideH", "insideV"].map((s) => `<w:${s} w:val="nil"/>`).join("");
    out += doc.slice(at, b.start) + `<w:tbl><w:tblPr><w:tblW w:w="10800" w:type="dxa"/><w:tblBorders>${none}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr><w:tblGrid><w:gridCol w:w="2900"/><w:gridCol w:w="7900"/></w:tblGrid>${b.drawings.map((d) => row(d, ++n)).join("")}</w:tbl>`;
    at = b.end;
  }
  zip.set("word/document.xml", Buffer.from(out + doc.slice(at), "utf8"));
  return writeZip(zip);
}

function reshape(choice, w, h) {
  // Resize this photo's frame to the new photo's shape, keeping the long side at the standard size, right edge fixed.
  const long = LONG_SIDE, picW = w >= h ? long : Math.round((long * w) / h), picH = w >= h ? Math.round((long * h) / w) : long;
  const oldH = Number(/<wp:extent cx="\d+" cy="(\d+)"/.exec(choice)?.[1]), newH = TOP + picH;
  if (!oldH) throw new Error("A photo slot in the previous report has an unexpected layout.");
  let out = choice.replace(/(<pic:spPr>\s*<a:xfrm>\s*)<a:off x="-?\d+" y="-?\d+"\/>\s*<a:ext cx="\d+" cy="\d+"\/>/, `$1<a:off x="${RIGHT_EDGE - picW}" y="${TOP}"/><a:ext cx="${picW}" cy="${picH}"/>`);
  if (newH !== oldH) out = out.split(`cy="${oldH}"`).join(`cy="${newH}"`);          // group, its child box and the text box that spans it
  return out;
}

/**
 * @param templateBuf the previous report (.docx)
 * @param photos      [{ jpeg: Buffer }] in order
 * @param opts        { dateText, iteration }
 */
/** Add or remove photo spots so there are exactly `n`. Extra ones repeat the last full row of the layout. */
function fitSlots(doc, n, dropped) {
  const have = photoDrawings(doc).length;
  if (n < have) { let k = 0; return doc.replace(DRAWING, (d) => (!d.includes("<pic:pic") || k++ < n ? d : (dropped(d), ""))); }
  const paras = topLevelParagraphs(doc).map(([a, b]) => ({ a, b, count: photoDrawings(doc.slice(a, b)).length })).filter((p) => p.count);
  const most = Math.max(...paras.map((p) => p.count)), proto = paras.filter((p) => p.count === most).at(-1);
  const clean = doc.slice(proto.a, proto.b).replace(/<w:br w:type="page"\/>|<w:lastRenderedPageBreak\/>|<w:sectPr[\s\S]*?<\/w:sectPr>| wp14:(?:anchorId|editId)="[^"]*"/g, "");
  let extra = "", left = n - have, id = 5000;
  while (left > 0) {
    let k = 0;
    extra += clean.replace(DRAWING, (d) => (!d.includes("<pic:pic") || k++ < left ? d.replace(/<wp:docPr id="\d+"/, () => `<wp:docPr id="${id++}"`) : ""));
    left -= most;
  }
  const at = paras.at(-1).b;
  return doc.slice(0, at) + extra + doc.slice(at);
}

export function buildReport(templateBuf, photos, { dateText, iteration, address, client, fit }) {
  let { zip, doc, rels } = loadParts(templateBuf);
  const slotCount = photoDrawings(doc).length;
  if (slotCount !== photos.length && !(fit && photos.length && slotCount)) throw new Error(`The previous report has ${slotCount} photo spots but this PDF has ${photos.length} photos. They need to match, so check the PDF is for the same visit list.`);
  if (!/^\d+$/.test(String(iteration)) || Number(iteration) < 1) throw new Error("Iteration must be a whole number.");
  if (!String(dateText || "").trim()) throw new Error("Enter the date for the report.");

  const relRe = (id) => new RegExp(`<Relationship [^>]*Id="${id}"[^>]*/>`);
  const relTarget = (id) => /Target="([^"]+)"/.exec(relRe(id).exec(rels)?.[0] || "")?.[1];
  const drop = new Set();                                    // old media files to delete if nothing else uses them
  // 1. Word keeps a second, older-format copy of each grouped picture. Remove it (and its image) and keep the current one.
  doc = doc.replace(BLOCK, (whole, inner) => {
    if (!inner.includes("<pic:pic")) return whole;
    for (const m of inner.matchAll(/<v:imagedata[^>]*r:id="(rId\d+)"/g)) { const t = relTarget(m[1]); if (t) drop.add(t); rels = rels.replace(relRe(m[1]), ""); }
    return choiceOf(inner);
  });
  if (slotCount !== photos.length) doc = fitSlots(doc, photos.length, (d) => { const id = /r:embed="(rId\w+)"/.exec(d)?.[1], t = id && relTarget(id); if (t) { drop.add(t); rels = rels.replace(relRe(id), ""); } });
  // 2. Put each new photo into its slot and reshape the frame to the photo's orientation.
  let k = 0;
  doc = doc.replace(DRAWING, (drawing) => {
    if (!drawing.includes("<pic:pic")) return drawing;
    const i = k++, p = photos[i], size = jpegSize(p.jpeg);
    if (!size) throw new Error(`Photo ${i + 1} isn’t a readable JPEG.`);
    const oldEmbed = /r:embed="(rId\w+)"/.exec(drawing)?.[1], t = oldEmbed && relTarget(oldEmbed);
    if (t) drop.add(t); if (oldEmbed) rels = rels.replace(relRe(oldEmbed), "");
    const id = `rIdPhoto${i + 1}`, file = `media/report_photo_${i + 1}.jpeg`;
    zip.set(`word/${file}`, Buffer.from(p.jpeg));
    rels = rels.replace("</Relationships>", `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="${file}"/></Relationships>`);
    return reshape(drawing.replace(/r:embed="rId\w+"/, `r:embed="${id}"`), size.width, size.height);
  });
  for (const t of drop) if (!rels.includes(`Target="${t}"`) && !/^media\/report_photo_\d+\.jpeg$/.test(t)) zip.delete(`word/${t}`);
  zip.set("word/_rels/document.xml.rels", Buffer.from(rels, "utf8"));

  doc = setCellText(doc, "Iteration:", String(iteration));
  doc = setCellText(doc, "Date:", dateText);

  const newAddress = String(address || "").trim();
  ({ doc, rels } = setDetails(zip, doc, rels, { address, client }));
  zip.set("word/_rels/document.xml.rels", Buffer.from(rels, "utf8"));
  zip.set("word/document.xml", Buffer.from(doc, "utf8"));

  const ct = zip.get("[Content_Types].xml").toString("utf8");
  if (!/Extension="jpe?g"/i.test(ct)) zip.set("[Content_Types].xml", Buffer.from(ct.replace(/(<Types[^>]*>)/, '$1<Default Extension="jpeg" ContentType="image/jpeg"/>'), "utf8"));
  const core = zip.get("docProps/core.xml");
  if (core) zip.set("docProps/core.xml", Buffer.from(core.toString("utf8").replace(/(<dcterms:modified[^>]*>)[^<]*/, `$1${new Date().toISOString().replace(/\.\d+Z$/, "Z")}`), "utf8"));

  const buffer = writeZip(zip);
  const back = readReportDocx(buffer);                       // read our own output back as a safety net
  if (back.iteration !== Number(iteration) || back.dateText !== dateText || back.slots.length !== photos.length || (newAddress && back.address !== newAddress)) throw new Error("The new report didn’t come out as expected, so I stopped. Nothing was saved.");
  return buffer;
}

export const fileNameFor = (address, dateText, iteration) => `Property_Inspection_Findings_${String(address || "report").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim()}_${String(dateText).replace(/[^0-9]+/g, "_").replace(/^_|_$/g, "")}_${iteration}.docx`;
