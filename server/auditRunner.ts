import { createClient } from "@supabase/supabase-js";
import { parseHTML } from "linkedom";
import { safeFetchWithSsrfCheck } from "./ssrfValidator.js";
import {
  runAllSinglePageSfChecks,
  runPageGraphAggregation,
  normalizeCrawlUrl,
  type CustomExtractionRule,
  type CustomSearchRule,
  type PageGraphNode,
  type LinkEdge,
} from "./checks/index.js";
import { extractSitemapUrls as extractAllFromSitemap } from "./sitemapExtractor.js";
import { getIssueCatalogEntry } from "../src/lib/issueCatalog.js";
import { LruTtlCache } from "./lruCache.js";
import { runWithCrawlLimits } from "./concurrencyLimiter.js";

export type NonAuditableReason = "client-rendered" | "waf-challenge" | "default-hosting" | "parked-domain";

export interface NonAuditableCheckResult {
  isNonAuditable: boolean;
  reason?: NonAuditableReason;
  message?: string;
  matchedPattern?: string;
}

/**
 * Detects whether a page falls into a non-auditable class (Item 5):
 * 1. WAF / Anti-Bot Challenge pages (Cloudflare 'Just a moment...', Sucuri, Akamai, etc. even on HTTP 200)
 * 2. Default hosting pages ('It works!', cPanel, Nginx default, WordPress default 'Hello world!', coming soon)
 * 3. Parked / For-Sale domain pages (Sedo, HugeDomains, Dan.com, GoDaddy parking, Bodis, etc.)
 * 4. Client-rendered SPA shells (empty #root or #app container with < 120 chars text)
 */
