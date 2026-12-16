import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { runCanonicalsDirectivesChecks, parseHttpLinkCanonical } from "../server/checks/canonicalsDirectives.js";
import type { PageCheckInput } from "../server/checks/types.js";

function makePage(html: string, headers: Record<string, string> = {}, url = "https://example.com/page"): PageCheckInput {
  const { document: doc } = parseHTML(html);
  return {
    url, finalUrl: url, statusCode: 200, statusText: "OK", contentType: "text/html",
    html, doc, bodyText: "", headers,
    responseTimeMs: 100, htmlSizeBytes: html.length, redirectChain: [url],
  };
}

// 1. Multiple canonicals
const r1 = runCanonicalsDirectivesChecks(makePage(`
  <html><head>
    <link rel="canonical" href="https://example.com/page" />
    <link rel="canonical" href="https://example.com/other" />
  </head><body></body></html>
`));
assert.equal(r1.canonicalType, "multiple");
assert.ok(r1.issues.some((i) => i.id === "duplicate-canonical"));

// 2. Relative canonical
const r2 = runCanonicalsDirectivesChecks(makePage(`
  <html><head><link rel="canonical" href="/page" /></head><body></body></html>
`));
assert.equal(r2.canonicalType, "self-referencing");
assert.ok(r2.issues.some((i) => i.id === "canonical-relative"));

// 3. Canonical outside <head>
const r3 = runCanonicalsDirectivesChecks(makePage(`
  <html><head></head><body><link rel="canonical" href="https://example.com/page" /></body></html>
`));
assert.ok(r3.issues.some((i) => i.id === "canonical-outside-head"));

// 4. Conflicting HTML vs HTTP Link header canonical
const r4 = runCanonicalsDirectivesChecks(
  makePage(`<html><head><link rel="canonical" href="https://example.com/a" /></head><body></body></html>`, {
    link: '<https://example.com/b>; rel="canonical"',
  })
);
assert.ok(r4.issues.some((i) => i.id === "duplicate-canonical"));
assert.equal(parseHttpLinkCanonical('<https://example.com/b>; rel="canonical"'), "https://example.com/b");

// 5. Canonicalised to another URL => Non-Indexable
const r5 = runCanonicalsDirectivesChecks(makePage(`
  <html><head><link rel="canonical" href="https://example.com/master" /></head><body></body></html>
`));
assert.equal(r5.indexability, "Non-Indexable");
assert.equal(r5.indexabilityStatus, "Canonicalised");

console.log("PASS: test_checks_canonical");
