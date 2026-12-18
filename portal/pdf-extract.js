// Reads an inspection-report PDF: the cover details (address, date) and the photos, in the order they appear on the pages.
// Handles ordinary PDFs written by phone/inspection apps (plain objects, JPEG photos). Anything else gives a clear error
// instead of a wrong result.
import zlib from "node:zlib";

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const fail = (m) => { throw new Error(m); };

export function jpegSize(b) {
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) { i++; continue; }
    const m = b[i + 1];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) };
    i += 2 + b.readUInt16BE(i + 2);
  }
  return null;
}

function parsePdf(buf) {
  if (buf.subarray(0, 5).toString("latin1") !== "%PDF-") fail("That doesn’t look like a PDF file.");
  const s = buf.toString("latin1");
  if (/\/Encrypt\b/.test(s.slice(-4096)) || /\/Encrypt\s/.test(s.slice(0, 2048))) fail("This PDF is password-protected. Remove the password and try again.");
  if (/\/Type\s*\/ObjStm/.test(s)) fail("This PDF uses a compressed format I can’t read yet. Re-export it from the app, or print to PDF first.");
  const offsets = new Map();
  for (const m of s.matchAll(/(?:^|[\r\n\s])(\d+)\s+(\d+)\s+obj\b/g)) offsets.set(Number(m[1]), m.index + m[0].length);   // the last definition of an object wins
  const cache = new Map();

  function dictEnd(from) {                    // index just after the dictionary starting at `from` ("<<")
    let depth = 0, i = from;
    while (i < s.length - 1) {
      if (s[i] === "<" && s[i + 1] === "<") { depth++; i += 2; }
      else if (s[i] === ">" && s[i + 1] === ">") { depth--; i += 2; if (!depth) return i; }
      else if (s[i] === "(") { let d = 1; i++; while (i < s.length && d) { if (s[i] === "\\") i++; else if (s[i] === "(") d++; else if (s[i] === ")") d--; i++; } }
      else i++;
    }
    return fail("The PDF looks damaged.");
  }
  function obj(n) {
    if (cache.has(n)) return cache.get(n);
    const at = offsets.get(n); if (at == null) return null;
    let i = at; while (/\s/.test(s[i])) i++;
    let dict = "", data = null, end = i;
    if (s.startsWith("<<", i)) { end = dictEnd(i); dict = s.slice(i, end); } else { end = s.indexOf("endobj", i); dict = s.slice(i, end).trim(); }
    let j = end; while (/\s/.test(s[j] || "")) j++;
    if (s.startsWith("stream", j)) {
      let k = j + 6; if (s[k] === "\r") k++; if (s[k] === "\n") k++;
      const L = /\/Length\s+(\d+)(?:\s+(\d+)\s+R)?/.exec(dict);
      let len = L ? (L[2] ? Number(/^\s*(\d+)/.exec(s.slice(offsets.get(Number(L[1])) || 0, (offsets.get(Number(L[1])) || 0) + 20))?.[1]) : Number(L[1])) : NaN;
      if (!Number.isFinite(len) || s.slice(k + len, k + len + 20).replace(/\s/g, "").slice(0, 9) !== "endstream") len = s.indexOf("endstream", k) - k - (s[s.indexOf("endstream", k) - 1] === "\n" ? (s[s.indexOf("endstream", k) - 2] === "\r" ? 2 : 1) : 0);
      data = buf.subarray(k, k + len);
    }
    const o = { n, dict, data }; cache.set(n, o); return o;
  }
  const ref = (d, key) => { const m = new RegExp(`/${key}\\s+(\\d+)\\s+\\d+\\s+R`).exec(d); return m ? Number(m[1]) : null; };
  const sub = (d, key) => {                    // an inline or referenced dictionary value, as text
    const m = new RegExp(`/${key}\\s*(<<|\\d+\\s+\\d+\\s+R)`).exec(d); if (!m) return null;
    if (m[1] === "<<") { const st = m.index + m[0].length - 2; return d.slice(st, (function () { let depth = 0, i = st; for (; i < d.length - 1; i++) { if (d[i] === "<" && d[i + 1] === "<") { depth++; i++; } else if (d[i] === ">" && d[i + 1] === ">") { depth--; i++; if (!depth) return i + 1; } } return d.length; })()); }
    return obj(Number(/\d+/.exec(m[1])[0]))?.dict ?? null;
  };
  function streamBytes(o) {
    if (!o.data) return Buffer.alloc(0);
    const f = /\/Filter\s*(\[[^\]]*\]|\/\w+)/.exec(o.dict)?.[1] || "";
    if (!f) return o.data;
    if (/^\/FlateDecode$|^\[\s*\/FlateDecode\s*\]$/.test(f.trim())) { try { return zlib.inflateSync(o.data); } catch { return fail("The PDF’s page data couldn’t be decompressed."); } }
    return fail(`The PDF uses an unsupported page encoding (${f.trim()}).`);
  }
  const trailer = /\/Root\s+(\d+)\s+\d+\s+R/.exec(s.slice(-8192)) || /\/Root\s+(\d+)\s+\d+\s+R/.exec(s);
  if (!trailer) fail("I couldn’t find the pages in that PDF.");
  const pages = [];
  (function walk(n, inherited) {
    const o = obj(n); if (!o) return;
    const res = sub(o.dict, "Resources") ?? inherited;
    if (/\/Type\s*\/Pages\b/.test(o.dict)) {
      const kids = /\/Kids\s*\[([^\]]*)\]/.exec(o.dict)?.[1] || "";
      for (const k of kids.matchAll(/(\d+)\s+\d+\s+R/g)) walk(Number(k[1]), res);
    } else if (/\/Type\s*\/Page\b/.test(o.dict)) pages.push({ o, res });
  })(ref(obj(Number(trailer[1])).dict, "Pages"), null);
  if (!pages.length) fail("I couldn’t find any pages in that PDF.");
  return { obj, ref, sub, streamBytes, pages };
}

