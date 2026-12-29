// Shows a report in the browser, for computers without Word. It renders the parts these reports use (text, tables, pictures)
// from the same copy that gets downloaded. It isn't a general Word viewer.
import { readZip } from "./zip.js";

const unesc = (s) => s.replace(/&(lt|gt|quot|apos|amp);/g, (_, e) => ({ lt: "<", gt: ">", quot: '"', apos: "'", amp: "&" })[e]);
const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function parse(xml) {
  const root = { name: "", attrs: {}, kids: [] }, stack = [root];
  for (const m of xml.matchAll(/<(\/?)([\w:.-]+)((?:\s+[\w:.-]+="[^"]*")*)\s*(\/?)>|<[?!][^>]*>|([^<]+)/g)) {
    const [, close, name, attrs, selfClose, chars] = m, top = stack.at(-1);
    if (chars != null) { if (top.name === "w:t") top.kids.push(unesc(chars)); }
    else if (!name) continue;
    else if (close) stack.pop();
    else {
      const node = { name, attrs: Object.fromEntries([...attrs.matchAll(/([\w:.-]+)="([^"]*)"/g)].map((a) => [a[1], unesc(a[2])])), kids: [] };
      top.kids.push(node); if (!selfClose) stack.push(node);
    }
  }
  return root;
}
export const kid = (n, name) => n?.kids.find((k) => k.name === name);
export const val = (n, name) => kid(n, name)?.attrs["w:val"];
export const all = (n, name, out = []) => { for (const k of n.kids) if (typeof k !== "string") { if (k.name === name) out.push(k); all(k, name, out); } return out; };
const num = (v) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const colour = (v) => (/^[0-9a-f]{6}$/i.test(v || "") ? `#${v}` : "");

export function reportHtml(docx, title) {
  const zip = readZip(docx);
  const part = (file) => {
    const xml = zip.get(`word/${file}`)?.toString("utf8"); if (!xml) return null;
    const rels = zip.get(`word/_rels/${file}.rels`)?.toString("utf8") || "";
    const targets = new Map([...rels.matchAll(/<Relationship [^>]*>/g)].map((m) => [/Id="([^"]+)"/.exec(m[0])?.[1], /Target="([^"]+)"/.exec(m[0])?.[1]]));
    return { root: parse(xml).kids[0], targets };
  };

  function picture(drawing, targets) {
    const file = targets.get(all(drawing, "a:blip")[0]?.attrs["r:embed"]), data = file && zip.get(`word/${file}`);
    if (!data) return "";
    const ext = all(drawing, "wp:extent")[0]?.attrs || {}, type = /\.png$/i.test(file) ? "png" : "jpeg";
    return `<img alt="" width="${Math.round(num(ext.cx) / 9525)}" height="${Math.round(num(ext.cy) / 9525)}" src="data:image/${type};base64,${data.toString("base64")}">`;
  }

  function run(r, targets) {
    const p = kid(r, "w:rPr"), on = (n) => kid(p, n) && !["0", "false", "none"].includes(val(p, n));
    const css = [on("w:b") && "font-weight:700", on("w:i") && "font-style:italic", on("w:u") && "text-decoration:underline",
      val(p, "w:sz") && `font-size:${num(val(p, "w:sz")) / 2}pt`, colour(val(p, "w:color")) && `color:${colour(val(p, "w:color"))}`].filter(Boolean).join(";");
    const body = r.kids.map((k) => k.name === "w:t" ? esc(k.kids.join("")) : k.name === "w:tab" ? "&emsp;" : k.name === "w:br" ? "<br>" : k.name === "w:drawing" ? picture(k, targets) : "").join("");
    return body && css ? `<span style="${css}">${body}</span>` : body;
  }

  const inline = (n, targets) => n.kids.map((k) => k.name === "w:r" ? run(k, targets) : k.name === "w:hyperlink" || k.name === "w:ins" ? inline(k, targets) : "").join("");

  function paragraph(p, targets) {
    const pp = kid(p, "w:pPr"), jc = val(pp, "w:jc"), sp = kid(pp, "w:spacing")?.attrs || {};
    const css = [(jc === "center" || jc === "right") && `text-align:${jc}`, sp["w:after"] && `margin-bottom:${num(sp["w:after"]) / 20}pt`].filter(Boolean).join(";");
    return `<p${css ? ` style="${css}"` : ""}>${inline(p, targets) || "<br>"}</p>`;
  }

  function table(t, targets) {
    const grid = val(kid(t, "w:tblPr"), "w:tblStyle") === "TableGrid";
    const rows = t.kids.filter((k) => k.name === "w:tr").map((tr) => `<tr>${tr.kids.filter((k) => k.name === "w:tc").map((tc) => {
      const pr = kid(tc, "w:tcPr"), w = kid(pr, "w:tcW")?.attrs, top = kid(kid(pr, "w:tcBorders"), "w:top")?.attrs, fill = colour(kid(pr, "w:shd")?.attrs["w:fill"]);
      const css = [w?.["w:type"] === "dxa" && `width:${num(w["w:w"]) / 15}px`, colour(top?.["w:color"]) && `border-top:2px solid ${colour(top["w:color"])}`, fill && `background:${fill}`].filter(Boolean).join(";");
      const span = num(val(pr, "w:gridSpan"));
      return `<td${span > 1 ? ` colspan="${span}"` : ""}${css ? ` style="${css}"` : ""}>${blocks(tc, targets)}</td>`;
    }).join("")}</tr>`).join("");
    return `<table${grid ? ' class="grid"' : ""}>${rows}</table>`;
  }

  const blocks = (n, targets) => n.kids.map((k) => k.name === "w:p" ? paragraph(k, targets) : k.name === "w:tbl" ? table(k, targets) : "").join("");

  const header = [...zip.keys()].map((k) => /^word\/(header\d+\.xml)$/.exec(k)?.[1]).filter(Boolean).map(part).map((h) => blocks(h.root, h.targets)).join("");
  const { root, targets } = part("document.xml");
  const pages = [""];                                   // a new sheet wherever the document ends a section
  for (const k of kid(root, "w:body").kids) {
    if (k.name === "w:tbl") pages[pages.length - 1] += table(k, targets);
    else if (k.name === "w:p") {
      pages[pages.length - 1] += paragraph(k, targets);
      if (kid(kid(k, "w:pPr"), "w:sectPr")) pages.push("");
    }
  }
  return `<!doctype html><html lang="en-GB"><head><meta charset="utf-8"><title>${esc(title)}</title><style>
body{margin:0;background:#e8eaed;font:11pt/1.3 Arial,Helvetica,sans-serif;color:#000}
.page{box-sizing:border-box;width:816px;max-width:100%;margin:16px auto;padding:48px;background:#fff;box-shadow:0 1px 6px rgba(0,0,0,.2)}
p{margin:0 0 4px}img{max-width:100%;height:auto;vertical-align:top}
table{border-collapse:collapse;max-width:100%}td{vertical-align:top;padding:2px 7px}.grid td{border:1px solid #000}
tr{break-inside:avoid}
@media print{@page{margin:10mm}body{background:#fff}.page{width:auto;margin:0;padding:0;box-shadow:none;break-after:page}.page:last-child{break-after:auto}}
</style></head><body>${pages.map((p) => `<div class="page">${header}${p}</div>`).join("")}</body></html>`;
}
