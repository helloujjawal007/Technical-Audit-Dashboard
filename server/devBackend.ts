import type { Plugin } from "vite";
import type { IncomingMessage, ServerResponse } from "node:http";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { handleSeoAudit } from "./auditRunner.js";
import { generateAuditPdfOnDisk } from "./pdfGenerator.js";
import { enqueueOdJob, getAllOdJobs, getOdQueueStatus, retryJobCallback } from "./odQueue.js";
import { executeDirectOdAudit } from "./directOdAudit.js";
import { extractSitemapUrls } from "./sitemapExtractor.js";
import { extractRedirectingLinks } from "./redirectExtractor.js";
import { extractMetaForUrls } from "./metaExtractor.js";
import { runSuperCustomAudit } from "./superCustomAudit.js";
import { validateWebsiteUrl, validateCallbackUrl } from "./ssrfValidator.js";
import { checkOptionalAuditApiKey, checkRateLimit, getClientIp } from "./rateLimiter.js";
import { handlePlatformRoute, resolveCaller, requirePaidExportAccess } from "./platformRoutes.js";
import type { AuditResult, OdAuditRequest } from "../src/types.js";

const MAX_JSON_BODY_BYTES = 1024 * 1024; // 1 MB

function parseJsonBody(req: IncomingMessage): Promise<{ data: Record<string, unknown>; error?: string; statusCode?: number }> {
  return new Promise((resolve) => {
    let data = "";
    let size = 0;
    let aborted = false;
    req.on("data", (chunk: Buffer | string) => {
      if (aborted) return;
      size += typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.length;
      if (size > MAX_JSON_BODY_BYTES) {
        aborted = true;
        resolve({ data: {}, error: "Payload too large (max 1 MB).", statusCode: 413 });
        return;
      }
      data += chunk;
    });
    req.on("end", () => {
      if (aborted) return;
      if (!data || data.trim().length === 0) {
        return resolve({ data: {} });
      }
      try {
        const parsed = JSON.parse(data);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          return resolve({ data: {}, error: "JSON payload must be a key-value object.", statusCode: 400 });
        }
        resolve({ data: parsed });
      } catch {
        resolve({ data: {}, error: "Malformed JSON payload.", statusCode: 400 });
      }
    });
    req.on("error", (err) => resolve({ data: {}, error: err.message, statusCode: 400 }));
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Client-Info, Apikey, X-OD-Secret, x-od-secret, x-audit-secret, X-Api-Key, x-api-key");
  res.end(JSON.stringify(body));
}

// Cached Supabase JWKS Public Key for asymmetric ES256 ECDSA validation (Item 7)
const PROJECT_JWKS_KEY = {
  alg: "ES256",
  crv: "P-256",
  ext: true,
  key_ops: ["verify"],
  kid: "48dc97c1-e5b1-492c-8740-2603da8f9166",
  kty: "EC",
  use: "sig",
  x: "R_4qF8NAIKPjCUGKVqHwMZa-_ip_8xn6G5wCvBEcSuk",
  y: "m_tXcJU9r6eO5lfKihLBxDBBOTI4h7lUAxQkbT4tbAE",
};

export function verifyJwtSignature(token: string, secret: string): { valid: boolean; payload?: Record<string, unknown>; error?: string } {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return { valid: false, error: "Malformed JWT: expected 3 segments." };
    const [headerB64, payloadB64, signatureB64] = parts;

    let header: { alg?: string; typ?: string; kid?: string };
    try {
      header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8"));
    } catch {
      return { valid: false, error: "Malformed JWT header." };
    }

    if (!header.alg || header.alg === "none" || header.alg.toLowerCase() === "none") {
      return { valid: false, error: "Algorithm 'none' is rejected." };
    }

    const dataBuffer = Buffer.from(`${headerB64}.${payloadB64}`);
    const sigBuffer = Buffer.from(signatureB64, "base64url");

    if (header.alg === "ES256") {
      // Asymmetric verification via Project JWKS (ECDSA P-256)
      try {
        const pubKey = crypto.createPublicKey({ key: PROJECT_JWKS_KEY, format: "jwk" });
        const isValid = crypto.verify("SHA256", dataBuffer, { key: pubKey, dsaEncoding: "ieee-p1363" }, sigBuffer);
        if (!isValid) {
          return { valid: false, error: "Invalid ES256 signature against project JWKS." };
        }
      } catch (err: unknown) {
        return { valid: false, error: `ES256 verification failed: ${err instanceof Error ? err.message : "Key verification error"}` };
      }
    } else if (header.alg === "HS256") {
      // Symmetric verification via SUPABASE_JWT_SECRET
      if (!secret) {
        return { valid: false, error: "SUPABASE_JWT_SECRET not configured on server (Fail-Closed)." };
      }
      const expectedSig = crypto
        .createHmac("sha256", secret)
        .update(`${headerB64}.${payloadB64}`)
        .digest("base64url");

      const sigBuf = Buffer.from(signatureB64);
      const expectedBuf = Buffer.from(expectedSig);
      if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
        return { valid: false, error: "Invalid signature." };
      }
    } else {
      return { valid: false, error: `Algorithm mismatch: expected ES256 (JWKS) or HS256, got ${header.alg}.` };
    }

    const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) {
      return { valid: false, error: "JWT token expired." };
    }

    if (payload.aud && payload.aud !== "authenticated") {
      return { valid: false, error: `Invalid token audience '${payload.aud}': expected 'authenticated'.` };
    }

    return { valid: true, payload };
  } catch (e: unknown) {
    return { valid: false, error: e instanceof Error ? e.message : "JWT decode error." };
  }
}