const mul = (m, c) => [m[0] * c[0] + m[1] * c[2], m[0] * c[1] + m[1] * c[3], m[2] * c[0] + m[3] * c[2], m[2] * c[1] + m[3] * c[3], m[4] * c[0] + m[5] * c[2] + c[4], m[4] * c[1] + m[5] * c[3] + c[5]];
function pdfString(t) {                         // "(abc\(d\))" -> text; hex strings can't be decoded without the font tables
  const body = t.slice(1, -1);
  return body.replace(/\\([nrtbf()\\]|[0-7]{1,3}|\r?\n)/g, (_, e) => ({ n: "\n", r: "\r", t: "\t", b: "\b", f: "\f" }[e] ?? (/^[0-7]/.test(e) ? String.fromCharCode(parseInt(e, 8)) : /\n/.test(e) ? "" : e)));
}

function scanContent(text) {                    // -> { images: [{name, left, top, width, height}], blocks: [text] }
  const tok = /\/[^\s/<>\[\]()]+|\((?:\\[\s\S]|[^\\)])*\)|<[0-9A-Fa-f\s]*>|\[|\]|[-+]?(?:\d+\.?\d*|\.\d+)|[A-Za-z'"*]+/g;
  const images = [], blocks = []; let ctm = [1, 0, 0, 1, 0, 0]; const stack = []; const nums = []; let lastName = "", cur = null, hex = false;
  for (const m of text.matchAll(tok)) {
    const t = m[0], c = t[0];
    if (c === "/") { lastName = t.slice(1); continue; }
    if (c === "(") { if (cur) cur.push(pdfString(t)); continue; }
    if (c === "<" && t.length > 1 && t[1] !== "<") { if (cur) hex = true; continue; }
    if (/^[-+.\d]/.test(t)) { nums.push(Number(t)); continue; }
    if (t === "[" || t === "]") continue;
    if (t === "q") stack.push(ctm);
    else if (t === "Q") ctm = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (t === "cm" && nums.length >= 6) ctm = mul(nums.slice(-6), ctm);
    else if (t === "Do") {
      const xs = [0, 1].flatMap((x) => [0, 1].map((y) => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]]));
      const X = xs.map((p) => p[0]), Y = xs.map((p) => p[1]);
      images.push({ name: lastName, left: Math.min(...X), top: Math.max(...Y), width: Math.max(...X) - Math.min(...X), height: Math.max(...Y) - Math.min(...Y) });
    }
    else if (t === "BT") { cur = []; hex = false; }
    else if (t === "ET") { if (cur) { const str = cur.join(""); if (str.trim() || hex) blocks.push(hex ? null : str.replace(/\s+/g, " ").trim()); } cur = null; }
    nums.length = 0;
  }
  return { images, blocks };
}

