// contractor. and customer.propertyinspectionsuk.co.uk: passes every request to the portal on Railway, which then shows only
// that portal (it reads X-Portal-Host). Railway's plan allows no more custom domains, so Cloudflare holds this one.
export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const to = new URL(url.pathname + url.search, env.PORTAL_ORIGIN);
    const headers = new Headers(request.headers);
    headers.set("X-Portal-Host", url.hostname);
    headers.set("X-Forwarded-For", request.headers.get("CF-Connecting-IP") || "");
    return fetch(to, { method: request.method, headers, body: request.body, redirect: "manual" });
  },
};
