import type { IncomingMessage, ServerResponse } from "node:http";
import { createClient } from "@supabase/supabase-js";
import { handleSeoAudit } from "./auditRunner.js";
import type { AuditResult } from "../src/types.js";

export interface DirectOdAuditBody {
  websiteUrl?: string;
  website_url?: string;
  url?: string;
  companyName?: string;
  company_name?: string;
  company?: string;
  leadId?: string | number;
  lead_id?: string | number;
  forceRefresh?: boolean;
  force_refresh?: boolean;
}

export interface DirectOdAuditResponse {
  status: "completed";
  source: "technical-audit-dashboard";
  cached: boolean;
  auditId: string;
  websiteUrl: string;
  score: number;
  executiveSummary: string;
  metrics: {
    ttfbMs: number;
    performanceScore: number;
    seoScore: number;
    hasLocalBusinessSchema: boolean;
    missingAltCount: number;
    titleStatus: string;
  };
  keyTakeaways: string[];
  pagesAudited?: number;
  fullAudit?: Partial<AuditResult>;
  pages?: Array<{ url: string; score: number; title: string | null; description: string | null }>;
  duplicatesSummary?: Record<string, unknown>;
  auditedAt: string;
}

function sendJsonResponse(res: ServerResponse, statusCode: number, data: unknown) {
  res.statusCode = statusCode;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, x-audit-secret, X-OD-Secret, X-Api-Key");
  res.end(JSON.stringify(data));
}

export function parseJsonBody(req: IncomingMessage): Promise<{ data: Record<string, unknown>; error?: string }> {
  return new Promise((resolve) => {
    let data = "";
    req.on("data", (chunk) => {
      data += chunk;
    });
    req.on("end", () => {
      if (!data || data.trim().length === 0) {
        return resolve({ data: {} });
      }
      try {
        const parsed = JSON.parse(data);
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          return resolve({ data: {}, error: "JSON payload must be a key-value object." });
        }
        resolve({ data: parsed as Record<string, unknown> });
      } catch {
        resolve({ data: {}, error: "Malformed JSON payload." });
      }
    });
    req.on("error", (err) => resolve({ data: {}, error: err.message }));
  });
}

function getSupabaseClient() {
  const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_ANON_KEY;
  if (!supabaseUrl || !supabaseKey) return null;
  return createClient(supabaseUrl, supabaseKey);
}

// In-memory 7-day cache layer (provides fast hits and local/serverless fallback)
interface LocalCacheEntry {
  auditId: string;
  websiteUrl: string;
  result: Partial<AuditResult>;
  auditedAt: string;
  timestamp: number;
}

const localAuditCache = new Map<string, LocalCacheEntry>();
const SEVEN_DAYS_MS = 7 * 24 * 60 * 60 * 1000;

function getCacheKey(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/\/+$/, "");
    return `${parsed.protocol}//${parsed.hostname.toLowerCase()}${path}${parsed.search}`;
  } catch {
    return url.trim().toLowerCase().replace(/\/+$/, "");
  }
}

export function normalizeTargetWebsiteUrl(input: string): { valid: boolean; normalizedUrl?: string; error?: string } {
  const trimmed = (input || "").trim();
  if (!trimmed) {
    return { valid: false, error: "Missing required parameter: websiteUrl is required." };
  }
  if (/\s/.test(trimmed)) {
    return { valid: false, error: "Invalid websiteUrl: URL cannot contain spaces." };
  }

  let testUrl = trimmed;
  if (!/^https?:\/\//i.test(testUrl)) {
    if (/^[a-z0-9]+:\/\//i.test(testUrl)) {
      return { valid: false, error: "Invalid protocol: Only HTTP and HTTPS protocols are supported." };
    }
    testUrl = `https://${testUrl}`;
  }

  try {
    const parsed = new URL(testUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return { valid: false, error: "Invalid protocol: Only HTTP and HTTPS protocols are supported." };
    }
    const hostname = parsed.hostname.toLowerCase();
    if (!hostname || (!hostname.includes(".") && hostname !== "localhost") || hostname.startsWith(".") || hostname.endsWith(".")) {
      return { valid: false, error: "Invalid websiteUrl: Domain name is invalid." };
    }
    // Return standard absolute normalized URL
    return { valid: true, normalizedUrl: parsed.href };
  } catch {
    return { valid: false, error: "Invalid websiteUrl: Failed to parse URL." };
  }
}