/** @returns {{ address:string|null, dateIso:string|null, dateText:string|null, preparedFor:string|null, issues:number|null, photos:Array, pageCount:number }} */
export function readInspectionPdf(buf) {
  const pdf = parsePdf(buf);
  const photos = []; let cover = [];
  pdf.pages.forEach(({ o, res }, pi) => {
    const cs = pdf.ref(o.dict, "Contents");
    const arr = /\/Contents\s*\[([^\]]*)\]/.exec(o.dict)?.[1];
    const ids = arr ? [...arr.matchAll(/(\d+)\s+\d+\s+R/g)].map((x) => Number(x[1])) : cs ? [cs] : [];
    const { images, blocks } = scanContent(ids.map((id) => pdf.streamBytes(pdf.obj(id)).toString("latin1")).join("\n"));
    if (pi === 0) { cover = blocks; return; }
    const xo = res && (pdf.sub(res, "XObject") ?? ""), found = [];
    for (const im of images) {
      const r = new RegExp(`/${im.name.replace(/[^\w]/g, "\\$&")}\\s+(\\d+)\\s+\\d+\\s+R`).exec(xo || ""); if (!r) continue;
      const x = pdf.obj(Number(r[1])); if (!x || !/\/Subtype\s*\/Image/.test(x.dict)) continue;
      const filter = /\/Filter\s*(\[[^\]]*\]|\/\w+)/.exec(x.dict)?.[1]?.replace(/[\[\]\s]/g, "");
      if (filter !== "/DCTDecode") fail("The photos in this PDF are stored in a format I can’t extract yet (not JPEG).");
      const jpg = Buffer.from(x.data), size = jpegSize(jpg); if (!size) fail("One of the photos in the PDF is damaged.");
      found.push({ ...im, jpeg: jpg, pxWidth: size.width, pxHeight: size.height });
    }
    found.sort((a, b) => Math.abs(b.top - a.top) > 5 ? b.top - a.top : a.left - b.left);        // top to bottom, then left to right
    photos.push(...found);
  });
  const text = cover.filter((x) => x != null), di = text.findIndex((t) => new RegExp(`\\d{1,2}\\s+(${MONTHS.join("|")})\\s+\\d{4}`, "i").test(t));
  let dateIso = null, dateText = null;
  if (di >= 0) { const m = new RegExp(`(\\d{1,2})\\s+(${MONTHS.join("|")})\\s+(\\d{4})`, "i").exec(text[di]); dateText = text[di]; dateIso = `${m[3]}-${String(MONTHS.indexOf(m[2].toLowerCase()) + 1).padStart(2, "0")}-${m[1].padStart(2, "0")}`; }
  const address = di > 0 ? text.slice(0, di).join(" ").replace(/\s+/g, " ").replace(/\s+,/g, ",").trim() : null;
  const prep = text.find((t) => /^prepared for/i.test(t)) || null, iss = text.map((t) => /(\d+)\s+issues?\s+identified/i.exec(t)).find(Boolean);
  const cd = /\/CreationDate\s*\(D:(\d{4})(\d{2})(\d{2})/.exec(Buffer.from(buf).toString("latin1"));   // when the PDF was exported, i.e. when it was handed over
  const createdIso = cd ? `${cd[1]}-${cd[2]}-${cd[3]}` : null;
  return { address, dateIso, createdIso, dateText, preparedFor: prep ? prep.replace(/^prepared for\s*/i, "") : null, issues: iss ? Number(iss[1]) : null, photos, pageCount: pdf.pages.length, coverReadable: cover.length > 0 && !cover.includes(null) };
}
