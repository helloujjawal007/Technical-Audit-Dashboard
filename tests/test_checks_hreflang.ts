import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { runHreflangPaginationChecks } from "../server/checks/hreflangPagination.js";
import type { PageCheckInput } from "../server/checks/types.js";

function makePage(html: string, url = "https://example.com/en"): PageCheckInput {
  const { document: doc } = parseHTML(html);
  return {
    url, finalUrl: url, statusCode: 200, statusText: "OK", contentType: "text/html",
    html, doc, bodyText: "", headers: {},
    responseTimeMs: 100, htmlSizeBytes: html.length, redirectChain: [url],
  };
}

// 1. Missing self-ref, missing x-default, duplicate lang, invalid code
const r1 = runHreflangPaginationChecks(makePage(`
  <html><head>
    <link rel="alternate" hreflang="fr-FR" href="https://example.com/fr" />
    <link rel="alternate" hreflang="fr-FR" href="https://example.com/fr-2" />
    <link rel="alternate" hreflang="english-usa" href="https://example.com/us" />
  </head><body></body></html>
`));
assert.ok(r1.issues.some((i) => i.id === "hreflang-missing-self"));
assert.ok(r1.issues.some((i) => i.id === "hreflang-missing-x-default"));
assert.ok(r1.issues.some((i) => i.id === "hreflang-multiple-entries"));
assert.ok(r1.issues.some((i) => i.id === "hreflang"));

// 2. Pagination loop (rel=next points to self)
const r2 = runHreflangPaginationChecks(makePage(`
  <html><head>
    <link rel="next" href="https://example.com/en" />
  </head><body></body></html>
`));
assert.ok(r2.issues.some((i) => i.id === "pagination-loop"));

console.log("PASS: test_checks_hreflang");
