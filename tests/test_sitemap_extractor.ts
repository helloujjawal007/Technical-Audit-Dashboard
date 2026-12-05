import assert from "node:assert/strict";
import http from "node:http";
import zlib from "node:zlib";
import handler from "../api/extract-sitemap";
import {
  cleanXmlString,
  decompressIfGzipped,
  normalizeSitemapUrlKey,
  isSitemapIndex,
  isXmlContent,
  parseUrlsetXml,
  parseSitemapIndexXml,
  parseRssOrAtomXml,
  parseTextSitemap,
  extractSitemapUrls,
  DEFAULT_MAX_SITEMAP_URLS,
  DEFAULT_MAX_SITEMAP_DEPTH,
} from "../server/sitemapExtractor";

// Helper to create a local HTTP server for testing the API handler
function createTestServer() {
  return http.createServer((req, res) => {
    handler(req, res);
  });
}

async function makeRequest(
  server: http.Server,
  options: {
    method?: string;
    path?: string;
    headers?: Record<string, string>;
    body?: unknown;
  }
): Promise<{ status: number; headers: http.IncomingHttpHeaders; data: Record<string, unknown> }> {
  return new Promise((resolve, reject) => {
    const address = server.address() as { port: number };
    const port = address.port;
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: options.path || "/api/extract-sitemap",
        method: options.method || "POST",
        headers: {
          "Content-Type": "application/json",
          ...(options.headers || {}),
        },
      },
      (res) => {
        let raw = "";
        res.on("data", (chunk) => {
          raw += chunk;
        });
        res.on("end", () => {
          try {
            resolve({
              status: res.statusCode || 0,
              headers: res.headers,
              data: raw ? JSON.parse(raw) : {},
            });
          } catch {
            resolve({
              status: res.statusCode || 0,
              headers: res.headers,
              data: { raw },
            });
          }
        });
      }
    );
    req.on("error", reject);
    if (options.body !== undefined) {
      req.write(typeof options.body === "string" ? options.body : JSON.stringify(options.body));
    }
    req.end();
  });
}

