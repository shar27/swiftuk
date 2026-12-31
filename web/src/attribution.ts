// "How did they find us?" Worked out in the visitor's browser from the referring site and the first page they opened,
// and sent only along with an enquiry. Nothing is stored on their device (no cookies), so it lives only until the page is closed.
// Keep this file the same on all our sites.
const arrival = typeof window === "undefined" ? null : { referrer: document.referrer, landing: location.href, own: location.hostname };

export function describeArrival(referrer: string, landing: string, own: string): string {
  let page: URL;
  try {
    page = new URL(landing);
  } catch {
    return "";
  }
  const q = page.searchParams;
  let from = "";
  try {
    from = new URL(referrer).hostname.replace(/^www\./, "");
  } catch {
    /* no referrer */
  }
  if (from === own.replace(/^www\./, "")) from = "";

  const source = q.get("utm_source") ?? "";
  const medium = q.get("utm_medium") ?? "";
  let how: string;
  if (q.has("gclid") || q.has("gbraid") || q.has("wbraid")) how = "Google ad";
  else if (/^(cpc|ppc|paid.*)$/i.test(medium)) how = `Paid advert${source ? ` (${source})` : ""}`;
  else if (q.has("msclkid")) how = "Microsoft (Bing) ad";
  else if (source) how = `Tagged link: ${source}${medium ? ` / ${medium}` : ""}`;
  else if (/^mail\.|outlook\.|\.android\.gm$/.test(from)) how = `Link in an email (${from})`;
  else if (/(^|\.)google\.(com|co\.[a-z]{2}|com\.[a-z]{2}|[a-z]{2})$/.test(from)) how = "Google (search or Maps)";
  else if (/(^|\.)(bing\.com|duckduckgo\.com|yahoo\.com|ecosia\.org)$/.test(from)) how = `Search: ${from}`;
  else if (q.has("fbclid")) how = `Facebook or Instagram${from ? ` (${from})` : ""}`;
  else if (from) how = `Link on ${from}`;
  else how = "Unknown (typed the address, a bookmark, or the browser didn't say)";

  const campaign = q.get("utm_campaign");
  const term = q.get("utm_term");
  return [how, campaign && `campaign: ${campaign}`, term && `keyword: ${term}`, `first page: ${page.pathname}`]
    .filter(Boolean)
    .join(" · ")
    .slice(0, 300);
}

export const foundVia = () => (arrival ? describeArrival(arrival.referrer, arrival.landing, arrival.own) : "");
