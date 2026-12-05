import assert from "node:assert/strict";
import http from "node:http";
import handler from "../api/extract-redirects";
import {
  extractInternalLinksFromHtml,
  extractRedirectingLinks,
  getRootDomain,
} from "../server/redirectExtractor";

function createTestServer() {
  return http.createServer((req, res) => {
    handler(req, res);
  });
}

async function makeRequest(
  server: http.Server,
  options: { method?: string; body?: unknown }
): Promise<{ status: number; headers: http.IncomingHttpHeaders; data: Record<string, unknown> }> {
  const addr = server.address() as { port: number };
  const url = `http://127.0.0.1:${addr.port}/api/extract-redirects`;
  const res = await fetch(url, {
    method: options.method || "POST",
    headers: options.body ? { "Content-Type": "application/json" } : {},
    body: options.body ? JSON.stringify(options.body) : undefined,
  });
  const text = await res.text();
  let data: Record<string, unknown> = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  const headersObj: http.IncomingHttpHeaders = {};
  res.headers.forEach((v, k) => {
    headersObj[k] = v;
  });
  return { status: res.status, headers: headersObj, data };
}

async function runTests() {
  console.log("=================================================");
  console.log("Starting Redirecting Internal Links Verification");
  console.log("=================================================");

  // 1. HTML internal + subdomain link extraction
  console.log("Test 1: extractInternalLinksFromHtml resolves relative links, includes all subdomains, and filters external/assets");
  assert.equal(getRootDomain("blog.example.com"), "example.com");
  assert.equal(getRootDomain("app.bbc.co.uk"), "bbc.co.uk");

  const sampleHtml = `
    <html>
      <body>
        <a href="/old-pricing">Old Pricing</a>
        <a href="https://www.example.com/about#team">About Team</a>
        <a href="https://blog.example.com/old-post">Blog Subdomain</a>
        <a href="https://forms.example.com/w9">Forms Subdomain</a>
        <a href="https://external-site.com/partner">External Partner</a>
        <a href="mailto:hello@example.com">Email Us</a>
        <a href="/assets/logo.png">Logo</a>
        <a href="/old-pricing">Duplicate Link</a>
      </body>
    </html>
  `;
  const links = extractInternalLinksFromHtml(sampleHtml, "https://example.com/blog/post", "www.example.com");
  assert.equal(links.length, 4, `Expected 4 unique internal/subdomain links, got ${links.length}`);
  assert.equal(links[0].url, "https://example.com/old-pricing");
  assert.equal(links[0].anchorText, "Old Pricing");
  assert.equal(links[1].url, "https://www.example.com/about");
  assert.equal(links[2].url, "https://blog.example.com/old-post");
  assert.equal(links[3].url, "https://forms.example.com/w9");
  console.log("✓ PASS: extractInternalLinksFromHtml includes domain + all subdomains accurately");

  // 1b. Enterprise: <base href> resolution & expanded international TLDs
  console.log("Test 1b: <base href> resolution and international two-part TLDs");
  assert.equal(getRootDomain("shop.example.co.il"), "example.co.il");
  assert.equal(getRootDomain("portal.uni.ac.za"), "uni.ac.za");
  assert.equal(getRootDomain("docs.gov.in"), "docs.gov.in");

  const baseHtml = `
    <html>
      <head><base href="https://example.com/v2/"></head>
      <body>
        <a href="pricing">V2 Pricing</a>
        <a href="/root-path">Root Path</a>
      </body>
    </html>
  `;
  const baseLinks = extractInternalLinksFromHtml(baseHtml, "https://example.com/old/page", "example.com");
  assert.equal(baseLinks.length, 2);
  assert.equal(baseLinks[0].url, "https://example.com/v2/pricing");
  assert.equal(baseLinks[1].url, "https://example.com/root-path");
  console.log("✓ PASS: <base href> and international TLDs handled accurately");

  // 1c. Enterprise: Unreachable / SSRF-blocked target returns success:false with error
  console.log("Test 1c: SSRF-blocked / unreachable target returns success:false instead of silent empty success");
  const blockedRes = await extractRedirectingLinks({
    url: "http://127.0.0.1:9999/test",
    mode: "single",
  });
  assert.equal(blockedRes.success, false);
  assert.ok(blockedRes.error && blockedRes.error.length > 0, "Expected descriptive error message");
  assert.equal(blockedRes.pagesScanned, 0);
  console.log("✓ PASS: Failed/blocked target reports explicit error and 0 pagesScanned");

  // 2. API route tests
  const server = createTestServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  try {
    console.log("Test 2: OPTIONS CORS preflight");
    const optRes = await makeRequest(server, { method: "OPTIONS" });
    assert.equal(optRes.status, 200);
    assert.equal(optRes.headers["access-control-allow-origin"], "*");
    console.log("✓ PASS: OPTIONS returns 200 with CORS headers");

    console.log("Test 3: Missing url / pageUrls returns 400");
    const emptyRes = await makeRequest(server, { method: "POST", body: {} });
    assert.equal(emptyRes.status, 400);
    assert.equal(emptyRes.data.success, false);
    console.log("✓ PASS: Missing url returns 400 Bad Request");

    console.log("Test 4: SSRF-blocked URL returns 422 with error");
    const ssrfRes = await makeRequest(server, {
      method: "POST",
      body: { url: "http://169.254.169.254/latest/meta-data/", mode: "single" },
    });
    assert.equal(ssrfRes.status, 422);
    assert.equal(ssrfRes.data.success, false);
    assert.ok(typeof ssrfRes.data.error === "string" && ssrfRes.data.error.length > 0);
    console.log("✓ PASS: SSRF-blocked URL returns 422 with descriptive error");
  } finally {
    server.close();
  }

  console.log("=================================================");
  console.log("ALL REDIRECT EXTRACTOR TESTS PASSED SUCCESSFULLY!");
  console.log("=================================================");
}

runTests().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
