import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { runImageChecks } from "../server/checks/images.js";
import type { PageCheckInput } from "../server/checks/types.js";

function makePage(html: string): PageCheckInput {
  const url = "https://example.com/";
  const { document: doc } = parseHTML(html);
  return {
    url, finalUrl: url, statusCode: 200, statusText: "OK", contentType: "text/html",
    html, doc, bodyText: "", headers: {},
    responseTimeMs: 100, htmlSizeBytes: html.length, redirectChain: [url],
  };
}

const longAlt = "A".repeat(120);
const res = runImageChecks(makePage(`
  <html><body>
    <img src="/hero.jpg" width="800" height="600" alt="Hero" />
    <img src="/photo.png" alt="${longAlt}" />
    <img src="/no-alt.webp" width="100" height="100" />
    <div style="background-image: url('/bg.jpg')"></div>
  </body></html>
`));

assert.ok(res.issues.some((i) => i.id === "img-alt"));
assert.ok(res.issues.some((i) => i.id === "img-alt-over-100"));
assert.ok(res.issues.some((i) => i.id === "cls-image-dimensions"));
assert.ok(res.issues.some((i) => i.id === "img-missing-lazy"));
assert.ok(res.issues.some((i) => i.id === "img-non-modern-format"));
assert.ok(res.issues.some((i) => i.id === "img-background"));

console.log("PASS: test_checks_images");
