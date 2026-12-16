import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { runCanonicalsDirectivesChecks } from "../server/checks/canonicalsDirectives.js";
import type { PageCheckInput } from "../server/checks/types.js";

function makePage(html: string, headers: Record<string, string> = {}, statusCode = 200): PageCheckInput {
  const url = "https://example.com/p";
  const { document: doc } = parseHTML(html);
  return {
    url, finalUrl: url, statusCode, statusText: "OK", contentType: "text/html",
    html, doc, bodyText: "", headers,
    responseTimeMs: 100, htmlSizeBytes: html.length, redirectChain: [url],
  };
}

// 1. Conflicting meta robots (index, follow) vs X-Robots-Tag (noindex, nofollow)
const r1 = runCanonicalsDirectivesChecks(
  makePage(`<html><head><meta name="robots" content="index, follow" /></head><body></body></html>`, {
    "x-robots-tag": "noindex, nofollow",
  })
);
assert.ok(r1.issues.some((i) => i.id === "directives-conflict"));
assert.equal(r1.indexability, "Non-Indexable");
assert.equal(r1.indexabilityStatus, "noindex");

// 2. 404 status => Non-Indexable Client Error (4xx)
const r2 = runCanonicalsDirectivesChecks(makePage(`<html><head></head><body></body></html>`, {}, 404));
assert.equal(r2.indexability, "Non-Indexable");
assert.equal(r2.indexabilityStatus, "Client Error (4xx)");

console.log("PASS: test_checks_directives");