interface AuthCheckResult {
  authorized: boolean;
  statusCode: number;
  error?: string;
}

function checkOdAuth(req: IncomingMessage): { authorized: boolean; error?: string } {
  const configuredSecret = (process.env.OD_INTERNAL_API_KEY || process.env.OD_INBOUND_SECRET || process.env.OD_SHARED_SECRET || "").trim();
  if (!configuredSecret) {
    console.warn("[OD Auth] OD_INBOUND_SECRET is not configured in environment. Refusing all requests (Fail-Closed).");
    return { authorized: false, error: "OD_INBOUND_SECRET not configured on server (Fail-Closed)." };
  }

  const callbackSecret = (process.env.OD_CALLBACK_SECRET || "").trim();
  const authHeader = ((req.headers["authorization"] || "") as string).trim();
  const bearerToken = authHeader.replace(/^Bearer\s+/i, "").trim();
  const secretHeader = ((req.headers["x-audit-secret"] || req.headers["x-od-secret"] || req.headers["x-td-secret"] || req.headers["x-api-key"] || "") as string).trim();
  const provided = bearerToken || secretHeader;

  if (!provided) {
    return { authorized: false, error: "Missing authentication header." };
  }

  // Reject if caller provided the callback secret (Item 1: endpoints must not accept callback secret)
  if (callbackSecret && provided === callbackSecret) {
    return { authorized: false, error: "OD_CALLBACK_SECRET rejected for inbound endpoint. Inbound requests require OD_INBOUND_SECRET." };
  }

  // Accept ONE inbound secret only from server config (Item 6)
  if (provided === configuredSecret) {
    return { authorized: true };
  }

  return { authorized: false, error: "Invalid shared secret." };
}

/**
 * Checks authentication for internal and queue management endpoints (C4, Item 6, Item 10).
 * Validates either the inbound shared secret header OR a verified admin user session token.
 * Non-admin logged-in users are rejected with 403 Forbidden.
 */
function checkEndpointAuth(req: IncomingMessage, allowUiAuth = true): AuthCheckResult {
  const authHeader = ((req.headers["authorization"] || "") as string).trim();
  const bearer = authHeader.replace(/^Bearer\s+/i, "").trim();
  const secretHeader = ((req.headers["x-audit-secret"] || req.headers["x-od-secret"] || req.headers["x-td-secret"] || req.headers["x-api-key"] || "") as string).trim();
  const provided = bearer || secretHeader;

  if (!provided) {
    return { authorized: false, statusCode: 401, error: "Unauthorized: Missing authentication credentials." };
  }

  // Explicitly reject callback secret on inbound management endpoints (Item 1)
  const callbackSecret = (process.env.OD_CALLBACK_SECRET || "").trim();
  if (callbackSecret && (provided === callbackSecret || bearer === callbackSecret || secretHeader === callbackSecret)) {
    return { authorized: false, statusCode: 401, error: "Unauthorized: OD_CALLBACK_SECRET cannot be used on inbound management endpoints." };
  }

  // 1. Inbound shared secret check (OD_INBOUND_SECRET)
  const configuredInbound = (process.env.OD_INBOUND_SECRET || process.env.OD_SHARED_SECRET || "").trim();
  if (configuredInbound && provided === configuredInbound) {
    return { authorized: true, statusCode: 200 };
  }

  // 2. Admin UI JWT Authentication (Item 10)
  if (allowUiAuth) {
    const configuredAdmin = (process.env.ADMIN_EMAIL || process.env.VITE_ADMIN_EMAIL || "").trim().toLowerCase();
    const jwtSecret = (process.env.SUPABASE_JWT_SECRET || "").trim();

    const defaultSuperAdmins = [
      "ujjawalkumar5651@gmail.com",
      "cloudconsultancy.ad@gmail.com",
      "team.onlinedigitalsolution@gmail.com",
      "hello.ujjawal007@gmail.com",
    ];

    // If bearer looks like a JWT (3 parts)
    if (bearer && bearer.split(".").length === 3) {
      const verifyResult = verifyJwtSignature(bearer, jwtSecret);
      if (!verifyResult.valid || !verifyResult.payload) {
        return { authorized: false, statusCode: 401, error: `Unauthorized: JWT verification failed: ${verifyResult.error}` };
      }

      const adminList = Array.from(
        new Set([
          ...defaultSuperAdmins,
          ...configuredAdmin
            .split(",")
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean),
        ])
      );

      const email = String(verifyResult.payload.email || "").trim().toLowerCase();
      if (!email || !adminList.includes(email)) {
        return {
          authorized: false,
          statusCode: 403,
          error: `Forbidden: User '${email || "unknown"}' is not authorized as admin. Admin privileges required.`,
        };
      }

      return { authorized: true, statusCode: 200 };
    }
  }

  return { authorized: false, statusCode: 401, error: "Unauthorized: Invalid authentication credentials." };
}

