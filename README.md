# Property Inspections UK

- `web/` the public website: React 19 + TypeScript, built with Vite. `npm run build` also prerenders every page to static HTML (see `web/scripts/prerender.mjs`), so search engines get full pages and the URLs are plain `/landlords`, `/property-maintenance-london/` and so on.
- `worker/` the Cloudflare Worker: serves the built site and handles `POST /api/enquiry` (the quote form, emailed through Resend).
- `portal/` the admin portal (jobs, inspection reports, accounting). The server has no dependencies (Node 24); its front end is a React + TypeScript app in `portal/web/`. See `portal/README.md`.
- `wrangler.jsonc` Cloudflare Worker config: serves `web/dist` and runs the worker for `/api/*`.

Run it locally: `npm start` builds the site and the portal front end, then serves the site on http://localhost:8080 with the portal at /admin.
For live reload while editing the site: `npm start` in one terminal, then `npm run dev --prefix web` in another (http://localhost:5173, forwards /api and /admin). For the portal front end, run the portal (`npm start` in `portal/`) and `npm run dev --prefix portal/web`.

Where things live: page text is in `web/src/pages/` and `web/src/content.ts`; towns and guides are JSON in `web/src/data/` (see its README); styles are `web/src/style.css`; brand and form setup notes are in `web/BRAND.md`.

Deploy: push to `main`. In the Cloudflare git build settings set the build command to `npm run build` (the site is no longer committed as static files) and keep the deploy command `npx wrangler deploy`.
