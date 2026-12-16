import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { runContentChecks, simhashSimilarity, computeSimHash } from "../server/checks/contentDuplicates.js";
import type { PageCheckInput } from "../server/checks/types.js";

function makePage(html: string, bodyText: string): PageCheckInput {
  const url = "https://example.com/";
  const { document: doc } = parseHTML(html);
  return {
    url, finalUrl: url, statusCode: 200, statusText: "OK", contentType: "text/html",
    html, doc, bodyText, headers: {},
    responseTimeMs: 100, htmlSizeBytes: html.length, redirectChain: [url],
  };
}

// 1. Soft 404 + low content
const soft = runContentChecks(
  makePage("<html><head><title>404 Page Not Found</title></head><body>Sorry, not found.</body></html>", "Sorry, not found.")
);
assert.ok(soft.isSoft404);
assert.ok(soft.issues.some((i) => i.id === "soft-404"));
assert.ok(soft.issues.some((i) => i.id === "content-length"));

// 2. Lorem ipsum
const lorem = runContentChecks(
  makePage("<html><body>Lorem ipsum dolor sit amet</body></html>", "Lorem ipsum dolor sit amet")
);
assert.ok(lorem.hasLoremIpsum);
assert.ok(lorem.issues.some((i) => i.id === "lorem-ipsum"));

// 3. SPA shell
const spa = runContentChecks(
  makePage('<html><body><div id="root"></div><script src="/app.js"></script></body></html>', "")
);
assert.ok(spa.isSpaShell);
assert.ok(spa.issues.some((i) => i.id === "js-spa-shell"));

// 4. SimHash similarity >= 90% on near-identical long texts
const baseWords = Array.from({ length: 80 }, (_, i) => `word${i}`).join(" ");
const nearWords = `${baseWords} extra`;
const h1 = computeSimHash(baseWords);
const h2 = computeSimHash(nearWords);
assert.ok(simhashSimilarity(h1, h2) >= 90, `Expected >=90%, got ${simhashSimilarity(h1, h2)}`);

console.log("PASS: test_checks_content_duplicates");