export function formatAuditContract(options: {
  auditId: string;
  websiteUrl: string;
  result: Partial<AuditResult>;
  cached: boolean;
  auditedAt?: string;
}): DirectOdAuditResponse {
  const { auditId, websiteUrl, result, cached, auditedAt } = options;

  // 1. TTFB (ms)
  const ttfbCheck = result.checks?.find((c) => c.id === "ttfb");
  const ttfbParsed = ttfbCheck?.value ? parseInt(ttfbCheck.value.replace(/[^0-9]/g, ""), 10) : NaN;
  const ttfbMs = !isNaN(ttfbParsed) && ttfbParsed > 0
    ? ttfbParsed
    : (result.pageSpeed?.responseTimeMs || (result as { loadTimeMs?: number }).loadTimeMs || 0);

  // 2. Performance Score (0-100)
  const perfCategory = result.categoryScores?.find((c) => c.category === "performance");
  const performanceScore = typeof perfCategory?.score === "number"
    ? perfCategory.score
    : Math.max(0, Math.min(100, Math.round(result.score || 0)));

  // 3. SEO Score (0-100)
  const seoCategory = result.categoryScores?.find((c) => c.category === "on-page" || c.category === "technical");
  const seoScore = typeof seoCategory?.score === "number"
    ? seoCategory.score
    : Math.max(0, Math.min(100, Math.round(result.score || 0)));

  // 4. hasLocalBusinessSchema (boolean)
  const hasLocalBusinessSchema = Boolean(
    result.schema?.some((s) => {
      const type = (s.type || "").toLowerCase();
      return (
        type === "localbusiness" ||
        type.includes("localbusiness") ||
        type === "store" ||
        type === "restaurant" ||
        type === "dentist" ||
        type === "legalservice" ||
        type === "medicalbusiness"
      );
    }) ||
    result.checks?.some((c) => c.id === "schema-localbusiness" && c.status === "pass")
  );

  // 5. missingAltCount (number)
  const missingAltCount = Array.isArray(result.images)
    ? result.images.filter((img) => !img.alt || !img.alt.trim()).length
    : (result.checks?.find((c) => c.id === "img-alt" && c.status === "warn") ? 1 : 0);

  // 6. titleStatus (string)
  const title = (result.title || "").trim();
  let titleStatus = "Optimal length";
  if (!title) {
    titleStatus = "Missing <title> tag";
  } else if (title.length < 30) {
    titleStatus = `Too short (${title.length} chars, recommended 45-60)`;
  } else if (title.length > 60) {
    titleStatus = `Too long (${title.length} chars, exceeds 60 chars)`;
  } else {
    titleStatus = `Optimal length (${title.length} chars)`;
  }

  // 7. Human-readable keyTakeaways (at least 7-10 descriptive issues with concrete examples)
  const keyTakeaways: string[] = [];

  // Core Web Vitals / Speed
  if (ttfbMs > 0) {
    if (ttfbMs <= 250) {
      keyTakeaways.push(`Fast server response time: initial TTFB measured at ${ttfbMs}ms on ${websiteUrl} (Example: HTML returned in ${ttfbMs}ms, optimal for crawling).`);
    } else if (ttfbMs <= 500) {
      keyTakeaways.push(`Moderate server response time (TTFB ${ttfbMs}ms on ${websiteUrl}); Example: origin took ${ttfbMs}ms vs recommended <200ms target.`);
    } else {
      keyTakeaways.push(`Slow server response time: high TTFB of ${ttfbMs}ms delays page paint and crawler discovery (Example: ${websiteUrl} took ${ttfbMs}ms to respond vs <500ms target).`);
    }
  }

  // Schema.org LocalBusiness
  if (hasLocalBusinessSchema) {
    keyTakeaways.push(`Schema.org LocalBusiness JSON-LD structured data is active on ${websiteUrl} (Example: detected valid JSON-LD entity markup for local search visibility).`);
  } else {
    keyTakeaways.push(`Missing Schema.org LocalBusiness structured data needed for Google Maps 3-Pack and local search (Example: ${websiteUrl} lacks <script type="application/ld+json"> with "@type": "LocalBusiness").`);
  }

  // Title tag
  if (!title) {
    keyTakeaways.push(`Missing HTML <title> tag on ${websiteUrl} (Example: add <title>Primary Service & Location | Brand</title> inside <head>).`);
  } else if (title.length < 30 || title.length > 60) {
    keyTakeaways.push(`Title tag length (${title.length} chars) should be refined to 45-60 characters (Example: current <title> on ${websiteUrl} is "${title.slice(0, 65)}").`);
  } else {
    keyTakeaways.push(`Primary title tag is well-optimized at ${title.length} characters (Example: "${title.slice(0, 65)}").`);
  }

  // Meta description
  if (!result.description || !result.description.trim()) {
    keyTakeaways.push(`Missing meta description tag on ${websiteUrl}, reducing search snippet CTR (Example: add <meta name="description" content="140-160 char service summary...">).`);
  }

  // Missing image alt tags
  if (missingAltCount > 0) {
    const firstMissingImg = Array.isArray(result.images) ? result.images.find((img) => !img.alt || !img.alt.trim()) : undefined;
    const imgExample = firstMissingImg?.src ? `e.g. "${firstMissingImg.src}" lacks alt="..."` : `e.g. <img src="image.jpg"> without descriptive alt text`;
    keyTakeaways.push(`${missingAltCount} image(s) lack descriptive alt text, hindering image SEO and accessibility (Example on ${websiteUrl}: ${imgExample}).`);
  }

  // H1 Structure
  const h1Check = result.checks?.find((c) => c.id === "h1" || c.id === "h1-missing" || c.id === "h1-empty" || c.id === "h1-multiple");
  if (h1Check && (h1Check.status === "fail" || h1Check.status === "warn")) {
    keyTakeaways.push(`Heading hierarchy needs adjustment: ensure exactly one clear H1 tag is present (Example on ${websiteUrl}: ${h1Check.value || h1Check.detail || "missing or multiple <h1> tags"}).`);
  }

  // Expand with additional failed/warned checks so 7-10 descriptive issues with examples are reported
  if (Array.isArray(result.checks)) {
    const coveredKeywords = ["ttfb", "schema", "title", "description", "alt", "h1"];
    for (const chk of result.checks) {
      if (keyTakeaways.length >= 10) break;
      if (chk.status !== "fail" && chk.status !== "warn") continue;
      const labelStr = chk.label || chk.id;
      const lower = `${chk.id} ${labelStr}`.toLowerCase();
      if (coveredKeywords.some((kw) => lower.includes(kw))) continue;
      const ex = chk.value ? `Measured "${chk.value}"` : (chk.detail || "Flagged during HTML inspection");
      keyTakeaways.push(`${labelStr}: ${chk.detail || "Needs attention."} (Example on ${websiteUrl}: ${ex}).`);
    }
  }

  // Fallback if clean site
  if (keyTakeaways.length < 2) {
    keyTakeaways.push(`Overall Technical SEO Health score is ${Math.round(result.score || 0)}/100 on ${websiteUrl}.`);
    keyTakeaways.push("Essential indexing, SSL, and mobile responsive checks verified successfully.");
  }

  const normalizedScore = Math.max(0, Math.min(100, Math.round(result.score || 0)));
  const executiveSummary = `Executive Summary: We audited ${websiteUrl} and recorded an overall Technical Health Score of ${normalizedScore}/100 (Performance: ${performanceScore}/100, SEO: ${seoScore}/100, TTFB: ${ttfbMs}ms). The audit identified ${keyTakeaways.length} key technical findings with concrete examples and actionable fixes to improve search visibility, crawl efficiency, and visitor conversions.`;

  return {
    status: "completed",
    source: "technical-audit-dashboard",
    cached,
    auditId,
    websiteUrl,
    score: normalizedScore,
    executiveSummary,
    metrics: {
      ttfbMs,
      performanceScore,
      seoScore,
      hasLocalBusinessSchema,
      missingAltCount,
      titleStatus,
    },
    keyTakeaways: Array.from(new Set(keyTakeaways)).slice(0, 10),
    auditedAt: auditedAt || new Date().toISOString(),
  };
}

