import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { runStructuredDataChecks } from "../server/checks/structuredData.js";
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

// 1. Invalid JSON-LD + Product missing offers + RDFa detection
const res = runStructuredDataChecks(makePage(`
  <html><head>
    <script type="application/ld+json">{ invalid json </script>
    <script type="application/ld+json">{"@type": "Product", "name": "Widget"}</script>
    <script type="application/ld+json">{"@type": "Organization", "name": "Acme", "url": "https://example.com"}</script>
  </head><body>
    <div typeof="schema:Person">Jane</div>
  </body></html>
`));

assert.ok(res.entries.some((e) => e.type === "InvalidJSON-LD" && !e.valid));
assert.ok(res.entries.some((e) => e.type === "Product" && !e.valid));
assert.ok(res.entries.some((e) => e.type === "Organization" && e.valid));
assert.ok(res.entries.some((e) => e.source === "rdfa"));
assert.ok(res.issues.some((i) => i.id === "schema-validation"));

console.log("PASS: test_checks_structured_data");
