// Lets the portal be installed as an app. Nothing is stored: every page and file comes from the server,
// so nobody sees old jobs or someone else's details. With no signal, say so instead of the browser's error.
const OFFLINE = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>No signal</title>
<body style="font-family:system-ui,Arial,sans-serif;max-width:420px;margin:20vh auto;padding:0 20px;text-align:center;color:#0F172A"><h1>No signal</h1><p>Check your connection, then try again.</p><p><a href="">Try again</a></p>`;
self.addEventListener("fetch", (e) => {
  if (e.request.mode !== "navigate") return;
  e.respondWith(fetch(e.request).catch(() => new Response(OFFLINE, { headers: { "Content-Type": "text/html; charset=utf-8" } })));
});