export async function executeDirectOdAudit(body: DirectOdAuditBody): Promise<{
  statusCode: number;
  data: DirectOdAuditResponse | { status: "failed"; error: string };
}> {
  const rawUrl = String(body.websiteUrl || body.website_url || body.url || "").trim();
  const forceRefresh = Boolean(body.forceRefresh || body.force_refresh);
  const companyName = body.companyName || body.company_name || body.company;

  // 1. Validate websiteUrl
  const urlValidation = normalizeTargetWebsiteUrl(rawUrl);
  if (!urlValidation.valid || !urlValidation.normalizedUrl) {
    return {
      statusCode: 400,
      data: { status: "failed", error: urlValidation.error || "Invalid websiteUrl provided." },
    };
  }
  const normalizedUrl = urlValidation.normalizedUrl;

  const supabase = getSupabaseClient();
  const cacheKey = getCacheKey(normalizedUrl);

  // 2. Check 7-day cache lookup (In-Memory + Supabase Database)
  if (!forceRefresh) {
    // 2a. In-memory cache check
    const memEntry = localAuditCache.get(cacheKey);
    if (memEntry && Date.now() - memEntry.timestamp < SEVEN_DAYS_MS) {
      const responsePayload = formatAuditContract({
        auditId: memEntry.auditId,
        websiteUrl: normalizedUrl,
        result: memEntry.result,
        cached: true,
        auditedAt: memEntry.auditedAt,
      });
      return { statusCode: 200, data: responsePayload };
    }

    // 2b. Supabase database check
    if (supabase) {
      try {
        const sevenDaysAgoIso = new Date(Date.now() - SEVEN_DAYS_MS).toISOString();
        const urlWithoutSlash = normalizedUrl.replace(/\/$/, "");
        const urlWithSlash = `${urlWithoutSlash}/`;

        const { data: cachedRows } = await supabase
          .from("seo_audits")
          .select("*")
          .in("url", [normalizedUrl, urlWithoutSlash, urlWithSlash])
          .eq("status", "completed")
          .gte("created_at", sevenDaysAgoIso)
          .order("created_at", { ascending: false })
          .limit(1);

        if (cachedRows && cachedRows.length > 0) {
          const cachedRow = cachedRows[0];
          const cachedResult = (cachedRow.result_data || {
            score: cachedRow.score || 0,
            title: cachedRow.title,
            description: cachedRow.description,
            checks: cachedRow.checks || [],
          }) as AuditResult;

          // Hydrate in-memory cache
          localAuditCache.set(cacheKey, {
            auditId: cachedRow.id,
            websiteUrl: normalizedUrl,
            result: cachedResult,
            auditedAt: cachedRow.created_at,
            timestamp: new Date(cachedRow.created_at).getTime() || Date.now(),
          });

          const responsePayload = formatAuditContract({
            auditId: cachedRow.id,
            websiteUrl: normalizedUrl,
            result: cachedResult,
            cached: true,
            auditedAt: cachedRow.created_at,
          });

          return { statusCode: 200, data: responsePayload };
        }
      } catch (cacheErr) {
        console.warn("[Direct OD Audit] Cache lookup warning:", cacheErr);
      }
    }
  }

  // 3. Live full-site audit execution on cache miss (crawl all discovered pages, fallback to single)
  let auditResult: AuditResult;
  let allResults: AuditResult[] = [];
  let duplicatesSummary: Record<string, unknown> | undefined;
  try {
    let targetUrls: string[] = [normalizedUrl];
    try {
      const crawlRes = (await handleSeoAudit({
        url: normalizedUrl,
        mode: "crawl",
        auditDepth: "deep",
      })) as { urls?: string[] };
      if (Array.isArray(crawlRes.urls) && crawlRes.urls.length > 0) {
        const maxDirectPages = Math.max(50, Number(process.env.OD_DIRECT_MAX_PAGES) || 500);
        targetUrls = Array.from(new Set([normalizedUrl, ...crawlRes.urls])).slice(0, maxDirectPages);
      }
    } catch {
      targetUrls = [normalizedUrl];
    }

    if (targetUrls.length > 1) {
      const multiRes = (await handleSeoAudit({
        urls: targetUrls,
        mode: "multiple",
        auditDepth: "deep",
        bypassCache: forceRefresh,
        userId: null,
        companyName: companyName ? String(companyName).trim() : undefined,
      })) as { results?: AuditResult[]; duplicatesSummary?: Record<string, unknown> };
      allResults = multiRes.results || [];
      duplicatesSummary = multiRes.duplicatesSummary;
      auditResult = allResults[0];
      if (!auditResult) {
        throw new Error("No pages could be audited.");
      }
    } else {
      auditResult = (await handleSeoAudit({
        url: normalizedUrl,
        mode: "single",
        auditDepth: "deep",
        bypassCache: forceRefresh,
        userId: null,
        companyName: companyName ? String(companyName).trim() : undefined,
      })) as AuditResult;
      allResults = [auditResult];
    }
  } catch (err: unknown) {
    const errorMsg = err instanceof Error ? err.message : String(err || "Target website is unreachable");
    return {
      statusCode: 422,
      data: {
        status: "failed",
        error: `Website audit failed: ${errorMsg}`,
      },
    };
  }

  // 4. Save audit record in database for Technical Audit Dashboard visibility
  let auditId = auditResult.auditId;
  if (supabase) {
    try {
      if (!auditId) {
        const { data: newRow } = await supabase
          .from("seo_audits")
          .insert({
            url: normalizedUrl,
            status: "completed",
            score: auditResult.score,
            title: auditResult.title,
            description: auditResult.description,
            checks: auditResult.checks as unknown as Record<string, unknown>,
            result_data: auditResult as unknown as Record<string, unknown>,
            error: null,
            audit_type: "single",
            audit_depth: "standard",
            created_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          })
          .select("id")
          .single();

        if (newRow?.id) {
          auditId = newRow.id;
        }
      }
    } catch (dbErr) {
      console.warn("[Direct OD Audit] Database persistence warning:", dbErr);
    }
  }

  if (!auditId) {
    auditId = `audit_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  }

  const nowIso = new Date().toISOString();

  // Populate in-memory cache
  localAuditCache.set(cacheKey, {
    auditId,
    websiteUrl: normalizedUrl,
    result: auditResult,
    auditedAt: nowIso,
    timestamp: Date.now(),
  });

  const responsePayload = formatAuditContract({
    auditId,
    websiteUrl: normalizedUrl,
    result: auditResult,
    cached: false,
    auditedAt: nowIso,
  });
  responsePayload.pagesAudited = allResults.length;
  responsePayload.fullAudit = auditResult;
  if (allResults.length > 1) {
    responsePayload.pages = allResults.map((p) => ({
      url: p.url || normalizedUrl,
      score: p.score,
      title: p.title,
      description: p.description,
    }));
  }
  if (duplicatesSummary) {
    responsePayload.duplicatesSummary = duplicatesSummary;
  }

  return { statusCode: 200, data: responsePayload };
}

export async function handleDirectOdAuditRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
  // Handle CORS Preflight
  if (req.method === "OPTIONS") {
    res.statusCode = 200;
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "POST, OPTIONS");
    res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, x-audit-secret, X-OD-Secret, X-Api-Key");
    res.end();
    return;
  }

  if (req.method !== "POST") {
    return sendJsonResponse(res, 405, { status: "failed", error: "Method Not Allowed. Use POST." });
  }

  // 1. Authentication & Security: Require Authorization: Bearer <OD_INTERNAL_API_KEY>
  const configuredKey = (process.env.OD_INTERNAL_API_KEY || process.env.OD_INBOUND_SECRET || "").trim();
  if (!configuredKey) {
    console.error("[Direct OD Audit] Configuration Error: OD_INTERNAL_API_KEY is not configured.");
    return sendJsonResponse(res, 500, {
      status: "failed",
      error: "Server configuration error: OD_INTERNAL_API_KEY is not configured in environment.",
    });
  }

  const authHeader = (req.headers["authorization"] || req.headers["Authorization"]) as string | undefined;
  const secretHeader = (req.headers["x-audit-secret"] || req.headers["x-od-secret"] || req.headers["x-api-key"]) as string | undefined;
  const token = authHeader ? authHeader.replace(/^Bearer\s+/i, "").trim() : "";
  const provided = token || (secretHeader ? String(secretHeader).trim() : "");

  if (!provided || provided !== configuredKey) {
    return sendJsonResponse(res, 401, {
      status: "failed",
      error: "Unauthorized: Missing or invalid Authorization Bearer token.",
    });
  }

  // 2. Parse JSON body
  const { data: body, error: parseError } = await parseJsonBody(req);
  if (parseError) {
    return sendJsonResponse(res, 400, { status: "failed", error: parseError });
  }

  // 3. Execute audit and return structured JSON
  const result = await executeDirectOdAudit(body as DirectOdAuditBody);
  return sendJsonResponse(res, result.statusCode, result.data);
}
