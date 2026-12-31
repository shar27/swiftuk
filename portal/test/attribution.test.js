import { test } from "node:test";
import assert from "node:assert/strict";
import { describeArrival as d } from "../../web/src/attribution.ts";

const own = "example.co.uk", page = (q = "") => `https://${own}/quote${q}`;
test("says how a visitor arrived", () => {
  assert.equal(d("https://www.google.com/", page("?gclid=abc"), own), "Google ad · first page: /quote");
  assert.match(d("https://www.google.co.uk/", page(), own), /^Google \(search or Maps\)/);
  assert.match(d("https://mail.google.com/", page(), own), /^Link in an email/);
  assert.match(d("android-app://com.google.android.gm/", page(), own), /^Link in an email/);
  assert.match(d("https://propertyinspectionsuk.co.uk/", page(), own), /^Link on propertyinspectionsuk\.co\.uk/);
  assert.match(d("", page("?utm_source=leaflet&utm_campaign=jan"), own), /^Tagged link: leaflet · campaign: jan/);
  assert.match(d(`https://www.${own}/`, page(), own), /^Unknown/);
  assert.match(d("", page(), own), /^Unknown/);
  assert.equal(d("", "not a url", own), "");
  assert.ok(d("", page(`?utm_source=${"x".repeat(900)}`), own).length <= 300);
});