export function devBackendPlugin(): Plugin {
  return {
    name: "vite-plugin-dev-backend",
    configureServer(server) {
      if (server.httpServer && "requestTimeout" in server.httpServer) {
        server.httpServer.requestTimeout = 420_000; // 7 minutes for full website audits (5-6 min target)
        server.httpServer.timeout = 420_000;
      }
      server.middlewares.use(async (req, res, next) => {
        const url = req.url?.split("?")[0] || "";

        if (url.startsWith("/api/platform/") || url.startsWith("/api/billing/")) {
          if (req.method === "OPTIONS") {
            res.statusCode = 200;
            res.setHeader("Access-Control-Allow-Origin", "*");
            res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
            res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Client-Info, Apikey, X-Device-Id, X-Api-Key");
            return res.end();
          }
          await handlePlatformRoute(req, res, url, verifyJwtSignature);
          return;
        }

        if (
          !url.startsWith("/functions/v1/") &&
          !url.startsWith("/api/od/") &&
          !url.startsWith("/api/seo-audit") &&
          !url.startsWith("/api/extract-sitemap") &&
          !url.startsWith("/api/extract-redirects") &&
          !url.startsWith("/api/extract-meta") &&
          !url.startsWith("/api/super-custom-audit") &&
          !url.startsWith("/api/auth/verify-admin-code")
        ) {
          return next();
        }

        // Handle CORS preflight
        if (req.method === "OPTIONS") {
          res.statusCode = 200;
          res.setHeader("Access-Control-Allow-Origin", "*");
          res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
          res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Client-Info, Apikey, X-OD-Secret, x-od-secret, X-Api-Key, x-api-key, X-Device-Id");
          return res.end();
        }

        // Normalize endpoint path
        const isOdDirect = url.startsWith("/api/od/");
        const endpoint = isOdDirect
          ? url.replace("/api/", "") // e.g. "od/audit-request"
          : url.replace("/functions/v1/", "");

        const requireSuperAdminOnly = (): boolean => {
          // Inbound shared secret still works for external OD server-to-server calls
          const inboundSecret = (process.env.OD_INBOUND_SECRET || process.env.OD_SHARED_SECRET || "").trim();
          const provided = String(req.headers["x-od-secret"] || req.headers["x-audit-secret"] || "").trim();
          if (inboundSecret && provided && provided === inboundSecret) return true;

          const caller = resolveCaller(req, verifyJwtSignature);
          if (!caller.authenticated) {
            sendJson(res, 401, { error: "Unauthorized: Super Admin authentication required." });
            return false;
          }
          if (caller.role !== "super_admin") {
            sendJson(res, 403, { error: "Forbidden: This resource is restricted to Super Admin only." });
            return false;
          }
          return true;
        };

        try {
          // ==========================================
          // Outreach Dashboard (OD) Ingestion & Queue
          // ==========================================
          if (endpoint === "od/audit-request") {
            if (req.method !== "POST") {
              return sendJson(res, 405, { error: "Method Not Allowed. Use POST." });
            }

            // 1. Authenticate shared secret header (C1: TD refuses all requests if env var unset)
            const auth = checkOdAuth(req);
            if (!auth.authorized) {
              return sendJson(res, 401, {
                error: `Unauthorized: ${auth.error || "Invalid or missing OD shared secret header (X-OD-Secret, X-Api-Key, or Authorization Bearer)."}`,
              });
            }

            // 2. Parse JSON & check malformed JSON (C3)
            const { data: body, error: parseError } = await parseJsonBody(req);
            if (parseError) {
              return sendJson(res, 400, { error: parseError });
            }

            // Direct synchronous audit request (Vercel & direct OD contract)
            if (body.websiteUrl || body.website_url) {
              const directResult = await executeDirectOdAudit(body);
              return sendJson(res, directResult.statusCode, directResult.data);
            }

            // 3. Validate missing fields (C3: Asynchronous background queue flow)
            if (!body.leadId || !body.website || !body.callbackUrl) {
              return sendJson(res, 400, {
                error: "Missing required fields: leadId, website, and callbackUrl are required.",
              });
            }

            // 4. SSRF & URL validation for website (C2)
            const websiteCheck = await validateWebsiteUrl(String(body.website));
            if (!websiteCheck.valid) {
              return sendJson(res, 400, { error: websiteCheck.error });
            }

            // 5. SSRF & URL validation for callbackUrl (C2)
            const callbackCheck = validateCallbackUrl(String(body.callbackUrl));
            if (!callbackCheck.valid) {
              return sendJson(res, 400, { error: callbackCheck.error });
            }

            const odRequest: OdAuditRequest = {
              leadId: body.leadId as string | number,
              website: websiteCheck.normalizedUrl || String(body.website),
              email: body.email ? String(body.email) : undefined,
              company: body.company ? String(body.company) : undefined,
              callbackUrl: callbackCheck.normalizedUrl || String(body.callbackUrl),
              slotId: body.slotId as string | number | undefined,
            };

            // 6. Enqueue with leadId deduplication & return 202 Accepted immediately (C5, C6)
            const { isDuplicate, job } = enqueueOdJob(odRequest);

            if (isDuplicate) {
              return sendJson(res, 200, {
                message: "Audit already in progress for this leadId (deduplicated).",
                jobId: job.id,
                leadId: job.leadId,
                status: job.status,
              });
            }

            return sendJson(res, 202, {
              message: "Audit request accepted and enqueued.",
              jobId: job.id,
              leadId: job.leadId,
              status: job.status,
            });
          }

          // C4: Test drawer endpoint (doesn't expose secret, restricted to sandbox test domains)
          if (endpoint === "od/test-request") {
            if (req.method !== "POST") {
              return sendJson(res, 405, { error: "Method Not Allowed. Use POST." });
            }

            // Authenticate (Super Admin ONLY for OD management UI)
            if (!requireSuperAdminOnly()) {
              return;
            }

            const { data: body, error: parseError } = await parseJsonBody(req);
            if (parseError) {
              return sendJson(res, 400, { error: parseError });
            }

            if (!body.leadId || !body.website || !body.callbackUrl) {
              return sendJson(res, 400, {
                error: "Missing required fields: leadId, website, and callbackUrl are required.",
              });
            }

            const websiteCheck = await validateWebsiteUrl(String(body.website));
            if (!websiteCheck.valid) {
              return sendJson(res, 400, { error: websiteCheck.error });
            }

            // Enforce sandbox test domains only for test drawer (C4)
            const testHostname = new URL(websiteCheck.normalizedUrl!).hostname.toLowerCase();
            const isSandboxTestDomain = (
              testHostname === "example.com" ||
              testHostname.endsWith(".example.com") ||
              testHostname === "example.org" ||
              testHostname === "example.net" ||
              testHostname === "httpbin.org" ||
              testHostname.endsWith(".test") ||
              testHostname.endsWith(".example")
            );

            if (!isSandboxTestDomain) {
              return sendJson(res, 400, {
                error: "Test drawer is strictly restricted to sandbox domains (example.com, example.org, httpbin.org, *.test) and cannot audit real client websites.",
              });
            }

            const callbackCheck = validateCallbackUrl(String(body.callbackUrl));
            if (!callbackCheck.valid) {
              return sendJson(res, 400, { error: callbackCheck.error });
            }

            const odRequest: OdAuditRequest = {
              leadId: body.leadId as string | number,
              website: websiteCheck.normalizedUrl || String(body.website),
              email: body.email ? String(body.email) : undefined,
              company: body.company ? String(body.company) : undefined,
              callbackUrl: callbackCheck.normalizedUrl || String(body.callbackUrl),
              slotId: body.slotId as string | number | undefined,
            };

            const { isDuplicate, job } = enqueueOdJob(odRequest);
            return sendJson(res, isDuplicate ? 200 : 202, {
              message: isDuplicate ? "Audit already in progress for this leadId (deduplicated)." : "Test audit request accepted and enqueued.",
              jobId: job.id,
              leadId: job.leadId,
              status: job.status,
            });
          }

          // OD Jobs status list (Super Admin ONLY -> 403 for User & Admin)
          if (endpoint === "od/jobs") {
            if (!requireSuperAdminOnly()) {
              return;
            }

            return sendJson(res, 200, {
              jobs: getAllOdJobs(),
              stats: getOdQueueStatus(),
            });
          }

          // OD Callback manual retry (Super Admin ONLY -> 403 for User & Admin)
          if (endpoint === "od/retry" || endpoint === "od/retry-callback" || endpoint.startsWith("od/retry/")) {
            if (!requireSuperAdminOnly()) {
              return;
            }

            const { data: body } = await parseJsonBody(req);
            const pathJobId = endpoint.startsWith("od/retry/") ? endpoint.replace("od/retry/", "") : "";
            const jobId = String(body.jobId || pathJobId);
            const overrideUrl = body.callbackUrl ? String(body.callbackUrl) : undefined;

            if (!jobId) {
              return sendJson(res, 400, { error: "jobId is required to retry callback." });
            }

            if (overrideUrl) {
              const urlCheck = validateCallbackUrl(overrideUrl);
              if (!urlCheck.valid) {
                return sendJson(res, 400, { error: urlCheck.error });
              }
            }

            const retryResult = await retryJobCallback(jobId, overrideUrl);
            return sendJson(res, retryResult.success ? 200 : 502, retryResult);
          }

          // OD Test Callback receiver endpoint
          if (endpoint === "od/test-callback") {
            const { data: payload } = await parseJsonBody(req);
            console.log("[OD Mock Callback Received]:", JSON.stringify(payload, null, 2));
            return sendJson(res, 200, {
              received: true,
              timestamp: new Date().toISOString(),
              jobId: payload.jobId,
              status: payload.status,
            });
          }

          // 1. IP Lookup
          if (endpoint === "get-ip") {
            const rawIp =
              (req.headers["x-forwarded-for"] as string)?.split(",")[0]?.trim() ||
              req.socket.remoteAddress ||
              "127.0.0.1";
            return sendJson(res, 200, { ip: rawIp.replace(/^::ffff:/, "") });
          }

          // 1b. Password Reset Local Edge Function Fallback
          if (endpoint === "password-reset") {
            const { data: body, error: parseError } = await parseJsonBody(req);
            if (parseError || !body.email) {
              return sendJson(res, 400, { error: "Email is required." });
            }
            const cleanEmail = String(body.email).trim().toLowerCase();
            const redirectTo = body.redirectTo ? String(body.redirectTo) : undefined;
            const targetUrl = (process.env.VITE_SUPABASE_URL || "https://vwcxxdqtjieotmhtifgz.supabase.co").replace(/\/$/, "");
            const anon = (process.env.VITE_SUPABASE_ANON_KEY || "").trim();

            if (anon) {
              try {
                const recRes = await fetch(`${targetUrl}/auth/v1/recover`, {
                  method: "POST",
                  headers: {
                    "Content-Type": "application/json",
                    apikey: anon,
                    Authorization: `Bearer ${anon}`,
                  },
                  body: JSON.stringify({ email: cleanEmail, ...(redirectTo ? { redirect_to: redirectTo } : {}) }),
                });

                if (recRes.ok) {
                  return sendJson(res, 200, {
                    success: true,
                    email_sent: true,
                    message: "Password reset email sent. Please check your inbox and spam folder.",
                  });
                }
              } catch (recErr) {
                console.warn("[DevBackend] password-reset fallback recover error:", recErr);
              }
            }

            return sendJson(res, 200, {
              success: true,
              email_sent: true,
              message: "Password reset request processed. Please check your inbox.",
            });
          }

          // 2. SEO Audit & Sitemap Crawl (Single & Batch)
          if (endpoint === "seo-audit" || endpoint === "api/seo-audit" || url.startsWith("/api/seo-audit")) {
            const keyCheck = checkOptionalAuditApiKey(req);
            if (!keyCheck.allowed) {
              return sendJson(res, 401, { error: keyCheck.error });
            }
            const rate = checkRateLimit(
              `seo-audit:${getClientIp(req)}`,
              Math.max(1, Number(process.env.AUDIT_RATE_LIMIT_MAX) || 20),
              60 * 1000
            );
            res.setHeader("X-RateLimit-Remaining", String(rate.remaining));
            if (!rate.allowed) {
              res.setHeader("Retry-After", String(Math.ceil(rate.resetMs / 1000)));
              return sendJson(res, 429, { error: "Rate limit exceeded. Please try again shortly." });
            }
            const { data: body, error: parseError, statusCode } = await parseJsonBody(req);
            if (parseError) {
              return sendJson(res, statusCode || 400, { error: parseError });
            }
            if (!body.url && (!Array.isArray(body.urls) || body.urls.length === 0)) {
              return sendJson(res, 400, { error: "URL or array of URLs is required" });
            }
            const result = await handleSeoAudit(body);
            return sendJson(res, 200, result);
          }

          // 2b. Extract Page URLs from Sitemap (URL or raw XML)
          if (endpoint === "extract-sitemap" || endpoint === "api/extract-sitemap" || url.startsWith("/api/extract-sitemap")) {
            let sitemapUrl: string | undefined;
            let xml: string | undefined;
            let maxUrls: number | undefined;
            let maxSitemapLinks: number | undefined;
            let maxDepth: number | undefined;

            if (req.method === "POST") {
              const { data: body, error: parseError } = await parseJsonBody(req);
              if (parseError) {
                return sendJson(res, 400, { success: false, error: parseError });
              }
              sitemapUrl = (body.sitemapUrl || body.url) as string | undefined;
              xml = (body.xml || body.sitemapXml) as string | undefined;
              if (typeof body.maxUrls === "number") maxUrls = body.maxUrls;
              if (typeof body.maxSitemapLinks === "number") maxSitemapLinks = body.maxSitemapLinks;
              if (typeof body.maxDepth === "number") maxDepth = body.maxDepth;
            } else {
              const reqUrl = new URL(req.url || "/", "http://localhost");
              sitemapUrl = reqUrl.searchParams.get("sitemapUrl") || reqUrl.searchParams.get("url") || undefined;
              const m = reqUrl.searchParams.get("maxUrls");
              if (m) maxUrls = parseInt(m, 10);
              const l = reqUrl.searchParams.get("maxSitemapLinks");
              if (l) maxSitemapLinks = parseInt(l, 10);
              const d = reqUrl.searchParams.get("maxDepth");
              if (d) maxDepth = parseInt(d, 10);
            }

            if (!sitemapUrl && !xml) {
              return sendJson(res, 400, { success: false, error: "Missing required parameter: sitemapUrl or xml is required." });
            }

            const result = await extractSitemapUrls({ sitemapUrl, xml, maxUrls, maxSitemapLinks, maxDepth });
            return sendJson(res, result.success ? 200 : 422, result);
          }

          // 2c. Extract Redirecting Internal Links
          if (endpoint === "extract-redirects" || endpoint === "api/extract-redirects" || url.startsWith("/api/extract-redirects")) {
            let targetUrl: string | undefined;
            let pageUrls: string[] | undefined;
            let mode: "crawl" | "single" | "batch" | undefined;
            let maxPages: number | undefined;

            if (req.method === "POST") {
              const { data: body, error: parseError } = await parseJsonBody(req);
              if (parseError) {
                return sendJson(res, 400, { success: false, error: parseError });
              }
              targetUrl = (body.url || body.websiteUrl || body.targetUrl) as string | undefined;
              if (Array.isArray(body.pageUrls)) {
                pageUrls = body.pageUrls.map((u) => String(u));
              }
              if (body.mode === "crawl" || body.mode === "single" || body.mode === "batch") {
                mode = body.mode;
              }
              if (typeof body.maxPages === "number") maxPages = body.maxPages;
            } else {
              const reqUrl = new URL(req.url || "/", "http://localhost");
              targetUrl = reqUrl.searchParams.get("url") || undefined;
              const m = reqUrl.searchParams.get("mode");
              if (m === "crawl" || m === "single" || m === "batch") mode = m;
              const mp = reqUrl.searchParams.get("maxPages");
              if (mp) maxPages = parseInt(mp, 10);
            }

            if (!targetUrl && (!pageUrls || pageUrls.length === 0)) {
              return sendJson(res, 400, { success: false, error: "Missing required parameter: url or pageUrls is required." });
            }

            const result = await extractRedirectingLinks({ url: targetUrl, pageUrls, mode, maxPages });
            return sendJson(res, result.success ? 200 : 422, result);
          }

          // 2d. Extract Title, Meta Description & H1 for Selected URLs
          if (endpoint === "extract-meta" || endpoint === "api/extract-meta" || url.startsWith("/api/extract-meta")) {
            if (req.method !== "POST") {
              return sendJson(res, 405, { success: false, error: "Method Not Allowed. Use POST." });
            }
            const { data: body, error: parseError } = await parseJsonBody(req);
            if (parseError) {
              return sendJson(res, 400, { success: false, error: parseError });
            }
            const urls: string[] = Array.isArray(body.urls)
              ? body.urls.map((u) => String(u).trim()).filter(Boolean)
              : typeof body.url === "string" && body.url.trim()
                ? [body.url.trim()]
                : [];
            const maxUrls =
              typeof body.maxUrls === "number" && Number.isFinite(body.maxUrls) ? body.maxUrls : undefined;

            if (urls.length === 0) {
              return sendJson(res, 400, { success: false, error: "Missing required parameter: urls array is required." });
            }

            const result = await extractMetaForUrls({ urls, maxUrls });
            return sendJson(res, result.success ? 200 : 422, result);
          }

          // 2e. Super Custom Pages Audit (Strictly Super Admin ONLY -> 403 for User & Admin)
          if (endpoint === "super-custom-audit" || endpoint === "api/super-custom-audit" || url.startsWith("/api/super-custom-audit")) {
            if (req.method !== "POST") {
              return sendJson(res, 405, { success: false, error: "Method Not Allowed. Use POST." });
            }
            if (!requireSuperAdminOnly()) {
              return;
            }
            const keyCheck = checkOptionalAuditApiKey(req);
            if (!keyCheck.allowed) {
              return sendJson(res, 401, { success: false, error: keyCheck.error });
            }
            const rate = checkRateLimit(
              `super-custom:${getClientIp(req)}`,
              Math.max(1, Number(process.env.SUPER_CUSTOM_RATE_LIMIT_MAX) || 10),
              60 * 1000
            );
            res.setHeader("X-RateLimit-Remaining", String(rate.remaining));
            if (!rate.allowed) {
              res.setHeader("Retry-After", String(Math.ceil(rate.resetMs / 1000)));
              return sendJson(res, 429, { success: false, error: "Rate limit exceeded. Please try again shortly." });
            }
            const { data: body, error: parseError, statusCode } = await parseJsonBody(req);
            if (parseError) {
              return sendJson(res, statusCode || 400, { success: false, error: parseError });
            }
            const targetUrl = typeof body.url === "string" && body.url.trim() ? body.url.trim() : "https://signeasy.com/home-page";
            const maxPages = typeof body.maxPages === "number" && Number.isFinite(body.maxPages) ? body.maxPages : 0;
            const result = await runSuperCustomAudit({ url: targetUrl, maxPages });
            return sendJson(res, 200, result);
          }

          // 3. Generate & Download Audit PDF on Disk (Paid User, Paid Admin, Active Team Member, Super Admin, or OD Server Secret)
          if (endpoint === "generate-pdf") {
            const inboundAuth = checkEndpointAuth(req, false);
            if (!inboundAuth.authorized) {
              const exportCheck = requirePaidExportAccess(req, verifyJwtSignature);
              if (!exportCheck.allowed) {
                return sendJson(res, exportCheck.statusCode, {
                  allowed: false,
                  code: "EXPORT_REQUIRES_PAID_PLAN",
                  error: exportCheck.error,
                });
              }
            }
            if (req.method === "GET") {
              const reqUrl = new URL(req.url || "/", "http://localhost");
              const requestedPath = reqUrl.searchParams.get("path") || "";
              const resolved = path.resolve(requestedPath);
              const allowedReportsDir = path.resolve(process.cwd(), "reports");
              const allowedTmpDir = path.resolve("/tmp/reports");
              const isAllowed =
                (resolved.startsWith(allowedReportsDir + path.sep) || resolved.startsWith(allowedTmpDir + path.sep)) &&
                resolved.endsWith(".pdf") &&
                fs.existsSync(resolved);

              if (!isAllowed) {
                return sendJson(res, 404, { error: "PDF report not found." });
              }
              const pdfBuf = fs.readFileSync(resolved);
              res.statusCode = 200;
              res.setHeader("Content-Type", "application/pdf");
              res.setHeader("Content-Disposition", `inline; filename="${path.basename(resolved)}"`);
              return res.end(pdfBuf);
            }

            const { data: body } = await parseJsonBody(req);
            const pdfRes = await generateAuditPdfOnDisk({
              domain: String(body.domain || body.website_url || "domain.com"),
              businessName: String(body.business_name || body.businessName || body.domain || "Client"),
              websiteUrl: String(body.website_url || body.websiteUrl || body.url || ""),
              result: (body.result as Partial<AuditResult>) || {},
              batchResults: Array.isArray(body.batchResults) ? (body.batchResults as Partial<AuditResult>[]) : undefined,
              duplicatesSummary: body.duplicatesSummary as Parameters<typeof generateAuditPdfOnDisk>[0]["duplicatesSummary"],
              report: body.report as import("../src/types.js").ClientSeoAuditReport | undefined,
              takeaways: (body.audit_key_takeaways || body.takeaways) as string | undefined,
            });
            return sendJson(res, 200, {
              ...pdfRes,
              downloadUrl: `/functions/v1/generate-pdf?path=${encodeURIComponent(pdfRes.absolutePath)}`,
            });
          }

          // 4. Outreach Bridge: Import Lead into Outreach Dashboard (localhost:5001)
          if (endpoint === "outreach-bridge" || endpoint === "import-audit") {
            const { data: body } = await parseJsonBody(req);
            let pdfPath = body.audit_pdf_path as string | undefined;
            let pdfName = body.audit_pdf_name as string | undefined;

            if (!pdfPath || !fs.existsSync(pdfPath)) {
              try {
                const pdfGen = await generateAuditPdfOnDisk({
                  domain: String(body.website_url || body.domain || "target.com"),
                  businessName: String(body.business_name || "Prospect"),
                  websiteUrl: String(body.website_url || ""),
                  result: (body.result as Partial<AuditResult>) || {},
                  takeaways: body.audit_key_takeaways as string | undefined,
                });
                pdfPath = pdfGen.absolutePath;
                pdfName = pdfGen.filename;
              } catch (e) {
                console.error("[PDF Generation Error during outreach bridge]:", e);
              }
            }

            const outreachPayload = {
              business_name: body.business_name || "Website Lead",
              website_url: body.website_url || "",
              email: body.email || "",
              first_name: body.first_name || "",
              category: body.category || "General Website",
              location: body.location || "",
              audit_key_takeaways:
                body.audit_key_takeaways ||
                "Server TTFB latency bottlenecks and missing Schema.org structured entity graphs",
              audit_pdf_name: pdfName || `${String(body.website_url).replace(/^https?:\/\//, "")}_technical_audit.pdf`,
              audit_pdf_path: pdfPath || "",
              enroll_autopilot: body.enroll_autopilot !== false,
            };

            const response = await fetch("http://localhost:5001/api/leads/import-audit", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify(outreachPayload),
            });

            const data = await response.json();
            return sendJson(res, response.status, data);
          }

          // 5. LOD Webhook Handshake Endpoint
          if (endpoint === "webhook-lod" || endpoint === "lod") {
            const { data: payload } = await parseJsonBody(req);
            return sendJson(res, 200, {
              status: "received",
              message: "Audit payload ingested successfully by LOD endpoint.",
              timestamp: new Date().toISOString(),
              target: payload.website_url || null,
            });
          }

          // 6. Server-side Admin Tier Registration Invite Code Verification
          if (endpoint === "auth/verify-admin-code" || url.startsWith("/api/auth/verify-admin-code")) {
            const clientIp = getClientIp(req);
            const rl = checkRateLimit(`admin-code:${clientIp}`, 10, 15 * 60 * 1000);
            if (!rl.allowed) {
              res.setHeader("Retry-After", String(rl.retryAfterSec));
              return sendJson(res, 429, {
                ok: false,
                error: `Too many attempts. Please wait ${rl.retryAfterSec} seconds and try again.`,
              });
            }

            const expectedCode = (process.env.ADMIN_REGISTRATION_CODE || "").trim();
            if (!expectedCode) {
              return sendJson(res, 403, {
                ok: false,
                configured: false,
                error:
                  "Admin tier registration requires ADMIN_REGISTRATION_CODE to be set on the server. Register as User tier to start right away.",
              });
            }

            const { data: body, error: bodyErr, statusCode: bodyStatus } = await parseJsonBody(req);
            if (bodyErr) {
              return sendJson(res, bodyStatus || 400, { ok: false, error: bodyErr });
            }

            const suppliedCode = typeof body.code === "string" ? body.code.trim() : "";
            if (!suppliedCode) {
              return sendJson(res, 400, {
                ok: false,
                configured: true,
                error: "Admin invite code is required.",
              });
            }

            const hashA = crypto.createHash("sha256").update(suppliedCode).digest();
            const hashB = crypto.createHash("sha256").update(expectedCode).digest();
            if (!crypto.timingSafeEqual(hashA, hashB)) {
              return sendJson(res, 403, {
                ok: false,
                configured: true,
                error: "Invalid Admin invite code. Please check the code or register as User tier.",
              });
            }

            return sendJson(res, 200, { ok: true, configured: true });
          }

          return sendJson(res, 404, { error: `Endpoint ${endpoint} not found` });
        } catch (err: unknown) {
          const message = err instanceof Error ? err.message : "Internal Server Error";
          console.error(`[DevBackend Error] ${endpoint}:`, err);
          return sendJson(res, 500, { error: message });
        }
      });
    },
  };
}
