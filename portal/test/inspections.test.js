import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

process.env.DB_PATH = ":memory:";
process.env.RESEND_API_KEY = "";
process.env.TEMPLATES_DIR = path.join(os.tmpdir(), "no-such-templates-dir");   // keep the seeded layout out of these tests
process.env.TRUST_PROXY = "1";

const here = path.dirname(fileURLToPath(import.meta.url)), docs = path.join(here, "..", "..", "docs");
const find = (ext) => fs.existsSync(docs) ? fs.readdirSync(docs).find((f) => f.toLowerCase().endsWith(ext)) : null;
const pdfName = find(".pdf"), docxName = fs.existsSync(docs) ? fs.readdirSync(docs).find((f) => /_30_11_26_32\.docx$/.test(f)) : null;   // the original report, not one we generated
const haveSamples = !!(pdfName && docxName);                        // the real report files live in /docs, not in git

const { server } = await import("../server.js");
const auth = await import("../auth.js");
const { readZip, writeZip } = await import("../zip.js");
const { readInspectionPdf } = await import("../pdf-extract.js");
const { readReportDocx, buildReport } = await import("../report-docx.js");

let base, cookie = "", ip = 0, lastCode = "";
const realLog = console.log;
console.log = (...a) => { const m = String(a[0]).match(/sign-in code for "[^"]+": (\d{6})/); if (m) lastCode = m[1]; else realLog(...a); };
const raw = (method, url, body, headers = {}) => fetch(base + url, { method, redirect: "manual", headers: { "X-Forwarded-For": `10.8.0.${++ip}`, ...headers }, body });
const json = (method, url, obj, signedIn = true) => raw(method, url, obj ? JSON.stringify(obj) : undefined, { "Content-Type": "application/json", ...(signedIn ? { Cookie: cookie } : {}) });
const up = (url, buf, type, signedIn = true) => raw("POST", url, buf, { "Content-Type": type, ...(signedIn ? { Cookie: cookie } : {}) });
const DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";

before(async () => {
  await auth.createUser({ username: "boss", email: "b@example.com", password: "correct horse battery" });
  await new Promise((r) => server.listen(0, () => { base = `http://localhost:${server.address().port}`; r(); }));
  const s1 = await json("POST", "/api/login", { username: "boss", password: "correct horse battery" }, false);
  const s2 = await json("POST", "/api/login/verify", { challenge: (await s1.json()).challenge, code: lastCode }, false);
  cookie = s2.headers.get("set-cookie").split(";")[0];
});
after(() => { console.log = realLog; server.close(); });

test("zip: what we write, we can read back byte for byte", () => {
  const files = new Map([["[Content_Types].xml", Buffer.from("<a/>")], ["word/document.xml", Buffer.from("x".repeat(50000))], ["word/media/p.jpeg", Buffer.from([0xff, 0xd8, 1, 2, 3])]]);
  const back = readZip(writeZip(files));
  assert.deepEqual([...back.keys()], ["[Content_Types].xml", "word/document.xml", "word/media/p.jpeg"]);
  for (const [k, v] of files) assert.ok(back.get(k).equals(v), k);
  assert.throws(() => readZip(Buffer.from("not a zip")), /valid Word document/);
});

test("pdf reader refuses things that aren't usable PDFs, with plain messages", () => {
  assert.throws(() => readInspectionPdf(Buffer.from("hello")), /doesn’t look like a PDF/);
  assert.throws(() => readInspectionPdf(Buffer.from("%PDF-1.4\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n")), /pages/);
});

test("uploads are locked down: sign-in required, file content-type required, junk rejected", async () => {
  assert.equal((await up("/api/inspections/inspect", Buffer.from("%PDF-1.4"), "application/pdf", false)).status, 401);
  assert.equal((await up("/api/inspections/inspect", Buffer.from("x"), "text/plain")).status, 415);                  // what a cross-site form could send
  assert.equal((await up("/api/inspections/inspect", Buffer.from("x"), "multipart/form-data; boundary=x")).status, 415);
  const bad = await up("/api/inspections/inspect", Buffer.from("this is not a pdf"), "application/pdf"); assert.equal(bad.status, 400); assert.match((await bad.json()).error, /PDF/);
  const badDocx = await up("/api/inspections/template", Buffer.from("PK nope"), DOCX); assert.equal(badDocx.status, 400);
  assert.equal((await raw("GET", "/inspections")).status, 302);
});

test("real sample: the PDF reads correctly", { skip: !haveSamples && "sample files not in /docs" }, () => {
  const r = readInspectionPdf(fs.readFileSync(path.join(docs, pdfName)));
  assert.equal(r.photos.length, 20); assert.equal(r.issues, 20); assert.equal(r.dateIso, "2026-12-09"); assert.equal(r.createdIso, "2026-12-16");
  assert.match(r.address, /^[A-Z0-9][A-Z0-9 ,.'-]+ [A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}$/);               // a full UK address ending in a postcode
  assert.ok(r.photos[0].pxWidth > r.photos[0].pxHeight);                                                          // first photo is landscape
});

test("real sample: new report = old report with only the date, iteration and photos changed", { skip: !haveSamples && "sample files not in /docs" }, () => {
  const tpl = fs.readFileSync(path.join(docs, docxName)), pdf = readInspectionPdf(fs.readFileSync(path.join(docs, pdfName)));
  const before = readReportDocx(tpl), out = buildReport(tpl, pdf.photos, { dateText: "09/12/26", iteration: before.iteration + 1 });
  const after = readReportDocx(out);
  assert.equal(after.iteration, before.iteration + 1); assert.equal(after.dateText, "09/12/26"); assert.equal(after.address, before.address); assert.deepEqual(after.slots, before.slots);
  const visible = (buf) => { const x = readZip(buf).get("word/document.xml").toString("utf8").replace(/<mc:Fallback>[\s\S]*?<\/mc:Fallback>/g, ""); return [...x.matchAll(/<w:p[ >][\s\S]*?<\/w:p>/g)].map((p) => [...p[0].matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("")); };
  const a = visible(tpl), b = visible(out); assert.equal(a.length, b.length);
  assert.deepEqual(a.map((t, i) => [t, b[i]]).filter(([x, y]) => x !== y), [[String(before.iteration), String(before.iteration + 1)], [before.dateText, "09/12/26"]]);
  const zo = readZip(tpl), zn = readZip(out);
  for (const f of ["word/header1.xml", "word/media/image1.png", "word/styles.xml", "word/theme/theme1.xml", "word/settings.xml"]) assert.ok(zo.get(f).equals(zn.get(f)), f + " must be untouched");
  // each frame matches its photo's shape, so nothing is stretched
  const doc = zn.get("word/document.xml").toString("utf8"), frames = [...doc.matchAll(/<pic:spPr>\s*<a:xfrm>\s*<a:off x="-?\d+" y="-?\d+"\/><a:ext cx="(\d+)" cy="(\d+)"\/>/g)].map((m) => [+m[1], +m[2]]);
  assert.equal(frames.length, 20);
  frames.forEach(([w, h], i) => assert.ok(Math.abs(w / h - pdf.photos[i].pxWidth / pdf.photos[i].pxHeight) < 0.002, `photo ${i + 1} frame shape`));
  // and the next report can be built from this one
  assert.equal(readReportDocx(buildReport(out, pdf.photos, { dateText: "23/12/26", iteration: 34 })).iteration, 34);
});

test("real sample: refuses when the photo count doesn't match the report", { skip: !haveSamples && "sample files not in /docs" }, () => {
  const tpl = fs.readFileSync(path.join(docs, docxName)), pdf = readInspectionPdf(fs.readFileSync(path.join(docs, pdfName)));
  assert.throws(() => buildReport(tpl, pdf.photos.slice(0, 19), { dateText: "09/12/26", iteration: 33 }), /20 photo spots but this PDF has 19/);
  assert.throws(() => buildReport(tpl, pdf.photos, { dateText: "09/12/26", iteration: 0 }), /whole number/);
});

test("real sample: the whole flow through the portal", { skip: !haveSamples && "sample files not in /docs" }, async () => {
  const pdfBuf = fs.readFileSync(path.join(docs, pdfName)), docxBuf = fs.readFileSync(path.join(docs, docxName));
  let r = await up("/api/inspections/inspect", pdfBuf, "application/pdf"); assert.equal(r.status, 200);
  let scan = await r.json(); assert.equal(scan.previous, null); assert.equal(scan.photos.length, 20); assert.ok(scan.photos[0].thumb.startsWith("data:image/jpeg;base64,"));
  assert.equal((await json("POST", "/api/inspections/generate", { token: scan.token, date_iso: "2026-12-16", iteration: 33 })).status, 400);   // no previous report for the address yet
  r = await up("/api/inspections/template", docxBuf, DOCX); assert.equal(r.status, 201); assert.equal((await r.json()).iteration, 32);
  scan = await (await up("/api/inspections/inspect", pdfBuf, "application/pdf")).json();
  assert.equal(scan.previous.iteration, 32); assert.equal(scan.suggestion.iteration, 33); assert.equal(scan.photos[0].caption, "WATER METER READING"); assert.deepEqual(scan.warnings, []);
  assert.equal((await json("POST", "/api/inspections/generate", { token: scan.token, date_iso: "not a date", iteration: 33 })).status, 400);
  r = await json("POST", "/api/inspections/generate", { token: scan.token, date_iso: "2026-12-16", iteration: 33 }); assert.equal(r.status, 201);
  const rep = (await r.json()).report; assert.match(rep.filename, /_16_12_26_33\.docx$/);
  const file = await raw("GET", `/api/inspections/${rep.id}/download`, undefined, { Cookie: cookie });
  assert.equal(file.status, 200); assert.match(file.headers.get("content-disposition"), /attachment/); const bytes = Buffer.from(await file.arrayBuffer());
  assert.equal(readReportDocx(bytes).iteration, 33);
  assert.equal((await raw("GET", `/api/inspections/${rep.id}/download`)).status, 401);
  assert.equal((await json("POST", "/api/inspections/generate", { token: scan.token, date_iso: "2026-12-16", iteration: 34 })).status, 400);    // upload was used up
  const next = await (await up("/api/inspections/inspect", pdfBuf, "application/pdf")).json();
  assert.equal(next.suggestion.iteration, 34); assert.ok(next.warnings.some((w) => /same date/.test(w)));                // chains from the newest report
  const list = (await (await json("GET", "/api/inspections")).json()).reports; assert.equal(list.length, 2); assert.equal(list[0].iteration, 33);
  assert.equal((await json("DELETE", `/api/inspections/${rep.id}`)).status, 200);
});

test("real sample: a new property reuses the stored layout with its own address and client, and leaves nothing of the old ones", { skip: !haveSamples && "sample files not in /docs" }, async () => {
  const pdfBuf = fs.readFileSync(path.join(docs, pdfName)), docxBuf = fs.readFileSync(path.join(docs, docxName));
  const scan = await (await up("/api/inspections/inspect", pdfBuf, "application/pdf")).json();
  assert.ok(scan.hasTemplate && scan.client.name && scan.layoutFrom.address);
  const r = await json("POST", "/api/inspections/generate", { token: scan.token, address: "5 TEST ROAD, STOKE-ON-TRENT, ST1 1AA", date_iso: "2026-12-20", iteration: 1, client: { name: "Jo Example", email: "jo@example.org", phone: "01234 567890" } });
  assert.equal(r.status, 201); const rep = (await r.json()).report; assert.match(rep.filename, /^Property_Inspection_Findings_5 test road stoke on trent st1 1aa_20_12_26_1\.docx$/);
  const bytes = Buffer.from(await (await raw("GET", `/api/inspections/${rep.id}/download`, undefined, { Cookie: cookie })).arrayBuffer());
  const z = readZip(bytes), vis = (x) => [...x.replace(/<mc:Fallback>[\s\S]*?<\/mc:Fallback>/g, "").matchAll(/<w:t[^>]*>([^<]*)<\/w:t>/g)].map((m) => m[1]).join("|");
  const text = vis(z.get("word/document.xml").toString("utf8")) + vis(z.get("word/header1.xml").toString("utf8"));
  assert.ok(text.includes("5 TEST ROAD, STOKE-ON-TRENT, ST1 1AA") && text.includes("Jo Example") && text.includes("jo@example.org"));
  const oldStreet = scan.layoutFrom.address.split(",")[0].replace(/^\d+\s*/, "").toLowerCase(), oldEmailDomain = String(scan.client.email).split("@")[1] || "never-matches";
  assert.ok(!text.toLowerCase().includes(oldStreet), "no trace of the previous property");
  assert.ok(!z.get("word/_rels/document.xml.rels").toString("utf8").toLowerCase().includes(oldEmailDomain.toLowerCase()), "clickable email link updated");
  assert.deepEqual(readReportDocx(bytes).client, { name: "Jo Example", email: "jo@example.org", phone: "01234 567890" });
  void docxBuf;
});

test("real sample: the stored layout loads by itself, so nothing needs uploading", { skip: !haveSamples && "sample files not in /docs" }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "tpl-")); fs.copyFileSync(path.join(docs, docxName), path.join(dir, "layout.docx")); fs.writeFileSync(path.join(dir, "junk.docx"), "not a word file");
  const { seedTemplates } = await import("../inspections.js"), { db } = await import("../db.js");
  db.exec("DELETE FROM inspection_reports");
  assert.equal(seedTemplates(dir), 1);                                                                          // the bad file is skipped, the good one loaded
  assert.equal(seedTemplates(dir), 0);                                                                          // never loaded twice
  const pdfBuf = fs.readFileSync(path.join(docs, pdfName)), scan = await (await up("/api/inspections/inspect", pdfBuf, "application/pdf")).json();
  assert.ok(scan.hasTemplate && scan.previous && scan.suggestion.iteration === 33);                             // straight to "iteration 33" with no upload
  fs.rmSync(dir, { recursive: true });
});

const tplDir = path.join(here, "..", "templates"), tplFile = fs.existsSync(tplDir) ? fs.readdirSync(tplDir).find((f) => f.endsWith(".docx")) : null;
test("a report becomes a completed job on the board, with the file attached behind the login", { skip: !tplFile && "no stored template present" }, async () => {
  const r = await up("/api/inspections/template", fs.readFileSync(path.join(tplDir, tplFile)), DOCX); assert.equal(r.status, 201);
  const rep = await r.json();
  const jobs = (await (await json("GET", "/api/board")).json()).jobs, job = jobs.find((j) => j.source_ref === `report:${rep.id}`);
  assert.ok(job, "job created"); assert.equal(job.status, "done"); assert.match(job.title, /^Inspection report \d+: /); assert.ok(job.customer_name && job.address);
  assert.equal(job.reports.length, 1); assert.equal(job.reports[0].id, rep.id);
  assert.equal((await raw("GET", `/api/inspections/${rep.id}/download`)).status, 401);                          // not without signing in
  assert.equal((await raw("GET", `/api/inspections/${rep.id}/download`, undefined, { Cookie: cookie })).status, 200);
});

test("downloads use plain pictures, and a stored report can be edited", { skip: !tplFile && "no stored template present" }, async () => {
  const { downloadCopy, editReport } = await import("../report-docx.js");
  const tpl = fs.readFileSync(path.join(tplDir, tplFile)), info = readReportDocx(tpl);
  const captions = info.slots.map((s) => s.text); captions[0] = "WATER METER\nReading <1> & checked";
  const edited = editReport(tpl, { address: info.address, client: { name: "Jo Example", email: "jo@example.org", phone: "01234 567890" }, dateText: "20/12/26", iteration: 40, captions });
  const after = readReportDocx(edited);
  assert.deepEqual(after.client, { name: "Jo Example", email: "jo@example.org", phone: "01234 567890" });
  assert.equal(after.iteration, 40); assert.equal(after.slots[0].text, captions[0]); assert.deepEqual(after.slots.slice(1), info.slots.slice(1));
  const copy = downloadCopy(edited), xml = readZip(copy).get("word/document.xml").toString("utf8");
  assert.equal(xml.match(/<pic:pic[ >]/g).length, info.slots.length);
  assert.ok(!xml.includes("<wpg:wgp") && !xml.includes("<wp:anchor") && !xml.includes("<w:txbxContent"), "nothing floating or grouped");
  assert.ok(xml.includes("Reading &lt;1&gt; &amp; checked"));
  assert.throws(() => readReportDocx(copy), /downloaded from this portal/);
});

test("a new report builds from the stored layout, with and without a new address", { skip: !tplFile && "no stored template present" }, () => {
  const tpl = fs.readFileSync(path.join(tplDir, tplFile)), info = readReportDocx(tpl), parts = readZip(tpl);
  const photos = info.slots.map((_s, i) => ({ jpeg: parts.get(`word/media/report_photo_${i + 1}.jpeg`) }));
  const client = { name: "Jo Example", email: "jo@example.org", phone: "01234 567890" };
  const same = readReportDocx(buildReport(tpl, photos, { dateText: "20/12/26", iteration: 40, client }));
  assert.equal(same.address, info.address); assert.deepEqual(same.client, client);
  const moved = readReportDocx(buildReport(tpl, photos, { dateText: "20/12/26", iteration: 1, address: "5 TEST ROAD, ST1 1AA", client }));
  assert.equal(moved.address, "5 TEST ROAD, ST1 1AA");
});

test("a report can be viewed in the browser, signed in only", { skip: !tplFile && "no stored template present" }, async () => {
  const rep = await (await up("/api/inspections/template", fs.readFileSync(path.join(tplDir, tplFile)), DOCX)).json();
  assert.equal((await raw("GET", `/api/inspections/${rep.id}/view`)).status, 401);
  const res = await raw("GET", `/api/inspections/${rep.id}/view`, undefined, { Cookie: cookie }), html = await res.text();
  assert.equal(res.status, 200); assert.match(res.headers.get("content-security-policy"), /default-src 'none'.*frame-ancestors 'self'/);
  assert.equal(html.match(/data:image\/jpeg;base64,/g).length, 20);
  assert.ok(html.includes("data:image/png") && html.includes("WATER") && html.includes("Inspection Findings") && !html.includes("<script"));
});

test("an invoice and its report go out as two PDFs, copied to the client's accounts address", { skip: !tplFile && "no stored template present" }, async () => {
  const rep = await (await up("/api/inspections/template", fs.readFileSync(path.join(tplDir, tplFile)), DOCX)).json();
  const { db } = await import("../db.js"), jobId = db.prepare("SELECT job_id FROM inspection_reports WHERE id = ?").get(rep.id).job_id;
  const acc = await import("../accounting.js"), fail = (m) => { throw new Error(m); };
  acc.saveSettings({ business_name: "Test Co", business_address: "1 Road" }, fail);
  const make = (email) => acc.createInvoice({ job_id: jobId, customer_name: "Client Ltd", customer_email: email, lines: [{ description: "Inspection", qty: 1, unit_pence: 14000 }] }, fail);
  db.prepare("UPDATE jobs SET customer_email = 'jo@client.example' WHERE id = ?").run(jobId);
  make("invoices@client.example");
  const inv = acc.issueInvoice(make("jo@client.example").id, fail);
  const opts = await (await json("GET", `/api/acc/invoices/${inv.id}/pack`)).json();
  assert.equal(opts.to, "jo@client.example"); assert.equal(opts.cc, "invoices@client.example"); assert.equal(opts.reportId, rep.id);
  for (const url of [`/api/acc/invoices/${inv.id}/invoice.pdf`, `/api/inspections/${rep.id}/report.pdf`]) {
    assert.equal((await raw("GET", url)).status, 401);
    const res = await raw("GET", url, undefined, { Cookie: cookie });
    assert.equal(res.status, 200); assert.equal(Buffer.from(await res.arrayBuffer()).subarray(0, 5).toString(), "%PDF-");
  }
  const realFetch = globalThis.fetch; let sent = null;
  process.env.RESEND_API_KEY = "test-key";
  globalThis.fetch = (u, o) => String(u).includes("api.resend.com") ? (sent = JSON.parse(o.body), Promise.resolve(new Response('{"id":"x"}'))) : realFetch(u, o);
  try {
    assert.equal((await json("POST", `/api/acc/invoices/${inv.id}/pack`, { to: "nope", reportId: rep.id })).status, 400);
    assert.equal(sent, null);
    const r = await (await json("POST", `/api/acc/invoices/${inv.id}/pack`, { to: opts.to, cc: opts.cc, reportId: rep.id })).json();
    assert.ok(r.email.ok);
  } finally { globalThis.fetch = realFetch; process.env.RESEND_API_KEY = ""; }
  assert.deepEqual([sent.to, sent.cc], [["jo@client.example"], ["invoices@client.example"]]);
  const full = (await (await json("GET", `/api/acc/invoices/${inv.id}`)).json()).invoice;
  assert.equal(full.emails.length, 1); assert.equal(full.emails[0].status, "sent"); assert.ok(full.emails[0].withReport && full.emails[0].to.includes("invoices@client.example"));
  const listed = (await (await json("GET", "/api/acc/invoices")).json()).invoices.find((i) => i.id === inv.id);
  assert.equal(listed.last_email.status, "sent");
  assert.equal(sent.attachments.length, 2); assert.ok(sent.attachments.every((a) => a.filename.endsWith(".pdf") && a.content.startsWith("JVBER")));
});