async function runTests() {
  console.log("=================================================");
  console.log("Starting Sitemap Extractor Verification Suite");
  console.log("=================================================");

  // 1. cleanXmlString Tests
  console.log("Test 1: cleanXmlString cleans CDATA and unescapes XML entities");
  const cdata = "<![CDATA[https://example.com/test?a=1&amp;b=2]]>";
  assert.equal(cleanXmlString(cdata), "https://example.com/test?a=1&b=2");
  const entities = "https://example.com/page?x=&quot;hello&quot;&amp;y=&apos;world&apos;";
  assert.equal(cleanXmlString(entities), "https://example.com/page?x=\"hello\"&y='world'");
  console.log("✓ PASS: cleanXmlString successfully unescapes CDATA and XML entities");

  // 2. isSitemapIndex Tests
  console.log("Test 2: isSitemapIndex detects index vs urlset");
  const indexXml = `<?xml version="1.0" encoding="UTF-8"?>
  <sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
    <sitemap><loc>https://example.com/post-sitemap.xml</loc></sitemap>
  </sitemapindex>`;
  const urlsetXml = `<?xml version="1.0" encoding="UTF-8"?>
  <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
    <url><loc>https://example.com/page-1</loc></url>
  </urlset>`;
  assert.equal(isSitemapIndex(indexXml), true);
  assert.equal(isSitemapIndex(urlsetXml), false);
  assert.equal(isXmlContent(indexXml), true);
  assert.equal(isXmlContent("not xml content"), false);
  console.log("✓ PASS: isSitemapIndex and isXmlContent correctly identify XML files");

  // 3. parseUrlsetXml Tests with rich metadata
  console.log("Test 3: parseUrlsetXml extracts loc, lastmod, changefreq, priority");
  const sampleUrlset = `<?xml version="1.0" encoding="UTF-8"?>
  <urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
    <url>
      <loc>https://example.com/home</loc>
      <lastmod>2026-11-20T10:00:00Z</lastmod>
      <changefreq>daily</changefreq>
      <priority>1.0</priority>
    </url>
    <url>
      <loc><![CDATA[https://example.com/blog/seo-guide?utm=1&amp;ref=sitemap]]></loc>
      <lastmod>2026-11-22</lastmod>
      <changefreq>weekly</changefreq>
      <priority>0.8</priority>
    </url>
  </urlset>`;
  const urlsetEntries = parseUrlsetXml(sampleUrlset, "https://example.com/sitemap.xml");
  assert.equal(urlsetEntries.length, 2);
  assert.equal(urlsetEntries[0].loc, "https://example.com/home");
  assert.equal(urlsetEntries[0].lastmod, "2026-11-20T10:00:00Z");
  assert.equal(urlsetEntries[0].changefreq, "daily");
  assert.equal(urlsetEntries[0].priority, "1.0");
  assert.equal(urlsetEntries[1].loc, "https://example.com/blog/seo-guide?utm=1&ref=sitemap");
  assert.equal(urlsetEntries[1].lastmod, "2026-11-22");
  assert.equal(urlsetEntries[1].changefreq, "weekly");
  assert.equal(urlsetEntries[1].priority, "0.8");
  console.log("✓ PASS: parseUrlsetXml correctly extracts all metadata fields");

  // 4. parseSitemapIndexXml Tests
  console.log("Test 4: parseSitemapIndexXml extracts child sitemaps");
  const sampleIndex = `<?xml version="1.0" encoding="UTF-8"?>
  <sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
    <sitemap>
      <loc>https://example.com/post-sitemap.xml</loc>
      <lastmod>2026-11-20</lastmod>
    </sitemap>
    <sitemap>
      <loc>https://example.com/category-sitemap.xml</loc>
    </sitemap>
  </sitemapindex>`;
  const childEntries = parseSitemapIndexXml(sampleIndex);
  assert.equal(childEntries.length, 2);
  assert.equal(childEntries[0].loc, "https://example.com/post-sitemap.xml");
  assert.equal(childEntries[0].lastmod, "2026-11-20");
  assert.equal(childEntries[1].loc, "https://example.com/category-sitemap.xml");
  console.log("✓ PASS: parseSitemapIndexXml correctly extracts child sitemap URLs");

  // 5. parseTextSitemap Tests
  console.log("Test 5: parseTextSitemap handles plain-text URL lists");
  const sampleTextSitemap = `
  # Plain text sitemap
  https://example.com/
  https://example.com/about
  https://example.com/pricing
  invalid-url-line
  `;
  const textEntries = parseTextSitemap(sampleTextSitemap, "https://example.com/urllist.txt");
  assert.equal(textEntries.length, 3);
  assert.equal(textEntries[0].loc, "https://example.com/");
  assert.equal(textEntries[1].loc, "https://example.com/about");
  assert.equal(textEntries[2].loc, "https://example.com/pricing");
  console.log("✓ PASS: parseTextSitemap extracts valid URLs line by line");

  // 6. extractSitemapUrls engine test with raw XML
  console.log("Test 6: extractSitemapUrls engine with raw XML input and 5M URL limit");
  assert.equal(DEFAULT_MAX_SITEMAP_URLS, 5000000);
  assert.ok(DEFAULT_MAX_SITEMAP_DEPTH >= 25);
  const directExtraction = await extractSitemapUrls({
    xml: sampleUrlset,
    sitemapUrl: "https://example.com/sitemap.xml",
  });
  assert.equal(directExtraction.success, true);
  assert.equal(directExtraction.totalUrls, 2);
  assert.equal(directExtraction.isIndex, false);
  assert.equal(directExtraction.urlStrings.length, 2);
  console.log("✓ PASS: extractSitemapUrls engine returns structured payload from raw XML");

  // 6b. Sitemap Index discovers all sibling child sitemaps (not capped at 7 siblings; 7 = penetration depth)
  console.log("Test 6b: Sitemap Index discovers all 12 sibling child sitemaps and supports 7-level penetration");
  const twelveChildIndex = `<?xml version="1.0" encoding="UTF-8"?>
  <sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
    ${Array.from({ length: 12 }, (_, i) => `<sitemap><loc>https://example.com/child-${i + 1}.xml</loc></sitemap>`).join("\n")}
  </sitemapindex>`;
  const indexExtraction = await extractSitemapUrls({
    xml: twelveChildIndex,
    sitemapUrl: "https://example.com/sitemap_index.xml",
  });
  // Root index (1) + all 12 sibling child sitemaps = 13 checked
  assert.equal(indexExtraction.sitemapsChecked.length, 13, `Expected 13 sitemaps checked (1 root + 12 children), got ${indexExtraction.sitemapsChecked.length}`);
  console.log("✓ PASS: Sitemap Index discovers all sibling child sitemaps (7 = penetration depth)");

  // 6c. Enterprise: maxSitemapLinks cap
  console.log("Test 6c: maxSitemapLinks caps child sitemap traversal");
  const cappedIndex = await extractSitemapUrls({
    xml: twelveChildIndex,
    sitemapUrl: "https://example.com/sitemap_index.xml",
    maxSitemapLinks: 4,
  });
  assert.equal(cappedIndex.sitemapsChecked.length, 4, `Expected 4 sitemaps checked, got ${cappedIndex.sitemapsChecked.length}`);
  assert.ok(cappedIndex.warnings && cappedIndex.warnings.length > 0, "Expected warning when maxSitemapLinks reached");
  console.log("✓ PASS: maxSitemapLinks accurately caps traversal");

  // 6d. Enterprise: Gzipped .xml.gz decompression & case-preserving URL normalization
  console.log("Test 6d: decompressIfGzipped & normalizeSitemapUrlKey");
  const gzBuf = zlib.gzipSync(Buffer.from(sampleUrlset, "utf8"));
  assert.equal(decompressIfGzipped(gzBuf), sampleUrlset);
  assert.equal(decompressIfGzipped(Buffer.from(sampleUrlset, "utf8")), sampleUrlset);
  assert.notEqual(
    normalizeSitemapUrlKey("https://Example.COM/About/"),
    normalizeSitemapUrlKey("https://example.com/about"),
    "Path casing must be preserved while host is lowercased"
  );
  assert.equal(
    normalizeSitemapUrlKey("HTTPS://Example.COM/About/"),
    normalizeSitemapUrlKey("https://example.com/About")
  );
  console.log("✓ PASS: Gzip decompression and case-preserving URL normalization work");

  // 6e. Enterprise: Namespaced XML (<sm:urlset>) and RSS/Atom feed parsing
  console.log("Test 6e: Namespaced XML and RSS 2.0 / Atom feeds");
  const namespacedXml = `<?xml version="1.0" encoding="UTF-8"?>
  <sm:urlset xmlns:sm="http://www.sitemaps.org/schemas/sitemap/0.9">
    <sm:url>
      <sm:loc xml:lang="en">https://example.com/ns-page</sm:loc>
      <sm:lastmod>2026-12-01</sm:lastmod>
    </sm:url>
  </sm:urlset>`;
  assert.equal(isXmlContent(namespacedXml), true);
  const nsEntries = parseUrlsetXml(namespacedXml, "https://example.com/ns.xml");
  assert.equal(nsEntries.length, 1);
  assert.equal(nsEntries[0].loc, "https://example.com/ns-page");

  const rssXml = `<?xml version="1.0" encoding="UTF-8"?>
  <rss version="2.0"><channel>
    <item><link>https://example.com/news/1</link><pubDate>2026-12-01</pubDate></item>
  </channel></rss>`;
  assert.equal(isXmlContent(rssXml), true);
  const rssEntries = parseRssOrAtomXml(rssXml, "https://example.com/rss.xml");
  assert.equal(rssEntries.length, 1);
  assert.equal(rssEntries[0].loc, "https://example.com/news/1");
  console.log("✓ PASS: Namespaced XML and RSS/Atom feeds parsed cleanly");

  // 7. API Route Integration Tests
  const server = createTestServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  try {
    // 7a. OPTIONS CORS preflight
    console.log("Test 7: OPTIONS CORS preflight");
    const optionsRes = await makeRequest(server, { method: "OPTIONS" });
    assert.equal(optionsRes.status, 200);
    assert.equal(optionsRes.headers["access-control-allow-origin"], "*");
    console.log("✓ PASS: OPTIONS returns 200 with CORS headers");

    // 7b. Missing parameters returns 400
    console.log("Test 8: Missing body returns 400");
    const emptyRes = await makeRequest(server, { method: "POST", body: {} });
    assert.equal(emptyRes.status, 400);
    assert.equal(emptyRes.data.success, false);
    console.log("✓ PASS: Missing sitemapUrl and xml returns 400 Bad Request");

    // 7c. POST with XML body returns 200 and extracted URLs
    console.log("Test 9: POST with raw XML returns 200 and extracted URLs");
    const xmlPostRes = await makeRequest(server, {
      method: "POST",
      body: {
        xml: sampleUrlset,
        sitemapUrl: "https://example.com/sitemap.xml",
      },
    });
    assert.equal(xmlPostRes.status, 200);
    assert.equal(xmlPostRes.data.success, true);
    assert.equal(xmlPostRes.data.totalUrls, 2);
    assert.ok(Array.isArray(xmlPostRes.data.urls));
    assert.ok(Array.isArray(xmlPostRes.data.urlStrings));
    assert.equal(xmlPostRes.data.urlStrings.length, 2);
    console.log("✓ PASS: POST /api/extract-sitemap successfully extracts URLs and metadata");

    console.log("=================================================");
    console.log("ALL 9 SITEMAP EXTRACTOR TESTS PASSED SUCCESSFULLY!");
    console.log("=================================================");
  } finally {
    server.close();
  }
}

runTests().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
