import assert from "node:assert/strict";
import http from "node:http";
import handler from "../api/extract-meta";
import { parseMetaAndH1FromHtml, extractMetaForUrls } from "../server/metaExtractor";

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
  const url = `http://127.0.0.1:${addr.port}/api/extract-meta`;
  const res = await fetch(url, {
    method: options.method || "POST",
    headers: options.body !== undefined ? { "Content-Type": "application/json" } : {},
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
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
  console.log("Starting Title, Description & H1 Extractor Suite");
  console.log("=================================================");

  console.log("Test 1: parseMetaAndH1FromHtml extracts title, description, H1s, and canonical");
  const sampleHtml = `
    <!doctype html>
    <html>
      <head>
        <title>  Best SEO Audit Tool  </title>
        <meta name="description" content="  Run fast technical SEO audits across your entire website.  " />
        <link rel="canonical" href="/seo-audit" />
      </head>
      <body>
        <h1>  Primary   Heading  </h1>
        <h1>Secondary Heading</h1>
      </body>
    </html>
  `;
  const parsed = parseMetaAndH1FromHtml(sampleHtml, "https://example.com/seo-audit?ref=1");
  assert.equal(parsed.title, "Best SEO Audit Tool");
  assert.equal(parsed.description, "Run fast technical SEO audits across your entire website.");
  assert.equal(parsed.h1, "Primary Heading");
  assert.deepEqual(parsed.h1List, ["Primary Heading", "Secondary Heading"]);
  assert.equal(parsed.h1Count, 2);
  assert.equal(parsed.canonical, "https://example.com/seo-audit");
  console.log("✓ PASS: parseMetaAndH1FromHtml extracts all fields cleanly");

  console.log("Test 2: parseMetaAndH1FromHtml handles missing tags");
  const emptyHtml = "<html><head></head><body><p>No headings</p></body></html>";
  const emptyParsed = parseMetaAndH1FromHtml(emptyHtml, "https://example.com/");
  assert.equal(emptyParsed.title, null);
  assert.equal(emptyParsed.description, null);
  assert.equal(emptyParsed.h1, null);
  assert.equal(emptyParsed.h1Count, 0);
  console.log("✓ PASS: Missing tags return null and h1Count 0");

  console.log("Test 3: extractMetaForUrls rejects empty URLs and blocks SSRF");
  const emptyRes = await extractMetaForUrls({ urls: [] });
  assert.equal(emptyRes.success, false);
  const ssrfRes = await extractMetaForUrls({ urls: ["http://127.0.0.1:8080/secret"] });
  assert.equal(ssrfRes.success, false);
  assert.equal(ssrfRes.failedCount, 1);
  assert.ok(ssrfRes.entries[0].error?.includes("SSRF"));
  console.log("✓ PASS: Empty input and SSRF-blocked URLs handled safely");

  const server = createTestServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  try {
    console.log("Test 4: OPTIONS CORS preflight");
    const optRes = await makeRequest(server, { method: "OPTIONS" });
    assert.equal(optRes.status, 200);
    assert.equal(optRes.headers["access-control-allow-origin"], "*");
    console.log("✓ PASS: OPTIONS returns 200 with CORS headers");

    console.log("Test 5: Missing urls returns 400");
    const badRes = await makeRequest(server, { method: "POST", body: {} });
    assert.equal(badRes.status, 400);
    assert.equal(badRes.data.success, false);
    console.log("✓ PASS: Missing urls returns 400 Bad Request");

    console.log("Test 6: Live extraction for https://example.com");
    const liveRes = await makeRequest(server, {
      method: "POST",
      body: { urls: ["https://example.com/"] },
    });
    assert.equal(liveRes.status, 200);
    assert.equal(liveRes.data.success, true);
    assert.equal(liveRes.data.totalProcessed, 1);
    const entries = liveRes.data.entries as Array<Record<string, unknown>>;
    assert.equal(entries[0].title, "Example Domain");
    assert.equal(entries[0].statusCode, 200);
    console.log("✓ PASS: Live extraction returned Example Domain title and HTTP 200");
  } finally {
    server.close();
  }

  console.log("=================================================");
  console.log("ALL 6 META & H1 EXTRACTOR TESTS PASSED!");
  console.log("=================================================");
}

runTests().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