export function detectNonAuditablePage(
  html: string,
  statusCode: number,
  headers: Record<string, string> = {}
): NonAuditableCheckResult {
  const normHtml = html || "";
  const lowerHtml = normHtml.toLowerCase();
  const lowerHeaders = Object.fromEntries(
    Object.entries(headers).map(([k, v]) => [k.toLowerCase(), String(v).toLowerCase()])
  );

  // 1. WAF / Anti-Bot Challenge Pages (even on HTTP 200)
  const isCloudflare =
    lowerHtml.includes("just a moment...") ||
    lowerHtml.includes("cf-browser-verification") ||
    lowerHtml.includes("attention required! | cloudflare") ||
    lowerHtml.includes("challenges.cloudflare.com") ||
    lowerHtml.includes("checking your browser before accessing") ||
    lowerHtml.includes("cf-turnstile") ||
    lowerHtml.includes("ddos protection by cloudflare") ||
    (lowerHeaders["server"]?.includes("cloudflare") && (statusCode === 403 || statusCode === 429)) ||
    Boolean(lowerHeaders["cf-ray"] && (statusCode === 403 || statusCode === 429));

  const isSucuri =
    lowerHtml.includes("sucuri website firewall") ||
    lowerHtml.includes("sucuri cloudproxy") ||
    lowerHtml.includes("access denied - sucuri");

  const isAkamai =
    lowerHtml.includes("access denied - akamai") ||
    lowerHtml.includes("akamaighost") ||
    (lowerHtml.includes("reference #18.") && lowerHtml.includes("access denied"));

  const isGenericWaf =
    lowerHtml.includes("request blocked by aws waf") ||
    lowerHtml.includes("captcha-delivery.com") ||
    lowerHtml.includes("security check to access") ||
    (lowerHtml.includes("verify you are human") && (lowerHtml.includes("challenge") || lowerHtml.includes("captcha") || lowerHtml.includes("cloudflare")));

  if (isCloudflare || isSucuri || isAkamai || isGenericWaf) {
    const pattern = isCloudflare
      ? "Cloudflare Bot/Security Challenge"
      : isSucuri
      ? "Sucuri WebSite Firewall"
      : isAkamai
      ? "Akamai Ghost Access Denied"
      : "Automated WAF/Bot Challenge";
    return {
      isNonAuditable: true,
      reason: "waf-challenge",
      matchedPattern: pattern,
      message: `Target site presented an automated WAF security challenge (${pattern}) on HTTP ${statusCode}. Automated audit aborted.`,
    };
  }

  // 2. Default Hosting / Coming Soon Pages
  const isApache =
    lowerHtml.includes("it works!") ||
    lowerHtml.includes("apache2 debian default page") ||
    lowerHtml.includes("apache2 ubuntu default page");

  const iscPanel =
    lowerHtml.includes("cgi-sys/defaultwebpage.cgi") ||
    (lowerHtml.includes("default web site page") && lowerHtml.includes("cpanel"));

  const isNginx =
    lowerHtml.includes("welcome to nginx!") ||
    lowerHtml.includes("thank you for using nginx");

  const isLiteSpeed =
    lowerHtml.includes("litespeed web server") && lowerHtml.includes("proudly powered by litespeed");

  const isWordpressDefault =
    (lowerHtml.includes("welcome to wordpress. this is your first post.") ||
      (lowerHtml.includes("hello world!") && lowerHtml.includes("just another wordpress site"))) &&
    normHtml.length < 5000;

  const isComingSoon =
    (lowerHtml.includes("coming soon") ||
      lowerHtml.includes("site not published") ||
      lowerHtml.includes("website under construction")) &&
    normHtml.length < 3000;

  if (isApache || iscPanel || isNginx || isLiteSpeed || isWordpressDefault || isComingSoon) {
    const pattern = isApache
      ? "Apache Default Page ('It works!')"
      : iscPanel
      ? "cPanel Default Landing Page"
      : isNginx
      ? "Nginx Welcome Page"
      : isLiteSpeed
      ? "LiteSpeed Default Landing"
      : isWordpressDefault
      ? "WordPress Default Template ('Hello world!')"
      : "Coming Soon / Site Not Published Landing";
    return {
      isNonAuditable: true,
      reason: "default-hosting",
      matchedPattern: pattern,
      message: `Target URL is a default hosting or construction template (${pattern}). No auditable production website content found.`,
    };
  }

  // 3. Parked / For-Sale Domain Pages
  const isParked =
    lowerHtml.includes("parked domain") ||
    lowerHtml.includes("domain is parked") ||
    lowerHtml.includes("domain parking") ||
    lowerHtml.includes("sedoparking") ||
    lowerHtml.includes("sedo domain parking") ||
    lowerHtml.includes("sedo.com") ||
    lowerHtml.includes("hugedomains.com") ||
    lowerHtml.includes("hugedomains") ||
    lowerHtml.includes("dan.com") ||
    lowerHtml.includes("afternic.com") ||
    lowerHtml.includes("bodis.com") ||
    lowerHtml.includes("undeveloped.com") ||
    ((lowerHtml.includes("domain is for sale") || lowerHtml.includes("domain is available") || lowerHtml.includes("buy this domain")) &&
      (lowerHtml.includes("buy") || lowerHtml.includes("inquire") || lowerHtml.includes("purchase") || lowerHtml.includes("godaddy") || lowerHtml.includes("dan.com") || lowerHtml.includes("sedo"))) ||
    lowerHtml.includes("this domain is parked") ||
    lowerHtml.includes("domain parked free");

  if (isParked) {
    return {
      isNonAuditable: true,
      reason: "parked-domain",
      matchedPattern: "Parked / For-Sale Domain Signature",
      message: "Target domain is currently parked or offered for sale. No live business website exists.",
    };
  }

  // 4. JS-Rendered Client Shells (Empty root div with < 120 chars visible text)
  const strippedText = normHtml
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, " ")
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, " ")
    .replace(/<svg\b[^<]*(?:(?!<\/svg>)<[^<]*)*<\/svg>/gi, " ")
    .replace(/<noscript\b[^<]*(?:(?!<\/noscript>)<[^<]*)*<\/noscript>/gi, " ")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .trim();

  const hasEmptyRootDiv =
    /<div[^>]+id=["'](root|app|__next|___gatsby)["'][^>]*>\s*<\/div>/i.test(normHtml) ||
    /<main[^>]+id=["'](root|app)["'][^>]*>\s*<\/main>/i.test(normHtml) ||
    /<app-root[^>]*>\s*<\/app-root>/i.test(normHtml);

  const hasJsRequiredNotice =
    lowerHtml.includes("you need to enable javascript to run this app") ||
    lowerHtml.includes("please enable javascript to continue using this application") ||
    lowerHtml.includes("javascript is required to view this site");

  if ((hasEmptyRootDiv || hasJsRequiredNotice) && strippedText.length < 120) {
    return {
      isNonAuditable: true,
      reason: "client-rendered",
      matchedPattern: `Client-Rendered SPA Shell (visible text length: ${strippedText.length} chars)`,
      message: `Target site is an un-rendered Single Page Application shell (empty #${hasEmptyRootDiv ? "root/app" : "shell"} container with ${strippedText.length} visible characters). Raw HTML crawler cannot evaluate JavaScript-rendered DOM.`,
    };
  }

  return { isNonAuditable: false };
}

interface CheckResult {
  id: string;
  label: string;
  category: "on-page" | "off-page" | "technical" | "accessibility" | "best-practices" | "performance";
  status: "pass" | "fail" | "warn" | "info";
  detail: string;
  value?: string;
}

interface KeywordInfo {
  keyword: string;
  density: number;
  count: number;
  type: "primary" | "secondary" | "supporting";
}

interface SchemaInfo {
  type: string;
  source: "json-ld" | "microdata";
  raw: string;
}

interface PageSpeedInfo {
  responseTimeMs: number;
  htmlSizeBytes: number;
  estimatedTransferTimeSec: number;
  resources: number;
  scripts: number;
  stylesheets: number;
  images: number;
  mobileOptimized: boolean;
  hasViewport: boolean;
  recommendations: string[];
}

interface LinkAnalysis {
  internal: { href: string; text: string; rel: string }[];
  external: { href: string; text: string; rel: string }[];
  dofollow: { href: string; text: string }[];
  nofollow: { href: string; text: string }[];
  total: number;
}

interface NoindexInfo {
  indexable: boolean;
  source: "meta-robots" | "x-robots-tag" | "none" | null;
  directive: string | null;
  detail: string;
}

interface GoogleProperty {
  property: string;
  id: string | null;
  detail: string;
}

interface InternalLinkStatus {
  href: string;
  text: string;
  status: number | null;
  redirect: string | null;
  error: string | null;
}

interface SchemaValidation {
  type: string;
  valid: boolean;
  errors: string[];
  warnings: string[];
}

interface ContentRecommendation {
  element: "title" | "meta-description" | "h1";
  issue: string;
  currentContent: string;
  updatedContent: string;
  status: "pass" | "warn" | "fail";
}

interface KeywordMetric {
  keyword: string;
  searchVolume: string | null;
  competition: string | null;
  competitionIndex: string | null;
  lowTopOfPageBid: string | null;
  highTopOfPageBid: string | null;
  source: string;
}

interface CategoryScore {
  category: string;
  score: number;
  pass: number;
  warn: number;
  fail: number;
  info: number;
}

interface AuditResult {
  url?: string;
  canonicalUrl?: string | null;
  score: number;
  title: string | null;
  description: string | null;
  platform?: string;
  checks: CheckResult[];
  categoryScores: CategoryScore[];
  robotsContent: string | null;
  sitemapContent: string | null;
  sitemapUrl: string | null;
  headers: Record<string, string>;
  socialPreview: {
    ogTitle: string | null;
    ogDescription: string | null;
    ogImage: string | null;
    twitterCard: string | null;
    twitterTitle: string | null;
    twitterDescription: string | null;
    twitterImage: string | null;
  };
  links: { href: string; rel: string; text: string }[];
  headings: { level: number; text: string }[];
  images: { src: string; alt: string; width: string; height: string }[];
  keywords: KeywordInfo[];
  schema: SchemaInfo[];
  pageSpeed: PageSpeedInfo;
  linkAnalysis: LinkAnalysis;
  hasTOC: boolean;
  hasFAQ: boolean;
  hasInfographic: boolean;
  recommendations: { priority: "high" | "medium" | "low"; title: string; detail: string }[];
  noindex: NoindexInfo;
  googleProperties: GoogleProperty[];
  internalLinkStatuses: InternalLinkStatus[];
  schemaValidation: SchemaValidation[];
  contentRecommendations: ContentRecommendation[];
  keywordMetrics: KeywordMetric[];
  customAudit?: CustomAuditData;
  redirectChain?: string[];
  urlStructure?: Record<string, unknown>;
  wwwConsistency?: Record<string, unknown>;
  sfData?: Record<string, unknown>;
  _sfLinks?: { targetUrl: string; anchorText: string; rel: string; isInternal: boolean }[];
}

function normalizeUrl(input: string): string {
  let url = input.trim();
  if (!url) throw new Error("URL is required");
  if (!/^https?:\/\//i.test(url)) url = "https://" + url;
  return new URL(url).href;
}

function getMeta(doc: Document, selector: string, attr = "content"): string | null {
  const el = doc.querySelector(selector);
  if (!el) return null;
  return el.getAttribute(attr) || el.textContent?.trim() || null;
}

export function stripHtml(html: string): { doc: Document; text: string } {
  if (!html || typeof html !== "string" || html.trim().length === 0) {
    throw new Error("empty or unparseable response: Web server returned 0 bytes of content.");
  }
  const { document: doc } = parseHTML(html);
  if (!doc) {
    throw new Error("empty or unparseable response: Document failed to parse.");
  }

  // Priority 1 Item 2: Parse Sanity Gate
  // If the document has no body or no head, the job is 'failed' (reason: empty or unparseable response), never a list of "missing" findings.
  const headEl = doc.querySelector("head");
  const bodyEl = doc.querySelector("body");
  if (!headEl || !bodyEl) {
    throw new Error("empty or unparseable response: Document lacks standard HTML <head> or <body> elements.");
  }

  // Remove non-JSON-LD scripts, styles, etc. while strictly preserving <script type="application/ld+json"> for Schema validation
  const removableElements = doc.querySelectorAll('script:not([type="application/ld+json"]), style, noscript, template');
  removableElements.forEach((n) => n.remove());

  const text = doc?.body?.textContent?.replace(/\s+/g, " ").trim() || "";
  return { doc: doc as unknown as Document, text };
}

function wordCount(text: string): number {
  return text ? text.split(/\s+/).filter(Boolean).length : 0;
}

const STOP_WORDS = new Set([
  "the","a","an","and","or","but","in","on","at","to","for","of","with","by","from","is","are","was","were","be","been","being","have","has","had","do","does","did","will","would","could","should","may","might","must","can","this","that","these","those","i","you","he","she","it","we","they","what","which","who","when","where","why","how","all","each","every","both","few","more","most","other","some","such","no","nor","not","only","own","same","so","than","too","very","just","also","as","if","then","there","here","your","our","their","its","my","me","him","her","them","us",
]);

function extractKeywords(text: string): KeywordInfo[] {
  const words = text.toLowerCase().match(/[a-z0-9]+/g) || [];
  const freq: Record<string, number> = {};
  for (const w of words) {
    if (w.length < 3 || STOP_WORDS.has(w)) continue;
    freq[w] = (freq[w] || 0) + 1;
  }
  const bigrams: Record<string, number> = {};
  for (let i = 0; i < words.length - 1; i++) {
    if (words[i].length < 3 || words[i + 1].length < 3 || STOP_WORDS.has(words[i]) || STOP_WORDS.has(words[i + 1])) continue;
    const bg = words[i] + " " + words[i + 1];
    bigrams[bg] = (bigrams[bg] || 0) + 1;
  }
  const totalWords = words.length || 1;
  const candidates: { word: string; count: number }[] = [];
  for (const [w, c] of Object.entries(freq)) { if (c >= 2) candidates.push({ word: w, count: c }); }
  for (const [w, c] of Object.entries(bigrams)) { if (c >= 2) candidates.push({ word: w, count: c }); }
  candidates.sort((a, b) => b.count - a.count);
  return candidates.slice(0, 15).map((c, i) => ({
    keyword: c.word,
    count: c.count,
    density: Math.round((c.count / totalWords) * 1000) / 10,
    type: (i < 3 ? "primary" : i < 8 ? "secondary" : "supporting") as KeywordInfo["type"],
  }));
}

function detectTOC(doc: Document): boolean {
  const nav = doc.querySelector('nav, [class*="toc" i], [id*="toc" i], [class*="table-of-contents" i]');
  if (nav) return true;
  const lists = doc.querySelectorAll("ul, ol");
  for (const list of lists) {
    const items = list.querySelectorAll("li");
    if (items.length >= 3) {
      let anchorCount = 0;
      items.forEach((li) => { if (li.querySelector("a[href^='#']")) anchorCount++; });
      if (anchorCount >= 3) return true;
    }
  }
  return false;
}

function detectFAQ(doc: Document): boolean {
  const faqSelectors = doc.querySelectorAll('[class*="faq" i], [id*="faq" i], [class*="frequently-asked" i]');
  if (faqSelectors.length > 0) return true;
  const headings = doc.querySelectorAll("h2, h3, h4");
  let questionCount = 0;
  headings.forEach((h) => { if ((h.textContent?.trim() || "").endsWith("?")) questionCount++; });
  return questionCount >= 3;
}

function extractSchemaTypes(obj: unknown): string[] {
  const types: string[] = [];
  if (!obj || typeof obj !== "object") return types;
  const record = obj as Record<string, unknown>;
  if (record["@type"]) {
    if (Array.isArray(record["@type"])) types.push(...record["@type"].map(String));
    else types.push(String(record["@type"]));
  }
  if (record["@graph"] && Array.isArray(record["@graph"])) {
    for (const g of record["@graph"]) types.push(...extractSchemaTypes(g));
  }
  if (record["@id"] && !record["@type"] && !record["@graph"]) {
    // referenced entity, skip
  }
  // Recurse into nested objects (e.g. mainEntity, hasPart, itemListElement)
  for (const [key, val] of Object.entries(record)) {
    if (key.startsWith("@")) continue;
    if (Array.isArray(val)) {
      for (const v of val) types.push(...extractSchemaTypes(v));
    } else if (typeof val === "object" && val !== null) {
      types.push(...extractSchemaTypes(val));
    }
  }
  return types;
}

function detectSchemas(doc: Document): SchemaInfo[] {
  const schemas: SchemaInfo[] = [];
  const seen = new Set<string>();
  const jsonLdScripts = doc.querySelectorAll('script[type="application/ld+json"]');
  jsonLdScripts.forEach((script) => {
    const raw = script.textContent || "";
    if (!raw.trim()) return;
    try {
      const parsed = JSON.parse(raw);
      const items = Array.isArray(parsed) ? parsed : [parsed];
      for (const item of items) {
        const types = extractSchemaTypes(item);
        for (const type of types) {
          const key = type + "|" + raw.slice(0, 100);
          if (!seen.has(key)) {
            seen.add(key);
            schemas.push({ type, source: "json-ld", raw: raw.slice(0, 500) });
          }
        }
      }
    } catch {
      schemas.push({ type: "Invalid JSON-LD", source: "json-ld", raw: raw.slice(0, 200) });
    }
  });
  const microdata = doc.querySelectorAll("[itemtype]");
  microdata.forEach((el) => {
    const itemType = el.getAttribute("itemtype") || "";
    const type = itemType.split("/").pop() || itemType;
    if (!seen.has(type + "|microdata")) {
      seen.add(type + "|microdata");
      schemas.push({ type, source: "microdata", raw: "" });
    }
  });
  return schemas;
}

function detectInfographic(images: { src: string; alt: string }[]): boolean {
  return images.some((img) => {
    const alt = img.alt.toLowerCase();
    const src = img.src.toLowerCase();
    return alt.includes("infographic") || src.includes("infographic") ||
           alt.includes("diagram") || alt.includes("chart") || alt.includes("graph");
  });
}

function resolveUrl(href: string, base: string): string {
  try { return new URL(href, base).href; } catch { return href; }
}

// Normalize hostname: strip leading www. so www.example.com and example.com are same domain
function normalizeHostname(hostname: string): string {
  return hostname.replace(/^www\./, "").toLowerCase();
}

// Remove header, footer, and nav elements from the doc before extracting links
function removeHeaderFooterLinks(doc: Document): void {
  doc.querySelectorAll("header, footer, nav, [role='navigation'], [role='banner'], [role='contentinfo']").forEach((el) => el.remove());
}

// In-memory cache for domain-level metadata (robots.txt, sitemaps)
// Prevents redundant network fetches across multi-page crawls and repeat audits.
interface OriginMetadata {
  robotsContent: string | null;
  sitemapContent: string | null;
  sitemapUrl: string | null;
  timestamp: number;
}
const ORIGIN_CACHE_TTL_MS = 15 * 60 * 1000; // 15 minutes
const originMetadataCache = new Map<string, OriginMetadata>();

// Short-lived audit result cache for single-page lookups
const pageAuditCache = new Map<string, { result: AuditResult; timestamp: number }>();
const AUDIT_CACHE_TTL_MS = 3 * 60 * 1000; // 3 minutes

// Fetch with sitemap fallback: try sitemap.xml, then sitemap_index.xml with compression & keep-alive
async function fetchSitemap(origin: string): Promise<{ content: string | null; url: string | null }> {
  const candidates = ["/sitemap.xml", "/sitemap_index.xml"];
  for (const path of candidates) {
    try {
      const { response: res, finalUrl } = await safeFetchWithSsrfCheck(origin + path, {
        headers: {
          "User-Agent": "Mozilla/5.0 (compatible; ODS-AuditBot/2.0; +https://onlinedigitalsolution.com)",
          "Accept": "application/xml,text/xml,*/*",
          "Accept-Encoding": "gzip, deflate, br",
          "Connection": "keep-alive",
        },
        signal: AbortSignal.timeout(4000),
      });
      if (res.ok) {
        const text = await res.text();
        if (text.trim()) return { content: text, url: finalUrl || origin + path };
      }
    } catch { /* try next */ }
  }
  return { content: null, url: null };
}

const pendingOriginPromises = new Map<string, Promise<{
  robotsContent: string | null;
  sitemapContent: string | null;
  sitemapUrl: string | null;
}>>();

export async function getOriginMetadata(origin: string): Promise<{
  robotsContent: string | null;
  sitemapContent: string | null;
  sitemapUrl: string | null;
}> {
  const now = Date.now();
  const cached = originMetadataCache.get(origin);
  if (cached && now - cached.timestamp < ORIGIN_CACHE_TTL_MS) {
    return {
      robotsContent: cached.robotsContent,
      sitemapContent: cached.sitemapContent,
      sitemapUrl: cached.sitemapUrl,
    };
  }

  const existingPromise = pendingOriginPromises.get(origin);
  if (existingPromise) {
    return existingPromise;
  }

  const fetchPromise = (async () => {
    try {
      // Fetch robots.txt and sitemap in parallel with safeFetchWithSsrfCheck
      const [robotsRes, sitemapData] = await Promise.all([
        safeFetchWithSsrfCheck(origin + "/robots.txt", {
          headers: {
            "User-Agent": "Mozilla/5.0 (compatible; ODS-AuditBot/2.0; +https://onlinedigitalsolution.com)",
            "Accept": "text/plain,*/*",
            "Accept-Encoding": "gzip, deflate, br",
            "Connection": "keep-alive",
          },
          signal: AbortSignal.timeout(4000),
        }).then((r) => r.response).catch(() => null),
        fetchSitemap(origin),
      ]);

      let robotsContent: string | null = null;
      if (robotsRes && robotsRes.ok) {
        robotsContent = await robotsRes.text().catch(() => null);
      }

      const entry: OriginMetadata = {
        robotsContent,
        sitemapContent: sitemapData.content,
        sitemapUrl: sitemapData.url,
        timestamp: Date.now(),
      };

      originMetadataCache.set(origin, entry);
      if (originMetadataCache.size > 200) {
        const oldestKey = originMetadataCache.keys().next().value;
        if (oldestKey) originMetadataCache.delete(oldestKey);
      }

      return {
        robotsContent: entry.robotsContent,
        sitemapContent: entry.sitemapContent,
        sitemapUrl: entry.sitemapUrl,
      };
    } finally {
      pendingOriginPromises.delete(origin);
    }
  })();

  pendingOriginPromises.set(origin, fetchPromise);
  return fetchPromise;
}

// Extract all URLs from a sitemap (handles both urlset and sitemapindex)
function extractSitemapUrls(xml: string): string[] {
  const urls: string[] = [];
  const urlMatches = xml.matchAll(/<loc>([^<]+)<\/loc>/gi);
  for (const m of urlMatches) {
    const u = m[1].trim();
    if (u) urls.push(u);
  }
  return urls;
}

// Fetch a sitemap URL and return its XML content
async function fetchSitemapContent(url: string): Promise<string | null> {
  try {
    const { response: res } = await safeFetchWithSsrfCheck(url, {
      headers: { "User-Agent": "SEO-Audit-Bot/1.0" },
      signal: AbortSignal.timeout(4000),
    });
    if (res.ok) {
      const text = await res.text();
      if (text.trim()) return text;
    }
  } catch { /* ignore */ }
  return null;
}

// Recursively resolve ALL sitemaps via sitemapExtractor (supports gzip, nested indexes, parallel fetch, up to 5M URLs)
async function resolveAllSitemapUrls(rootXml: string, rootUrl: string): Promise<{ urls: string[]; sitemapsChecked: string[] }> {
  try {
    const res = await extractAllFromSitemap({
      xml: rootXml,
      sitemapUrl: rootUrl,
    });
    if (res.urlStrings.length > 0) {
      return { urls: res.urlStrings, sitemapsChecked: res.sitemapsChecked };
    }
  } catch (err) {
    console.warn("sitemapExtractor fallback in resolveAllSitemapUrls:", err);
  }
  return { urls: extractSitemapUrls(rootXml), sitemapsChecked: [rootUrl] };
}

// ===== Noindex detection =====
function detectNoindex(doc: Document, headers: Record<string, string>): NoindexInfo {
  // Check X-Robots-Tag header
  const xRobotsTag = headers["x-robots-tag"];
  if (xRobotsTag) {
    const directives = xRobotsTag.toLowerCase();
    if (directives.includes("noindex")) {
      return { indexable: false, source: "x-robots-tag", directive: xRobotsTag, detail: `X-Robots-Tag: ${xRobotsTag}` };
    }
  }
  // Check meta robots tag
  const metaRobots = getMeta(doc, 'meta[name="robots"]');
  if (metaRobots) {
    const directives = metaRobots.toLowerCase();
    if (directives.includes("noindex")) {
      return { indexable: false, source: "meta-robots", directive: metaRobots, detail: `<meta name="robots" content="${metaRobots}">` };
    }
    if (directives.includes("none")) {
      return { indexable: false, source: "meta-robots", directive: metaRobots, detail: `<meta name="robots" content="${metaRobots}"> (none = noindex+nofollow)` };
    }
  }
  return { indexable: true, source: "none", directive: null, detail: "Page is indexable (no noindex directive found)" };
}

// ===== Google property detection from raw HTML =====
function detectGoogleProperties(rawHtml: string): GoogleProperty[] {
  const props: GoogleProperty[] = [];
  const seen = new Set<string>();

  function add(property: string, id: string | null, detail: string) {
    const key = property + "|" + (id || "");
    if (!seen.has(key)) { seen.add(key); props.push({ property, id, detail }); }
  }

  // GA4 / Universal Analytics
  const ga4Match = rawHtml.match(/G-[A-Z0-9]{8,}/g);
  if (ga4Match) for (const id of ga4Match) add("Google Analytics 4", id, `GA4 Measurement ID: ${id}`);
  const uaMatch = rawHtml.match(/UA-\d+-\d+/g);
  if (uaMatch) for (const id of uaMatch) add("Universal Analytics", id, `UA Tracking ID: ${id}`);
  const gtagGa = rawHtml.match(/gtag\([^)]*['"]config['"],\s*['"](G-[A-Z0-9]+|UA-\d+-\d+)['"]/g);
  if (gtagGa) for (const m of gtagGa) {
    const idMatch = m.match(/['"](G-[A-Z0-9]+|UA-\d+-\d+)['"]/);
    if (idMatch) add("Google Analytics", idMatch[1], `gtag config: ${idMatch[1]}`);
  }

  // Google Tag Manager
  const gtmMatch = rawHtml.match(/GTM-[A-Z0-9]+/g);
  if (gtmMatch) for (const id of gtmMatch) add("Google Tag Manager", id, `GTM Container ID: ${id}`);

  // Google Ads
  const adsIdMatch = rawHtml.match(/AW-\d+/g);
  if (adsIdMatch) for (const id of adsIdMatch) add("Google Ads", id, `Google Ads ID: ${id}`);
  const adsConversionMatch = rawHtml.match(/['"]conversion_id['"]:\s*['"](AW-\d+)['"]/g);
  if (adsConversionMatch) for (const m of adsConversionMatch) {
    const idM = m.match(/AW-\d+/);
    if (idM) add("Google Ads Conversion Tracking", idM[0], `Conversion ID: ${idM[0]}`);
  }
  const gtagAds = rawHtml.match(/gtag\([^)]*['"]config['"],\s*['"](AW-\d+)['"]/g);
  if (gtagAds) for (const m of gtagAds) {
    const idM = m.match(/AW-\d+/);
    if (idM) add("Google Ads", idM[0], `gtag config: ${idM[0]}`);
  }

  // Google Search Console verification
  const gscMeta = rawHtml.match(/<meta\s+name=["']google-site-verification["']\s+content=["']([^"']+)["']/i);
  if (gscMeta) add("Google Search Console", gscMeta[1], `Verification token: ${gscMeta[1].slice(0, 20)}...`);

  // Google Maps
  if (/maps\.google\.com|google\.com\/maps|gm_/.test(rawHtml)) {
    const mapEmbed = rawHtml.match(/maps\.google\.com\/maps\?[^"'\s]+/);
    add("Google Maps", null, mapEmbed ? `Map embed detected: ${mapEmbed[0].slice(0, 60)}...` : "Google Maps embed detected");
  }

  return props;
}

// ===== Internal link status checking with bounded LRU cache =====
const linkStatusCache = new LruTtlCache<string, InternalLinkStatus>(2000, 10 * 60 * 1000);

async function checkLinkStatus(href: string, text: string): Promise<InternalLinkStatus> {
  const cached = linkStatusCache.get(href);
  if (cached) return cached;

  const result: InternalLinkStatus = { href, text, status: null, redirect: null, error: null };

  try {
    const { response: res, finalUrl, redirectChain } = await safeFetchWithSsrfCheck(href, {
      method: "HEAD",
      headers: { "User-Agent": "SEO-Audit-Bot/1.0" },
      signal: AbortSignal.timeout(4000),
    });

    if (redirectChain.length > 1 && finalUrl && finalUrl !== href) {
      result.redirect = finalUrl;
      result.status = res.status;
    } else if (res.status >= 300 && res.status < 400) {
      const location = res.headers.get("location");
      result.redirect = location ? resolveUrl(location, finalUrl || href) : null;
      result.status = res.status;
    } else {
      result.status = res.status;
    }
  } catch (e) {
    result.error = e instanceof Error ? e.message : "Failed to check link";
  }

  linkStatusCache.set(href, result);
  return result;
}

const wwwConsistencyCache = new LruTtlCache<string, { checked: boolean; consistent: boolean; detail: string }>(500, ORIGIN_CACHE_TTL_MS);

async function checkWwwConsistency(origin: string): Promise<{ checked: boolean; consistent: boolean; detail: string }> {
  const cached = wwwConsistencyCache.get(origin);
  if (cached) {
    return cached;
  }

  try {
    const parsedOrigin = new URL(origin);
    if (parsedOrigin.hostname === "localhost" || /^\d+\.\d+\.\d+\.\d+$/.test(parsedOrigin.hostname)) {
      const res = { checked: false, consistent: true, detail: "Local/IP host check skipped." };
      wwwConsistencyCache.set(origin, res);
      return res;
    }
    const altHost = parsedOrigin.hostname.startsWith("www.")
      ? parsedOrigin.hostname.replace(/^www\./, "")
      : `www.${parsedOrigin.hostname}`;
    const altUrl = `${parsedOrigin.protocol}//${altHost}/`;

    const { response: altRes, finalUrl } = await safeFetchWithSsrfCheck(altUrl, {
      method: "HEAD",
      headers: { "User-Agent": "Mozilla/5.0 (compatible; ODS-AuditBot/2.0)" },
      signal: AbortSignal.timeout(5000),
    });
    const finalHost = new URL(finalUrl || altUrl).hostname.toLowerCase();
    const primaryHost = parsedOrigin.hostname.toLowerCase();
    const consistent = finalHost === primaryHost;
    const detail = consistent
      ? `${altUrl} consistently redirects to canonical host ${primaryHost}.`
      : `Both ${primaryHost} and ${finalHost} respond (HTTP ${altRes.status}) without 301 host canonicalization.`;
    const out = { checked: true, consistent, detail };
    wwwConsistencyCache.set(origin, out);
    return out;
  } catch {
    const res = { checked: false, consistent: true, detail: "Alternate www/apex host did not respond independently." };
    wwwConsistencyCache.set(origin, res);
    return res;
  }
}

async function checkInternalLinkStatuses(internalLinks: { href: string; text: string }[], maxLinks: number): Promise<InternalLinkStatus[]> {
  const uniqueLinks = [...new Map(internalLinks.map((l) => [l.href, l])).values()].slice(0, maxLinks);
  const CONCURRENCY = 20;
  const results: InternalLinkStatus[] = [];
  for (let i = 0; i < uniqueLinks.length; i += CONCURRENCY) {
    const chunk = uniqueLinks.slice(i, i + CONCURRENCY);
    const chunkResults = await Promise.all(chunk.map((link) => checkLinkStatus(link.href, link.text)));
    results.push(...chunkResults);
  }
  return results;
}

function countSyllables(word: string): number {
  word = word.toLowerCase().replace(/[^a-z]/g, "");
  if (word.length <= 3) return 1;
  word = word.replace(/(?:[^laeiouy]|ed|es|e)$/, "");
  word = word.replace(/^y/, "");
  const matches = word.match(/[aeiouy]{1,2}/g);
  return matches ? matches.length : 1;
}

function calculateReadability(text: string): { score: number; readingTimeMinutes: number; grade: string } {
  const wordsList = text.trim().split(/\s+/).filter(Boolean);
  const wordCount = wordsList.length;
  if (wordCount < 10) return { score: 100, readingTimeMinutes: 1, grade: "Easy" };

  const sentences = Math.max(1, (text.match(/[.!?]+/g) || []).length);
  const totalSyllables = wordsList.reduce((sum, w) => sum + countSyllables(w), 0);

  // Flesch Reading Ease score
  const flesch = 206.835 - 1.015 * (wordCount / sentences) - 84.6 * (totalSyllables / wordCount);
  const score = Math.max(0, Math.min(100, Math.round(flesch)));

  let grade = "Standard (Plain English)";
  if (score >= 90) grade = "Very Easy (5th Grade)";
  else if (score >= 80) grade = "Easy (6th Grade)";
  else if (score >= 70) grade = "Fairly Easy (7th Grade)";
  else if (score >= 60) grade = "Standard (8th-9th Grade)";
  else if (score >= 50) grade = "Fairly Difficult (High School)";
  else if (score >= 30) grade = "Difficult (College)";
  else grade = "Very Difficult (Graduate)";

  const readingTimeMinutes = Math.max(1, Math.ceil(wordCount / 200));
  return { score, readingTimeMinutes, grade };
}

// ===== Schema validation (basic structural validation) =====
function validateSchema(schema: { type: string; source: string; raw: string }): SchemaValidation {
  const errors: string[] = [];
  const warnings: string[] = [];

  if (schema.type === "Invalid JSON-LD") {
    errors.push("JSON-LD is not valid JSON");
    return { type: schema.type, valid: false, errors, warnings };
  }

  // Basic structural checks based on type
  const type = schema.type;
  let parsed: unknown = null;
  try {
    parsed = JSON.parse(schema.raw.length > 500 ? schema.raw.slice(0, 500) : schema.raw);
  } catch {
    errors.push("Could not parse JSON-LD");
    return { type, valid: false, errors, warnings };
  }

  const obj = parsed as Record<string, unknown>;

  // Check for required @context
  if (!obj["@context"] && !obj["@graph"]) {
    warnings.push("Missing @context (recommended: https://schema.org)");
  }

  // Type-specific checks
  if (type === "Article" || type === "BlogPosting" || type === "NewsArticle") {
    if (!obj["headline"]) warnings.push("Missing 'headline' property");
    if (!obj["author"]) warnings.push("Missing 'author' property");
    if (!obj["datePublished"]) warnings.push("Missing 'datePublished' property");
    if (!obj["image"]) warnings.push("Missing 'image' property");
  } else if (type === "Product") {
    if (!obj["name"]) errors.push("Missing required 'name' property");
    if (!obj["offers"] && !obj["aggregateRating"]) warnings.push("Missing 'offers' or 'aggregateRating'");
  } else if (type === "BreadcrumbList") {
    if (!obj["itemListElement"]) errors.push("Missing required 'itemListElement' property");
  } else if (type === "FAQPage") {
    if (!obj["mainEntity"]) errors.push("Missing required 'mainEntity' property");
  } else if (type === "Organization") {
    if (!obj["name"]) warnings.push("Missing 'name' property");
    if (!obj["url"]) warnings.push("Missing 'url' property");
  } else if (type === "LocalBusiness") {
    if (!obj["name"]) warnings.push("Missing 'name' property");
    if (!obj["address"]) warnings.push("Missing 'address' property");
    if (!obj["telephone"]) warnings.push("Missing 'telephone' property");
  }

  return { type, valid: errors.length === 0, errors, warnings };
}

// ===== Deterministic content recommendations (no AI needed) =====
function generateContentRecommendations(
  title: string | null,
  description: string | null,
  h1s: string[],
  keywords: { keyword: string; count: number; type: string }[],
  bodyText: string,
): ContentRecommendation[] {
  const recs: ContentRecommendation[] = [];
  const primaryKw = keywords[0]?.keyword || "";
  const pageTopic = bodyText.slice(0, 200).trim();

  // Title recommendation
  if (!title) {
    const suggested = primaryKw
      ? primaryKw.charAt(0).toUpperCase() + primaryKw.slice(1) + " | Your Site Name"
      : "Your Page Title | Your Site Name";
    recs.push({ element: "title", issue: "Missing title tag", currentContent: "N/A", updatedContent: suggested.slice(0, 60), status: "fail" });
  } else if (title.length < 30) {
    const suggested = primaryKw
      ? `${primaryKw.charAt(0).toUpperCase() + primaryKw.slice(1)} - ${title}`.slice(0, 60)
      : `${title} | Complete Guide & Resources`.slice(0, 60);
    recs.push({ element: "title", issue: `Too short (${title.length} chars)`, currentContent: title, updatedContent: suggested, status: "warn" });
  } else if (title.length > 60) {
    const suggested = title.slice(0, 57) + "...";
    recs.push({ element: "title", issue: `Too long (${title.length} chars)`, currentContent: title, updatedContent: suggested, status: "warn" });
  } else {
    recs.push({ element: "title", issue: "OK", currentContent: title, updatedContent: "No change required", status: "pass" });
  }

  // Meta description recommendation
  if (!description) {
    const suggested = primaryKw
      ? `Learn about ${primaryKw}. ${pageTopic.slice(0, 100)}. Get expert insights and practical tips.`
      : `Discover ${pageTopic.slice(0, 120)}. Read our comprehensive guide.`
    recs.push({ element: "meta-description", issue: "Missing meta description", currentContent: "N/A", updatedContent: suggested.slice(0, 160), status: "fail" });
  } else if (description.length < 120) {
    const suggested = `${description} ${primaryKw ? `Learn more about ${primaryKw}.` : "Read our full guide."}`.slice(0, 160);
    recs.push({ element: "meta-description", issue: `Too short (${description.length} chars)`, currentContent: description, updatedContent: suggested, status: "warn" });
  } else if (description.length > 160) {
    const suggested = description.slice(0, 157) + "...";
    recs.push({ element: "meta-description", issue: `Too long (${description.length} chars)`, currentContent: description, updatedContent: suggested, status: "warn" });
  } else {
    recs.push({ element: "meta-description", issue: "OK", currentContent: description, updatedContent: "No change required", status: "pass" });
  }

  // H1 recommendation
  if (h1s.length === 0) {
    const suggested = primaryKw
      ? primaryKw.charAt(0).toUpperCase() + primaryKw.slice(1)
      : pageTopic.slice(0, 60) || "Page Heading";
    recs.push({ element: "h1", issue: "Missing H1 tag", currentContent: "N/A", updatedContent: suggested, status: "fail" });
  } else if (h1s.length > 1) {
    const best = h1s[0] || primaryKw || "Main Heading";
    recs.push({ element: "h1", issue: `${h1s.length} H1 tags found (use only one)`, currentContent: h1s.join(" / "), updatedContent: best, status: "warn" });
  } else {
    recs.push({ element: "h1", issue: "OK", currentContent: h1s[0], updatedContent: "No change required", status: "pass" });
  }

  return recs;
}

// ===== Google Ads Keyword Planner API =====
async function fetchKeywordMetrics(keywords: string[]): Promise<KeywordMetric[]> {
  const clientId = process.env["GOOGLE_ADS_CLIENT_ID"];
  const clientSecret = process.env["GOOGLE_ADS_CLIENT_SECRET"];
  const refreshToken = process.env["GOOGLE_ADS_REFRESH_TOKEN"];
  const developerToken = process.env["GOOGLE_ADS_DEVELOPER_TOKEN"];
  const customerId = process.env["GOOGLE_ADS_CUSTOMER_ID"];

  if (!clientId || !clientSecret || !refreshToken || !developerToken || !customerId) {
    return keywords.slice(0, 5).map((kw) => ({
      keyword: kw,
      searchVolume: null,
      competition: null,
      competitionIndex: null,
      lowTopOfPageBid: null,
      highTopOfPageBid: null,
      source: "Google Ads (not configured)",
    }));
  }

  try {
    // Step 1: Get access token via SSRF-safe fetch
    const { response: tokenRes } = await safeFetchWithSsrfCheck("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        client_id: clientId,
        client_secret: clientSecret,
        refresh_token: refreshToken,
        grant_type: "refresh_token",
      }).toString(),
    });

    if (!tokenRes.ok) throw new Error("Failed to get Google Ads access token");
    const tokenData = await tokenRes.json();
    const accessToken = tokenData.access_token;

    // Step 2: Query Keyword Plan API via SSRF-safe fetch
    const { response: planRes } = await safeFetchWithSsrfCheck(`https://googleads.googleapis.com/v17/customers/${customerId}/googleAds:searchStream`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${accessToken}`,
        "developer-token": developerToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        query: `
          SELECT
            keyword_plan_historical_metrics.keyword_text,
            keyword_plan_historical_metrics.avg_monthly_searches,
            keyword_plan_historical_metrics.competition,
            keyword_plan_historical_metrics.competition_index,
            keyword_plan_historical_metrics.low_top_of_page_bid_micros,
            keyword_plan_historical_metrics.high_top_of_page_bid_micros
          FROM keyword_plan_historical_metrics
          WHERE keyword_plan_historical_metrics.keyword_text IN (${keywords.slice(0, 10).map((k) => `'${k.replace(/'/g, "")}'`).join(",")})
        `,
      }),
    });

    if (!planRes.ok) throw new Error("Google Ads API request failed");
    const planData = await planRes.json();
    const results: KeywordMetric[] = [];

    for (const batch of planData) {
      for (const row of batch.results || []) {
        const m = row.keywordPlanHistoricalMetrics || {};
        results.push({
          keyword: m.keywordText || "",
          searchVolume: m.avgMonthlySearches ? String(m.avgMonthlySearches) : null,
          competition: m.competition || null,
          competitionIndex: m.competitionIndex ? String(m.competitionIndex) : null,
          lowTopOfPageBid: m.lowTopOfPageBidMicros ? (Number(m.lowTopOfPageBidMicros) / 1_000_000).toFixed(2) : null,
          highTopOfPageBid: m.highTopOfPageBidMicros ? (Number(m.highTopOfPageBidMicros) / 1_000_000).toFixed(2) : null,
          source: "Google Ads Keyword Planner",
        });
      }
    }

    return results.length > 0 ? results : keywords.slice(0, 5).map((kw) => ({
      keyword: kw,
      searchVolume: null,
      competition: null,
      competitionIndex: null,
      lowTopOfPageBid: null,
      highTopOfPageBid: null,
      source: "Google Ads (no data returned)",
    }));
  } catch (e) {
    return keywords.slice(0, 5).map((kw) => ({
      keyword: kw,
      searchVolume: null,
      competition: null,
      competitionIndex: null,
      lowTopOfPageBid: null,
      highTopOfPageBid: null,
      source: `Google Ads (error: ${e instanceof Error ? e.message : "unknown"})`,
    }));
  }
}

interface CustomAuditData {
  pages: { url: string; h2: string[]; canonical: string | null; robotsMeta: string | null }[];
  missingAlt: { page: string; src: string }[];
  redirects: { source: string; target: string | null; status: number }[];
  duplicates: { type: "h2" | "canonical"; value: string; pages: string[] }[];
  trackingCodes: { type: string; id: string | null; pages: string[] }[];
  forms: { page: string; action: string; method: string }[];
}

async function discoverCustomUrls(seedUrl: string, sitemapContent: string | null, sitemapUrl: string | null): Promise<string[]> {
  const MAX_DISCOVERED_URLS = 2000;
  const seed = new URL(seedUrl);
  const seedHostname = normalizeHostname(seed.hostname);
  const seen = new Set<string>([seedUrl]);
  const queue = [seedUrl];

  if (sitemapContent && sitemapUrl) {
    const crawled = await resolveAllSitemapUrls(sitemapContent, sitemapUrl);
    if (crawled.urls.length >= 50) return [...new Set(crawled.urls)];
    for (const u of crawled.urls) {
      if (!seen.has(u)) {
        seen.add(u);
        queue.push(u);
      }
    }
  }

  const browserHeaders = {
    "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-US,en;q=0.9",
  };

  while (queue.length > 0 && seen.size < MAX_DISCOVERED_URLS) {
    const batch = queue.splice(0, 15);
    const discovered = await Promise.all(batch.map(async (url) => {
      try {
        const { response } = await safeFetchWithSsrfCheck(url, { headers: browserHeaders, signal: AbortSignal.timeout(6000) });
        if (!response.ok) return [];
        const html = await response.text();
        const { document: doc } = parseHTML(html);
        return Array.from(doc.querySelectorAll("a[href]"))
          .map((anchor) => { try { return new URL(anchor.getAttribute("href") || "", url).href.split("#")[0]; } catch { return ""; } })
          .filter((href) => href && /^https?:$/i.test(new URL(href).protocol) && normalizeHostname(new URL(href).hostname) === seedHostname);
      } catch { return []; }
    }));
    for (const urls of discovered) for (const url of urls) if (!seen.has(url) && seen.size < MAX_DISCOVERED_URLS) { seen.add(url); queue.push(url); }
  }
  return [...seen];
}

async function collectCustomAudit(urls: string[]): Promise<CustomAuditData> {
  const pages: CustomAuditData["pages"] = [];
  const missingAlt: CustomAuditData["missingAlt"] = [];
  const redirects: CustomAuditData["redirects"] = [];
  const forms: CustomAuditData["forms"] = [];
  const tracking = new Map<string, { type: string; id: string | null; pages: Set<string> }>();
  const detectors: { type: string; pattern: RegExp; idPattern?: RegExp }[] = [
    { type: "Google Tag Manager", pattern: /googletagmanager\.com|GTM-[A-Z0-9]+/i, idPattern: /GTM-[A-Z0-9]+/i },
    { type: "Google Analytics", pattern: /google-analytics\.com|gtag\(|GA-[A-Z0-9-]+/i, idPattern: /G-[A-Z0-9-]+|UA-\d+-\d+/i },
    { type: "Meta Pixel", pattern: /connect\.facebook\.net|fbq\(/i, idPattern: /[0-9]{8,}/ },
    { type: "LinkedIn Insight", pattern: /snap\.licdn\.com|linkedin\.com\/insight/i },
    { type: "Hotjar", pattern: /static\.hotjar\.com|hj\(/i },
  ];

  let nextIndex = 0;
  const scan = async (): Promise<void> => {
    while (nextIndex < urls.length && nextIndex < 2000) {
      const url = urls[nextIndex++];
      try {
        const { response } = await safeFetchWithSsrfCheck(url, {
          headers: {
            "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
          },
          signal: AbortSignal.timeout(7000),
        });
        if (response.status >= 300 && response.status < 400) { redirects.push({ source: url, target: response.headers.get("location"), status: response.status }); continue; }
        if (!response.ok) continue;
        const html = await response.text();
        const { document: doc } = parseHTML(html);
        const h2 = Array.from(doc.querySelectorAll("h2")).map((el) => el.textContent?.trim() || "").filter(Boolean);
        const canonical = doc.querySelector('link[rel="canonical"]')?.getAttribute("href") || null;
        const robotsMeta = doc.querySelector('meta[name="robots"]')?.getAttribute("content") || null;
        pages.push({ url, h2, canonical, robotsMeta });
        for (const image of Array.from(doc.querySelectorAll("img"))) if (!image.getAttribute("alt")?.trim()) missingAlt.push({ page: url, src: image.getAttribute("src") || "(image source missing)" });
        for (const form of Array.from(doc.querySelectorAll("form"))) forms.push({ page: url, action: form.getAttribute("action") || url, method: (form.getAttribute("method") || "GET").toUpperCase() });
        const scriptsText = Array.from(doc.querySelectorAll("script")).map((script) => `${script.getAttribute("src") || ""} ${script.textContent || ""}`).join(" ");
        for (const detector of detectors) if (detector.pattern.test(scriptsText)) {
          const id = detector.idPattern?.exec(scriptsText)?.[0] || null;
          const key = `${detector.type}|${id || ""}`;
          if (!tracking.has(key)) tracking.set(key, { type: detector.type, id, pages: new Set() });
          tracking.get(key)!.pages.add(url);
        }
      } catch { /* keep the page visible through the other audit results */ }
    }
  };
  await Promise.all(Array.from({ length: Math.min(8, Math.max(1, urls.length)) }, () => scan()));

  const duplicateMap = new Map<string, { type: "h2" | "canonical"; value: string; pages: string[] }>();
  for (const page of pages) {
    for (const item of [
      { type: "canonical" as const, value: page.canonical },
      ...page.h2.map((value) => ({ type: "h2" as const, value })),
    ]) {
      const value = item.value?.trim();
      if (!value) continue;
      const key = `${item.type}|${value.toLowerCase()}`;
      const current = duplicateMap.get(key) || { type: item.type, value, pages: [] };
      current.pages.push(page.url);
      duplicateMap.set(key, current);
    }
  }

  return {
    pages,
    missingAlt,
    redirects,
    duplicates: [...duplicateMap.values()].filter((item) => item.pages.length > 1),
    trackingCodes: [...tracking.values()].map((item) => ({ ...item, pages: [...item.pages] })),
    forms,
  };
}

// Core audit logic - extracted so it can be called for single page or per-URL in crawl
async function auditSinglePage(
  targetUrl: string,
  robotsContent: string | null,
  sitemapContent: string | null,
  sitemapUrl: string | null,
  staging: boolean = false,
  auditDepth: string = "deep",
  sfOptions?: {
    customExtractionRules?: CustomExtractionRule[];
    customSearchRules?: CustomSearchRule[];
    userAgent?: string;
  },
): Promise<AuditResult> {
  const parsed = new URL(targetUrl);
  const baseHostname = normalizeHostname(parsed.hostname);

  let pageHtml = "";
  const pageHeaders: Record<string, string> = {};
  let pageOk = false;
  let pageStatus = 0;
  let fetchError: string | null = null;
  let responseTimeMs = 0;
  let htmlSizeBytes = 0;

  let finalResolvedUrl = targetUrl;
  let fetchedRedirectChain: string[] = [targetUrl];

  try {
    const start = Date.now();
    const { response: res, finalUrl, redirectChain } = await safeFetchWithSsrfCheck(targetUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36 (compatible; ODS-AuditBot/2.0)",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        "Accept-Encoding": "gzip, deflate, br",
        "Connection": "keep-alive",
      },
      signal: AbortSignal.timeout(15000),
    });
    responseTimeMs = Date.now() - start;
    pageStatus = res.status;
    pageOk = res.ok;
    finalResolvedUrl = finalUrl || res.url || targetUrl;
    fetchedRedirectChain = Array.isArray(redirectChain) && redirectChain.length > 0 ? redirectChain : [targetUrl];
    res.headers.forEach((v, k) => { pageHeaders[k.toLowerCase()] = v; });
    pageHtml = await res.text();
    htmlSizeBytes = pageHtml.length;

    // Item 5: Detect and refuse to audit non-auditable pages (WAF challenge, default hosting, parked domain, client-rendered SPA shell)
    const nonAuditable = detectNonAuditablePage(pageHtml, pageStatus, pageHeaders);
    if (nonAuditable.isNonAuditable) {
      const naError = Object.assign(
        new Error(nonAuditable.message || `Non-auditable page detected (${nonAuditable.reason})`),
        {
          nonAuditableReason: nonAuditable.reason,
          noOpportunity: true,
        }
      );
      throw naError;
    }

    // Detect Cloudflare / Bot Management Challenge Block or 403/429
    const isCloudflareBlocked = (pageStatus === 403 || pageStatus === 429) && (
      Boolean(pageHeaders["cf-ray"]) ||
      (pageHeaders["server"]?.toLowerCase().includes("cloudflare") ?? false) ||
      pageHtml.includes("cf-browser-verification") ||
      pageHtml.includes("Attention Required! | Cloudflare") ||
      pageHtml.includes("Just a moment...")
    );
    if (isCloudflareBlocked) {
      throw new Error(`Target domain is protected behind Cloudflare WAF / Bot Challenge (HTTP ${pageStatus}). Automated crawling was restricted.`);
    }

    if (pageStatus === 429) {
      throw new Error(`Target web server rate-limited requests (HTTP 429 Too Many Requests). Crawling paused.`);
    }

    if (pageStatus === 403) {
      throw new Error(`Target domain returned HTTP 403 Forbidden. Automated crawling was restricted by server security.`);
    }

    if (pageStatus === 404) {
      throw new Error(`Target page returned HTTP 404 Not Found. Please verify the URL is live.`);
    }

    if (pageStatus >= 500) {
      throw new Error(`Server Error (HTTP ${pageStatus}). The target host server is unreachable or failed to respond.`);
    }

    // Huge page protection: cap at 5MB to preserve memory
    if (htmlSizeBytes > 5 * 1024 * 1024) {
      pageHtml = pageHtml.slice(0, 5 * 1024 * 1024);
    }

    // Non-HTML content rejection
    const contentType = (pageHeaders["content-type"] || "").toLowerCase();
    const isBinaryOrApi = Boolean(
      contentType &&
      !contentType.includes("text/html") &&
      !contentType.includes("application/xhtml") &&
      (contentType.includes("application/json") ||
       contentType.includes("application/pdf") ||
       contentType.includes("image/") ||
       contentType.includes("audio/") ||
       contentType.includes("video/") ||
       contentType.includes("octet-stream")) &&
      !pageHtml.includes("<html")
    );
    if (isBinaryOrApi) {
      throw new Error(`Target URL returned non-HTML binary or API content (${contentType.split(";")[0]}). Technical audits require an HTML web page.`);
    }
  } catch (e) {
    if ((e as { nonAuditableReason?: string })?.nonAuditableReason) {
      throw e;
    }
    const cause = (e as { cause?: { code?: string; message?: string } })?.cause;
    const raw = `${e instanceof Error ? e.message : ""} ${cause?.code || ""} ${cause?.message || ""}`.trim();
    if (raw.includes("CERT_") || raw.includes("TLS") || raw.includes("SSL") || raw.includes("certificate") || raw.includes("DEPTH_ZERO_SELF_SIGNED_CERT")) {
      const certErr = Object.assign(
        new Error(`SSL/TLS handshake failure: The target server SSL certificate is expired, invalid, or untrusted.`),
        {
          nonAuditableReason: "certificate-problem",
          noOpportunity: true,
        }
      );
      throw certErr;
    }
    if (raw.includes("ENOTFOUND") || raw.includes("EAI_AGAIN") || raw.includes("getaddrinfo")) {
      const dnsErr = Object.assign(
        new Error(`DNS lookup failed for ${targetUrl}. The domain does not resolve to an IP address or is parked.`),
        {
          nonAuditableReason: "dead-dns",
          noOpportunity: true,
        }
      );
      throw dnsErr;
    }
    if (raw.includes("timeout") || raw.includes("AbortError") || raw.includes("TIMEDOUT")) {
      fetchError = `Connection timed out waiting for ${targetUrl}. The web server is unresponsive.`;
    } else {
      fetchError = raw || "Failed to fetch URL";
    }
  }

  const checks: CheckResult[] = [];
  const recommendations: { priority: "high" | "medium" | "low"; title: string; detail: string }[] = [];

  if (fetchError) throw new Error(fetchError);

  if (fetchedRedirectChain.length > 2) {
    checks.push({
      id: "redirect-chain",
      label: "Redirect Chain",
      category: "technical",
      status: "warn",
      detail: `Redirect chain of ${fetchedRedirectChain.length - 1} hops detected before final URL (${fetchedRedirectChain.join(" -> ")}).`,
      value: fetchedRedirectChain.join("\n"),
    });
    recommendations.push({
      priority: "medium",
      title: "Collapse Multi-Hop Redirect Chain",
      detail: `URL passes through ${fetchedRedirectChain.length - 1} redirects before resolving. Point directly to the final destination with a single 301 redirect.`,
    });
  } else if (finalResolvedUrl !== targetUrl) {
    checks.push({
      id: "redirect-followed",
      label: "Redirect Followed (301/302)",
      category: "technical",
      status: "info",
      detail: `Redirect followed from initial URL to final destination: ${finalResolvedUrl}`,
      value: finalResolvedUrl,
    });
  }

  const { doc, text } = stripHtml(pageHtml);

  // Run Screaming Frog parity checks on full DOM before header/footer/nav stripping (reuses doc without re-parsing HTML)
  const fullAllLinks = Array.from(doc.querySelectorAll("a[href]"));
  const sfOutlinkEdges: { targetUrl: string; anchorText: string; rel: string; isInternal: boolean }[] = [];
  for (const a of fullAllLinks.slice(0, 5000)) {
    const rawHref = (a.getAttribute("href") || "").trim();
    if (!rawHref || rawHref.startsWith("#") || rawHref.startsWith("mailto:") || rawHref.startsWith("tel:") || rawHref.startsWith("javascript:")) continue;
    try {
      const resolved = new URL(rawHref, finalResolvedUrl);
      const isInternal = normalizeHostname(resolved.hostname) === baseHostname;
      const imgAlt = a.querySelector("img")?.getAttribute("alt") || "";
      sfOutlinkEdges.push({
        targetUrl: normalizeCrawlUrl(resolved.href),
        anchorText: (a.textContent || "").trim() || imgAlt.trim(),
        rel: (a.getAttribute("rel") || "").toLowerCase(),
        isInternal,
      });
    } catch {
      // ignore invalid href
    }
  }

  const sfResult = runAllSinglePageSfChecks(
    {
      url: targetUrl,
      finalUrl: finalResolvedUrl,
      statusCode: pageStatus,
      statusText: pageOk ? "OK" : `HTTP ${pageStatus}`,
      contentType: pageHeaders["content-type"] || "text/html",
      html: pageHtml,
      doc,
      bodyText: text,
      headers: pageHeaders,
      responseTimeMs,
      htmlSizeBytes,
      redirectChain: fetchedRedirectChain,
      redirectType:
        fetchedRedirectChain.length > 1
          ? pageStatus === 301 || pageStatus === 308
            ? "permanent"
            : "temporary"
          : "none",
      lastModified: pageHeaders["last-modified"] || null,
      crawlTimestamp: new Date().toISOString(),
    },
    {
      baseOrigin: parsed.origin,
      robotsContent,
      userAgent: sfOptions?.userAgent,
      customExtractionRules: sfOptions?.customExtractionRules,
      customSearchRules: sfOptions?.customSearchRules,
    }
  );

  // Parked or Inactive Domain Detection
  const lowerHtml = pageHtml.toLowerCase();
  const lowerTitle = (doc.querySelector("title")?.textContent || "").toLowerCase();
  const isParked = (
    ((lowerHtml.includes("domain is parked") ||
      lowerHtml.includes("this domain is for sale") ||
      lowerHtml.includes("buy this domain") ||
      lowerHtml.includes("parked on godaddy") ||
      lowerHtml.includes("sedoparking.com") ||
      lowerHtml.includes("dan.com") ||
      lowerHtml.includes("hugedomains.com") ||
      lowerHtml.includes("parkingcrew.net")) &&
     wordCount(text) < 120) ||
    lowerTitle.includes("domain parked") ||
    lowerTitle.includes("domain for sale") ||
    lowerTitle.includes("buy this domain")
  );
  if (isParked) {
    throw new Error(`Parked or inactive domain detected: This website is parked or has no published web content. A confident technical SEO audit cannot be generated.`);
  }

  // Remove header/footer/nav links before link analysis
  removeHeaderFooterLinks(doc);

  const title = doc.querySelector("title")?.textContent?.trim() || null;
  const description = getMeta(doc, 'meta[name="description"]');
  const canonical = getMeta(doc, 'link[rel="canonical"]', "href");
  const viewport = getMeta(doc, 'meta[name="viewport"]');
  const charset = doc.querySelector("meta[charset]")?.getAttribute("charset") || getMeta(doc, 'meta[http-equiv="Content-Type"]');

  const ogTitle = getMeta(doc, 'meta[property="og:title"]');
  const ogDescription = getMeta(doc, 'meta[property="og:description"]');
  const ogImage = getMeta(doc, 'meta[property="og:image"]');
  const ogUrl = getMeta(doc, 'meta[property="og:url"]');

  const twitterCard = getMeta(doc, 'meta[name="twitter:card"]');
  const twitterTitle = getMeta(doc, 'meta[name="twitter:title"]');
  const twitterDescription = getMeta(doc, 'meta[name="twitter:description"]');
  const twitterImage = getMeta(doc, 'meta[name="twitter:image"]');

  const getHeadingText = (el: Element): string => {
    const direct = (el.textContent || "").replace(/\s+/g, " ").trim();
    if (direct) return direct;
    const aria = (el.getAttribute("aria-label") || "").replace(/\s+/g, " ").trim();
    if (aria) return aria;
    const imgAlt = (el.querySelector("img[alt]")?.getAttribute("alt") || "").replace(/\s+/g, " ").trim();
    if (imgAlt) return imgAlt;
    return (el.querySelector("svg title")?.textContent || "").replace(/\s+/g, " ").trim();
  };

  const h1s = Array.from(doc.querySelectorAll("h1")).map((h) => getHeadingText(h)).filter(Boolean);
  const h2s = Array.from(doc.querySelectorAll("h2")).map((h) => getHeadingText(h)).filter(Boolean);
  const headings = Array.from(doc.querySelectorAll("h1, h2, h3, h4, h5, h6")).map((h) => ({
    level: parseInt(h.tagName.slice(1)),
    text: getHeadingText(h),
  }));

  const imgs = Array.from(doc.querySelectorAll("img")).map((img) => ({
    src: img.getAttribute("src") || "",
    alt: img.getAttribute("alt") || "",
    width: img.getAttribute("width") || "",
    height: img.getAttribute("height") || "",
  }));

  const rawLinks = Array.from(doc.querySelectorAll("a[href]")).map((a) => ({
    href: a.getAttribute("href") || "",
    rel: a.getAttribute("rel") || "",
    text: a.textContent?.trim() || "",
  }));

  const links = rawLinks.map((l) => ({ ...l, href: resolveUrl(l.href, targetUrl) }));
  const words = wordCount(text);

  // Link analysis with www-normalization
  const internalLinks = links.filter((l) => {
    try { return normalizeHostname(new URL(l.href).hostname) === baseHostname; } catch { return false; }
  });
  const externalLinks = links.filter((l) => {
    try { return normalizeHostname(new URL(l.href).hostname) !== baseHostname; } catch { return false; }
  });
  const nofollowLinks = links.filter((l) => l.rel.includes("nofollow"));
  const dofollowLinks = links.filter((l) => !l.rel.includes("nofollow") && l.href && !l.href.startsWith("mailto:") && !l.href.startsWith("tel:"));
  const imagesWithoutAlt = imgs.filter((i) => !i.alt && i.src);
  const bodyLinks = links.filter((l) => l.href && !l.href.startsWith("mailto:") && !l.href.startsWith("tel:") && !l.href.startsWith("#"));

  const keywords = extractKeywords(text);
  const hasTOC = detectTOC(doc);
  const hasFAQ = detectFAQ(doc);
  const schemaTypes = detectSchemas(doc);
  const hasInfographic = detectInfographic(imgs);

  const scriptCount = doc.querySelectorAll("script").length;
  const stylesheetCount = doc.querySelectorAll('link[rel="stylesheet"]').length;
  const imgCount = imgs.length;
  const resourceCount = scriptCount + stylesheetCount + imgCount;
  const estimatedTransferTimeSec = Math.round((htmlSizeBytes / 50000) * 100) / 100;
  const speedRecs: string[] = [];
  if (scriptCount > 5) speedRecs.push(`Reduce JavaScript files (${scriptCount} scripts found). Defer non-critical scripts.`);
  if (stylesheetCount > 3) speedRecs.push(`Reduce CSS files (${stylesheetCount} stylesheets found). Consider critical CSS inlining.`);
  if (imgCount > 10) speedRecs.push(`Optimize images (${imgCount} images found). Use lazy loading and modern formats (WebP/AVIF).`);
  if (htmlSizeBytes > 200000) speedRecs.push(`HTML payload is large (${(htmlSizeBytes / 1024).toFixed(0)}KB). Minify HTML and reduce inline scripts.`);
  if (responseTimeMs > 1000) speedRecs.push(`Server response time is slow (${responseTimeMs}ms). Consider CDN caching and server optimization.`);
  if (!viewport) speedRecs.push("Add viewport meta tag for mobile rendering.");

  const pageSpeed: PageSpeedInfo = {
    responseTimeMs, htmlSizeBytes, estimatedTransferTimeSec,
    resources: resourceCount, scripts: scriptCount, stylesheets: stylesheetCount,
    images: imgCount, mobileOptimized: !!viewport, hasViewport: !!viewport,
    recommendations: speedRecs,
  };

  // ===== ON-PAGE CHECKS =====
  if (title) {
    const len = title.length;
    if (len >= 30 && len <= 60) checks.push({ id: "title", label: "Title Tag", category: "on-page", status: "pass", detail: `Found (${len} chars)`, value: title });
    else if (len < 30) { checks.push({ id: "title", label: "Title Tag", category: "on-page", status: "warn", detail: `Too short (${len} chars). Aim for 30-60 characters.`, value: title }); recommendations.push({ priority: "high", title: "Expand Title Tag", detail: `Your title is ${len} chars. Aim for 30-60 chars with primary keyword near the front.` }); }
    else { checks.push({ id: "title", label: "Title Tag", category: "on-page", status: "warn", detail: `Too long (${len} chars). Search engines truncate around 60 characters.`, value: title }); recommendations.push({ priority: "medium", title: "Shorten Title Tag", detail: `Your title is ${len} chars. Search engines truncate at ~60 chars. Move primary keyword to the front.` }); }
  } else {
    checks.push({ id: "title", label: "Title Tag", category: "on-page", status: "fail", detail: "Missing <title> tag. This is critical for SEO." });
    recommendations.push({ priority: "high", title: "Add Title Tag", detail: "No <title> tag found. This is the most important on-page SEO element. Add a 30-60 char title with your primary keyword." });
  }

  if (description) {
    const len = description.length;
    if (len >= 120 && len <= 160) checks.push({ id: "meta-description", label: "Meta Description", category: "on-page", status: "pass", detail: `Found (${len} chars)`, value: description });
    else if (len < 120) { checks.push({ id: "meta-description", label: "Meta Description", category: "on-page", status: "warn", detail: `Short (${len} chars). Aim for 120-160 characters.`, value: description }); recommendations.push({ priority: "medium", title: "Expand Meta Description", detail: `Your description is ${len} chars. Aim for 120-160 chars with a compelling CTA and primary keyword.` }); }
    else checks.push({ id: "meta-description", label: "Meta Description", category: "on-page", status: "warn", detail: `Too long (${len} chars). May be truncated.`, value: description });
  } else {
    checks.push({ id: "meta-description", label: "Meta Description", category: "on-page", status: "fail", detail: "Missing meta description." });
    recommendations.push({ priority: "high", title: "Add Meta Description", detail: "No meta description found. Add a 120-160 char description with your primary keyword and a call-to-action." });
  }

  const rawH1Els = Array.from(doc.querySelectorAll("h1"));
  const h1Texts = rawH1Els.map((el) => getHeadingText(el)).filter(Boolean);
  const emptyH1Count = rawH1Els.length - h1Texts.length;

  if (rawH1Els.length === 1 && h1Texts.length === 1) {
    checks.push({ id: "h1", label: "Single H1 Heading", category: "on-page", status: "pass", detail: "One clear H1 found.", value: h1Texts[0] });
    if (h1Texts[0].length > 70) {
      checks.push({ id: "h1-over-70-chars", label: "H1 Over 70 Characters", category: "on-page", status: "info", detail: `Primary H1 is ${h1Texts[0].length} characters (recommended <= 70).`, value: h1Texts[0] });
    }
  } else if (rawH1Els.length === 0) {
    checks.push({ id: "h1-missing", label: "Missing H1 Heading", category: "on-page", status: "fail", detail: "No H1 tag found. Every page should have exactly one H1." });
    recommendations.push({ priority: "high", title: "Add Primary H1 Heading", detail: "No H1 tag found. Add exactly one H1 with your primary keyword." });
  } else if (h1Texts.length === 0 && rawH1Els.length > 0) {
    checks.push({
      id: "h1-empty",
      label: "Empty H1 Heading",
      category: "on-page",
      status: "fail",
      detail: `${rawH1Els.length} empty H1 tag(s) detected with no text content. Every page requires a single visible, descriptive H1 heading.`,
    });
    recommendations.push({
      priority: "high",
      title: "Populate Empty H1 Tag",
      detail: "Empty H1 tag detected. Add descriptive text to your primary H1 heading reflecting the page topic.",
    });
  } else {
    checks.push({
      id: "h1-multiple",
      label: "Multiple H1 Tags",
      category: "on-page",
      status: "warn",
      detail: `${rawH1Els.length} H1 tags detected${emptyH1Count > 0 ? ` (${emptyH1Count} empty H1 tag${emptyH1Count > 1 ? "s" : ""})` : ""}. Keep one primary H1 for the core page topic and demote extra H1s to H2/H3 tags.`,
      value: h1Texts.slice(0, 10).join("\n"),
    });
    recommendations.push({
      priority: "medium",
      title: "Review Multiple H1 Headings",
      detail: `${rawH1Els.length} H1 tags found. Demote extra H1s to H2/H3 tags so one primary H1 clearly defines the core page topic.`,
    });
  }

  if (h2s.length > 0) checks.push({ id: "headings", label: "H2 Subheadings", category: "on-page", status: "pass", detail: `${h2s.length} H2 tags found.`, value: h2s.join("\n") });
  else { checks.push({ id: "headings", label: "H2 Subheadings", category: "on-page", status: "warn", detail: "No H2 tags." }); recommendations.push({ priority: "medium", title: "Add H2 Subheadings", detail: "No H2 tags found. Break content into sections with H2s containing secondary keywords." }); }

  if (words >= 300) checks.push({ id: "content-length", label: "Content Length", category: "on-page", status: "pass", detail: `${words} words of content detected.` });
  else if (words >= 100) { checks.push({ id: "content-length", label: "Content Length", category: "on-page", status: "warn", detail: `Only ${words} words. Aim for 300+.` }); recommendations.push({ priority: "medium", title: "Increase Content Length", detail: `Only ${words} words detected. Aim for 300+ words.` }); }
  else { checks.push({ id: "content-length", label: "Content Length", category: "on-page", status: "fail", detail: `Very little text (${words} words).` }); recommendations.push({ priority: "high", title: "Add Substantial Content", detail: `Only ${words} words found. Add 300+ words.` }); }

  if (imgs.length === 0) checks.push({ id: "img-alt", label: "Image Alt Text", category: "on-page", status: "info", detail: "No images found." });
  else if (imagesWithoutAlt.length === 0) checks.push({ id: "img-alt", label: "Image Alt Text", category: "on-page", status: "pass", detail: `All ${imgs.length} images have alt text.` });
  else { checks.push({ id: "img-alt", label: "Image Alt Text", category: "on-page", status: "warn", detail: `${imagesWithoutAlt.length} of ${imgs.length} images missing alt text.`, value: imagesWithoutAlt.map((i) => i.src).slice(0, 5).join("\n") }); recommendations.push({ priority: "medium", title: "Add Missing Alt Text", detail: `${imagesWithoutAlt.length} of ${imgs.length} images are missing alt text.` }); }

  if (imgs.length > 0 && keywords.length > 0) {
    const primaryKw = keywords[0]?.keyword.toLowerCase() || "";
    const relevantImgs = imgs.filter((i) => i.alt && primaryKw && i.alt.toLowerCase().includes(primaryKw));
    if (relevantImgs.length > 0) checks.push({ id: "img-relevance", label: "Image Relevance", category: "on-page", status: "pass", detail: `${relevantImgs.length} images reference primary keyword "${primaryKw}".` });
    else checks.push({ id: "img-relevance", label: "Image Relevance", category: "on-page", status: "warn", detail: `No images reference primary keyword "${primaryKw}" in alt text.` });
  }

  if (hasInfographic) checks.push({ id: "infographic", label: "Infographic Present", category: "on-page", status: "pass", detail: "Infographic or chart image detected." });
  else checks.push({ id: "infographic", label: "Infographic Present", category: "on-page", status: "info", detail: "No infographic detected. Infographics improve engagement and earn backlinks." });

  // Author & Publisher Attribution Check (E-E-A-T)
  const authorTag = getMeta(doc, 'meta[name="author"]') || getMeta(doc, 'meta[property="article:author"]') || doc.querySelector('link[rel="author"]')?.getAttribute("href");
  const publisherTag = getMeta(doc, 'meta[name="publisher"]') || getMeta(doc, 'meta[property="article:publisher"]') || doc.querySelector('link[rel="publisher"]')?.getAttribute("href");
  const schemaAttribution = schemaTypes.find((s) => /Person|Organization|Author/i.test(s.type));

  if (authorTag || publisherTag || schemaAttribution) {
    const details = [
      authorTag && `Author: ${authorTag}`,
      publisherTag && `Publisher: ${publisherTag}`,
      schemaAttribution && `Schema: ${schemaAttribution.type}`,
    ].filter(Boolean).join(" | ");
    checks.push({
      id: "author-publisher",
      label: "Author & Publisher Attribution",
      category: "on-page",
      status: "pass",
      detail: `Attribution declared (${details})`,
      value: details,
    });
  } else {
    checks.push({
      id: "author-publisher",
      label: "Author & Publisher Attribution",
      category: "on-page",
      status: "warn",
      detail: "Author and publisher metadata are missing. Adding author attribution supports Google E-E-A-T search quality guidelines.",
    });
    recommendations.push({
      priority: "low",
      title: "Add Author / Publisher Attribution",
      detail: "Author and publisher metadata are missing. Add <meta name='author'> or schema Person/Organization to bolster E-E-A-T authority.",
    });
  }

  // Canonical Tag Check (Technical SEO)
  if (canonical) {
    try {
      const canonicalUrl = new URL(canonical, targetUrl);
      if (canonicalUrl.protocol === "http:" && parsed.protocol === "https:") {
        checks.push({
          id: "canonical",
          label: "Canonical URL",
          category: "technical",
          status: "fail",
          detail: `Canonical points to insecure HTTP on an HTTPS page: ${canonical}`,
          value: canonical,
        });
        recommendations.push({
          priority: "high",
          title: "Fix Insecure Canonical Protocol",
          detail: `Canonical tag specifies http:// instead of https:// (${canonical}). Update to https://.`,
        });
      } else if (canonicalUrl.href === targetUrl || canonicalUrl.origin === parsed.origin) {
        checks.push({
          id: "canonical",
          label: "Canonical URL",
          category: "technical",
          status: "pass",
          detail: `Valid self-referencing canonical URL: ${canonical}`,
          value: canonical,
        });
      } else {
        checks.push({
          id: "canonical",
          label: "Canonical URL",
          category: "technical",
          status: "warn",
          detail: `Canonical points to alternate destination: ${canonical}`,
          value: canonical,
        });
      }
    } catch {
      checks.push({
        id: "canonical",
        label: "Canonical URL",
        category: "technical",
        status: "fail",
        detail: `Canonical URL syntax is invalid: ${canonical}`,
        value: canonical,
      });
    }
  } else {
    checks.push({
      id: "canonical",
      label: "Canonical URL",
      category: "technical",
      status: "fail",
      detail: "Canonical URL is missing. Without a canonical tag (<link rel='canonical'>), search engines may fragment authority or index duplicate URL variations.",
    });
    recommendations.push({
      priority: "high",
      title: "Add Self-Referencing Canonical Tag",
      detail: "Missing canonical tag. Add <link rel='canonical' href='...'> to explicitly declare the authoritative page URL.",
    });
  }

  // Hreflang check
  const hreflangLinks = Array.from(doc.querySelectorAll('link[rel="alternate"][hreflang]'));
  if (hreflangLinks.length > 0) {
    const invalidHreflangs = hreflangLinks.filter((l) => {
      const hreflang = l.getAttribute("hreflang") || "";
      const href = l.getAttribute("href") || "";
      return !hreflang || !href;
    });
    if (invalidHreflangs.length === 0) checks.push({ id: "hreflang", label: "Hreflang Tags", category: "on-page", status: "pass", detail: `${hreflangLinks.length} valid hreflang tags found.`, value: hreflangLinks.map((l) => `${l.getAttribute("hreflang")}: ${l.getAttribute("href")}`).join("\n") });
    else checks.push({ id: "hreflang", label: "Hreflang Tags", category: "on-page", status: "warn", detail: `${invalidHreflangs.length} invalid hreflang tags (missing href or hreflang).` });
  } else checks.push({ id: "hreflang", label: "Hreflang Tags", category: "on-page", status: "info", detail: "No hreflang tags found (only needed for multilingual pages)." });

  const ogCount = [ogTitle, ogDescription, ogImage, ogUrl].filter(Boolean).length;
  if (ogCount === 4) checks.push({ id: "open-graph", label: "Open Graph Tags", category: "on-page", status: "pass", detail: "All essential OG tags present." });
  else if (ogCount >= 2) { checks.push({ id: "open-graph", label: "Open Graph Tags", category: "on-page", status: "warn", detail: `${ogCount}/4 essential OG tags found.` }); recommendations.push({ priority: "low", title: "Complete Open Graph Tags", detail: `${ogCount}/4 OG tags found.` }); }
  else { checks.push({ id: "open-graph", label: "Open Graph Tags", category: "on-page", status: "fail", detail: "Missing Open Graph tags." }); recommendations.push({ priority: "medium", title: "Add Open Graph Tags", detail: "Missing OG tags. Add og:title, og:description, og:image, og:url." }); }

  if (twitterCard) checks.push({ id: "twitter-cards", label: "Twitter Card Tags", category: "on-page", status: "pass", detail: `Twitter card type: ${twitterCard}`, value: twitterCard });
  else checks.push({ id: "twitter-cards", label: "Twitter Card Tags", category: "on-page", status: "warn", detail: "No Twitter Card meta tags found." });

  if (hasTOC) checks.push({ id: "toc", label: "Table of Contents", category: "on-page", status: "pass", detail: "Table of contents detected." });
  else checks.push({ id: "toc", label: "Table of Contents", category: "on-page", status: "info", detail: "No table of contents detected." });

  if (hasFAQ) checks.push({ id: "faq", label: "FAQ Section", category: "on-page", status: "pass", detail: "FAQ section detected." });
  else { checks.push({ id: "faq", label: "FAQ Section", category: "on-page", status: "info", detail: "No FAQ section detected." }); recommendations.push({ priority: "low", title: "Add FAQ Section", detail: "No FAQ section found. Add a FAQ with 3+ questions." }); }

  if (keywords.length > 0) {
    const primary = keywords[0];
    if (primary.density >= 0.5 && primary.density <= 3) checks.push({ id: "keyword-density", label: "Primary Keyword Density", category: "on-page", status: "pass", detail: `"${primary.keyword}" appears ${primary.count} times (${primary.density}%).`, value: keywords.slice(0, 10).map((k) => `${k.keyword}: ${k.density}% (${k.count}x) [${k.type}]`).join("\n") });
    else if (primary.density > 3) { checks.push({ id: "keyword-density", label: "Primary Keyword Density", category: "on-page", status: "warn", detail: `"${primary.keyword}" density is ${primary.density}% - may be keyword stuffing.`, value: keywords.slice(0, 10).map((k) => `${k.keyword}: ${k.density}% (${k.count}x) [${k.type}]`).join("\n") }); recommendations.push({ priority: "medium", title: "Reduce Keyword Stuffing", detail: `"${primary.keyword}" appears at ${primary.density}% density. Reduce to 1-3%.` }); }
    else checks.push({ id: "keyword-density", label: "Primary Keyword Density", category: "on-page", status: "warn", detail: `"${primary.keyword}" density is only ${primary.density}%.`, value: keywords.slice(0, 10).map((k) => `${k.keyword}: ${k.density}% (${k.count}x) [${k.type}]`).join("\n") });
  }

  // ===== OFF-PAGE CHECKS =====
  if (internalLinks.length >= 3) checks.push({ id: "internal-links", label: "Internal Linking", category: "off-page", status: "pass", detail: `${internalLinks.length} internal links found.` });
  else if (internalLinks.length > 0) { checks.push({ id: "internal-links", label: "Internal Linking", category: "off-page", status: "warn", detail: `Only ${internalLinks.length} internal links.` }); recommendations.push({ priority: "medium", title: "Increase Internal Links", detail: `Only ${internalLinks.length} internal links found.` }); }
  else { checks.push({ id: "internal-links", label: "Internal Linking", category: "off-page", status: "fail", detail: "No internal links found." }); recommendations.push({ priority: "high", title: "Add Internal Links", detail: "No internal links found. Add links to related pages." }); }

  if (externalLinks.length > 0) checks.push({ id: "external-links", label: "External Links", category: "off-page", status: "pass", detail: `${externalLinks.length} external links found.` });
  else checks.push({ id: "external-links", label: "External Links", category: "off-page", status: "info", detail: "No external links found on this page." });

  // Missing nofollow on external links & internal nofollow traps
  const externalWithoutNofollow = externalLinks.filter(
    (l) => !l.rel.includes("nofollow") && !l.rel.includes("sponsored") && !l.rel.includes("ugc")
  );
  if (externalWithoutNofollow.length > 0) {
    checks.push({
      id: "external-nofollow",
      label: "External Links Nofollow Attribute",
      category: "off-page",
      status: "warn",
      detail: `${externalWithoutNofollow.length} outbound link(s) lack rel="nofollow" or rel="sponsored" attributes.`,
    });
    recommendations.push({
      priority: "low",
      title: "Add rel='nofollow' to Outbound Links",
      detail: `${externalWithoutNofollow.length} external links lack rel="nofollow". Add nofollow to commercial or untrusted outbound links.`,
    });
  } else if (externalLinks.length > 0) {
    checks.push({
      id: "external-nofollow",
      label: "External Links Nofollow Attribute",
      category: "off-page",
      status: "pass",
      detail: `All ${externalLinks.length} external links have rel="nofollow", "sponsored", or "ugc".`,
    });
  }

  const internalWithNofollow = internalLinks.filter((l) => l.rel.includes("nofollow"));
  if (internalWithNofollow.length > 0) {
    checks.push({
      id: "internal-nofollow-trap",
      label: "Internal Links Nofollow Trap",
      category: "off-page",
      status: "warn",
      detail: `${internalWithNofollow.length} internal link(s) contain rel="nofollow", which blocks crawlers from indexing internal content.`,
    });
    recommendations.push({
      priority: "medium",
      title: "Remove Nofollow from Internal Links",
      detail: `${internalWithNofollow.length} internal link(s) contain rel="nofollow". Remove nofollow so search engines can discover internal content.`,
    });
  }

  checks.push({ id: "dofollow-links", label: "Dofollow Links", category: "off-page", status: "info", detail: `${dofollowLinks.length} dofollow links.` });
  checks.push({ id: "nofollow-links", label: "Nofollow Links", category: "off-page", status: "info", detail: `${nofollowLinks.length} nofollow links.` });

  const linkTexts = bodyLinks.map((l) => l.text.toLowerCase()).filter(Boolean);
  const genericTexts = linkTexts.filter((t) => ["click here", "read more", "learn more", "here", "more"].includes(t));
  if (linkTexts.length > 0 && genericTexts.length / linkTexts.length < 0.3) checks.push({ id: "anchor-text", label: "Anchor Text Quality", category: "off-page", status: "pass", detail: "Descriptive anchor text used." });
  else if (genericTexts.length > 0) { checks.push({ id: "anchor-text", label: "Anchor Text Quality", category: "off-page", status: "warn", detail: `${genericTexts.length} generic anchor texts.` }); recommendations.push({ priority: "low", title: "Improve Anchor Text", detail: `${genericTexts.length} generic anchor texts found.` }); }

  // ===== TECHNICAL CHECKS =====
  if (parsed.protocol === "https:") checks.push({ id: "https", label: "HTTPS", category: "technical", status: "pass", detail: "Page served over HTTPS." });
  else { checks.push({ id: "https", label: "HTTPS", category: "technical", status: "fail", detail: "Page not served over HTTPS." }); recommendations.push({ priority: "high", title: "Enable HTTPS", detail: "Page is not served over HTTPS. Install an SSL certificate." }); }

  if (pageOk) checks.push({ id: "status", label: "HTTP Status", category: "technical", status: "pass", detail: `Returned ${pageStatus} OK.` });
  else checks.push({ id: "status", label: "HTTP Status", category: "technical", status: "fail", detail: `Returned status ${pageStatus}.` });

  if (viewport) checks.push({ id: "viewport", label: "Mobile Viewport", category: "technical", status: "pass", detail: "Viewport meta tag present." });
  else { checks.push({ id: "viewport", label: "Mobile Viewport", category: "technical", status: "fail", detail: "Missing viewport meta tag." }); recommendations.push({ priority: "high", title: "Add Viewport Meta Tag", detail: "No viewport meta tag found." }); }

  if (charset) checks.push({ id: "charset", label: "Character Encoding", category: "technical", status: "pass", detail: `Charset: ${charset}` });
  else checks.push({ id: "charset", label: "Character Encoding", category: "technical", status: "warn", detail: "No charset declaration." });

  if (robotsContent) checks.push({ id: "robots-txt", label: "robots.txt", category: "technical", status: "pass", detail: "robots.txt file found." });
  else { checks.push({ id: "robots-txt", label: "robots.txt", category: "technical", status: "warn", detail: "No robots.txt found." }); recommendations.push({ priority: "medium", title: "Add robots.txt", detail: "No robots.txt file found." }); }

  // Robots Meta Tag Check (On-Page / Technical directive)
  const metaRobotsTag = getMeta(doc, 'meta[name="robots"]') || getMeta(doc, 'meta[name="googlebot"]');
  if (metaRobotsTag) {
    const isNoindex = metaRobotsTag.toLowerCase().includes("noindex");
    if (isNoindex) {
      checks.push({
        id: "robots-meta",
        label: "Robots Meta Tag",
        category: "technical",
        status: "warn",
        detail: `Robots meta tag specifies "${metaRobotsTag}". Page is set to NOINDEX.`,
        value: metaRobotsTag,
      });
    } else {
      checks.push({
        id: "robots-meta",
        label: "Robots Meta Tag",
        category: "technical",
        status: "pass",
        detail: `Robots meta tag declared: ${metaRobotsTag}`,
        value: metaRobotsTag,
      });
    }
  } else {
    checks.push({
      id: "robots-meta",
      label: "Robots Meta Tag",
      category: "technical",
      status: "warn",
      detail: "Robots meta tag is not defined. Recommended to explicitly declare <meta name='robots' content='index, follow'> to guide crawler indexation and snippets.",
    });
    recommendations.push({
      priority: "medium",
      title: "Add Robots Meta Tag",
      detail: "Robots meta tag is not defined. Add <meta name='robots' content='index, follow, max-image-preview:large'> in <head>.",
    });
  }

  if (sitemapContent) checks.push({ id: "sitemap", label: "Sitemap", category: "technical", status: "pass", detail: `Sitemap found at ${sitemapUrl}` });
  else { checks.push({ id: "sitemap", label: "Sitemap", category: "technical", status: "warn", detail: "No sitemap found (checked sitemap.xml and sitemap_index.xml)." }); recommendations.push({ priority: "medium", title: "Add Sitemap", detail: "No sitemap found. Create an XML sitemap." }); }

  if (robotsContent && robotsContent.toLowerCase().includes("sitemap")) checks.push({ id: "sitemap-in-robots", label: "Sitemap in robots.txt", category: "technical", status: "pass", detail: "Sitemap URL declared in robots.txt." });
  else if (robotsContent) checks.push({ id: "sitemap-in-robots", label: "Sitemap in robots.txt", category: "technical", status: "warn", detail: "robots.txt does not reference a sitemap." });

  const securityHeaders = ["strict-transport-security", "x-content-type-options", "x-frame-options", "content-security-policy"];
  const foundSecurity = securityHeaders.filter((h) => pageHeaders[h]);
  if (foundSecurity.length >= 3) checks.push({ id: "security-headers", label: "Security Headers", category: "technical", status: "pass", detail: `${foundSecurity.length}/4 security headers present.` });
  else if (foundSecurity.length > 0) checks.push({ id: "security-headers", label: "Security Headers", category: "technical", status: "warn", detail: `${foundSecurity.length}/4 present. Missing: ${securityHeaders.filter((h) => !pageHeaders[h]).join(", ")}` });
  else checks.push({ id: "security-headers", label: "Security Headers", category: "technical", status: "warn", detail: "No security headers detected." });

  if (pageHeaders["content-encoding"] && ["gzip", "br", "deflate"].includes(pageHeaders["content-encoding"])) checks.push({ id: "compression", label: "Content Compression", category: "technical", status: "pass", detail: `Compressed with ${pageHeaders["content-encoding"]}.` });
  else { checks.push({ id: "compression", label: "Content Compression", category: "technical", status: "warn", detail: "No content encoding detected." }); recommendations.push({ priority: "low", title: "Enable Compression", detail: "No gzip/brotli compression detected." }); }

  const htmlLang = doc.documentElement?.getAttribute("lang") || null;
  if (htmlLang) checks.push({ id: "html-lang", label: "HTML Language", category: "technical", status: "pass", detail: `Language: ${htmlLang}` });
  else checks.push({ id: "html-lang", label: "HTML Language", category: "technical", status: "warn", detail: "No lang attribute on <html>." });

  if (schemaTypes.length > 0) {
    const types = [...new Set(schemaTypes.map((s) => s.type))].join(", ");
    checks.push({ id: "structured-data", label: "Structured Data (Schema)", category: "technical", status: "pass", detail: `${schemaTypes.length} schema(s) found: ${types}`, value: schemaTypes.map((s) => `${s.type} (${s.source})`).join("\n") });
  } else { checks.push({ id: "structured-data", label: "Structured Data (Schema)", category: "technical", status: "warn", detail: "No structured data found." }); recommendations.push({ priority: "medium", title: "Add Structured Data", detail: "No Schema.org structured data found. Add JSON-LD." }); }

  const favicon = doc.querySelector('link[rel="icon"], link[rel="shortcut icon"], link[rel="apple-touch-icon"]');
  if (favicon) checks.push({ id: "favicon", label: "Favicon", category: "technical", status: "pass", detail: "Favicon declared." });
  else checks.push({ id: "favicon", label: "Favicon", category: "technical", status: "info", detail: "No favicon link tag found." });

  if (responseTimeMs < 1000) checks.push({ id: "response-time", label: "Server Response Time", category: "technical", status: "pass", detail: `${responseTimeMs}ms (regional probe). Good.` });
  else if (responseTimeMs < 1800) checks.push({ id: "response-time", label: "Server Response Time", category: "technical", status: "warn", detail: `${responseTimeMs}ms (regional probe). Acceptable for cross-region probe.` });
  else { checks.push({ id: "response-time", label: "Server Response Time", category: "technical", status: "fail", detail: `${responseTimeMs}ms (regional probe). High latency exceeding 1.8s.` }); recommendations.push({ priority: "high", title: "Improve Server Response Time", detail: `Server took ${responseTimeMs}ms from regional probe. Deploy edge caching to reduce latency.` }); }

  if (htmlSizeBytes < 100000) checks.push({ id: "html-size", label: "HTML Page Size", category: "technical", status: "pass", detail: `${(htmlSizeBytes / 1024).toFixed(1)}KB. Good.` });
  else if (htmlSizeBytes < 200000) checks.push({ id: "html-size", label: "HTML Page Size", category: "technical", status: "warn", detail: `${(htmlSizeBytes / 1024).toFixed(1)}KB. Consider minifying.` });
  else checks.push({ id: "html-size", label: "HTML Page Size", category: "technical", status: "fail", detail: `${(htmlSizeBytes / 1024).toFixed(1)}KB. Large.` });

  // ===== ACCESSIBILITY CHECKS =====
  // Accessible names for buttons, links, menu items
  const buttonsWithoutAriaLabel = Array.from(doc.querySelectorAll("button")).filter((b) => {
    const text = b.textContent?.trim() || "";
    const ariaLabel = b.getAttribute("aria-label") || "";
    const title = b.getAttribute("title") || "";
    return !text && !ariaLabel && !title;
  });
  if (buttonsWithoutAriaLabel.length === 0) checks.push({ id: "a11y-button-names", label: "Button Accessible Names", category: "accessibility", status: "pass", detail: "All buttons have accessible names." });
  else { checks.push({ id: "a11y-button-names", label: "Button Accessible Names", category: "accessibility", status: "warn", detail: `${buttonsWithoutAriaLabel.length} buttons lack accessible names (text, aria-label, or title).` }); recommendations.push({ priority: "medium", title: "Add Button Accessible Names", detail: `${buttonsWithoutAriaLabel.length} buttons have no text, aria-label, or title.` }); }

  // Links have descriptive text
  const linksWithoutText = bodyLinks.filter((l) => !l.text || l.text.length < 2);
  if (linksWithoutText.length === 0) checks.push({ id: "a11y-link-text", label: "Link Descriptive Text", category: "accessibility", status: "pass", detail: "All links have descriptive text." });
  else { checks.push({ id: "a11y-link-text", label: "Link Descriptive Text", category: "accessibility", status: "warn", detail: `${linksWithoutText.length} links lack descriptive text.` }); recommendations.push({ priority: "medium", title: "Add Link Text", detail: `${linksWithoutText.length} links have no or very short text.` }); }

  // ARIA attributes and roles
  const ariaElements = doc.querySelectorAll("[role], [aria-label], [aria-labelledby], [aria-describedby]");
  const invalidAriaRoles = Array.from(doc.querySelectorAll("[role]")).filter((el) => {
    const role = el.getAttribute("role") || "";
    const validRoles = ["alert","alertdialog","application","article","banner","button","cell","checkbox","columnheader","combobox","complementary","contentinfo","dialog","directory","document","feed","figure","form","grid","gridcell","group","heading","img","link","list","listbox","listitem","log","main","marquee","math","menu","menubar","menuitem","menuitemcheckbox","menuitemradio","navigation","none","note","option","presentation","progressbar","radio","radiogroup","region","row","rowgroup","rowheader","scrollbar","search","searchbox","separator","slider","spinbutton","status","switch","tab","tablist","tabpanel","textbox","timer","toolbar","tooltip","tree","treegrid","treeitem","navigation","main","banner","contentinfo","complementary","form"];
    return !validRoles.includes(role.toLowerCase());
  });
  if (invalidAriaRoles.length === 0) checks.push({ id: "a11y-aria", label: "ARIA Roles & Attributes", category: "accessibility", status: "pass", detail: `${ariaElements.length} ARIA elements, all roles valid.` });
  else { checks.push({ id: "a11y-aria", label: "ARIA Roles & Attributes", category: "accessibility", status: "warn", detail: `${invalidAriaRoles.length} elements with invalid ARIA roles.` }); recommendations.push({ priority: "medium", title: "Fix Invalid ARIA Roles", detail: `${invalidAriaRoles.length} elements use invalid ARIA roles.` }); }

  // Form field labels
  const inputs = Array.from(doc.querySelectorAll("input, select, textarea"));
  const inputsMissingLabel = inputs.filter((input) => {
    const id = input.getAttribute("id") || "";
    const ariaLabel = input.getAttribute("aria-label") || "";
    const ariaLabelledBy = input.getAttribute("aria-labelledby") || "";
    if (ariaLabel || ariaLabelledBy) return false;
    if (id && doc.querySelector(`label[for="${id}"]`)) return false;
    const parent = input.parentElement;
    if (parent && parent.tagName.toLowerCase() === "label") return false;
    return true;
  });
  if (inputs.length === 0) checks.push({ id: "a11y-form-labels", label: "Form Field Labels", category: "accessibility", status: "info", detail: "No form fields found." });
  else if (inputsMissingLabel.length === 0) checks.push({ id: "a11y-form-labels", label: "Form Field Labels", category: "accessibility", status: "pass", detail: `All ${inputs.length} form fields have labels.` });
  else { checks.push({ id: "a11y-form-labels", label: "Form Field Labels", category: "accessibility", status: "fail", detail: `${inputsMissingLabel.length} of ${inputs.length} form fields lack labels.` }); recommendations.push({ priority: "high", title: "Add Form Labels", detail: `${inputsMissingLabel.length} form fields lack associated labels.` }); }

  // Heading structure/order
  const headingLevels = headings.map((h) => h.level);
  let headingOrderOk = true;
  for (let i = 1; i < headingLevels.length; i++) {
    if (headingLevels[i] > headingLevels[i - 1] + 1) { headingOrderOk = false; break; }
  }
  if (headingOrderOk && rawH1Els.length === 1 && h1s.length === 1) {
    checks.push({ id: "a11y-heading-structure", label: "Heading Structure", category: "accessibility", status: "pass", detail: "Logical heading order with single H1." });
  } else {
    const a11yHeadingDetail = !headingOrderOk
      ? "Heading levels skip (e.g., H2 to H4)."
      : rawH1Els.length === 0
      ? "No H1 tag found; screen readers rely on a single H1 as the main heading."
      : h1s.length === 0
      ? "Empty H1 tag(s) found; add descriptive text inside <h1>."
      : `${rawH1Els.length} H1 tags found. Use a single primary H1 for clear document outline.`;
    checks.push({ id: "a11y-heading-structure", label: "Heading Structure", category: "accessibility", status: "warn", detail: a11yHeadingDetail });
    recommendations.push({ priority: "medium", title: "Fix Heading Structure", detail: "Ensure headings follow logical order without skipping levels and use a single descriptive H1." });
  }

  // Image alt attributes (accessibility-specific)
  if (imgs.length === 0) checks.push({ id: "a11y-img-alt", label: "Image Alt Attributes", category: "accessibility", status: "info", detail: "No images found." });
  else if (imagesWithoutAlt.length === 0) checks.push({ id: "a11y-img-alt", label: "Image Alt Attributes", category: "accessibility", status: "pass", detail: `All ${imgs.length} images have alt text.` });
  else { checks.push({ id: "a11y-img-alt", label: "Image Alt Attributes", category: "accessibility", status: "fail", detail: `${imagesWithoutAlt.length} of ${imgs.length} images missing alt text.` }); recommendations.push({ priority: "high", title: "Add Image Alt Text", detail: `${imagesWithoutAlt.length} images missing alt attributes for accessibility.` }); }

  // HTML lang attribute
  if (htmlLang) checks.push({ id: "a11y-html-lang", label: "HTML Lang Attribute", category: "accessibility", status: "pass", detail: `Language declared: ${htmlLang}` });
  else { checks.push({ id: "a11y-html-lang", label: "HTML Lang Attribute", category: "accessibility", status: "fail", detail: "No lang attribute on <html> element." }); recommendations.push({ priority: "high", title: "Add HTML lang Attribute", detail: "Screen readers need the lang attribute to pronounce content correctly." }); }

  // Main landmark
  const mainLandmark = doc.querySelector("main, [role='main']");
  if (mainLandmark) checks.push({ id: "a11y-main-landmark", label: "Main Landmark", category: "accessibility", status: "pass", detail: "Main landmark found." });
  else { checks.push({ id: "a11y-main-landmark", label: "Main Landmark", category: "accessibility", status: "warn", detail: "No <main> element or role='main' found." }); recommendations.push({ priority: "medium", title: "Add Main Landmark", detail: "Add a <main> element so screen readers can skip to main content." }); }

  // Skip link
  const skipLink = doc.querySelector("a[href^='#main'], a[href^='#content'], a.skip-link, a[class*='skip']");
  if (skipLink) checks.push({ id: "a11y-skip-link", label: "Skip Link", category: "accessibility", status: "pass", detail: "Skip-to-content link found." });
  else { checks.push({ id: "a11y-skip-link", label: "Skip Link", category: "accessibility", status: "warn", detail: "No skip-to-content link found." }); recommendations.push({ priority: "low", title: "Add Skip Link", detail: "Add a skip-to-main-content link for keyboard navigation." }); }

  // Tabindex check (avoid positive tabindex)
  const positiveTabindex = doc.querySelectorAll("[tabindex]:not([tabindex='0']):not([tabindex='-1'])");
  if (positiveTabindex.length === 0) checks.push({ id: "a11y-tabindex", label: "Tab Order", category: "accessibility", status: "pass", detail: "No positive tabindex values found." });
  else { checks.push({ id: "a11y-tabindex", label: "Tab Order", category: "accessibility", status: "warn", detail: `${positiveTabindex.length} elements with positive tabindex (disrupts natural tab order).` }); recommendations.push({ priority: "low", title: "Fix Tab Order", detail: `${positiveTabindex.length} elements use positive tabindex which disrupts natural keyboard navigation.` }); }

  // Table accessibility
  const tables = doc.querySelectorAll("table");
  const tablesMissingCaption = Array.from(tables).filter((t) => !t.querySelector("caption"));
  if (tables.length === 0) checks.push({ id: "a11y-tables", label: "Table Accessibility", category: "accessibility", status: "info", detail: "No tables found." });
  else if (tablesMissingCaption.length === 0) checks.push({ id: "a11y-tables", label: "Table Accessibility", category: "accessibility", status: "pass", detail: `All ${tables.length} tables have captions.` });
  else { checks.push({ id: "a11y-tables", label: "Table Accessibility", category: "accessibility", status: "warn", detail: `${tablesMissingCaption.length} of ${tables.length} tables missing <caption>.` }); }

  // ARIA IDs - check for duplicate aria IDs
  const allAriaIds = Array.from(doc.querySelectorAll("[id]")).map((el) => el.getAttribute("id") || "").filter(Boolean);
  const duplicateIds = allAriaIds.filter((id, i) => allAriaIds.indexOf(id) !== i);
  if (duplicateIds.length === 0) checks.push({ id: "a11y-aria-ids", label: "ARIA IDs & Values", category: "accessibility", status: "pass", detail: "No duplicate element IDs found." });
  else { checks.push({ id: "a11y-aria-ids", label: "ARIA IDs & Values", category: "accessibility", status: "warn", detail: `${duplicateIds.length} duplicate IDs found: ${[...new Set(duplicateIds)].slice(0, 5).join(", ")}.` }); recommendations.push({ priority: "medium", title: "Fix Duplicate IDs", detail: `${duplicateIds.length} duplicate element IDs. ARIA references break with duplicate IDs.` }); }

  // Colour contrast - check for inline style with low contrast (basic heuristic)
  const inlineStyledElements = Array.from(doc.querySelectorAll("[style*='color']"));
  let lowContrastCount = 0;
  for (const el of inlineStyledElements) {
    const style = el.getAttribute("style") || "";
    const colorMatch = style.match(/color:\s*(#[0-9a-fA-F]{3,6}|[a-z]+)/);
    const bgColorMatch = style.match(/background[^:]*:\s*(#[0-9a-fA-F]{3,6}|[a-z]+)/);
    if (colorMatch && bgColorMatch) {
      const fg = colorMatch[1].toLowerCase();
      if (fg === "#ccc" || fg === "#ddd" || fg === "#eee" || fg === "lightgray" || fg === "lightgrey") lowContrastCount++;
    }
  }
  if (lowContrastCount === 0) checks.push({ id: "a11y-contrast", label: "Colour Contrast", category: "accessibility", status: "pass", detail: "No obvious low-contrast inline styles detected." });
  else { checks.push({ id: "a11y-contrast", label: "Colour Contrast", category: "accessibility", status: "warn", detail: `${lowContrastCount} elements with potentially low contrast.` }); recommendations.push({ priority: "medium", title: "Fix Colour Contrast", detail: `${lowContrastCount} elements may have insufficient contrast. Ensure 4.5:1 for normal text.` }); }

  // Touch target size - check for small interactive elements
  const interactiveElements = Array.from(doc.querySelectorAll("button, a, input[type='submit'], input[type='button'], input[type='checkbox'], input[type='radio']"));
  const smallTouchTargets = interactiveElements.filter((el) => {
    const style = el.getAttribute("style") || "";
    const wMatch = style.match(/width:\s*(\d+)px/);
    const hMatch = style.match(/height:\s*(\d+)px/);
    if (wMatch && parseInt(wMatch[1]) < 24) return true;
    if (hMatch && parseInt(hMatch[1]) < 24) return true;
    return false;
  });
  if (smallTouchTargets.length === 0) checks.push({ id: "a11y-touch-target", label: "Touch Target Size", category: "accessibility", status: "pass", detail: "No undersized touch targets detected." });
  else { checks.push({ id: "a11y-touch-target", label: "Touch Target Size", category: "accessibility", status: "warn", detail: `${smallTouchTargets.length} interactive elements smaller than 24px.` }); recommendations.push({ priority: "low", title: "Increase Touch Target Size", detail: `${smallTouchTargets.length} elements are too small for touch. Minimum 24x24px recommended.` }); }

  // Video captions
  const videos = doc.querySelectorAll("video");
  const videosMissingCaptions = Array.from(videos).filter((v) => !v.querySelector("track[kind='captions'], track[kind='subtitles']"));
  if (videos.length === 0) checks.push({ id: "a11y-video-captions", label: "Video Captions", category: "accessibility", status: "info", detail: "No videos found." });
  else if (videosMissingCaptions.length === 0) checks.push({ id: "a11y-video-captions", label: "Video Captions", category: "accessibility", status: "pass", detail: `All ${videos.length} videos have caption tracks.` });
  else { checks.push({ id: "a11y-video-captions", label: "Video Captions", category: "accessibility", status: "warn", detail: `${videosMissingCaptions.length} of ${videos.length} videos missing <track> captions.` }); recommendations.push({ priority: "medium", title: "Add Video Captions", detail: `${videosMissingCaptions.length} videos lack caption tracks for accessibility.` }); }

  // DOM/visual order - check for CSS that reorders content
  const reorderCss = pageHtml.match(/(order:\s*-?\d|flex-direction:\s*row-reverse|flex-direction:\s*column-reverse|direction:\s*rtl|float:\s*right)/gi);
  if (!reorderCss || reorderCss.length === 0) checks.push({ id: "a11y-dom-order", label: "DOM/Visual Order", category: "accessibility", status: "pass", detail: "No CSS reordering detected. DOM order matches visual order." });
  else checks.push({ id: "a11y-dom-order", label: "DOM/Visual Order", category: "accessibility", status: "info", detail: `${reorderCss.length} CSS properties may affect visual order vs DOM order.` });

  // Interactive controls - check for elements with onclick but no proper role
  const onclickElements = Array.from(doc.querySelectorAll("[onclick]:not(button):not(a):not(input):not(select):not(textarea)"));
  if (onclickElements.length === 0) checks.push({ id: "a11y-interactive", label: "Interactive Controls", category: "accessibility", status: "pass", detail: "No non-semantic interactive elements found." });
  else { checks.push({ id: "a11y-interactive", label: "Interactive Controls", category: "accessibility", status: "warn", detail: `${onclickElements.length} elements with onclick but no semantic role.` }); recommendations.push({ priority: "medium", title: "Fix Interactive Controls", detail: `${onclickElements.length} elements use onclick without proper semantic roles. Use <button> or add role and tabindex.` }); }

  // Custom control labels and ARIA roles
  const customControls = Array.from(doc.querySelectorAll("[role='button'], [role='link'], [role='checkbox'], [role='radio'], [role='tab'], [role='slider'], [role='switch'], [role='spinbutton']"));
  const customControlsMissingLabel = customControls.filter((el) => {
    return !el.textContent?.trim() && !el.getAttribute("aria-label") && !el.getAttribute("aria-labelledby") && !el.getAttribute("title");
  });
  if (customControls.length === 0) checks.push({ id: "a11y-custom-controls", label: "Custom Control Labels", category: "accessibility", status: "info", detail: "No custom ARIA controls found." });
  else if (customControlsMissingLabel.length === 0) checks.push({ id: "a11y-custom-controls", label: "Custom Control Labels", category: "accessibility", status: "pass", detail: `All ${customControls.length} custom controls have accessible names.` });
  else { checks.push({ id: "a11y-custom-controls", label: "Custom Control Labels", category: "accessibility", status: "warn", detail: `${customControlsMissingLabel.length} of ${customControls.length} custom controls lack labels.` }); recommendations.push({ priority: "medium", title: "Label Custom Controls", detail: `${customControlsMissingLabel.length} ARIA controls lack accessible names.` }); }

  // ===== BEST PRACTICES CHECKS =====
  // HTTPS redirect
  if (parsed.protocol === "https:") {
    checks.push({ id: "bp-https-redirect", label: "HTTP to HTTPS Redirect", category: "best-practices", status: "pass", detail: "Page is served over HTTPS." });
  } else { checks.push({ id: "bp-https-redirect", label: "HTTP to HTTPS Redirect", category: "best-practices", status: "fail", detail: "Page is not served over HTTPS." }); recommendations.push({ priority: "high", title: "Redirect HTTP to HTTPS", detail: "Ensure all HTTP traffic redirects to HTTPS." }); }

  // HSTS
  if (pageHeaders["strict-transport-security"]) checks.push({ id: "bp-hsts", label: "HSTS", category: "best-practices", status: "pass", detail: "Strict-Transport-Security header present." });
  else { checks.push({ id: "bp-hsts", label: "HSTS", category: "best-practices", status: "warn", detail: "No HSTS header. Browsers may allow downgrade attacks." }); recommendations.push({ priority: "medium", title: "Add HSTS Header", detail: "Add Strict-Transport-Security to prevent protocol downgrade attacks." }); }

  // CSP against XSS
  if (pageHeaders["content-security-policy"]) checks.push({ id: "bp-csp", label: "CSP (XSS Protection)", category: "best-practices", status: "pass", detail: "Content-Security-Policy header present." });
  else { checks.push({ id: "bp-csp", label: "CSP (XSS Protection)", category: "best-practices", status: "warn", detail: "No Content-Security-Policy header." }); recommendations.push({ priority: "medium", title: "Add CSP Header", detail: "Content-Security-Policy prevents XSS and data injection attacks." }); }

  // Clickjacking protection (X-Frame-Options or CSP frame-ancestors)
  const hasFrameProtection = pageHeaders["x-frame-options"] || (pageHeaders["content-security-policy"] && pageHeaders["content-security-policy"].includes("frame-ancestors"));
  if (hasFrameProtection) checks.push({ id: "bp-clickjacking", label: "Clickjacking Protection", category: "best-practices", status: "pass", detail: "X-Frame-Options or CSP frame-ancestors detected." });
  else { checks.push({ id: "bp-clickjacking", label: "Clickjacking Protection", category: "best-practices", status: "warn", detail: "No clickjacking protection header." }); recommendations.push({ priority: "medium", title: "Add Clickjacking Protection", detail: "Add X-Frame-Options or CSP frame-ancestors to prevent clickjacking." }); }

  // COOP
  if (pageHeaders["cross-origin-opener-policy"]) checks.push({ id: "bp-coop", label: "COOP (Origin Isolation)", category: "best-practices", status: "pass", detail: "Cross-Origin-Opener-Policy header present." });
  else checks.push({ id: "bp-coop", label: "COOP (Origin Isolation)", category: "best-practices", status: "info", detail: "No Cross-Origin-Opener-Policy header." });

  // X-Content-Type-Options
  if (pageHeaders["x-content-type-options"]) checks.push({ id: "bp-content-type", label: "X-Content-Type-Options", category: "best-practices", status: "pass", detail: "X-Content-Type-Options: nosniff detected." });
  else { checks.push({ id: "bp-content-type", label: "X-Content-Type-Options", category: "best-practices", status: "warn", detail: "No X-Content-Type-Options header." }); recommendations.push({ priority: "low", title: "Add X-Content-Type-Options", detail: "Add X-Content-Type-Options: nosniff to prevent MIME sniffing." }); }

  // HTML doctype
  const hasDoctype = /<!doctype\s+html/i.test(pageHtml.slice(0, 500));
  if (hasDoctype) checks.push({ id: "bp-doctype", label: "HTML Doctype", category: "best-practices", status: "pass", detail: "<!DOCTYPE html> declared." });
  else { checks.push({ id: "bp-doctype", label: "HTML Doctype", category: "best-practices", status: "warn", detail: "No HTML5 doctype found." }); recommendations.push({ priority: "medium", title: "Add HTML5 Doctype", detail: "Add <!DOCTYPE html> to trigger standards mode." }); }

  // Charset (best practices)
  if (charset) checks.push({ id: "bp-charset", label: "Charset Declaration", category: "best-practices", status: "pass", detail: `Charset declared: ${charset}` });
  else { checks.push({ id: "bp-charset", label: "Charset Declaration", category: "best-practices", status: "warn", detail: "No charset declaration found." }); recommendations.push({ priority: "low", title: "Add Charset Declaration", detail: "Add a charset meta tag to prevent rendering issues." }); }

  // Deprecated HTML APIs
  const deprecatedAttrs = pageHtml.match(/\s(applet|marquee|dir|frame|frameset|noframes)\b/gi);
  if (!deprecatedAttrs || deprecatedAttrs.length === 0) checks.push({ id: "bp-deprecated", label: "Deprecated APIs", category: "best-practices", status: "pass", detail: "No deprecated HTML elements detected." });
  else { checks.push({ id: "bp-deprecated", label: "Deprecated APIs", category: "best-practices", status: "warn", detail: `${deprecatedAttrs.length} deprecated HTML elements found.` }); recommendations.push({ priority: "low", title: "Remove Deprecated Elements", detail: "Deprecated HTML elements like <applet>, <marquee>, <frame> found." }); }

  // Image aspect ratio
  const imgsWithoutDims = imgs.filter((i) => i.src && (!i.width || !i.height));
  if (imgs.length === 0) checks.push({ id: "bp-img-aspect-ratio", label: "Image Aspect Ratio", category: "best-practices", status: "info", detail: "No images found." });
  else if (imgsWithoutDims.length === 0) checks.push({ id: "bp-img-aspect-ratio", label: "Image Aspect Ratio", category: "best-practices", status: "pass", detail: "All images have width and height attributes." });
  else { checks.push({ id: "bp-img-aspect-ratio", label: "Image Aspect Ratio", category: "best-practices", status: "warn", detail: `${imgsWithoutDims.length} of ${imgs.length} images missing width/height (causes CLS).` }); recommendations.push({ priority: "medium", title: "Add Image Dimensions", detail: `${imgsWithoutDims.length} images lack width/height attributes, causing layout shifts.` }); }

  // Geolocation permission - check for geolocation API usage
  const usesGeolocation = /navigator\.geolocation/i.test(pageHtml);
  if (!usesGeolocation) checks.push({ id: "bp-geolocation", label: "Geolocation Permission", category: "best-practices", status: "pass", detail: "No geolocation API usage detected." });
  else checks.push({ id: "bp-geolocation", label: "Geolocation Permission", category: "best-practices", status: "info", detail: "Page uses geolocation API. Ensure permission is requested on user action." });

  // Notification permission
  const usesNotifications = /Notification\.requestPermission|new\s+Notification/i.test(pageHtml);
  if (!usesNotifications) checks.push({ id: "bp-notifications", label: "Notification Permission", category: "best-practices", status: "pass", detail: "No notification API usage detected." });
  else checks.push({ id: "bp-notifications", label: "Notification Permission", category: "best-practices", status: "info", detail: "Page uses notification API. Ensure permission is requested on user action." });

  // Trusted Types
  const usesTrustedTypes = /trustedTypes|require-trusted-types-for/i.test(pageHtml);
  if (usesTrustedTypes) checks.push({ id: "bp-trusted-types", label: "Trusted Types", category: "best-practices", status: "pass", detail: "Trusted Types policy detected." });
  else checks.push({ id: "bp-trusted-types", label: "Trusted Types", category: "best-practices", status: "info", detail: "No Trusted Types policy. Consider adding for XSS prevention." });

  // Ability to paste into input fields
  const pasteBlocked = /onpaste\s*=\s*["']?return\s+false|preventDefault\(\)[^}]*paste/i.test(pageHtml);
  if (!pasteBlocked) checks.push({ id: "bp-paste", label: "Paste Into Input Fields", category: "best-practices", status: "pass", detail: "No paste-blocking detected." });
  else { checks.push({ id: "bp-paste", label: "Paste Into Input Fields", category: "best-practices", status: "warn", detail: "Paste appears to be blocked on some inputs." }); recommendations.push({ priority: "low", title: "Allow Paste in Input Fields", detail: "Blocking paste harms usability and password manager integration." }); }

  // Image resolution - check for very large image sources (heuristic)
  const largeImageSrcs = imgs.filter((i) => {
    const w = parseInt(i.width) || 0;
    const h = parseInt(i.height) || 0;
    return w > 0 && h > 0 && w * h > 2000000;
  });
  if (imgs.length === 0) checks.push({ id: "bp-img-resolution", label: "Image Resolution", category: "best-practices", status: "info", detail: "No images found." });
  else if (largeImageSrcs.length === 0) checks.push({ id: "bp-img-resolution", label: "Image Resolution", category: "best-practices", status: "pass", detail: "No oversized images detected." });
  else { checks.push({ id: "bp-img-resolution", label: "Image Resolution", category: "best-practices", status: "warn", detail: `${largeImageSrcs.length} images may be oversized (>2MP).` }); recommendations.push({ priority: "low", title: "Optimize Image Resolution", detail: `${largeImageSrcs.length} images are very high resolution. Serve appropriately sized images.` }); }

  // Third-party cookies - check for Set-Cookie with SameSite=None
  const setCookieHeader = pageHeaders["set-cookie"] || "";
  if (setCookieHeader && /SameSite\s*=\s*None/i.test(setCookieHeader)) {
    checks.push({ id: "bp-third-party-cookies", label: "Third-Party Cookies", category: "best-practices", status: "warn", detail: "Set-Cookie with SameSite=None detected (third-party cookie)." });
    recommendations.push({ priority: "low", title: "Avoid Third-Party Cookies", detail: "SameSite=None cookies are blocked by modern browsers." });
  } else checks.push({ id: "bp-third-party-cookies", label: "Third-Party Cookies", category: "best-practices", status: "pass", detail: "No third-party cookies detected." });

  // Source maps - check for sourceMappingURL in scripts
  const hasSourceMaps = /\/\/[#@]\s*sourceMappingURL/i.test(pageHtml);
  if (hasSourceMaps) checks.push({ id: "bp-source-maps", label: "Source Maps", category: "best-practices", status: "info", detail: "Source maps detected in production. Consider removing for performance." });
  else checks.push({ id: "bp-source-maps", label: "Source Maps", category: "best-practices", status: "pass", detail: "No source maps detected in production HTML." });

  // ===== PERFORMANCE CHECKS =====
  // DOM size
  const domElementCount = doc.querySelectorAll("*").length;
  if (domElementCount < 1500) checks.push({ id: "perf-dom-size", label: "DOM Size", category: "performance", status: "pass", detail: `${domElementCount} DOM elements. Good.` });
  else if (domElementCount < 3000) checks.push({ id: "perf-dom-size", label: "DOM Size", category: "performance", status: "warn", detail: `${domElementCount} DOM elements. Consider reducing.` });
  else { checks.push({ id: "perf-dom-size", label: "DOM Size", category: "performance", status: "fail", detail: `${domElementCount} DOM elements. Large DOM hurts performance.` }); recommendations.push({ priority: "medium", title: "Reduce DOM Size", detail: `${domElementCount} DOM elements. Aim for under 1500.` }); }

  // Render-blocking resources (scripts without defer/async in head)
  const headScripts = Array.from(doc.querySelectorAll("head script[src]")).filter((s) => {
    const defer = s.getAttribute("defer");
    const asyncAttr = s.getAttribute("async");
    return !defer && !asyncAttr;
  });
  if (headScripts.length === 0) checks.push({ id: "perf-render-blocking", label: "Render-Blocking Scripts", category: "performance", status: "pass", detail: "No render-blocking scripts in <head>." });
  else { checks.push({ id: "perf-render-blocking", label: "Render-Blocking Scripts", category: "performance", status: "warn", detail: `${headScripts.length} render-blocking scripts in <head>.` }); recommendations.push({ priority: "medium", title: "Defer Head Scripts", detail: `${headScripts.length} scripts in <head> lack defer/async, blocking render.` }); }

  // Total resources count
  const totalResources = scriptCount + stylesheetCount + imgCount;
  if (totalResources < 20) checks.push({ id: "perf-resources", label: "Total Resources", category: "performance", status: "pass", detail: `${totalResources} resources (scripts, styles, images).` });
  else if (totalResources < 50) checks.push({ id: "perf-resources", label: "Total Resources", category: "performance", status: "warn", detail: `${totalResources} resources. Consider reducing.` });
  else { checks.push({ id: "perf-resources", label: "Total Resources", category: "performance", status: "fail", detail: `${totalResources} resources. Too many requests.` }); recommendations.push({ priority: "medium", title: "Reduce Resource Count", detail: `${totalResources} resources loaded. Bundle and reduce requests.` }); }

  // Document request latency (server response time - threshold adjusted for regional probe vantage)
  if (responseTimeMs < 1000) checks.push({ id: "perf-server-latency", label: "Server Response Time (TTFB)", category: "performance", status: "pass", detail: `${responseTimeMs}ms TTFB (regional probe). Good.` });
  else if (responseTimeMs < 1800) checks.push({ id: "perf-server-latency", label: "Server Response Time (TTFB)", category: "performance", status: "warn", detail: `${responseTimeMs}ms TTFB (regional probe). Acceptable for cross-region probe.` });
  else { checks.push({ id: "perf-server-latency", label: "Server Response Time (TTFB)", category: "performance", status: "fail", detail: `${responseTimeMs}ms TTFB (regional probe). High latency.` }); recommendations.push({ priority: "high", title: "Improve TTFB", detail: `Server responded in ${responseTimeMs}ms from regional probe. Deploy edge caching.` }); }

  // Total network payload (HTML size as proxy)
  if (htmlSizeBytes < 50000) checks.push({ id: "perf-payload", label: "Network Payload", category: "performance", status: "pass", detail: `${(htmlSizeBytes / 1024).toFixed(1)}KB HTML payload.` });
  else if (htmlSizeBytes < 150000) checks.push({ id: "perf-payload", label: "Network Payload", category: "performance", status: "warn", detail: `${(htmlSizeBytes / 1024).toFixed(1)}KB HTML payload.` });
  else { checks.push({ id: "perf-payload", label: "Network Payload", category: "performance", status: "fail", detail: `${(htmlSizeBytes / 1024).toFixed(1)}KB HTML payload. Large.` }); recommendations.push({ priority: "medium", title: "Reduce Payload Size", detail: `HTML is ${(htmlSizeBytes / 1024).toFixed(0)}KB. Minify and reduce inline scripts.` }); }

  // Unused CSS (stylesheets count as proxy)
  if (stylesheetCount <= 3) checks.push({ id: "perf-css-count", label: "CSS Files", category: "performance", status: "pass", detail: `${stylesheetCount} stylesheets.` });
  else { checks.push({ id: "perf-css-count", label: "CSS Files", category: "performance", status: "warn", detail: `${stylesheetCount} stylesheets. Consider bundling.` }); recommendations.push({ priority: "low", title: "Reduce CSS Files", detail: `${stylesheetCount} stylesheets. Bundle to reduce requests.` }); }

  // JavaScript files
  if (scriptCount <= 5) checks.push({ id: "perf-js-count", label: "JavaScript Files", category: "performance", status: "pass", detail: `${scriptCount} scripts.` });
  else if (scriptCount <= 15) checks.push({ id: "perf-js-count", label: "JavaScript Files", category: "performance", status: "warn", detail: `${scriptCount} scripts. Consider bundling.` });
  else { checks.push({ id: "perf-js-count", label: "JavaScript Files", category: "performance", status: "fail", detail: `${scriptCount} scripts. Too many.` }); recommendations.push({ priority: "medium", title: "Reduce JavaScript Files", detail: `${scriptCount} scripts. Bundle and tree-shake.` }); }

  // Image delivery (count as proxy)
  if (imgCount <= 10) checks.push({ id: "perf-img-count", label: "Image Count", category: "performance", status: "pass", detail: `${imgCount} images.` });
  else if (imgCount <= 30) checks.push({ id: "perf-img-count", label: "Image Count", category: "performance", status: "warn", detail: `${imgCount} images. Consider lazy loading.` });
  else { checks.push({ id: "perf-img-count", label: "Image Count", category: "performance", status: "fail", detail: `${imgCount} images. Too many.` }); recommendations.push({ priority: "medium", title: "Optimize Images", detail: `${imgCount} images. Use lazy loading and modern formats.` }); }

  // Mobile viewport (performance)
  if (viewport) checks.push({ id: "perf-viewport", label: "Mobile Viewport", category: "performance", status: "pass", detail: "Viewport meta tag present." });
  else { checks.push({ id: "perf-viewport", label: "Mobile Viewport", category: "performance", status: "fail", detail: "Missing viewport meta tag." }); recommendations.push({ priority: "high", title: "Add Viewport Meta Tag", detail: "Without a viewport, mobile rendering is broken." }); }

  // Compression (performance)
  if (pageHeaders["content-encoding"] && ["gzip", "br", "deflate"].includes(pageHeaders["content-encoding"])) checks.push({ id: "perf-compression", label: "Content Compression", category: "performance", status: "pass", detail: `Compressed with ${pageHeaders["content-encoding"]}.` });
  else { checks.push({ id: "perf-compression", label: "Content Compression", category: "performance", status: "warn", detail: "No content encoding detected." }); recommendations.push({ priority: "medium", title: "Enable Compression", detail: "Enable gzip/brotli to reduce transfer size." }); }

  // Cache lifetime - check Cache-Control header
  const cacheControl = pageHeaders["cache-control"] || "";
  if (cacheControl) {
    if (/no-store|no-cache/i.test(cacheControl)) checks.push({ id: "perf-cache", label: "Cache Lifetime", category: "performance", status: "warn", detail: `Cache-Control: ${cacheControl}. Resources not cached.` });
    else if (/max-age=(\d+)/i.test(cacheControl)) {
      const maxAge = parseInt(cacheControl.match(/max-age=(\d+)/i)?.[1] || "0");
      if (maxAge >= 86400) checks.push({ id: "perf-cache", label: "Cache Lifetime", category: "performance", status: "pass", detail: `Cache-Control max-age: ${maxAge}s (${Math.round(maxAge / 3600)}h).` });
      else checks.push({ id: "perf-cache", label: "Cache Lifetime", category: "performance", status: "warn", detail: `Cache-Control max-age: ${maxAge}s. Consider longer cache.` });
    } else checks.push({ id: "perf-cache", label: "Cache Lifetime", category: "performance", status: "info", detail: `Cache-Control: ${cacheControl}` });
  } else { checks.push({ id: "perf-cache", label: "Cache Lifetime", category: "performance", status: "warn", detail: "No Cache-Control header." }); recommendations.push({ priority: "low", title: "Add Cache-Control Header", detail: "Set long cache lifetimes for static assets." }); }

  // Layout shifts - check for images without dimensions (CLS proxy)
  const clsRisk = imgs.filter((i) => i.src && (!i.width || !i.height)).length;
  if (clsRisk === 0) checks.push({ id: "perf-cls", label: "Cumulative Layout Shift", category: "performance", status: "pass", detail: "All images have dimensions. Low CLS risk." });
  else if (clsRisk <= 3) checks.push({ id: "perf-cls", label: "Cumulative Layout Shift", category: "performance", status: "warn", detail: `${clsRisk} images without dimensions. May cause layout shifts.` });
  else { checks.push({ id: "perf-cls", label: "Cumulative Layout Shift", category: "performance", status: "fail", detail: `${clsRisk} images without dimensions. High CLS risk.` }); recommendations.push({ priority: "medium", title: "Reduce CLS", detail: `${clsRisk} images lack dimensions, causing layout shifts.` }); }

  // Font display - check for font-display CSS
  const fontDisplayCss = pageHtml.match(/@font-face[^}]*font-display:\s*(swap|fallback|optional)/gi);
  const fontFaceCount = (pageHtml.match(/@font-face/gi) || []).length;
  if (fontFaceCount === 0) checks.push({ id: "perf-font-display", label: "Font Display", category: "performance", status: "info", detail: "No @font-face declarations found." });
  else if (fontDisplayCss && fontDisplayCss.length >= fontFaceCount) checks.push({ id: "perf-font-display", label: "Font Display", category: "performance", status: "pass", detail: `All ${fontFaceCount} @font-face rules use font-display.` });
  else { checks.push({ id: "perf-font-display", label: "Font Display", category: "performance", status: "warn", detail: `${fontFaceCount - (fontDisplayCss?.length || 0)} of ${fontFaceCount} @font-face rules missing font-display.` }); recommendations.push({ priority: "low", title: "Add font-display", detail: "Add font-display: swap to @font-face to prevent FOIT." }); }

  // Duplicated JavaScript - check for same script src loaded multiple times
  const scriptSrcs = Array.from(doc.querySelectorAll("script[src]")).map((s) => s.getAttribute("src") || "");
  const duplicateScripts = scriptSrcs.filter((src, i) => src && scriptSrcs.indexOf(src) !== i);
  if (duplicateScripts.length === 0) checks.push({ id: "perf-dup-js", label: "Duplicated JavaScript", category: "performance", status: "pass", detail: "No duplicate script sources found." });
  else { checks.push({ id: "perf-dup-js", label: "Duplicated JavaScript", category: "performance", status: "warn", detail: `${duplicateScripts.length} duplicate script sources.` }); recommendations.push({ priority: "low", title: "Remove Duplicate Scripts", detail: `${duplicateScripts.length} scripts loaded more than once.` }); }

  // Legacy JavaScript - check for IE-specific code
  const legacyJs = pageHtml.match(/<!--[^\]]*if\s+(?:gte\s+IE|IE\s)/gi);
  if (!legacyJs || legacyJs.length === 0) checks.push({ id: "perf-legacy-js", label: "Legacy JavaScript", category: "performance", status: "pass", detail: "No IE conditional comments detected." });
  else checks.push({ id: "perf-legacy-js", label: "Legacy JavaScript", category: "performance", status: "info", detail: `${legacyJs.length} IE conditional comments found. Modern browsers ignore these.` });

  // CSS minification - heuristic check
  const styleTags = Array.from(doc.querySelectorAll("style"));
  let unminifiedCss = 0;
  for (const tag of styleTags) {
    const css = tag.textContent || "";
    if (css.length > 200 && /\n\s{2,}/.test(css)) unminifiedCss++;
  }
  if (unminifiedCss === 0) checks.push({ id: "perf-css-min", label: "CSS Minification", category: "performance", status: "pass", detail: "Inline CSS appears minified." });
  else { checks.push({ id: "perf-css-min", label: "CSS Minification", category: "performance", status: "warn", detail: `${unminifiedCss} unminified <style> blocks.` }); recommendations.push({ priority: "low", title: "Minify CSS", detail: `${unminifiedCss} style blocks are not minified.` }); }

  // JavaScript minification - heuristic check
  const inlineScripts = Array.from(doc.querySelectorAll("script:not([src])"));
  let unminifiedJs = 0;
  for (const script of inlineScripts) {
    const js = script.textContent || "";
    if (js.length > 500 && /\n\s{2,}/.test(js)) unminifiedJs++;
  }
  if (unminifiedJs === 0) checks.push({ id: "perf-js-min", label: "JavaScript Minification", category: "performance", status: "pass", detail: "Inline JS appears minified." });
  else { checks.push({ id: "perf-js-min", label: "JavaScript Minification", category: "performance", status: "warn", detail: `${unminifiedJs} unminified inline <script> blocks.` }); recommendations.push({ priority: "low", title: "Minify JavaScript", detail: `${unminifiedJs} inline script blocks are not minified.` }); }

  // Unused CSS heuristic - check for very large inline style blocks
  const largeStyleBlocks = styleTags.filter((tag) => (tag.textContent || "").length > 50000);
  if (largeStyleBlocks.length === 0) checks.push({ id: "perf-unused-css", label: "Unused CSS", category: "performance", status: "pass", detail: "No excessively large inline CSS blocks." });
  else { checks.push({ id: "perf-unused-css", label: "Unused CSS", category: "performance", status: "warn", detail: `${largeStyleBlocks.length} inline style blocks >50KB. May contain unused CSS.` }); recommendations.push({ priority: "low", title: "Remove Unused CSS", detail: `${largeStyleBlocks.length} large style blocks may contain unused rules.` }); }

  // Unused JavaScript heuristic - check for very large inline scripts
  const largeScripts = inlineScripts.filter((script) => (script.textContent || "").length > 100000);
  if (largeScripts.length === 0) checks.push({ id: "perf-unused-js", label: "Unused JavaScript", category: "performance", status: "pass", detail: "No excessively large inline JS blocks." });
  else { checks.push({ id: "perf-unused-js", label: "Unused JavaScript", category: "performance", status: "warn", detail: `${largeScripts.length} inline script blocks >100KB. May contain unused code.` }); recommendations.push({ priority: "medium", title: "Remove Unused JavaScript", detail: `${largeScripts.length} large script blocks may contain dead code.` }); }

  // Image width/height (performance-specific)
  if (imgs.length === 0) checks.push({ id: "perf-img-dims", label: "Image Width/Height", category: "performance", status: "info", detail: "No images found." });
  else if (imgsWithoutDims.length === 0) checks.push({ id: "perf-img-dims", label: "Image Width/Height", category: "performance", status: "pass", detail: `All ${imgs.length} images have width and height.` });
  else { checks.push({ id: "perf-img-dims", label: "Image Width/Height", category: "performance", status: "warn", detail: `${imgsWithoutDims.length} of ${imgs.length} images missing width/height.` }); recommendations.push({ priority: "medium", title: "Add Image Dimensions", detail: `${imgsWithoutDims.length} images lack width/height, causing browser layout recalculations.` }); }

  // Redirects - check if the final URL differs from requested
  // (We can't fully detect redirects in this context, but we check for meta refresh)
  const metaRefresh = doc.querySelector('meta[http-equiv="refresh"]');
  if (metaRefresh) { checks.push({ id: "perf-redirects", label: "Redirects", category: "performance", status: "warn", detail: "Meta refresh redirect detected. Use 301 redirects instead." }); recommendations.push({ priority: "low", title: "Use 301 Redirects", detail: "Meta refresh redirects are slow. Use server-side 301 redirects." }); }
  else checks.push({ id: "perf-redirects", label: "Redirects", category: "performance", status: "pass", detail: "No meta refresh redirects detected." });

  const linkAnalysis: LinkAnalysis = {
    internal: internalLinks.map((l) => ({ href: l.href, text: l.text, rel: l.rel })),
    external: externalLinks.map((l) => ({ href: l.href, text: l.text, rel: l.rel })),
    dofollow: dofollowLinks.map((l) => ({ href: l.href, text: l.text })),
    nofollow: nofollowLinks.map((l) => ({ href: l.href, text: l.text })),
    total: links.length,
  };

  // ===== NEW: Noindex detection =====
  const noindexInfo = detectNoindex(doc, pageHeaders);
  if (!noindexInfo.indexable) {
    checks.push({ id: "noindex", label: "Indexability", category: "technical", status: "fail", detail: noindexInfo.detail });
    recommendations.push({ priority: "high", title: "Remove noindex directive", detail: noindexInfo.detail });
  } else {
    checks.push({ id: "noindex", label: "Indexability", category: "technical", status: "pass", detail: "Page is indexable." });
  }

  // ===== NEW: Google property detection =====
  const googleProps = detectGoogleProperties(pageHtml);

  // Run internal link status checks and www-consistency check in parallel
  const wwwConsistencyPromise = checkWwwConsistency(parsed.origin);
  let internalLinkStatuses: InternalLinkStatus[] = [];
  if (internalLinks.length > 0 && auditDepth !== "basic") {
    internalLinkStatuses = await checkInternalLinkStatuses(
      internalLinks.map((l) => ({ href: l.href, text: l.text })),
      30,
    );
    const brokenLinks = internalLinkStatuses.filter((l) => l.status !== null && l.status >= 400);
    const redirectedLinks = internalLinkStatuses.filter((l) => Boolean(l.redirect));

    if (brokenLinks.length > 0) {
      checks.push({
        id: "broken-links",
        label: "Broken Internal Links",
        category: "technical",
        status: "fail",
        detail: `${brokenLinks.length} broken internal link(s) (HTTP 4xx/5xx). Broken links harm crawl budget and user experience.`,
        value: brokenLinks.map((b) => `${b.status || "ERR"} ${b.href}`).join("\n"),
      });
      recommendations.push({
        priority: "high",
        title: "Fix Broken Internal Links",
        detail: `${brokenLinks.length} broken link(s) found on this page. Repair or redirect broken URLs to avoid 404/500 errors.`,
      });
    } else {
      checks.push({
        id: "broken-links",
        label: "Broken Internal Links",
        category: "technical",
        status: "pass",
        detail: `Verified ${internalLinkStatuses.length} internal links with no broken 404/500 responses.`,
      });
    }

    if (redirectedLinks.length > 0) {
      checks.push({
        id: "redirected-internal-links",
        label: "Redirected Internal Links",
        category: "technical",
        status: "warn",
        detail: `${redirectedLinks.length} internal link(s) point to redirecting URLs instead of the final destination.`,
        value: redirectedLinks.slice(0, 5).map((r) => `${r.href} -> ${r.redirect}`).join("\n"),
      });
      recommendations.push({
        priority: "low",
        title: "Update Redirected Internal Links",
        detail: `${redirectedLinks.length} internal links trigger redirects. Update href values to point directly to final canonical URLs.`,
      });
    } else if (internalLinkStatuses.length > 0) {
      checks.push({
        id: "redirected-internal-links",
        label: "Redirected Internal Links",
        category: "technical",
        status: "pass",
        detail: `Checked internal links resolve directly without unnecessary redirect hops.`,
      });
    }
  } else if (auditDepth !== "basic") {
    checks.push({
      id: "broken-links",
      label: "Broken Internal Links",
      category: "technical",
      status: "pass",
      detail: "No internal links found on this page.",
    });
  }

  // ===== Readability & Content Depth Analysis =====
  const readability = calculateReadability(text);
  if (readability.score >= 50) {
    checks.push({
      id: "readability",
      label: "Content Readability",
      category: "on-page",
      status: "pass",
      detail: `Flesch Reading Ease: ${readability.score}/100 (${readability.grade}). Est. reading time: ~${readability.readingTimeMinutes} min.`,
    });
  } else {
    checks.push({
      id: "readability",
      label: "Content Readability",
      category: "on-page",
      status: "warn",
      detail: `Flesch Reading Ease: ${readability.score}/100 (${readability.grade}). Content may be difficult for general visitors to scan.`,
    });
    recommendations.push({
      priority: "medium",
      title: "Improve Content Readability",
      detail: `Readability score is ${readability.score}/100 (${readability.grade}). Break long paragraphs and use simpler vocabulary.`,
    });
  }

  // ===== Mixed Content Detection (Insecure Assets on HTTPS) =====
  if (parsed.protocol === "https:") {
    const insecureImgs = imgs.filter((i) => i.src.startsWith("http://"));
    const insecureScripts = Array.from(doc.querySelectorAll('script[src^="http://"]')).map((s) => s.getAttribute("src") || "");
    const insecureStyles = Array.from(doc.querySelectorAll('link[rel="stylesheet"][href^="http://"]')).map((l) => l.getAttribute("href") || "");
    const insecureTotal = insecureImgs.length + insecureScripts.length + insecureStyles.length;

    if (insecureTotal > 0) {
      checks.push({
        id: "bp-mixed-content",
        label: "Mixed Content (Insecure Assets)",
        category: "best-practices",
        status: "fail",
        detail: `${insecureTotal} insecure HTTP asset(s) loaded on an HTTPS page. Modern browsers block active mixed content.`,
        value: [...insecureImgs.map((i) => i.src), ...insecureScripts, ...insecureStyles].slice(0, 5).join("\n"),
      });
      recommendations.push({
        priority: "high",
        title: "Eliminate Insecure Mixed Content",
        detail: `${insecureTotal} assets are requested over insecure http://. Update all asset URLs to https://.`,
      });
    } else {
      checks.push({
        id: "bp-mixed-content",
        label: "Mixed Content (Insecure Assets)",
        category: "best-practices",
        status: "pass",
        detail: "No insecure HTTP assets loaded on this HTTPS page.",
      });
    }
  }

  // ===== Render-Blocking Scripts in Head =====
  const renderBlockingScripts = Array.from(doc.querySelectorAll('head > script[src]:not([defer]):not([async]):not([type="module"])')).map((s) => s.getAttribute("src") || "");
  if (renderBlockingScripts.length > 0) {
    checks.push({
      id: "perf-render-blocking",
      label: "Render-Blocking Scripts",
      category: "performance",
      status: "warn",
      detail: `${renderBlockingScripts.length} render-blocking script(s) in <head> without defer or async attributes.`,
      value: renderBlockingScripts.slice(0, 5).join("\n"),
    });
    recommendations.push({
      priority: "medium",
      title: "Defer Render-Blocking JavaScript",
      detail: `${renderBlockingScripts.length} script(s) block parsing. Add 'defer' or 'async' to improve LCP/FCP.`,
    });
  } else {
    checks.push({
      id: "perf-render-blocking",
      label: "Render-Blocking Scripts",
      category: "performance",
      status: "pass",
      detail: "No render-blocking scripts detected in HTML <head>.",
    });
  }

  // ===== DOM Tree Depth & Node Count =====
  const totalDomNodes = doc.querySelectorAll("*").length;
  if (totalDomNodes > 1500) {
    checks.push({
      id: "perf-dom-size",
      label: "DOM Size & Node Depth",
      category: "performance",
      status: "warn",
      detail: `Excessive DOM size: ${totalDomNodes} elements (Google recommends < 1,500).`,
    });
  } else {
    checks.push({
      id: "perf-dom-size",
      label: "DOM Size & Node Depth",
      category: "performance",
      status: "pass",
      detail: `Optimal DOM tree size (${totalDomNodes} elements, well within the 1,500 threshold).`,
    });
  }

  // ===== URL Structure, Crawl Depth, Breadcrumbs, Pagination & WWW Consistency =====
  const pathSegments = parsed.pathname.split("/").filter(Boolean);
  const pathDepth = pathSegments.length;
  const hasUppercase = /[A-Z]/.test(parsed.pathname);
  const hasUnderscores = parsed.pathname.includes("_");
  const hasQueryParams = Boolean(parsed.search && parsed.search.length > 1);
  const hasBreadcrumbs =
    schemaTypes.some((s) => s.type.toLowerCase().includes("breadcrumb")) ||
    Boolean(doc.querySelector('nav[aria-label*="breadcrumb" i], [class*="breadcrumb" i], [itemtype*="BreadcrumbList"]'));
  const hasPagination =
    Boolean(doc.querySelector('link[rel="next"], link[rel="prev"]')) ||
    links.some((l) => /([?&]page=|\/page\/\d+)/i.test(l.href));

  if (hasUppercase || hasUnderscores || hasQueryParams) {
    const urlIssues = [
      hasUppercase && "uppercase characters",
      hasUnderscores && "underscores instead of hyphens",
      hasQueryParams && "query parameters",
    ].filter(Boolean).join(", ");
    checks.push({
      id: "url-structure",
      label: "URL Structure & Hygiene",
      category: "technical",
      status: "warn",
      detail: `URL path contains ${urlIssues} (${parsed.pathname}${parsed.search}). Use clean lowercase hyphenated URLs.`,
      value: targetUrl,
    });
  } else {
    checks.push({
      id: "url-structure",
      label: "URL Structure & Hygiene",
      category: "technical",
      status: "pass",
      detail: `Clean, lowercase, hyphen-friendly URL structure (${parsed.pathname || "/"}).`,
    });
  }

  if (pathDepth > 3) {
    checks.push({
      id: "crawl-depth",
      label: "URL & Crawl Depth",
      category: "technical",
      status: "warn",
      detail: `Page sits ${pathDepth} folder levels deep (${parsed.pathname}). Keep important pages within 3 levels of the homepage.`,
      value: String(pathDepth),
    });
  } else {
    checks.push({
      id: "crawl-depth",
      label: "URL & Crawl Depth",
      category: "technical",
      status: "pass",
      detail: `Shallow URL depth (${pathDepth} folder level${pathDepth === 1 ? "" : "s"}).`,
    });
  }

  if (hasBreadcrumbs) {
    checks.push({ id: "breadcrumbs", label: "Breadcrumb Navigation", category: "technical", status: "pass", detail: "Breadcrumb navigation or BreadcrumbList schema detected." });
  } else {
    checks.push({ id: "breadcrumbs", label: "Breadcrumb Navigation", category: "technical", status: "info", detail: "No breadcrumb navigation or BreadcrumbList schema detected on this URL." });
  }

  const wwwConsistency = await wwwConsistencyPromise;
  if (wwwConsistency.checked) {
    checks.push({
      id: "www-consistency",
      label: "WWW vs Non-WWW Consistency",
      category: "technical",
      status: wwwConsistency.consistent ? "pass" : "warn",
      detail: wwwConsistency.detail,
    });
    if (!wwwConsistency.consistent) {
      recommendations.push({
        priority: "high",
        title: "Consolidate WWW and Non-WWW Domains",
        detail: `${wwwConsistency.detail} Configure a permanent 301 redirect to a single canonical host.`,
      });
    }
  }

  // ===== NEW: Schema validation =====
  const schemaValidationResults = schemaTypes.map((s) => validateSchema(s));
  const invalidSchemas = schemaValidationResults.filter((sv) => !sv.valid || sv.errors.length > 0 || sv.warnings.length > 0);
  if (schemaTypes.length > 0) {
    if (invalidSchemas.length > 0) {
      const schemaIssueText = invalidSchemas
        .map((sv) => `${sv.type}: ${[...sv.errors, ...sv.warnings].join("; ")}`)
        .join(" | ");
      checks.push({
        id: "schema-validation",
        label: "Schema Markup Validation",
        category: "technical",
        status: invalidSchemas.some((sv) => !sv.valid || sv.errors.length > 0) ? "fail" : "warn",
        detail: `${invalidSchemas.length} schema block(s) have validation issues: ${schemaIssueText}`,
        value: schemaIssueText,
      });
    } else {
      checks.push({
        id: "schema-validation",
        label: "Schema Markup Validation",
        category: "technical",
        status: "pass",
        detail: `All ${schemaTypes.length} structured data block(s) passed required field validation.`,
      });
    }
  }

  const urlStructure = { pathDepth, hasUppercase, hasUnderscores, hasQueryParams, hasBreadcrumbs, hasPagination };

  // ===== NEW: Content recommendations (deterministic, no AI) =====
  const contentRecs = generateContentRecommendations(title, description, h1s, keywords, text);

  // ===== NEW: Keyword metrics from Google Ads (staging mode only) =====
  let keywordMetrics: KeywordMetric[] = [];
  if (staging && keywords.length > 0) {
    keywordMetrics = await fetchKeywordMetrics(keywords.slice(0, 5).map((k) => k.keyword));
  }

  // ===== DUPLICATE CONTENT DETECTION (SEMrush/Ahrefs/Screaming Frog style) =====
  const duplicateContentIssues: string[] = [];

  // 1. Title vs H1 duplication
  if (title && h1s.length > 0) {
    const normalizedTitle = title.toLowerCase().trim();
    const normalizedH1 = h1s[0].toLowerCase().trim();
    if (normalizedTitle === normalizedH1) {
      duplicateContentIssues.push("Title tag and H1 are identical - search engines may see this as duplicate.");
    }
  }

  // 2. Meta description vs first paragraph duplication
  if (description && text) {
    const firstParagraph = text.slice(0, 300).toLowerCase().trim();
    const normalizedDesc = description.toLowerCase().trim();
    if (firstParagraph.includes(normalizedDesc) && normalizedDesc.length > 50) {
      duplicateContentIssues.push("Meta description is copied from page content - write a unique description.");
    }
  }

  // 3. Repeated content blocks within the page
  const paragraphs = text.split(/\n{2,}/).map((p) => p.trim()).filter((p) => p.length > 100);
  const seenParagraphs = new Map<string, number>();
  for (const p of paragraphs) {
    const key = p.toLowerCase().slice(0, 150);
    seenParagraphs.set(key, (seenParagraphs.get(key) || 0) + 1);
  }
  const repeatedBlocks = [...seenParagraphs.entries()].filter(([, count]) => count > 1);
  if (repeatedBlocks.length > 0) {
    duplicateContentIssues.push(`${repeatedBlocks.length} repeated content block(s) found on this page.`);
  }

  // 4. Thin content check
  if (words > 0 && words < 50) {
    duplicateContentIssues.push("Very thin content detected - pages with minimal text are often flagged as low-quality.");
  }

  // 5. Boilerplate ratio check (nav/footer content vs main content)
  const mainContent = doc.querySelector("main, [role='main'], article")?.textContent?.trim() || "";
  if (mainContent && text) {
    const mainWords = mainContent.split(/\s+/).length;
    const totalWords = text.split(/\s+/).length;
    if (totalWords > 0) {
      const boilerplateRatio = 1 - (mainWords / totalWords);
      if (boilerplateRatio > 0.6) {
        duplicateContentIssues.push(`High boilerplate ratio (${Math.round(boilerplateRatio * 100)}%) - most content is from navigation/footer, not unique body content.`);
      }
    }
  }

  // 6. Check for duplicate meta tags
  const metaDescriptions = Array.from(doc.querySelectorAll('meta[name="description"]'));
  if (metaDescriptions.length > 1) {
    duplicateContentIssues.push(`${metaDescriptions.length} meta description tags found - only one is valid.`);
    checks.push({
      id: "duplicate-meta-description",
      label: "Duplicate Meta Descriptions",
      category: "on-page",
      status: "warn",
      detail: `${metaDescriptions.length} meta description tags detected on this page. Search engines only use one.`,
      value: metaDescriptions.map((m) => m.getAttribute("content") || "").join("\n"),
    });
    recommendations.push({
      priority: "medium",
      title: "Remove Duplicate Meta Descriptions",
      detail: `${metaDescriptions.length} meta descriptions found. Keep only one unique meta description.`,
    });
  } else {
    checks.push({
      id: "duplicate-meta-description",
      label: "Duplicate Meta Descriptions",
      category: "on-page",
      status: "pass",
      detail: "No duplicate meta description tags detected on this page.",
    });
  }

  const canonicalLinks = Array.from(doc.querySelectorAll('link[rel="canonical"]'));
  if (canonicalLinks.length > 1) {
    duplicateContentIssues.push(`${canonicalLinks.length} canonical tags found - only one is valid.`);
    checks.push({
      id: "duplicate-canonical",
      label: "Multiple Canonical Tags",
      category: "technical",
      status: "fail",
      detail: `${canonicalLinks.length} canonical tags found on this page. Multiple canonical tags cause search engines to ignore all canonical declarations.`,
      value: canonicalLinks.map((l) => l.getAttribute("href") || "").join("\n"),
    });
    recommendations.push({
      priority: "high",
      title: "Remove Duplicate Canonical Tags",
      detail: `${canonicalLinks.length} canonical tags detected. Ensure only one canonical tag is defined.`,
    });
  } else {
    checks.push({
      id: "duplicate-canonical",
      label: "Multiple Canonical Tags",
      category: "technical",
      status: "pass",
      detail: "No duplicate canonical tags detected on this page.",
    });
  }

  // 7. Duplicate H1 tags (same text appearing on multiple H1s on this page)
  const h1Counts = new Map<string, number>();
  for (const h of h1s) {
    const key = h.toLowerCase().trim();
    if (!key) continue;
    h1Counts.set(key, (h1Counts.get(key) || 0) + 1);
  }
  const dupH1s = [...h1Counts.entries()].filter(([, c]) => c > 1);
  if (dupH1s.length > 0) {
    duplicateContentIssues.push(`Duplicate H1 tags: ${dupH1s.map(([t, c]) => `"${t.slice(0, 50)}" (${c}x)`).join(", ")}.`);
    checks.push({
      id: "duplicate-h1",
      label: "Duplicate H1 Headings",
      category: "on-page",
      status: "warn",
      detail: `Identical H1 text repeated ${dupH1s.map(([t, c]) => `"${t.slice(0, 40)}" (${c}x)`).join(", ")}. Keep one primary H1 per page.`,
    });
    recommendations.push({
      priority: "medium",
      title: "Remove Duplicate H1 Headings",
      detail: `Identical H1 text repeated on this page. Keep one unique primary H1 and demote or remove duplicates.`,
    });
  } else {
    checks.push({
      id: "duplicate-h1",
      label: "Duplicate H1 Headings",
      category: "on-page",
      status: "pass",
      detail: "No duplicate H1 headings found on this page.",
    });
  }

  // Informational note when <title> and primary <h1> are identical (not a duplicate-h1 error)
  if (title && h1s.length > 0 && title.toLowerCase().trim() === h1s[0].toLowerCase().trim()) {
    checks.push({
      id: "title-same-as-h1",
      label: "Title Same as H1",
      category: "on-page",
      status: "info",
      detail: "<title> and primary <h1> are identical. Differentiating them can target broader keyword variants.",
      value: h1s[0],
    });
  }

  // 8. Duplicate H2 tags (same text appearing on multiple H2s)
  const h2Counts = new Map<string, number>();
  for (const h of h2s) {
    const key = h.toLowerCase().trim();
    h2Counts.set(key, (h2Counts.get(key) || 0) + 1);
  }
  const dupH2s = [...h2Counts.entries()].filter(([, c]) => c > 1);
  if (dupH2s.length > 0) {
    duplicateContentIssues.push(`Duplicate H2 tags: ${dupH2s.map(([t, c]) => `"${t.slice(0, 50)}" (${c}x)`).join(", ")}.`);
  }

  // 9. Duplicate title tag (multiple <title> tags)
  const titleTags = Array.from(doc.querySelectorAll("title"));
  if (titleTags.length > 1) {
    duplicateContentIssues.push(`${titleTags.length} <title> tags found - only one is valid.`);
    checks.push({
      id: "duplicate-title",
      label: "Duplicate Title Tags",
      category: "on-page",
      status: "fail",
      detail: `${titleTags.length} <title> tags detected on this page. Search engines require exactly one unique title tag.`,
      value: titleTags.map((t) => t.textContent?.trim() || "").join("\n"),
    });
    recommendations.push({
      priority: "high",
      title: "Remove Duplicate Title Tags",
      detail: `${titleTags.length} <title> tags found. Remove extra title tags so only one primary title defines this page.`,
    });
  } else {
    checks.push({
      id: "duplicate-title",
      label: "Duplicate Title Tags",
      category: "on-page",
      status: "pass",
      detail: "Single unique <title> tag declared on this page.",
    });
  }

  // 10. Duplicate meta descriptions (same content)
  if (metaDescriptions.length >= 2) {
    const descValues = metaDescriptions.map((m) => (m.getAttribute("content") || "").toLowerCase().trim()).filter(Boolean);
    const descCounts = new Map<string, number>();
    for (const d of descValues) descCounts.set(d, (descCounts.get(d) || 0) + 1);
    const dupDescs = [...descCounts.entries()].filter(([, c]) => c > 1);
    if (dupDescs.length > 0) {
      duplicateContentIssues.push(`Duplicate meta description content: ${dupDescs.map(([t]) => `"${t.slice(0, 50)}"`).join(", ")}.`);
    }
  }

  if (duplicateContentIssues.length === 0) {
    checks.push({ id: "duplicate-content", label: "Duplicate Content", category: "on-page", status: "pass", detail: "No duplicate content issues detected on this page." });
  } else {
    checks.push({ id: "duplicate-content", label: "Duplicate Content", category: "on-page", status: "warn", detail: duplicateContentIssues.join(" ") });
    recommendations.push({ priority: "high", title: "Fix Duplicate Content Issues", detail: duplicateContentIssues.join(" ") });
  }

  // ===== FILTER CHECKS BY AUDIT DEPTH =====
  const BASIC_CHECK_IDS = new Set([
    "title", "meta-description", "h1", "h1-missing", "h1-empty", "h1-multiple", "headings", "content-length", "img-alt",
    "canonical", "internal-links", "https", "status", "viewport",
    "robots-txt", "sitemap", "structured-data", "html-lang", "noindex",
    "robots-meta", "duplicate-title", "duplicate-meta-description", "duplicate-canonical", "duplicate-h1",
  ]);

  const STANDARD_CHECK_IDS = new Set([
    ...BASIC_CHECK_IDS,
    "hreflang", "open-graph", "twitter-cards", "keyword-density",
    "external-links", "dofollow-links", "nofollow-links", "external-nofollow", "internal-nofollow-trap",
    "anchor-text", "charset", "sitemap-in-robots", "security-headers", "compression",
    "favicon", "response-time", "html-size", "duplicate-content",
    "author-publisher", "broken-links", "redirect-chain", "redirected-internal-links",
    "url-structure", "crawl-depth", "breadcrumbs", "www-consistency", "schema-validation",
    "perf-cls", "perf-img-dims", "perf-render-blocking", "perf-dom-size", "perf-cache",
    "perf-unused-js", "perf-css-count", "perf-js-count", "perf-img-count", "perf-font-display",
    "bp-https-redirect", "bp-hsts", "bp-csp", "bp-clickjacking", "bp-mixed-content",
    "a11y-touch-target", "a11y-heading-structure", "readability",
  ]);

  let filteredChecks = checks;
  if (auditDepth === "basic") {
    filteredChecks = checks.filter((c) => BASIC_CHECK_IDS.has(c.id));
  } else if (auditDepth === "standard") {
    filteredChecks = checks.filter((c) => STANDARD_CHECK_IDS.has(c.id));
  }
  // deep = all checks (no filtering)

  // ===== SCORE (recalculate based on filtered checks) =====
  const weights: Record<string, number> = { pass: 0, info: 0, warn: -3, fail: -8 };
  let deduction = 0;
  for (const c of filteredChecks) deduction += weights[c.status] || 0;
  deduction = Math.min(Math.abs(deduction), 100);
  const score = Math.max(0, 100 - deduction);

  // Per-category scores
  const cats = ["on-page", "off-page", "technical", "accessibility", "best-practices", "performance"];
  const categoryScores: CategoryScore[] = cats.map((cat) => {
    const catChecks = filteredChecks.filter((c) => c.category === cat);
    let catDeduction = 0;
    for (const c of catChecks) catDeduction += weights[c.status] || 0;
    return {
      category: cat,
      score: Math.max(0, 100 - Math.min(Math.abs(catDeduction), 100)),
      pass: catChecks.filter((c) => c.status === "pass").length,
      warn: catChecks.filter((c) => c.status === "warn").length,
      fail: catChecks.filter((c) => c.status === "fail").length,
      info: catChecks.filter((c) => c.status === "info").length,
    };
  });

  // Platform / CMS Detection (Item 8)
  const rawHeadersStr = JSON.stringify(pageHeaders || {}).toLowerCase();
  const lowerHtmlForCms = pageHtml.toLowerCase();
  let detectedPlatform = "Custom";
  if (lowerHtmlForCms.includes("wp-content") || lowerHtmlForCms.includes("wp-includes") || rawHeadersStr.includes("wordpress")) {
    detectedPlatform = "WordPress";
  } else if (lowerHtmlForCms.includes("cdn.shopify.com") || lowerHtmlForCms.includes("shopify-payment")) {
    detectedPlatform = "Shopify";
  } else if (lowerHtmlForCms.includes("static.wixstatic.com") || lowerHtmlForCms.includes("wix.com")) {
    detectedPlatform = "Wix";
  } else if (lowerHtmlForCms.includes("static1.squarespace.com") || lowerHtmlForCms.includes("squarespace.com")) {
    detectedPlatform = "Squarespace";
  } else if (lowerHtmlForCms.includes("__next") || lowerHtmlForCms.includes("/_next/")) {
    detectedPlatform = "Next.js";
  }

  return {
    url: targetUrl,
    score, title, description, canonicalUrl: canonical, platform: detectedPlatform, checks: filteredChecks, categoryScores, robotsContent, sitemapContent, sitemapUrl,
    headers: pageHeaders,
    socialPreview: { ogTitle, ogDescription, ogImage, twitterCard, twitterTitle, twitterDescription, twitterImage },
    links: bodyLinks.slice(0, 100),
    headings: headings.slice(0, 50),
    images: imgs.slice(0, 50),
    keywords, schema: schemaTypes, pageSpeed, linkAnalysis,
    hasTOC, hasFAQ, hasInfographic, recommendations,
    noindex: noindexInfo,
    googleProperties: googleProps,
    internalLinkStatuses,
    schemaValidation: schemaValidationResults,
    contentRecommendations: contentRecs,
    keywordMetrics,
    redirectChain: fetchedRedirectChain,
    urlStructure,
    wwwConsistency,
    sfData: {
      statusCode: pageStatus,
      contentType: pageHeaders["content-type"] || "text/html",
      indexability: sfResult.indexability,
      indexabilityStatus: sfResult.indexabilityStatus,
      titlePx: sfResult.titlePx,
      descriptionPx: sfResult.descriptionPx,
      metaKeywords: sfResult.metaKeywords,
      canonicalType: sfResult.canonicalType,
      directives: sfResult.directives,
      wordCount: sfResult.wordCount,
      textRatio: sfResult.textRatio,
      contentHash: sfResult.contentHash,
      simhashHex: sfResult.simhashHex,
      fleschScore: sfResult.fleschScore,
      isSoft404: sfResult.isSoft404,
      hasLoremIpsum: sfResult.hasLoremIpsum,
      isSpaShell: sfResult.isSpaShell,
      crawlDepth: 0,
      inlinksCount: 0,
      uniqueInlinksCount: 0,
      outlinksCount: sfOutlinkEdges.filter((e) => e.isInternal).length,
      uniqueOutlinksCount: new Set(sfOutlinkEdges.filter((e) => e.isInternal).map((e) => e.targetUrl)).size,
      externalOutlinksCount: sfOutlinkEdges.filter((e) => !e.isInternal).length,
      linkScore: 100,
      closestSimilarityMatch: null,
      nearDuplicatesCount: 0,
      lastModified: pageHeaders["last-modified"] || null,
      redirectUrl: fetchedRedirectChain.length > 1 ? finalResolvedUrl : null,
      redirectType:
        fetchedRedirectChain.length > 1
          ? pageStatus === 301 || pageStatus === 308
            ? "permanent"
            : "temporary"
          : "none",
      crawlTimestamp: new Date().toISOString(),
      hreflangs: sfResult.hreflangs,
      pagination: sfResult.pagination,
      imageDetails: sfResult.imageDetails.slice(0, 200),
      backgroundImages: sfResult.backgroundImages.slice(0, 50),
      customExtractions: sfResult.customExtractions,
      customSearchMatches: sfResult.customSearchMatches,
      ctaLabels: sfResult.ctaLabels,
      sfIssues: sfResult.sfIssues,
      linksTruncated: fullAllLinks.length > 5000,
    },
    _sfLinks: sfOutlinkEdges,
  };
}


export async function handleSeoAudit(body: Record<string, unknown>) {
  // Support both single URL and batch array of URLs
  const rawUrls: string[] = Array.isArray(body.urls)
    ? (body.urls as unknown[]).map(String).filter((u) => u.trim().length > 0)
    : (typeof body.url === "string" && body.url.trim().length > 0 ? [body.url.trim()] : []);

  if (rawUrls.length === 0) {
    throw new Error("No URL provided for SEO audit.");
  }

  const auditDepth: string = typeof body.auditDepth === "string" ? body.auditDepth : "deep";
  const mode: string = typeof body.mode === "string" ? body.mode : (rawUrls.length > 1 ? "multiple" : "single");
  const customExtractionRules = Array.isArray(body.customExtractionRules)
    ? (body.customExtractionRules as CustomExtractionRule[])
    : undefined;
  const customSearchRules = Array.isArray(body.customSearchRules)
    ? (body.customSearchRules as CustomSearchRule[])
    : undefined;
  const timeBudgetMs = typeof body.timeBudgetMs === "number" && body.timeBudgetMs > 5000
    ? body.timeBudgetMs
    : 315_000; // Leave ~45s buffer inside 360s Vercel maxDuration

  // Multi-URL batch handling with concurrent worker pool (concurrency: 24)
  if (rawUrls.length > 1 || (Array.isArray(body.urls) && mode === "multiple")) {
    // Pre-warm origin metadata cache once so 24 workers don't stampede robots.txt/sitemap.xml
    try {
      await getOriginMetadata(new URL(normalizeUrl(rawUrls[0])).origin);
    } catch { /* ignore */ }

    const BATCH_CONCURRENCY = 24;
    const batchStartTime = Date.now();
    const results: AuditResult[] = [];
    let nextIdx = 0;
    let rootError: unknown = null;
    let budgetReached = false;

    const worker = async () => {
      while (nextIdx < rawUrls.length) {
        if (Date.now() - batchStartTime >= timeBudgetMs) {
          budgetReached = true;
          break;
        }
        const i = nextIdx++;
        const target = rawUrls[i];
        try {
          const res = await runWithCrawlLimits(target, () =>
            handleSeoAudit({
              url: target,
              mode: "single",
              auditDepth,
              bypassCache: body.bypassCache,
              customExtractionRules,
              customSearchRules,
            })
          );
          results.push(res as AuditResult);
        } catch (err) {
          if (i === 0 || (err as { nonAuditableReason?: string })?.nonAuditableReason) {
            rootError = err;
          }
          console.warn(`Batch worker failed for ${target}:`, err);
        }
      }
    };

    const workers = Array.from({ length: Math.min(BATCH_CONCURRENCY, rawUrls.length) }, () => worker());
    await Promise.all(workers);

    if (results.length === 0 && rootError) {
      throw rootError;
    }
    if ((rootError as { nonAuditableReason?: string })?.nonAuditableReason && (!results[0] || results[0].url !== rawUrls[0])) {
      throw rootError;
    }

    // Cross-page duplicate & missing analysis
    const titleMap = new Map<string, string[]>();
    const descMap = new Map<string, string[]>();
    const h1Map = new Map<string, string[]>();

    for (const r of results) {
      const pageUrl = r.url || "";
      if (r.title && r.title.trim()) {
        const key = r.title.trim().toLowerCase();
        if (!titleMap.has(key)) titleMap.set(key, []);
        titleMap.get(key)!.push(pageUrl);
      }
      if (r.description && r.description.trim()) {
        const key = r.description.trim().toLowerCase();
        if (!descMap.has(key)) descMap.set(key, []);
        descMap.get(key)!.push(pageUrl);
      }
      const firstH1 = r.headings?.find((h) => h.level === 1)?.text?.trim();
      if (firstH1) {
        const key = firstH1.toLowerCase();
        if (!h1Map.has(key)) h1Map.set(key, []);
        h1Map.get(key)!.push(pageUrl);
      }
    }

    // Flag cross-page duplicates on individual page results
    for (const r of results) {
      const pageUrl = r.url || "";
      if (r.title && r.title.trim()) {
        const matched = titleMap.get(r.title.trim().toLowerCase()) || [];
        if (matched.length > 1) {
          const checkIdx = r.checks.findIndex((c) => c.id === "duplicate-title");
          const otherUrls = matched.filter((u) => u !== pageUrl);
          const dupCheck: CheckResult = {
            id: "duplicate-title",
            label: "Duplicate Title Tags",
            category: "on-page",
            status: "fail",
            detail: `Title "${r.title}" is duplicated on ${matched.length} pages (${otherUrls.slice(0, 3).join(", ")}).`,
            value: matched.join("\n"),
          };
          if (checkIdx >= 0) r.checks[checkIdx] = dupCheck;
          else r.checks.push(dupCheck);
        }
      }
      if (r.description && r.description.trim()) {
        const matched = descMap.get(r.description.trim().toLowerCase()) || [];
        if (matched.length > 1) {
          const checkIdx = r.checks.findIndex((c) => c.id === "duplicate-meta-description");
          const dupCheck: CheckResult = {
            id: "duplicate-meta-description",
            label: "Duplicate Meta Descriptions",
            category: "on-page",
            status: "warn",
            detail: `Meta description is duplicated across ${matched.length} pages on this site.`,
            value: matched.join("\n"),
          };
          if (checkIdx >= 0) r.checks[checkIdx] = dupCheck;
          else r.checks.push(dupCheck);
        }
      }
      const firstH1 = r.headings?.find((h) => h.level === 1)?.text?.trim();
      if (firstH1) {
        const matched = h1Map.get(firstH1.toLowerCase()) || [];
        if (matched.length > 1) {
          const checkIdx = r.checks.findIndex((c) => c.id === "duplicate-h1");
          const dupCheck: CheckResult = {
            id: "duplicate-h1",
            label: "Duplicate H1 Headings",
            category: "on-page",
            status: "warn",
            detail: `H1 heading "${firstH1}" is duplicated across ${matched.length} pages on this site.`,
            value: matched.join("\n"),
          };
          if (checkIdx >= 0) r.checks[checkIdx] = dupCheck;
          else r.checks.push(dupCheck);
        }
      }
    }

    // Link analysis metrics across batch
    let pagesWithoutInternalLinks = 0;
    let pagesWithoutExternalLinks = 0;
    let totalInternalLinks = 0;
    let totalExternalLinks = 0;
    let totalDofollowLinks = 0;
    let totalNofollowLinks = 0;
    let externalLinksWithoutNofollow = 0;
    let internalLinksWithNofollow = 0;

    for (const r of results) {
      const internalCount = r.linkAnalysis?.internal?.length ?? 0;
      const externalCount = r.linkAnalysis?.external?.length ?? 0;
      const dofollowCount = r.linkAnalysis?.dofollow?.length ?? 0;
      const nofollowCount = r.linkAnalysis?.nofollow?.length ?? 0;

      totalInternalLinks += internalCount;
      totalExternalLinks += externalCount;
      totalDofollowLinks += dofollowCount;
      totalNofollowLinks += nofollowCount;

      if (internalCount === 0) {
        pagesWithoutInternalLinks++;
        r.checks.push({
          id: "orphan-page-no-internal",
          label: "Internal Navigation Links",
          category: "off-page",
          status: "fail",
          detail: "0 internal links found on this page. It is an orphan or dead-end URL.",
        });
      }

      if (externalCount === 0) {
        pagesWithoutExternalLinks++;
      } else {
        const extWithoutNofollow = (r.linkAnalysis?.external || []).filter(
          (l) => !l.rel.includes("nofollow") && !l.rel.includes("sponsored") && !l.rel.includes("ugc")
        );
        if (extWithoutNofollow.length > 0) {
          externalLinksWithoutNofollow += extWithoutNofollow.length;
        }
      }

      const intWithNofollow = (r.linkAnalysis?.internal || []).filter((l) => l.rel.includes("nofollow"));
      if (intWithNofollow.length > 0) {
        internalLinksWithNofollow += intWithNofollow.length;
      }
    }

    // Track contextual inbound internal links across audited batch URLs
    const normPath = (u: string): string => {
      try {
        const p = new URL(u);
        return `${normalizeHostname(p.hostname)}${p.pathname.replace(/\/+$/, "") || "/"}`;
      } catch {
        return u.toLowerCase();
      }
    };
    const inboundLinkCounts = new Map<string, number>();
    for (const r of results) {
      const srcKey = normPath(r.url || "");
      for (const l of r.linkAnalysis?.internal || []) {
        const destKey = normPath(l.href);
        if (destKey !== srcKey) {
          inboundLinkCounts.set(destKey, (inboundLinkCounts.get(destKey) || 0) + 1);
        }
      }
    }
    const orphanInboundUrls: string[] = [];
    if (results.length >= 3) {
      for (let i = 1; i < results.length; i++) {
        const r = results[i];
        const key = normPath(r.url || "");
        if ((inboundLinkCounts.get(key) || 0) === 0 && r.url) {
          orphanInboundUrls.push(r.url);
          r.checks.push({
            id: "orphan-page-no-inbound",
            label: "Orphan Page (No Contextual Inbound Links)",
            category: "off-page",
            status: "warn",
            detail: "0 contextual internal links from other audited pages point to this URL.",
          });
        }
      }
    }

    const validScores = results.map((r) => r.score).filter((s) => typeof s === "number");
    const avgScore = validScores.length > 0 ? Math.round(validScores.reduce((a, b) => a + b, 0) / validScores.length) : 0;

    const duplicatesSummary = {
      duplicateTitles: [...titleMap.entries()].filter(([, u]) => u.length > 1).map(([title, urls]) => ({ title, count: urls.length, urls })),
      duplicateDescriptions: [...descMap.entries()].filter(([, u]) => u.length > 1).map(([description, urls]) => ({ description, count: urls.length, urls })),
      duplicateH1s: [...h1Map.entries()].filter(([, u]) => u.length > 1).map(([h1, urls]) => ({ h1, count: urls.length, urls })),
      pagesWithoutInternalLinks,
      pagesWithoutExternalLinks,
      externalLinksWithoutNofollow,
      internalLinksWithNofollow,
      totalInternalLinks,
      totalExternalLinks,
      totalDofollowLinks,
      totalNofollowLinks,
      orphanInboundUrls,
    };

    // Run Screaming Frog Page Graph Aggregation (PageRank, BFS crawl depth, near-duplicates, hreflang reciprocity, canonical targets)
    const graphNodes: PageGraphNode[] = results.map((r) => {
      const sf = (r.sfData || {}) as Record<string, unknown>;
      const srcUrl = r.url || rawUrls[0];
      const normUrl = normalizeCrawlUrl(srcUrl);
      const rawEdges = r._sfLinks || [];
      const outlinks: LinkEdge[] = rawEdges.map((e) => ({
        sourceUrl: normUrl,
        targetUrl: e.targetUrl,
        anchorText: e.anchorText,
        rel: e.rel,
        isInternal: e.isInternal,
        position: "body",
      }));
      const simHex = typeof sf.simhashHex === "string" && sf.simhashHex ? BigInt(`0x${sf.simhashHex}`) : 0n;
      return {
        normalizedUrl: normUrl,
        url: srcUrl,
        statusCode: typeof sf.statusCode === "number" ? sf.statusCode : 200,
        contentType: typeof sf.contentType === "string" ? sf.contentType : "text/html",
        indexability: (sf.indexability === "Non-Indexable" ? "Non-Indexable" : "Indexable"),
        indexabilityStatus: typeof sf.indexabilityStatus === "string" ? sf.indexabilityStatus : "Indexable",
        title: r.title ?? null,
        titlePx: typeof sf.titlePx === "number" ? sf.titlePx : 0,
        description: r.description ?? null,
        descriptionPx: typeof sf.descriptionPx === "number" ? sf.descriptionPx : 0,
        h1: r.headings?.find((h) => h.level === 1)?.text ?? null,
        h2s: (r.headings || []).filter((h) => h.level === 2).map((h) => h.text),
        wordCount: typeof sf.wordCount === "number" ? sf.wordCount : 0,
        textRatio: typeof sf.textRatio === "number" ? sf.textRatio : 0,
        canonicalUrl: r.canonicalUrl ?? null,
        contentHash: typeof sf.contentHash === "string" ? sf.contentHash : "",
        simhash: simHex,
        crawlDepth: 0,
        inlinks: [],
        outlinks,
        externalOutlinksCount: typeof sf.externalOutlinksCount === "number" ? sf.externalOutlinksCount : 0,
        linkScore: 0,
        closestSimilarityMatch: null,
        nearDuplicatesCount: 0,
        redirectUrl: typeof sf.redirectUrl === "string" ? sf.redirectUrl : null,
        redirectType: typeof sf.redirectType === "string" ? sf.redirectType : "none",
        responseTimeMs: r.pageSpeed?.responseTimeMs ?? 0,
        sizeBytes: r.pageSpeed?.htmlSizeBytes ?? 0,
        lastModified: typeof sf.lastModified === "string" ? sf.lastModified : null,
        crawlTimestamp: typeof sf.crawlTimestamp === "string" ? sf.crawlTimestamp : new Date().toISOString(),
        hreflangs: Array.isArray(sf.hreflangs) ? (sf.hreflangs as { lang: string; href: string }[]) : [],
        pagination: (sf.pagination as { next: string | null; prev: string | null }) || { next: null, prev: null },
        directives: Array.isArray(sf.directives) ? (sf.directives as string[]) : [],
        issues: Array.isArray(sf.sfIssues) ? (sf.sfIssues as PageGraphNode["issues"]) : [],
      };
    });

    const graphSummary = runPageGraphAggregation(graphNodes, rawUrls[0]);
    for (const r of results) {
      const node = graphSummary.nodes.get(normalizeCrawlUrl(r.url || ""));
      if (node && r.sfData) {
        const sf = r.sfData as Record<string, unknown>;
        sf.crawlDepth = node.crawlDepth;
        sf.inlinksCount = node.inlinks.length;
        sf.uniqueInlinksCount = new Set(node.inlinks.map((e) => e.sourceUrl)).size;
        sf.linkScore = node.linkScore;
        sf.closestSimilarityMatch = node.closestSimilarityMatch;
        sf.nearDuplicatesCount = node.nearDuplicatesCount;
        sf.sfIssues = node.issues;
        sf.inlinkSources = node.inlinks.slice(0, 100).map((e) => ({
          sourceUrl: e.sourceUrl,
          anchorText: e.anchorText,
          rel: e.rel,
        }));
      }
      delete r._sfLinks;
    }

    const issuesById = new Map<string, {
      id: string;
      name: string;
      category: string;
      type: string;
      priority: string;
      urls: Set<string>;
    }>();
    for (const node of graphSummary.nodes.values()) {
      for (const iss of node.issues) {
        if (iss.status === "pass") continue;
        const cat = getIssueCatalogEntry(iss.id);
        if (!issuesById.has(iss.id)) {
          issuesById.set(iss.id, {
            id: iss.id,
            name: cat?.name || iss.label,
            category: cat?.category || iss.category,
            type: cat?.type || (iss.status === "fail" ? "issue" : iss.status === "warn" ? "warning" : "opportunity"),
            priority: cat?.priority || (iss.status === "fail" ? "high" : iss.status === "warn" ? "medium" : "low"),
            urls: new Set(),
          });
        }
        issuesById.get(iss.id)!.urls.add(node.url);
      }
    }
    const issuesSummary = Array.from(issuesById.values())
      .map((item) => ({
        id: item.id,
        name: item.name,
        category: item.category,
        type: item.type,
        priority: item.priority,
        affectedCount: item.urls.size,
        urls: Array.from(item.urls),
      }))
      .sort((a, b) => b.affectedCount - a.affectedCount);

    const sfGraphSummary = {
      exactDuplicatesCount: graphSummary.exactDuplicates.length,
      nearDuplicatesCount: graphSummary.nearDuplicatePairs.length,
      duplicateUrlVariantsCount: graphSummary.duplicateUrlVariants.length,
      nearDuplicatePairs: graphSummary.nearDuplicatePairs.slice(0, 50),
      duplicateUrlVariants: graphSummary.duplicateUrlVariants.slice(0, 50),
      issuesSummary,
    };

    if (mode === "outreach") {
      const primary = results[0] || {};
      const takeaways = generateOdTakeaways({
        primaryResult: primary,
        batchResults: results,
        duplicatesSummary,
        stagesFinished: ["crawl", "on-page", "performance", "mobile", "security", "schema", "duplicates-missing"],
        websiteUrl: rawUrls[0],
        companyName: typeof body.company === "string" ? body.company : undefined,
      });

      return {
        batch: true,
        total: rawUrls.length,
        completed: results.length,
        partial: budgetReached,
        reason: budgetReached ? "time_budget" : undefined,
        averageScore: avgScore,
        takeaways,
        duplicatesSummary,
        sfGraphSummary,
        results,
      };
    }

    return {
      batch: true,
      total: rawUrls.length,
      completed: results.length,
      partial: budgetReached,
      reason: budgetReached ? "time_budget" : undefined,
      averageScore: avgScore,
      duplicatesSummary,
      sfGraphSummary,
      results,
    };
  }

  const rawUrl: string = rawUrls[0];
  const auditId: string | undefined = typeof body.auditId === "string" ? body.auditId : undefined;
  const extractionFields = body.extractionFields as Record<string, boolean> | undefined;

  const supabaseUrl = process.env.VITE_SUPABASE_URL || process.env.SUPABASE_URL;
  const supabaseKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.VITE_SUPABASE_ANON_KEY;
  const supabase = (supabaseUrl && supabaseKey) ? createClient(supabaseUrl, supabaseKey) : null;

  const targetUrl = normalizeUrl(rawUrl);
  const parsed = new URL(targetUrl);
  const origin = parsed.origin;

  // 1. Fast cache check for single-page audits
  const cacheKey = `${targetUrl}|${auditDepth}|${mode}`;
  const now = Date.now();
  if (mode === "single" && !body.bypassCache) {
    const cached = pageAuditCache.get(cacheKey);
    if (cached && now - cached.timestamp < AUDIT_CACHE_TTL_MS) {
      return { ...cached.result, fromCache: true };
    }
  }

  if (auditId && supabase) {
    try {
      await supabase.from("seo_audits").update({ status: "running", updated_at: new Date().toISOString() }).eq("id", auditId);
    } catch (err) {
      console.warn("Could not set audit to running:", err);
    }
  }

  // 2. High-speed origin metadata lookup (robots.txt & sitemaps cached in-memory)
  const { robotsContent, sitemapContent, sitemapUrl } = await getOriginMetadata(origin);

  if (mode === "crawl") {
    let urls: string[] = [];
    let sitemapsChecked: string[] = [];

    // Check if targetUrl is an explicit sitemap URL entered by the user
    const isExplicitSitemapUrl =
      /\.xml(\.gz)?(\?|$)/i.test(targetUrl) ||
      /\.txt(\?|$)/i.test(targetUrl) ||
      /\/sitemap/i.test(targetUrl);

    if (isExplicitSitemapUrl) {
      // Crawl ONLY the exact sitemap URL that the user entered (recursively across all child sitemaps)
      const directSitemapRes = await extractAllFromSitemap({ sitemapUrl: targetUrl });
      if (directSitemapRes.urlStrings.length > 0) {
        urls = directSitemapRes.urlStrings;
        sitemapsChecked = directSitemapRes.sitemapsChecked;
      } else {
        const directSitemapContent = await fetchSitemapContent(targetUrl);
        if (directSitemapContent) {
          const resolved = await resolveAllSitemapUrls(directSitemapContent, targetUrl);
          urls = resolved.urls;
          sitemapsChecked = resolved.sitemapsChecked;
        }
      }

      if (!urls || urls.length === 0) {
        throw new Error(`The provided sitemap URL (${targetUrl}) contains zero crawlable page URLs or could not be loaded. Crawling was strictly restricted to this sitemap.`);
      }

      return {
        urls: [...new Set(urls)],
        sitemapUrl: targetUrl,
        sitemapsChecked,
        robotsContent,
        sitemapContent: null,
      };
    }

    // Otherwise, discover ALL sitemaps on the origin (robots.txt Sitemap: entries,
    // /sitemap.xml, /sitemap_index.xml, /wp-sitemap.xml, /sitemap.xml.gz, /sitemap.txt)
    let resolvedSitemapUrl: string | null = sitemapUrl;
    try {
      const fullDiscovery = await extractAllFromSitemap({ url: origin });
      if (fullDiscovery.urlStrings.length > 0) {
        urls = fullDiscovery.urlStrings;
        sitemapsChecked = fullDiscovery.sitemapsChecked;
        resolvedSitemapUrl = fullDiscovery.sitemapUrl || sitemapUrl;
      }
    } catch (err) {
      console.warn("Full sitemap discovery warning:", err);
    }

    // Fallback to cached root sitemap if full discovery yielded nothing
    if (urls.length === 0 && sitemapContent) {
      const resolved = await resolveAllSitemapUrls(sitemapContent, sitemapUrl || "");
      urls = resolved.urls;
      sitemapsChecked = resolved.sitemapsChecked;
    }

    // If no sitemap exists (or fewer than 50 URLs), supplement with internal link discovery
    if (!urls || urls.length < 50) {
      const crawled = await discoverCustomUrls(targetUrl, sitemapContent, sitemapUrl);
      urls = [...(urls || []), ...crawled];
    }

    if (!urls || urls.length === 0) {
      urls = [targetUrl];
    }

    return {
      urls: [...new Set(urls)],
      sitemapUrl: resolvedSitemapUrl,
      sitemapsChecked,
      robotsContent,
      sitemapContent,
    };
  }

  const result = await auditSinglePage(
    targetUrl,
    robotsContent,
    sitemapContent,
    sitemapUrl,
    mode === "staging",
    auditDepth,
    { customExtractionRules, customSearchRules }
  );
  delete result._sfLinks;

  if (mode === "custom") {
    const customUrls = await discoverCustomUrls(targetUrl, sitemapContent, sitemapUrl);
    const customData = await collectCustomAudit(customUrls);
    if (extractionFields) {
      if (!extractionFields.h2 && !extractionFields.canonical && !extractionFields.robotsMeta) customData.pages = [];
      if (!extractionFields.missingAlt) customData.missingAlt = [];
      if (!extractionFields.redirects) customData.redirects = [];
      if (!extractionFields.duplicates) customData.duplicates = [];
      if (!extractionFields.trackingCodes) customData.trackingCodes = [];
      if (!extractionFields.forms) customData.forms = [];
    }
    result.customAudit = customData;
  }

  if (mode === "custom" && extractionFields) {
    const fieldToCheckId: Record<string, string> = {
      h2: "headings",
      canonical: "canonical",
      robotsMeta: "noindex",
      missingAlt: "img-alt",
      duplicates: "duplicate-content",
    };
    const allowedIds = new Set<string>();
    for (const [field, enabled] of Object.entries(extractionFields)) {
      if (enabled && fieldToCheckId[field]) allowedIds.add(fieldToCheckId[field]);
    }
    result.checks = result.checks.filter((c) => allowedIds.has(c.id));
    const weights: Record<string, number> = { pass: 0, info: 0, warn: -3, fail: -8 };
    let deduction = 0;
    for (const c of result.checks) deduction += weights[c.status] || 0;
    result.score = Math.max(0, 100 - Math.min(Math.abs(deduction), 100));
  }

  let savedAuditId = auditId;
  if (auditId && supabase) {
    try {
      await supabase.from("seo_audits").update({
        status: "completed",
        score: result.score,
        title: result.title,
        description: result.description,
        checks: result.checks as unknown as Record<string, unknown>,
        result_data: result as unknown as Record<string, unknown>,
        error: null,
        updated_at: new Date().toISOString(),
      }).eq("id", auditId);
    } catch (dbErr) {
      console.warn("Could not save audit to database:", dbErr);
    }
  } else if (!auditId && supabase) {
    try {
      const { data: newRow } = await supabase.from("seo_audits").insert({
        url: targetUrl,
        status: "completed",
        score: result.score,
        title: result.title,
        description: result.description,
        checks: result.checks as unknown as Record<string, unknown>,
        result_data: result as unknown as Record<string, unknown>,
        error: null,
        user_id: (body.userId || body.user_id || null) as string | null,
        audit_type: mode || "single",
        audit_depth: auditDepth || "standard",
      }).select("id").single();
      if (newRow?.id) {
        savedAuditId = newRow.id;
      }
    } catch (dbErr) {
      console.warn("Could not auto-insert audit record:", dbErr);
    }
  }

  if (mode === "single") {
    pageAuditCache.set(cacheKey, { result, timestamp: Date.now() });
    if (pageAuditCache.size > 200) {
      const oldestKey = pageAuditCache.keys().next().value;
      if (oldestKey) pageAuditCache.delete(oldestKey);
    }
  }

  return { ...result, auditId: savedAuditId };
}

// ==========================================
// Outreach Dashboard (OD) Takeaways Generator
// ==========================================

export interface OdTakeawayItem {
  id: string;
  finding: string;
  severity: "critical" | "high" | "medium" | "low";
  metric: string;
  sampleSize: number;
  source: "measured" | "estimated";
  detail: string;
  example?: string;
  recommendation: string;
}

export interface OdTakeaways {
  overallScore: number;
  grade: "A+" | "A" | "B" | "C" | "D" | "F";
  executiveSummary?: string;
  summaryText: string;
  topIssues: OdTakeawayItem[];
  stagesFinished: string[];
  pagesAudited: number;
  noOpportunity?: boolean;
  dataSources: Record<string, "measured" | "estimated" | "computed">;
  clientReport?: import("../src/types.js").ClientSeoAuditReport;
  metrics: {
    ttfbMs: number;
    estimatedLcpSec: number;
    clsRiskCount: number;
    missingMetaDescCount: number;
    missingTitlesCount: number;
    missingH1Count: number;
    duplicateTitlesCount: number;
    duplicateDescCount: number;
    duplicateH1Count?: number;
    missingCanonicalCount?: number;
    schemaCount: number;
    httpsRedirect: boolean;
    pagesWithoutInternalLinks?: number;
    pagesWithoutExternalLinks?: number;
    externalLinksWithoutNofollow?: number;
    internalLinksWithNofollow?: number;
    totalInternalLinks?: number;
    totalExternalLinks?: number;
    totalDofollowLinks?: number;
    totalNofollowLinks?: number;
  };
}

export function generateOdTakeaways(options: {
  primaryResult: Partial<AuditResult>;
  batchResults?: Partial<AuditResult>[];
  duplicatesSummary?: {
    duplicateTitles?: { title: string; count: number; urls: string[] }[];
    duplicateDescriptions?: { description: string; count: number; urls: string[] }[];
    duplicateH1s?: { h1: string; count: number; urls: string[] }[];
    pagesWithoutInternalLinks?: number;
    pagesWithoutExternalLinks?: number;
    externalLinksWithoutNofollow?: number;
    internalLinksWithNofollow?: number;
    totalInternalLinks?: number;
    totalExternalLinks?: number;
    totalDofollowLinks?: number;
    totalNofollowLinks?: number;
  };
  stagesFinished: string[];
  websiteUrl: string;
  companyName?: string;
  measuredLcpSec?: number;
  measuredPsiScore?: number;
}): OdTakeaways {
  const {
    primaryResult,
    batchResults = [],
    duplicatesSummary,
    stagesFinished,
    websiteUrl,
    companyName = "Prospect",
    measuredLcpSec,
  } = options;

  const pages = batchResults.length > 0 ? batchResults : [primaryResult];
  const pagesAudited = pages.length;

  const primaryTtfb = primaryResult.pageSpeed?.responseTimeMs || 0;
  const estimatedLcpSec = primaryTtfb > 0
    ? Number(((primaryTtfb / 1000) * 2.2 + 0.8).toFixed(1))
    : 2.5;

  let clsRiskCount = 0;
  let missingMetaDescCount = 0;
  let missingTitlesCount = 0;
  let missingH1Count = 0;
  let multipleH1Count = 0;
  let missingCanonicalCount = 0;
  const schemaCount = (primaryResult.schema || []).length;
  let httpsRedirect = true;

  for (const page of pages) {
    if (!page.title || !page.title.trim()) missingTitlesCount++;
    if (!page.description || !page.description.trim()) missingMetaDescCount++;
    const h1Headings = page.headings?.filter((h) => h.level === 1) ?? [];
    const nonEmptyH1Count = h1Headings.filter((h) => h.text?.trim()).length;
    if (nonEmptyH1Count === 0) missingH1Count++;
    else if (h1Headings.length > 1) multipleH1Count++;

    const clsFail = page.checks?.some((c) => c.id === "perf-cls" && c.status === "fail");
    if (clsFail) clsRiskCount++;

    const noHttps = page.checks?.some((c) => c.id === "https" && c.status === "fail");
    if (noHttps) httpsRedirect = false;

    const hasCanonical = page.checks?.some((c) => c.id === "canonical" && c.status === "pass") || Boolean(page.canonicalUrl);
    if (!hasCanonical) missingCanonicalCount++;
  }

  const duplicateTitlesCount = duplicatesSummary?.duplicateTitles?.reduce((acc, d) => acc + d.count, 0) || 0;
  const duplicateDescCount = duplicatesSummary?.duplicateDescriptions?.reduce((acc, d) => acc + d.count, 0) || 0;
  const duplicateH1Count = duplicatesSummary?.duplicateH1s?.reduce((acc, d) => acc + d.count, 0) || 0;
  const pagesWithoutInternalLinks = duplicatesSummary?.pagesWithoutInternalLinks ?? 0;
  const pagesWithoutExternalLinks = duplicatesSummary?.pagesWithoutExternalLinks ?? 0;
  const externalLinksWithoutNofollow = duplicatesSummary?.externalLinksWithoutNofollow ?? 0;
  const internalLinksWithNofollow = duplicatesSummary?.internalLinksWithNofollow ?? 0;
  const totalInternalLinks = duplicatesSummary?.totalInternalLinks ?? 0;
  const totalExternalLinks = duplicatesSummary?.totalExternalLinks ?? 0;
  const totalDofollowLinks = duplicatesSummary?.totalDofollowLinks ?? 0;
  const totalNofollowLinks = duplicatesSummary?.totalNofollowLinks ?? 0;

  const candidates: (OdTakeawayItem & { weight: number })[] = [];

  // Helper to attach concrete example into both `example` and `detail`
  const pushCandidate = (item: OdTakeawayItem & { weight: number }) => {
    candidates.push(item);
  };

  // 1. LCP (Item 6: Word measured results as 'Lighthouse test')
  if (typeof measuredLcpSec === "number" && measuredLcpSec > 2.5) {
    candidates.push({
      id: "lcp-measured",
      weight: 100,
      severity: measuredLcpSec > 4.0 ? "critical" : "high",
      finding: "Slow Largest Contentful Paint (LCP) - Lighthouse test",
      metric: `LCP ${measuredLcpSec}s (Lighthouse test)`,
      sampleSize: pagesAudited,
      source: "measured",
      detail: `Largest Contentful Paint took ${measuredLcpSec}s in automated Lighthouse test, failing Google Core Web Vitals recommended threshold of 2.5s.`,
      recommendation: "Optimize critical rendering path, eliminate render-blocking scripts, and serve preloaded hero assets.",
    });
  }

  // 2. TTFB (Measured hard number - raised threshold > 1500ms due to regional probe vantage in India, Item 2)
  if (primaryTtfb > 1500) {
    candidates.push({
      id: "ttfb-latency",
      weight: 98,
      severity: primaryTtfb > 2500 ? "critical" : "high",
      finding: "Slow Server Response Time (TTFB > 1.5s)",
      metric: `TTFB ${primaryTtfb}ms (regional probe)`,
      sampleSize: pagesAudited,
      source: "measured",
      detail: `The origin web server took ${primaryTtfb}ms to return initial HTML bytes from regional probe. TTFB exceeding 1500ms indicates serious server latency or un-cached dynamic rendering that degrades crawl budget.`,
      recommendation: "Deploy server-level page caching and CDN edge HTML caching to reduce initial response latency.",
    });
  }

  if (!httpsRedirect) {
    candidates.push({
      id: "insecure-http",
      weight: 95,
      severity: "critical",
      finding: "Insecure Protocol & Lack of Automated HTTPS Enforcing",
      metric: "no HTTPS redirect",
      sampleSize: pagesAudited,
      source: "measured",
      detail: "Unencrypted HTTP requests do not automatically redirect to secure HTTPS, triggering browser security warnings and diluting search authority.",
      recommendation: "Configure automatic 301 permanent redirects from HTTP to HTTPS across all domains and enable HSTS preload headers.",
    });
  }

  if (missingTitlesCount > 0) {
    candidates.push({
      id: "missing-title-tag",
      weight: 95,
      severity: "critical",
      finding: "Pages Completely Missing HTML <title> Tags",
      metric: `${missingTitlesCount} page${missingTitlesCount > 1 ? "s" : ""} missing title tag`,
      sampleSize: pagesAudited,
      source: "measured",
      detail: "Critical pages are missing HTML title tags entirely, preventing search engines from displaying an official link in search engine results.",
      recommendation: "Immediately add unique, descriptive HTML title tags between 50-60 characters to all untagged URLs.",
    });
  }

  if (missingMetaDescCount > 0) {
    candidates.push({
      id: "missing-meta-description",
      weight: 90,
      severity: "high",
      finding: "Missing Meta Descriptions Across Indexed Key Pages",
      metric: `${missingMetaDescCount} page${missingMetaDescCount > 1 ? "s" : ""} missing meta descriptions`,
      sampleSize: pagesAudited,
      source: "measured",
      detail: "Key landing pages lack custom meta descriptions, forcing Google to display arbitrary page snippets and depressing organic click-through rates.",
      recommendation: "Write unique, keyword-rich 150-160 character meta descriptions with clear conversion calls-to-action for every page.",
    });
  }

  if (schemaCount === 0) {
    candidates.push({
      id: "missing-schema-graph",
      weight: 85,
      severity: "high",
      finding: "Missing Schema.org Structured Data & Semantic Knowledge Graph",
      metric: "0 Schema.org entity graphs detected",
      sampleSize: pagesAudited,
      source: "measured",
      detail: "Search engines cannot programmatically associate the business name, address, services, or organization type for rich search snippets and AI answer engines.",
      recommendation: "Inject JSON-LD structured data for Organization, LocalBusiness, and WebSite schemas with verified social and address metadata.",
    });
  }

  // Duplicate titles across pages
  if (duplicateTitlesCount > 0) {
    candidates.push({
      id: "duplicate-titles",
      weight: 88,
      severity: "high",
      finding: "Duplicate Title Tags Across Indexed Pages",
      metric: `${duplicateTitlesCount} pages sharing duplicate title tags`,
      sampleSize: pagesAudited,
      source: "measured",
      detail: `Multiple pages (${duplicateTitlesCount} of ${pagesAudited} audited) share identical title tags, confusing search engine ranking algorithms and reducing click-through rates.`,
      recommendation: "Assign distinct, intent-specific title tags (50-60 characters) targeting unique search terms for every indexed URL.",
    });
  }

  // Duplicate descriptions across pages
  if (duplicateDescCount > 0) {
    candidates.push({
      id: "duplicate-descriptions",
      weight: 84,
      severity: "high",
      finding: "Duplicate Meta Descriptions Across Audited Pages",
      metric: `${duplicateDescCount} pages sharing duplicate meta descriptions`,
      sampleSize: pagesAudited,
      source: "measured",
      detail: `Identical meta descriptions are shared across ${duplicateDescCount} pages. Google requires unique snippet descriptions to differentiate search results and maximize click-through rates.`,
      recommendation: "Draft bespoke, conversion-oriented meta descriptions (150-160 characters) tailored to the unique intent of each page.",
    });
  }

  // Duplicate H1 headings across pages
  if (duplicateH1Count > 0) {
    candidates.push({
      id: "duplicate-h1",
      weight: 81,
      severity: "medium",
      finding: "Duplicate Primary H1 Headings Across Audited Pages",
      metric: `${duplicateH1Count} pages sharing duplicate H1 headings`,
      sampleSize: pagesAudited,
      source: "measured",
      detail: `Identical primary H1 headings were detected across ${duplicateH1Count} pages. Each page should feature a single, distinct H1 topic defining the primary subject matter of that specific URL.`,
      recommendation: "Rewrite primary H1 headings to be unique and descriptive for each individual page.",
    });
  }

  // Missing or empty H1s on a page (Error)
  if (missingH1Count > 0) {
    candidates.push({
      id: "h1-hierarchy-issues",
      weight: 82,
      severity: "high",
      finding: "Missing Primary H1 Headings",
      metric: `${missingH1Count} page${missingH1Count > 1 ? "s" : ""} missing a primary H1`,
      sampleSize: pagesAudited,
      source: "measured",
      detail: `${missingH1Count} page${missingH1Count > 1 ? "s are" : " is"} missing a visible H1 heading, making it harder for users, screen readers, and search engines to identify the primary topic.`,
      recommendation: "Add one clear, descriptive H1 heading to each affected page describing its core topic.",
    });
  }

  // Multiple H1s on a page (Warning)
  if (multipleH1Count > 0) {
    candidates.push({
      id: "h1-multiple",
      weight: 70,
      severity: "low",
      finding: "Multiple H1 Headings Detected",
      metric: `${multipleH1Count} page${multipleH1Count > 1 ? "s" : ""} with multiple H1 tags`,
      sampleSize: pagesAudited,
      source: "measured",
      detail: `${multipleH1Count} page${multipleH1Count > 1 ? "s contain" : " contains"} more than one H1 tag. While less critical than a missing H1, keeping one primary H1 strengthens heading hierarchy.`,
      recommendation: "Keep a single primary H1 for the main topic and demote secondary H1 tags to H2 or H3.",
    });
  }

  // Pages missing internal links (Orphan Pages)
  if (pagesWithoutInternalLinks > 0) {
    candidates.push({
      id: "orphan-pages-internal-links",
      weight: 85,
      severity: "high",
      finding: "Pages Completely Missing Internal Navigation Links",
      metric: `${pagesWithoutInternalLinks} page${pagesWithoutInternalLinks > 1 ? "s" : ""} with 0 internal links`,
      sampleSize: pagesAudited,
      source: "measured",
      detail: `Detected ${pagesWithoutInternalLinks} page(s) with zero internal navigation links. These orphan pages trap visitors and search crawlers on dead-end URLs with no path back to your site.`,
      recommendation: "Add contextual internal links to ensure every page has at least 1-3 links connecting to relevant content.",
    });
  }

  // External outbound links missing rel="nofollow"
  if (externalLinksWithoutNofollow > 0) {
    candidates.push({
      id: "missing-nofollow-external",
      weight: 73,
      severity: "medium",
      finding: "External Outbound Links Missing rel='nofollow' Attribute",
      metric: `${externalLinksWithoutNofollow} outbound link(s) lack rel='nofollow'`,
      sampleSize: pagesAudited,
      source: "measured",
      detail: `${externalLinksWithoutNofollow} outbound external links lack rel='nofollow' or rel='sponsored' attributes. Uncontrolled dofollow external links leak page authority and risk search engine penalties for unnatural outbound linking.`,
      recommendation: "Audit external outbound links and apply rel='nofollow' or rel='sponsored' to commercial, user-generated, and partner links.",
    });
  }

  // Internal links containing rel="nofollow"
  if (internalLinksWithNofollow > 0) {
    candidates.push({
      id: "internal-nofollow-trap",
      weight: 74,
      severity: "medium",
      finding: "Internal Links Containing rel='nofollow' (Crawl Block)",
      metric: `${internalLinksWithNofollow} internal link(s) contain rel='nofollow'`,
      sampleSize: pagesAudited,
      source: "measured",
      detail: `Internal navigation links are tagged with rel='nofollow', preventing search engine bots from discovering and indexing deeper content pages.`,
      recommendation: "Remove rel='nofollow' from all internal website navigation and contextual links.",
    });
  }

  // Pages lacking outbound external citation links
  if (pagesWithoutExternalLinks === pagesAudited && pagesAudited > 1) {
    candidates.push({
      id: "missing-external-links",
      weight: 60,
      severity: "low",
      finding: "Pages Lacking Outbound Reference or Citation Links",
      metric: `0 external links across all ${pagesAudited} pages`,
      sampleSize: pagesAudited,
      source: "measured",
      detail: "All audited pages lack outbound reference or external citation links. Search quality guidelines favor pages that cite authoritative external sources.",
      recommendation: "Incorporate helpful outbound links to reputable authoritative industry references or documentation.",
    });
  }

  if (missingCanonicalCount > 0) {
    candidates.push({
      id: "missing-canonical",
      weight: 78,
      severity: "medium",
      finding: "Missing Canonical URL Tag (<link rel='canonical'>)",
      metric: `${missingCanonicalCount} page${missingCanonicalCount > 1 ? "s" : ""} missing canonical URL tag`,
      sampleSize: pagesAudited,
      source: "measured",
      detail: "Pages lack canonical link tags, leaving the site vulnerable to duplicate content penalties and split link equity across URL variants.",
      recommendation: "Add self-referential <link rel='canonical' href='...' /> tags in the HTML <head> of all primary indexable pages.",
    });
  }

  // CLS (Item 1: Unsized image assets labeled layout shift risk, source: estimated)
  if (clsRiskCount > 0) {
    candidates.push({
      id: "cls-image-dimensions",
      weight: 70,
      severity: "medium",
      finding: "Unsized Image Assets (Layout Shift Risk)",
      metric: `${clsRiskCount} image${clsRiskCount > 1 ? "s" : ""} lack width/height; can cause layout shift`,
      sampleSize: pagesAudited,
      source: "estimated",
      detail: "Images are served without explicit width and height attributes or CSS aspect ratios, creating risk of sudden layout shifts while rendering.",
      recommendation: "Specify explicit width/height HTML attributes or CSS aspect-ratio on all image wrappers to preserve layout containers.",
    });
  }

  // Additional check coverage so at least 7-10 descriptive issues with examples are surfaced when present
  const existingIds = new Set(candidates.map((c) => c.id));
  for (const chk of primaryResult.checks || []) {
    if (candidates.length >= 12) break;
    if (chk.status !== "fail" && chk.status !== "warn") continue;
    if (existingIds.has(chk.id) || existingIds.has(`check-${chk.id}`)) continue;
    // Skip topics already covered above
    const labelStr = chk.label || chk.id;
    const lowerName = labelStr.toLowerCase();
    if (
      (lowerName.includes("title") && (existingIds.has("missing-title-tag") || existingIds.has("duplicate-titles"))) ||
      (lowerName.includes("description") && (existingIds.has("missing-meta-description") || existingIds.has("duplicate-descriptions"))) ||
      (lowerName.includes("schema") && existingIds.has("missing-schema-graph")) ||
      (lowerName.includes("canonical") && existingIds.has("missing-canonical")) ||
      (lowerName.includes("h1") && (existingIds.has("h1-hierarchy-issues") || existingIds.has("duplicate-h1")))
    ) {
      continue;
    }
    existingIds.add(`check-${chk.id}`);
    const exText = `Example on ${websiteUrl}: ${chk.value ? `Observed "${chk.value}". ` : ""}${chk.detail || "Flagged during live page inspection."}`;
    pushCandidate({
      id: `check-${chk.id}`,
      weight: chk.status === "fail" ? 76 : 64,
      severity: chk.status === "fail" ? "high" : "medium",
      finding: labelStr,
      metric: chk.value || (chk.status === "fail" ? "Failed check" : "Needs improvement"),
      sampleSize: pagesAudited,
      source: "measured",
      detail: `${chk.detail || `${labelStr} needs attention.`} ${exText}`,
      example: exText,
      recommendation: `Resolve ${labelStr} on ${websiteUrl} according to technical SEO best practices.`,
    });
  }

  // Sort by weight and include 7-10+ descriptive issues (up to 10)
  candidates.sort((a, b) => b.weight - a.weight);
  const topIssues: OdTakeawayItem[] = candidates.slice(0, 10).map(({ id, finding, severity, metric, sampleSize, source, detail, example, recommendation }) => {
    const resolvedExample = example || `Example observed on ${websiteUrl}: ${metric}.`;
    const enrichedDetail = detail.includes("Example") ? detail : `${detail} (${resolvedExample})`;
    return {
      id,
      finding,
      severity,
      metric,
      sampleSize,
      source,
      detail: enrichedDetail,
      example: resolvedExample,
      recommendation,
    };
  });

  // Dynamic Scoring Contract (Item 4: Score must directly depend on measured check severity deductions, never hardcoded 98)
  let deductions = 0;
  for (const issue of topIssues.slice(0, 5)) {
    if (issue.severity === "critical") deductions += 15;
    else if (issue.severity === "high") deductions += 10;
    else deductions += 5;
  }

  const allChecks = primaryResult.checks || [];
  const failedChecks = allChecks.filter((c) => c.status === "fail");
  const warnChecks = allChecks.filter((c) => c.status === "warn");
  const additionalDeduction = Math.min(25, (failedChecks.length * 3) + (warnChecks.length * 1));

  let overallScore = 100 - (deductions + Math.round(additionalDeduction / 2));
  overallScore = Math.max(15, Math.min(100, overallScore));

  let grade: "A+" | "A" | "B" | "C" | "D" | "F" = "F";
  if (overallScore >= 95) grade = "A+";
  else if (overallScore >= 88) grade = "A";
  else if (overallScore >= 75) grade = "B";
  else if (overallScore >= 60) grade = "C";
  else if (overallScore >= 45) grade = "D";

  const isNoOpportunity = topIssues.length === 0 || overallScore >= 95;

  const metricHighlights = topIssues.length > 0
    ? topIssues.map((t) => t.metric).join(", ")
    : "No critical technical deficits identified";

  const summaryText = isNoOpportunity
    ? `The technical SEO audit for ${companyName} (${websiteUrl}) evaluated ${pagesAudited} page${pagesAudited > 1 ? "s" : ""} and scored ${overallScore}/100 (Grade ${grade}). The site is technically well-optimized with no critical technical deficits. No cold outreach opportunity identified.`
    : `The technical SEO audit for ${companyName} (${websiteUrl}) evaluated ${pagesAudited} page${pagesAudited > 1 ? "s" : ""} and scored ${overallScore}/100 (Grade ${grade}). The analysis identified ${topIssues.length} high-impact technical bottlenecks requiring remediation: ${metricHighlights}. Addressing these issues will immediately improve Google crawl budget efficiency, Core Web Vitals compliance, and organic search conversions.`;

  // Item 1: overallScore is 'computed', not 'measured'; CLS is 'estimated' risk
  const dataSources: Record<string, "measured" | "estimated" | "computed"> = {
    overallScore: "computed",
    ttfb: "measured",
    lcp: measuredLcpSec !== undefined ? "measured" : "estimated",
    cls: "estimated",
    metaDescriptions: "measured",
    titles: "measured",
    headings: "measured",
    duplicates: "measured",
    schema: "measured",
    canonical: "measured",
    httpsRedirect: "measured",
  };

  return {
    overallScore,
    grade,
    executiveSummary: summaryText,
    summaryText,
    topIssues,
    stagesFinished,
    pagesAudited,
    noOpportunity: isNoOpportunity,
    dataSources,
    metrics: {
      ttfbMs: primaryTtfb,
      estimatedLcpSec: measuredLcpSec !== undefined ? measuredLcpSec : estimatedLcpSec,
      clsRiskCount,
      missingMetaDescCount,
      missingTitlesCount,
      missingH1Count,
      duplicateTitlesCount,
      duplicateDescCount,
      duplicateH1Count,
      schemaCount,
      missingCanonicalCount,
      httpsRedirect,
      pagesWithoutInternalLinks,
      pagesWithoutExternalLinks,
      externalLinksWithoutNofollow,
      internalLinksWithNofollow,
      totalInternalLinks,
      totalExternalLinks,
      totalDofollowLinks,
      totalNofollowLinks,
    },
  };
}

