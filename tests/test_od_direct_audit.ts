import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import handler from "../api/od/audit-request";

// Automatically load local .env if present
try {
  const envPath = path.resolve(__dirname, "../.env");
  if (fs.existsSync(envPath)) {
    const envContent = fs.readFileSync(envPath, "utf-8");
    for (const line of envContent.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eqIdx = trimmed.indexOf("=");
      if (eqIdx !== -1) {
        const key = trimmed.slice(0, eqIdx).trim();
        const val = trimmed.slice(eqIdx + 1).trim().replace(/^["']|["']$/g, "");
        if (!process.env[key]) {
          process.env[key] = val;
        }
      }
    }
  }
} catch {
  // Ignore
}

const TEST_API_KEY = "test_internal_key_xyz_123";
process.env.OD_INTERNAL_API_KEY = TEST_API_KEY;

// Create a local test server wrapping the Vercel handler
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
        path: options.path || "/api/od/audit-request",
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
              data: raw,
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
  console.log("Starting OD Direct Audit (/api/od/audit-request) Verification");
  console.log("=================================================");

  const server = createTestServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  try {
    // 1. CORS Preflight (OPTIONS)
    console.log("Test 1: OPTIONS CORS Preflight");
    const optionsRes = await makeRequest(server, { method: "OPTIONS" });
    assert.equal(optionsRes.status, 200);
    assert.equal(optionsRes.headers["access-control-allow-origin"], "*");
    console.log("✓ PASS: OPTIONS returns 200 with CORS headers");

    // 2. HTTP 405 Method Not Allowed
    console.log("Test 2: GET method returns 405");
    const getRes = await makeRequest(server, { method: "GET" });
    assert.equal(getRes.status, 405);
    assert.equal(getRes.data.status, "failed");
    console.log("✓ PASS: Non-POST method returns 405");

    // 3. HTTP 401 Missing Authorization
    console.log("Test 3: Missing Authorization header");
    const noAuthRes = await makeRequest(server, {
      method: "POST",
      body: { websiteUrl: "https://example.com" },
    });
    assert.equal(noAuthRes.status, 401);
    assert.equal(noAuthRes.data.status, "failed");
    console.log("✓ PASS: Missing auth returns 401");

    // 4. HTTP 401 Invalid Token
    console.log("Test 4: Invalid Bearer token");
    const badAuthRes = await makeRequest(server, {
      method: "POST",
      headers: { Authorization: "Bearer wrong_token_123" },
      body: { websiteUrl: "https://example.com" },
    });
    assert.equal(badAuthRes.status, 401);
    assert.equal(badAuthRes.data.status, "failed");
    console.log("✓ PASS: Invalid token returns 401");

    // 5. HTTP 400 Missing websiteUrl
    console.log("Test 5: Missing websiteUrl");
    const noUrlRes = await makeRequest(server, {
      method: "POST",
      headers: { Authorization: `Bearer ${TEST_API_KEY}` },
      body: { companyName: "Test Company" },
    });
    assert.equal(noUrlRes.status, 400);
    assert.equal(noUrlRes.data.status, "failed");
    console.log("✓ PASS: Missing websiteUrl returns 400");

    // 6. HTTP 400 Invalid websiteUrl format
    console.log("Test 6: Invalid websiteUrl format (spaces / bad domain)");
    const badUrlRes = await makeRequest(server, {
      method: "POST",
      headers: { Authorization: `Bearer ${TEST_API_KEY}` },
      body: { websiteUrl: "not a valid url" },
    });
    assert.equal(badUrlRes.status, 400);
    assert.equal(badUrlRes.data.status, "failed");
    console.log("✓ PASS: Malformed websiteUrl returns 400");

    // 7. Live Audit Execution (HTTP 200) with Standardized Contract
    console.log("Test 7: Live Audit execution for https://example.com");
    const liveRes = await makeRequest(server, {
      method: "POST",
      headers: { Authorization: `Bearer ${TEST_API_KEY}` },
      body: {
        websiteUrl: "example.com", // Test auto-prepending https://
        companyName: "Example Inc",
        forceRefresh: true,
      },
    });

    assert.equal(liveRes.status, 200, `Expected 200, got ${liveRes.status}: ${JSON.stringify(liveRes.data)}`);
    assert.equal(liveRes.data.status, "completed");
    assert.equal(liveRes.data.source, "technical-audit-dashboard");
    assert.equal(liveRes.data.cached, false);
    assert.ok(liveRes.data.auditId, "auditId must be present");
    assert.equal(liveRes.data.websiteUrl, "https://example.com/");
    assert.equal(typeof liveRes.data.score, "number");
    assert.ok(liveRes.data.score >= 0 && liveRes.data.score <= 100);

    // Metrics check
    const m = liveRes.data.metrics as Record<string, unknown>;
    assert.ok(m, "metrics object must exist");
    assert.equal(typeof m.ttfbMs, "number");
    assert.equal(typeof m.performanceScore, "number");
    assert.equal(typeof m.seoScore, "number");
    assert.equal(typeof m.hasLocalBusinessSchema, "boolean");
    assert.equal(typeof m.missingAltCount, "number");
    assert.equal(typeof m.titleStatus, "string");

    // Key takeaways check
    assert.ok(Array.isArray(liveRes.data.keyTakeaways));
    assert.ok(liveRes.data.keyTakeaways.length >= 2, "Must return at least 2 key takeaways");
    assert.ok(liveRes.data.auditedAt, "auditedAt timestamp must exist");
    console.log("✓ PASS: Live audit returns 200 and matches exact standardized contract:", {
      auditId: liveRes.data.auditId,
      score: liveRes.data.score,
      metrics: liveRes.data.metrics,
      takeaways: liveRes.data.keyTakeaways,
    });

    // 8. 7-Day Caching check
    console.log("Test 8: Cache lookup on subsequent call (cached: true)");
    const cachedRes = await makeRequest(server, {
      method: "POST",
      headers: { Authorization: `Bearer ${TEST_API_KEY}` },
      body: {
        websiteUrl: "https://example.com/",
        forceRefresh: false,
      },
    });

    assert.equal(cachedRes.status, 200);
    assert.equal(cachedRes.data.status, "completed");
    assert.equal(cachedRes.data.cached, true, "Expected cached: true on second request");
    assert.equal(cachedRes.data.websiteUrl, "https://example.com/");
    assert.ok(cachedRes.data.metrics);
    console.log("✓ PASS: Subsequent audit request served from 7-day cache with cached: true");

    // 9. HTTP 422 for unreachable dead domain
    console.log("Test 9: Unreachable domain returns HTTP 422 (Not 500 or 501)");
    const deadDomainRes = await makeRequest(server, {
      method: "POST",
      headers: { Authorization: `Bearer ${TEST_API_KEY}` },
      body: {
        websiteUrl: "https://unreachable-dead-domain-xyz12345.com",
        forceRefresh: true,
      },
    });

    assert.equal(deadDomainRes.status, 422, `Expected 422, got ${deadDomainRes.status}`);
    assert.equal(deadDomainRes.data.status, "failed");
    assert.ok(typeof deadDomainRes.data.error === "string" && deadDomainRes.data.error.length > 0);
    console.log("✓ PASS: Unreachable domain returns HTTP 422 with clean failure error:", deadDomainRes.data.error);

    console.log("=================================================");
    console.log("ALL 9 TEST CASES PASSED SUCCESSFULLY!");
    console.log("=================================================");
  } finally {
    server.close();
  }
}

runTests().catch((err) => {
  console.error("TEST FAILED:", err);
  process.exit(1);
});
