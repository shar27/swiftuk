// One command, one address: `npm start` from the project root.
//   Website    -> http://localhost:8080          (web/dist, built by `npm run build`)
//   Job board  -> http://localhost:8080/admin    (portal/, has its own sign-in)
// The job board runs privately on an internal port and is reached only through /admin.
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const root = path.dirname(fileURLToPath(import.meta.url));
const siteDir = path.join(root, "web", "dist");
if (!fs.existsSync(path.join(siteDir, "index.html"))) { console.error("The website is not built yet. Run: npm run build && npm run build:portal"); process.exit(1); }
const SITE_PORT = Number(process.env.SITE_PORT) || 8080;
const PORTAL_PORT = Number(process.env.PORTAL_PORT) || 3000;

const TYPES = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".json": "application/json", ".svg": "image/svg+xml", ".webp": "image/webp", ".jpg": "image/jpeg", ".png": "image/png", ".ico": "image/x-icon", ".xml": "application/xml", ".txt": "text/plain", ".webmanifest": "application/manifest+json" };

http.createServer((req, res) => {
  if (req.url === "/admin" || req.url.startsWith("/admin/") || req.url.startsWith("/admin?")) {
    // Forward to the job board. We set X-Forwarded-For ourselves so a visitor can't fake their IP (rate limiting).
    const headers = { ...req.headers, "x-forwarded-for": req.socket.remoteAddress };
    const up = http.request({ host: "127.0.0.1", port: PORTAL_PORT, path: req.url, method: req.method, headers }, (r) => { res.writeHead(r.statusCode, r.headers); r.pipe(res); });
    up.on("error", () => { res.writeHead(502, { "Content-Type": "text/plain" }); res.end("The job board isn't running. Check the [portal] messages in the terminal."); });
    req.pipe(up); return;
  }
  if (req.url === "/api/enquiry") {                      // the website form; on Cloudflare this is functions/api/enquiry.js
    const chunks = []; req.on("data", (c) => chunks.push(c)); req.on("end", async () => {
      const { onRequest, onRequestPost } = await import("./worker/enquiry.js");
      const request = new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers: req.headers, ...(req.method === "POST" ? { body: Buffer.concat(chunks) } : {}) });
      const r = await (req.method === "POST" ? onRequestPost({ request, env: process.env }) : onRequest());
      res.writeHead(r.status, Object.fromEntries(r.headers)); res.end(await r.text());
    }); return;
  }
  let p = decodeURIComponent(new URL(req.url, "http://x").pathname);
  let f = path.normalize(path.join(siteDir, p));
  if (!f.startsWith(siteDir)) { res.writeHead(403).end(); return; }
  if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, "index.html");
  if (!fs.existsSync(f) && fs.existsSync(f + ".html")) f += ".html";          // clean URLs, as on Cloudflare: /landlords serves landlords.html
  if (!fs.existsSync(f)) { res.writeHead(404, { "Content-Type": TYPES[".html"] }); res.end(fs.readFileSync(path.join(siteDir, "404.html"))); return; }
  res.writeHead(200, { "Content-Type": TYPES[path.extname(f)] || "application/octet-stream", "Cache-Control": "no-cache" });
  fs.createReadStream(f).pipe(res);
}).listen(SITE_PORT, () => console.log(`[site]   website    http://localhost:${SITE_PORT}\n[site]   job board  http://localhost:${SITE_PORT}/admin`));

const portal = spawn(process.execPath, ["--disable-warning=ExperimentalWarning", "--env-file-if-exists=.env", "server.js"], { cwd: path.join(root, "portal"), stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, PORT: String(PORTAL_PORT), BASE_PATH: "/admin", TRUST_PROXY: "1", BASE_URL: process.env.BASE_URL || `http://localhost:${SITE_PORT}/admin` } });
const tag = (s) => (d) => String(d).split("\n").filter(Boolean).forEach((l) => console.log(`[portal] ${l}`));
portal.stdout.on("data", tag()); portal.stderr.on("data", tag());
const stop = () => { portal.kill(); process.exit(0); };
process.on("SIGINT", stop); process.on("SIGTERM", stop);
portal.on("exit", (c) => console.log(`[portal] stopped (code ${c}). The website is still running; if port ${PORTAL_PORT} is busy, an earlier job board is probably still open. Close it or set PORTAL_PORT=3001.`));
