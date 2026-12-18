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
  const slots = photoDrawings(doc).map((c) => {
    const box = /<w:txbxContent>([\s\S]*?)<\/w:p>/.exec(c);
    return { caption: box ? text(box[1] + "</w:p>").trim() : "" };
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
export function buildReport(templateBuf, photos, { dateText, iteration, address, client }) {
  let { zip, doc, rels } = loadParts(templateBuf);
  const slotCount = photoDrawings(doc).length;
  if (slotCount !== photos.length) throw new Error(`The previous report has ${slotCount} photo spots but this PDF has ${photos.length} photos. They need to match, so check the PDF is for the same visit list.`);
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

  // A different property: change the address in its box and in the page header, and make sure no trace of the old one is left.
  const oldAddress = tableValue(doc, "ADDRESS:")?.value || "", newAddress = String(address || "").trim();
  if (newAddress && newAddress !== oldAddress) {
    doc = setCellText(doc, "ADDRESS:", newAddress);
    for (const k of [...zip.keys()]) if (/^word\/header\d+\.xml$/.test(k)) zip.set(k, Buffer.from(zip.get(k).toString("utf8").split(`>${esc(oldAddress)}<`).join(`>${esc(newAddress)}<`), "utf8"));
    const left = [doc, ...[...zip.keys()].filter((k) => /^word\/(header|footer)\d+\.xml$/.test(k)).map((k) => zip.get(k).toString("utf8"))].some((x) => text(x.replace(FALLBACK, "")).toLowerCase().includes(oldAddress.toLowerCase()));
    if (left) throw new Error("The previous property’s address appears somewhere I can’t safely change, so I stopped rather than risk the wrong address on a report.");
  }
  // The client's own details (the first NAME / EMAIL / PHONE boxes).
  for (const [label, value] of [["NAME:", client?.name], ["EMAIL:", client?.email], ["PHONE:", client?.phone]]) {
    const v = String(value || "").trim(), cur = tableValue(doc, label);
    if (!v || !cur || v === cur.value) continue;
    if (label === "EMAIL:") { const rid = /r:id="(rId\w+)"/.exec(cur.cell.xml)?.[1]; if (rid) rels = rels.replace(new RegExp(`(<Relationship [^>]*Id="${rid}"[^>]*Target=")[^"]*(")`), (_m, a, b) => `${a}mailto:${esc(v)}${b}`); }   // keep the clickable link pointing at the new address
    doc = setCellText(doc, label, v);
  }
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
