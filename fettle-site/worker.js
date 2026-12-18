// Cloudflare Worker entry: serves the static site (via the ASSETS binding) and handles POST /api/enquiry.
import { onRequestPost, onRequest } from "./functions/api/enquiry.js";

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);
    if (pathname === "/api/enquiry") {
      return request.method === "POST" ? onRequestPost({ request, env }) : onRequest();
    }
    return env.ASSETS.fetch(request);
  },
};
