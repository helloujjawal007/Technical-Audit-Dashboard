import assert from "node:assert/strict";
import { parseHTML } from "linkedom";
import { runProtocolSecurityChecks } from "../server/checks/protocolSecurity.js";
import type { PageCheckInput } from "../server/checks/types.js";

function makePage(html: string, url = "https://example.com/", headers: Record<string, string> = {}): PageCheckInput {
  const { document: doc } = parseHTML(html);
  return {
    url, finalUrl: url, statusCode: 200, statusText: "OK", contentType: "text/html",
    html, doc, bodyText: "", headers,
    responseTimeMs: 100, htmlSizeBytes: html.length, redirectChain: [url],
  };
}

const issues = runProtocolSecurityChecks(makePage(`
  <html><body>
    <img src="http://cdn.example.com/pic.jpg" />
    <script src="//cdn.example.com/app.js"></script>
    <form action="http://example.com/submit"></form>
    <a href="https://other.com" target="_blank">External</a>
  </body></html>
`));

assert.ok(issues.some((i) => i.id === "bp-mixed-content"));
assert.ok(issues.some((i) => i.id === "protocol-relative-links"));
assert.ok(issues.some((i) => i.id === "insecure-form"));
assert.ok(issues.some((i) => i.id === "unsafe-cross-origin-links"));
assert.ok(issues.some((i) => i.id === "missing-hsts"));
assert.ok(issues.some((i) => i.id === "missing-csp"));
assert.ok(issues.some((i) => i.id === "missing-x-frame-options"));
assert.ok(issues.some((i) => i.id === "missing-x-content-type-options"));
assert.ok(issues.some((i) => i.id === "missing-referrer-policy"));

const httpIssues = runProtocolSecurityChecks(makePage(`<form action="/login"></form>`, "http://example.com/"));
assert.ok(httpIssues.some((i) => i.id === "https"));
assert.ok(httpIssues.some((i) => i.id === "form-on-http"));

console.log("PASS: test_checks_security_headers");
