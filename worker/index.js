// Cloudflare Worker entry: serves the static site (via the ASSETS binding) and handles POST /api/enquiry.
import { onRequestPost, onRequest } from "./enquiry.js";
import * as chat from "./chat.js";

// Towns now covered by our own local maintenance sites (keep in step with SISTER_SITES in web/src/content.ts).
const MOVED = {
  "/property-maintenance-bristol": "https://bristolpropertymaintenance.co.uk/bristol-property-maintenance",
  "/property-maintenance-manchester": "https://propertymaintenancemanchester.co.uk/manchester-property-maintenance",
};

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/enquiry") {
      return request.method === "POST" ? onRequestPost({ request, env }) : onRequest();
    }
    if (pathname === "/api/chat") return request.method === "POST" ? chat.onRequestPost({ request, env }) : chat.onRequest({ request, env });
    const moved = MOVED[pathname.replace(/(\/|\/index\.html|\.html)$/, "")];
    if (moved) return Response.redirect(moved, 301);
    return env.ASSETS.fetch(request);
  },
};
