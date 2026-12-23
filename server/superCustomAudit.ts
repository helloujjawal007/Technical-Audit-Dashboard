import { parseHTML } from "linkedom";
import { safeFetchWithSsrfCheck } from "./ssrfValidator.js";
import { extractSitemapUrls } from "./sitemapExtractor.js";
import { runWithCrawlLimits } from "./concurrencyLimiter.js";

export type SuperCustomPriority = "Serious" | "Next" | "Small";

export interface SuperCustomAffectedUrl {
  url: string;
  evidence: string;
}

export interface SuperCustomIssue {
  id: string;
  listGroup:
    | "1 Technical"
    | "2 Links"
    | "3 Lost pages"
    | "4 Sitemap"
    | "5 Conversion (main pages)"
    | "6 Brand facts"
    | "7 Conversion (tools, comparisons)";
  itemNumber: string;
  priority: SuperCustomPriority;
  problem: string;
  whatToDo: string;
  owner: string;
  affectedUrls: SuperCustomAffectedUrl[];
}

export interface SuperCustomAuditResult {
  success: boolean;
  targetUrl: string;
  origin: string;
  pagesScanned: number;
  failedPages: number;
  totalUrlsDiscovered: number;
  durationMs: number;
  partial?: boolean;
  issues: SuperCustomIssue[];
  error?: string;
}

interface CrawledPageRecord {
  url: string;
  finalUrl: string;
  statusCode: number;
  htmlSizeBytes: number;
  title: string;
  description: string;
  h1: string;
  wordCount: number;
  canonical: string | null;
  noindex: boolean;
  internalLinks: { href: string; text: string }[];
  inlinksCount: number;
  inSitemap: boolean;
  lastmod?: string | null;
}

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
};

const PRODUCT_PATH_PREFIXES = [
  "/electronic-signature-software",
  "/intelligent-contract-management",
  "/contract-management",
  "/pricing",
  "/api",
  "/integrations",
  "/contract-insights",
  "/approval-workflows",
  "/sign-pdf-online",
  "/online-signature-generator",
];

const LOST_PROBE_PATHS = [
  "/contact",
  "/contact-us",
  "/support",
  "/help",
  "/login",
  "/privacy-policy",
  "/product",
  "/press",
  "/ebooks",
  "/esign-api-guide",
  "/blog/category",
  "/report",
  "/whitepaper",
  "/glossary/contract-execution",
  "/glossary/contract-executio",
  "/case-study/policaro",
];

const ISSUE_DEFS: Omit<SuperCustomIssue, "affectedUrls">[] = [
  { id: "tech-1", listGroup: "1 Technical", itemNumber: "1", priority: "Serious", problem: "Hidden data (JSON-LD) is broken / invalid syntax.", whatToDo: "Fix line breaks inside descriptions or extra trailing characters in JSON-LD.", owner: "Webflow" },
  { id: "tech-2", listGroup: "1 Technical", itemNumber: "2", priority: "Serious", problem: "Missing Title and/or Meta Description.", whatToDo: "Fill in both <title> and <meta name='description'>.", owner: "Webflow" },
  { id: "tech-3", listGroup: "1 Technical", itemNumber: "3", priority: "Next", problem: "Own internal links carry campaign / UTM tags (or utm_source=chatgpt.com).", whatToDo: "Remove UTM query parameters from internal links and banners.", owner: "Webflow" },
  { id: "tech-4", listGroup: "1 Technical", itemNumber: "4", priority: "Next", problem: "No hidden structured data (JSON-LD / Microdata) at all.", whatToDo: "Add appropriate Schema.org JSON-LD markup.", owner: "Legal / privacy" },
  { id: "tech-5", listGroup: "1 Technical", itemNumber: "5", priority: "Next", problem: "Missing Open Graph share picture (og:image) or share title/description.", whatToDo: "Set og:image, og:title, and og:description in the page template.", owner: "Webflow" },
  { id: "tech-6", listGroup: "1 Technical", itemNumber: "6", priority: "Next", problem: "Dates in structured data are not ISO YYYY-MM-DD (or empty).", whatToDo: "Format datePublished / dateModified as YYYY-MM-DD.", owner: "Webflow" },
  { id: "tech-7", listGroup: "1 Technical", itemNumber: "7", priority: "Next", problem: "Title too long (> 60 chars), so Google may cut it.", whatToDo: "Keep page titles around 60 characters with main words first.", owner: "Webflow" },
  { id: "tech-8-short", listGroup: "1 Technical", itemNumber: "8a", priority: "Next", problem: "Meta description too short (< 120 chars).", whatToDo: "Expand meta description to 120–155 characters.", owner: "Webflow" },
  { id: "tech-8-long", listGroup: "1 Technical", itemNumber: "8b", priority: "Next", problem: "Meta description too long (> 155 chars).", whatToDo: "Trim meta description to 120–155 characters.", owner: "Webflow" },
  { id: "tech-9", listGroup: "1 Technical", itemNumber: "9", priority: "Next", problem: "FAQ schema questions differ from or are missing in visible page text.", whatToDo: "Ensure every FAQPage schema question matches visible page copy.", owner: "Content" },
  { id: "tech-10", listGroup: "1 Technical", itemNumber: "10", priority: "Next", problem: "Form fields have no accessible label for screen readers.", whatToDo: "Add <label for=...> or aria-label to every form field.", owner: "Webflow" },
  { id: "tech-11", listGroup: "1 Technical", itemNumber: "11", priority: "Small", problem: "Hidden / pop-up heading (e.g. 'Thank you!') appears before the main H1.", whatToDo: "Change modal/pop-up headings to normal <p>/<div> text.", owner: "Content" },
  { id: "tech-12", listGroup: "1 Technical", itemNumber: "12", priority: "Small", problem: "Dead / empty anchor links (href='#', empty, or javascript:;).", whatToDo: "Give dead links a real destination URL or convert to <button>.", owner: "Webflow" },
  { id: "tech-13", listGroup: "1 Technical", itemNumber: "13", priority: "Small", problem: "'Lorem ipsum' filler text left in page code.", whatToDo: "Delete empty/placeholder speaker or template blocks.", owner: "Webflow" },
  { id: "tech-14", listGroup: "1 Technical", itemNumber: "14", priority: "Small", problem: "Render-blocking YouTube / head script without async or defer.", whatToDo: "Add defer/async or lazy-load the YouTube player script.", owner: "Webflow" },
  { id: "tech-15", listGroup: "1 Technical", itemNumber: "15", priority: "Small", problem: "Images have no width and height attributes (CLS jump risk).", whatToDo: "Set explicit width and height attributes in shared templates.", owner: "Webflow" },
  { id: "tech-16", listGroup: "1 Technical", itemNumber: "16", priority: "Small", problem: "Heavy page HTML (> 250 KB).", whatToDo: "Split large listing pages and trim inline DOM bloat.", owner: "Webflow" },
  { id: "tech-18", listGroup: "1 Technical", itemNumber: "18", priority: "Small", problem: "Optional security headers missing (CSP / X-Frame-Options / HSTS).", whatToDo: "Configure security headers at hosting/CDN level.", owner: "Webflow" },
  { id: "tech-19", listGroup: "1 Technical", itemNumber: "19", priority: "Small", problem: "Old http:// links inside HTTPS page.", whatToDo: "Update http:// links to https://.", owner: "Webflow" },

  { id: "links-1", listGroup: "2 Links", itemNumber: "1", priority: "Serious", problem: "Blog post does not link to any product page in its text.", whatToDo: "Add at least one contextual link to the matching product page.", owner: "Content" },
  { id: "links-2", listGroup: "2 Links", itemNumber: "2", priority: "Serious", problem: "eSignature post links to no product page or splits target.", whatToDo: "Link to /electronic-signature-software (product) or /electronic-signature (guide) consistently.", owner: "Content" },
  { id: "links-4", listGroup: "2 Links", itemNumber: "4", priority: "Serious", problem: "Orphan page (0 internal inlinks from other crawled pages).", whatToDo: "Add internal links pointing to this page from relevant hubs.", owner: "Content" },
  { id: "links-5", listGroup: "2 Links", itemNumber: "5", priority: "Next", problem: "Weak page (only 1 internal inlink).", whatToDo: "Add a second contextual internal link or redirect if obsolete.", owner: "Webflow" },
  { id: "links-6", listGroup: "2 Links", itemNumber: "6", priority: "Next", problem: "Comparison page (/alternative/...) does not link to /pricing.", whatToDo: "Link each comparison page to /pricing and the migration guide.", owner: "Content" },
  { id: "links-7", listGroup: "2 Links", itemNumber: "106", priority: "Next", problem: "9 competitor posts do not link to the matching comparison page.", whatToDo: "Add one link in the text of each to the matching /alternative/... page.", owner: "Content" },
  { id: "links-8", listGroup: "2 Links", itemNumber: "107", priority: "Next", problem: "Customer stories (/case-study/...) do not link to any product/integration.", whatToDo: "Link the product or integration the customer used.", owner: "Content" },
  { id: "links-9", listGroup: "2 Links", itemNumber: "108", priority: "Next", problem: "Contract posts do not link to a contract product page.", whatToDo: "Link to /intelligent-contract-management or the matching feature page.", owner: "Content" },
  { id: "links-10", listGroup: "2 Links", itemNumber: "10", priority: "Next", problem: "Vague link anchor text ('Learn more', 'here', 'Read more').", whatToDo: "Replace generic anchor text with the target page's descriptive name.", owner: "Content" },
  { id: "links-13", listGroup: "2 Links", itemNumber: "13", priority: "Small", problem: "Bare URL used as visible link text.", whatToDo: "Use descriptive words instead of raw URLs (except /llm-info).", owner: "Content" },

  { id: "lost-paths", listGroup: "3 Lost pages", itemNumber: "1-2-6-8", priority: "Serious", problem: "Key / expected path returns 404 Not Found or redirects unnecessarily.", whatToDo: "Set up direct 301 redirects to the proper destination (/contact-sales, /privacy, /resources, etc.).", owner: "Webflow" },
  { id: "lost-4", listGroup: "3 Lost pages", itemNumber: "4", priority: "Next", problem: "Page is set to noindex ('do not list') while internal pages link to it.", whatToDo: "Remove noindex if it should rank, or remove/redirect internal links.", owner: "Webflow" },

  { id: "sitemap-2", listGroup: "4 Sitemap", itemNumber: "2", priority: "Next", problem: "Sitemap lists a page whose canonical points to a different URL.", whatToDo: "Remove canonicalised URLs from the XML sitemap.", owner: "Webflow" },
  { id: "sitemap-4", listGroup: "4 Sitemap", itemNumber: "4", priority: "Next", problem: "Sitemap lists a page marked noindex.", whatToDo: "Remove noindex or remove the URL from the sitemap.", owner: "Webflow" },
  { id: "sitemap-5", listGroup: "4 Sitemap", itemNumber: "5", priority: "Next", problem: "Old / dated page in sitemap (COVID/PPP, old year, BlackBerry/iOS 7).", whatToDo: "Review visits; update, redirect, or prune outdated pages.", owner: "Webflow" },
  { id: "sitemap-6", listGroup: "4 Sitemap", itemNumber: "6", priority: "Small", problem: "Bulk identical 'lastmod' date in sitemap.", whatToDo: "Avoid bulk-updating sitemap timestamps when content did not change.", owner: "Webflow" },
  { id: "sitemap-7", listGroup: "4 Sitemap", itemNumber: "7", priority: "Small", problem: "Very short / thin page in sitemap (< 150 words).", whatToDo: "Add helpful intro copy or exclude demo pages from sitemap.", owner: "Content" },
  { id: "sitemap-8", listGroup: "4 Sitemap", itemNumber: "8", priority: "Small", problem: "Duplicate H1 heading shared across multiple pages.", whatToDo: "Make each page's H1 unique.", owner: "Content" },

  { id: "brand-3", listGroup: "6 Brand facts", itemNumber: "3", priority: "Serious", problem: "Page promises a 'free plan' / 'free forever' / '3 documents per month'.", whatToDo: "Replace with '14-day free trial' or 'free online tools, no account needed'.", owner: "Content" },
  { id: "brand-4", listGroup: "6 Brand facts", itemNumber: "4", priority: "Serious", problem: "Stale Signeasy prices ($8, $12, $15, $25) shown in copy.", whatToDo: "Update to current pricing or link to /pricing without stale numbers.", owner: "Content" },
  { id: "brand-5", listGroup: "6 Brand facts", itemNumber: "5-5b", priority: "Next", problem: "Old yearly saving claim ('25%', '33%', or 'Save 30% On All Plans').", whatToDo: "Align saving claims with current pricing rules (up to 40% on Business Pro).", owner: "Content" },
  { id: "brand-9", listGroup: "6 Brand facts", itemNumber: "9", priority: "Next", problem: "Black Friday banner still present on page.", whatToDo: "Remove the Black Friday banner and publish the current banner.", owner: "Content" },
  { id: "brand-10", listGroup: "6 Brand facts", itemNumber: "10", priority: "Next", problem: "Old competitor names (HelloSign, Eversign, RightSignature, eSign Genie) without 'formerly'.", whatToDo: "Lead with the current brand name and add '(formerly ...)' once.", owner: "Content" },
  { id: "brand-10a", listGroup: "6 Brand facts", itemNumber: "10a-b", priority: "Next", problem: "Old Signeasy plan names (Essential, Business Plus, Build Your Plan).", whatToDo: "Use Personal, Business, Business Pro, and eSign Custom.", owner: "Content" },
  { id: "brand-10e", listGroup: "6 Brand facts", itemNumber: "10e", priority: "Next", problem: "Page claims 'HIPAA certified' / 'HIPAA certifications'.", whatToDo: "Use 'supports HIPAA, with a signed BAA' (legal-approved wording).", owner: "Legal / privacy" },
  { id: "brand-11", listGroup: "6 Brand facts", itemNumber: "11", priority: "Small", problem: "Old 'DocuSign' camelCase spelling used instead of 'Docusign'.", whatToDo: "Standardize spelling to 'Docusign' (outside direct customer quotes).", owner: "Content" },
  { id: "brand-12", listGroup: "6 Brand facts", itemNumber: "12", priority: "Small", problem: "Customer count '48,000' written without '+'.", whatToDo: "Update '48,000' to '48,000+'.", owner: "Webflow" },
  { id: "brand-15", listGroup: "6 Brand facts", itemNumber: "15", priority: "Small", problem: "Known spelling mistakes (Managing Dirfector, eSigntaure, annouced, forgivness, HIPPA, upto).", whatToDo: "Fix the typo on each listed page.", owner: "Content" },
  { id: "conv-14", listGroup: "5 Conversion (main pages)", itemNumber: "14", priority: "Small", problem: "Lowercase 'signeasy' brand name in visible copy.", whatToDo: "Capitalize 'Signeasy'.", owner: "Content" },
  { id: "conv-button-words", listGroup: "5 Conversion (main pages)", itemNumber: "124", priority: "Small", problem: "Button words vary ('Start eSign Trial' vs 'Start Free Trial', 'Contact Us' vs 'Request Demo').", whatToDo: "Use one consistent label for each action.", owner: "Webflow" },
  { id: "brand-trust-seal", listGroup: "6 Brand facts", itemNumber: "128", priority: "Next", problem: "Pages disagree on which plan includes Trust Seal.", whatToDo: "Confirm the right plan and align /pricing, /security/trust-seal, and posts.", owner: "Content" },
  { id: "brand-user-numbers", listGroup: "6 Brand facts", itemNumber: "129/146", priority: "Next", problem: "User/customer numbers disagree (1M+, 10 million, 130,000, 100,000).", whatToDo: "Standardize user count or add the year to older figures.", owner: "Content" },
  { id: "brand-twitter-schema", listGroup: "6 Brand facts", itemNumber: "130", priority: "Small", problem: "Old twitter.com/signeasy address in hidden JSON-LD schema.", whatToDo: "Update hidden schema to x.com/GetSigneasy.", owner: "Webflow" },
  { id: "brand-setup-time", listGroup: "6 Brand facts", itemNumber: "131", priority: "Small", problem: "Setup time varies ('under 24 hours' vs 'within 48 hours').", whatToDo: "Clarify which product/process each timeframe refers to.", owner: "Content" },
  { id: "conv-3-docs-free", listGroup: "7 Conversion (tools, comparisons)", itemNumber: "145", priority: "Small", problem: "'3 documents free' sits beside Start Free Trial with no explanation.", whatToDo: "Remove it or explain what it means.", owner: "Content" },
  { id: "conv-best-in-world", listGroup: "7 Conversion (tools, comparisons)", itemNumber: "147", priority: "Small", problem: "Unsubstantiated 'best in the world' claim.", whatToDo: "Replace with what the tool actually does.", owner: "Content" },
  { id: "conv-salary-quote", listGroup: "7 Conversion (tools, comparisons)", itemNumber: "148", priority: "Small", problem: "Inconsistent customer quote ('salary updates' vs 'changes in salary').", whatToDo: "Use the customer's exact words on both pages.", owner: "Content" },
  { id: "conv-rival-facts", listGroup: "7 Conversion (tools, comparisons)", itemNumber: "149", priority: "Small", problem: "'Slow customer support' or 'Clunky UI' stated as facts about rivals.", whatToDo: "Quote a dated review or remove.", owner: "Content" },
  { id: "conv-grammar-slips", listGroup: "7 Conversion (tools, comparisons)", itemNumber: "150", priority: "Small", problem: "Grammar slips ('is a best Docusign alternative', 'an easy-to-use eSignatures').", whatToDo: "Fix phrasing to 'strong Docusign alternative' / 'an easy-to-use eSignature tool'.", owner: "Content" },
];

function normalizeKey(u: string): string {
  try {
    const p = new URL(u);
    p.hash = "";
    const path = p.pathname.length > 1 ? p.pathname.replace(/\/+$/, "") : p.pathname;
    return `${p.protocol.toLowerCase()}//${p.hostname.toLowerCase()}${path}${p.search}`;
  } catch {
    return u.split("#")[0].toLowerCase().replace(/\/+$/, "");
  }
}

export async function runSuperCustomAudit(options: {
  url: string;
  maxPages?: number;
}): Promise<SuperCustomAuditResult> {
  const startTime = Date.now();
  const rawInput = (options.url || "https://signeasy.com/home-page").trim();
  const targetUrl = /^https?:\/\//i.test(rawInput) ? rawInput : `https://${rawInput}`;
  const parsedRoot = new URL(targetUrl);
  const origin = parsedRoot.origin;
  // maxPages <= 0 (default) means crawl ALL URLs discovered in the site's sitemaps
  const rawMax = typeof options.maxPages === "number" && Number.isFinite(options.maxPages) ? Math.floor(options.maxPages) : 0;
  const crawlAllSitemap = rawMax <= 0;
  const maxPages = crawlAllSitemap ? Number.POSITIVE_INFINITY : Math.max(1, rawMax);
  const maxLinkDiscovery = crawlAllSitemap ? 2000 : maxPages;
  const TIME_BUDGET_MS = 310_000;

  const issueMap = new Map<string, SuperCustomAffectedUrl[]>();
  const seenIssueUrl = new Set<string>();
  const addHit = (issueId: string, url: string, evidence: string) => {
    const dedupKey = `${issueId}|||${url}`;
    if (seenIssueUrl.has(dedupKey)) return;
    seenIssueUrl.add(dedupKey);
    if (!issueMap.has(issueId)) issueMap.set(issueId, []);
    issueMap.get(issueId)!.push({ url, evidence });
  };

  // 1. Discover ALL URLs from all site sitemaps (robots.txt, sitemap.xml, sitemap_index.xml, wp-sitemap.xml, .xml.gz)
  const sitemapEntryMap = new Map<string, string | null>();
  const discoveredUrls: string[] = [targetUrl];
  const queuedSet = new Set<string>([normalizeKey(targetUrl)]);
  let sitemapUrlCount = 0;

  try {
    const sm = await extractSitemapUrls({
      url: origin,
      maxUrls: crawlAllSitemap ? undefined : maxPages,
    });
    if (sm.success) {
      for (const entry of sm.urls) {
        const key = normalizeKey(entry.loc);
        sitemapEntryMap.set(key, entry.lastmod || null);
        if (!queuedSet.has(key) && discoveredUrls.length < maxPages) {
          queuedSet.add(key);
          discoveredUrls.push(entry.loc);
          sitemapUrlCount++;
        }
      }
    }
  } catch (err) {
    console.warn("SuperCustom sitemap discovery warning:", err);
  }

  // Check bulk identical lastmod in sitemap (4 Sitemap #6)
  const lastmodCounts = new Map<string, string[]>();
  for (const [uKey, lm] of sitemapEntryMap.entries()) {
    if (!lm) continue;
    const day = lm.slice(0, 10);
    if (!lastmodCounts.has(day)) lastmodCounts.set(day, []);
    lastmodCounts.get(day)!.push(uKey);
  }
  for (const [day, urls] of lastmodCounts.entries()) {
    if (urls.length >= 20) {
      addHit("sitemap-6", `${origin}/sitemap.xml`, `${urls.length} sitemap URLs share identical lastmod date ${day}`);
    }
  }

  // 2. Crawl pages concurrently (24 workers)
  const crawledRecords: CrawledPageRecord[] = [];
  let nextIdx = 0;
  let failedPages = 0;
  let partial = false;
  const CONCURRENCY = 24;

  const worker = async () => {
    while (nextIdx < discoveredUrls.length) {
      if (Date.now() - startTime >= TIME_BUDGET_MS) {
        partial = true;
        break;
      }
      const idx = nextIdx++;
      const pageUrl = discoveredUrls[idx];

      try {
        const { response: res, finalUrl } = await runWithCrawlLimits(pageUrl, () =>
          safeFetchWithSsrfCheck(pageUrl, {
            headers: BROWSER_HEADERS,
            signal: AbortSignal.timeout(12000),
          })
        );
        if (!res.ok) {
          failedPages++;
          if (res.status === 404 || res.status >= 400) {
            addHit("lost-paths", pageUrl, `HTTP ${res.status}`);
          }
          continue;
        }
        const ct = (res.headers.get("content-type") || "").toLowerCase();
        if (ct && !ct.includes("text/html") && !ct.includes("application/xhtml")) continue;

        const html = await res.text();
        const htmlSizeBytes = Buffer.byteLength(html, "utf8");
        const { document: doc } = parseHTML(html);

        const title = (doc.querySelector("title")?.textContent || "").trim();
        const description = (doc.querySelector('meta[name="description" i]')?.getAttribute("content") || "").trim();
        const h1 = (doc.querySelector("h1")?.textContent || "").trim();
        const canonical = doc.querySelector('link[rel="canonical" i]')?.getAttribute("href")?.trim() || null;

        const metaRobots = (doc.querySelector('meta[name="robots" i]')?.getAttribute("content") || "").toLowerCase();
        const xRobots = (res.headers.get("x-robots-tag") || "").toLowerCase();
        const noindex = metaRobots.includes("noindex") || xRobots.includes("noindex");

        // Strip scripts/styles for visible text checks
        const bodyClone = doc.body?.cloneNode(true) as Element | undefined;
        bodyClone?.querySelectorAll("script, style, noscript").forEach((el) => el.remove());
        const visibleText = (bodyClone?.textContent || "").replace(/\s+/g, " ").trim();
        const wordCount = visibleText ? visibleText.split(" ").filter(Boolean).length : 0;

        // 1 Technical checks
        const ldScripts = Array.from(doc.querySelectorAll('script[type="application/ld+json" i]'));
        const microdataCount = doc.querySelectorAll("[itemscope]").length;
        if (ldScripts.length === 0 && microdataCount === 0) {
          addHit("tech-4", pageUrl, "No JSON-LD or Microdata found");
        }

        const faqQuestions: string[] = [];
        for (const sc of ldScripts) {
          const raw = (sc.textContent || "").trim();
          if (!raw) continue;
          try {
            const parsed = JSON.parse(raw);
            const checkObj = (obj: Record<string, unknown>) => {
              for (const dateField of ["datePublished", "dateModified", "uploadDate", "startDate"]) {
                const dv = obj[dateField];
                if (dv !== undefined) {
                  const s = String(dv).trim();
                  if (!s || !/^\d{4}-\d{2}-\d{2}/.test(s)) {
                    addHit("tech-6", pageUrl, `${dateField}: "${s || "empty"}"`);
                  }
                }
              }
              if (obj["@type"] === "FAQPage" && Array.isArray(obj.mainEntity)) {
                for (const q of obj.mainEntity) {
                  if (q && typeof q === "object" && "name" in q) {
                    faqQuestions.push(String((q as { name: unknown }).name || "").trim());
                  }
                }
              }
              if (Array.isArray(obj["@graph"])) {
                for (const g of obj["@graph"]) {
                  if (g && typeof g === "object") checkObj(g as Record<string, unknown>);
                }
              }
            };
            if (Array.isArray(parsed)) parsed.forEach((p) => p && typeof p === "object" && checkObj(p));
            else if (parsed && typeof parsed === "object") checkObj(parsed);
          } catch (err) {
            addHit("tech-1", pageUrl, `JSON-LD syntax error: ${(err as Error).message}`);
          }
        }

        if (faqQuestions.length > 0) {
          const lowerVis = visibleText.toLowerCase();
          const missingQ = faqQuestions.find((q) => q.length > 8 && !lowerVis.includes(q.toLowerCase().slice(0, 30)));
          if (missingQ) {
            addHit("tech-9", pageUrl, `FAQ schema question not found in visible text: "${missingQ.slice(0, 60)}"`);
          }
        }

        if (!title || !description) {
          addHit("tech-2", pageUrl, `Missing: ${!title ? "Title" : ""}${!title && !description ? " & " : ""}${!description ? "Meta Description" : ""}`);
        }
        if (title.length > 60) addHit("tech-7", pageUrl, `Title length: ${title.length} chars`);
        if (description && description.length < 120) addHit("tech-8-short", pageUrl, `Description length: ${description.length} chars`);
        if (description && description.length > 155) addHit("tech-8-long", pageUrl, `Description length: ${description.length} chars`);

        const ogImg = doc.querySelector('meta[property="og:image" i]')?.getAttribute("content")?.trim();
        const ogTitle = doc.querySelector('meta[property="og:title" i]')?.getAttribute("content")?.trim();
        const ogDesc = doc.querySelector('meta[property="og:description" i]')?.getAttribute("content")?.trim();
        if (!ogImg || !ogTitle || !ogDesc) {
          addHit("tech-5", pageUrl, `Missing OG: ${[!ogImg && "og:image", !ogTitle && "og:title", !ogDesc && "og:description"].filter(Boolean).join(", ")}`);
        }

        // Form fields without accessible label
        const inputs = Array.from(doc.querySelectorAll("input, select, textarea")).filter((el) => {
          const t = (el.getAttribute("type") || "text").toLowerCase();
          return !["hidden", "submit", "button", "reset", "image"].includes(t);
        });
        const unlabeled = inputs.filter((el) => {
          const id = el.getAttribute("id");
          const hasFor = id ? Boolean(doc.querySelector(`label[for="${id}"]`)) : false;
          const hasWrap = Boolean(el.closest("label"));
          const hasAria = Boolean(el.getAttribute("aria-label") || el.getAttribute("aria-labelledby"));
          return !hasFor && !hasWrap && !hasAria;
        });
        if (unlabeled.length > 0) {
          addHit("tech-10", pageUrl, `${unlabeled.length} form field(s) missing <label> or aria-label`);
        }

        // Hidden / thank-you heading before main H1
        const allH1s = Array.from(doc.querySelectorAll("h1"));
        if (allH1s.length > 1 && /thank\s*you/i.test(allH1s[0].textContent || "")) {
          addHit("tech-11", pageUrl, `First H1 is "${(allH1s[0].textContent || "").trim()}"`);
        }

        // Lorem ipsum
        if (/\blorem\s+ipsum\b/i.test(html)) {
          addHit("tech-13", pageUrl, "Lorem ipsum found in HTML");
        }

        // Render-blocking YouTube / head scripts
        const blockingHeadScripts = Array.from(doc.querySelectorAll("head script[src]")).filter(
          (s) => !s.hasAttribute("async") && !s.hasAttribute("defer") && (s.getAttribute("type") || "") !== "module"
        );
        const blockingYt = Array.from(doc.querySelectorAll("script[src*='youtube'], script[src*='youtu.be']")).filter(
          (s) => !s.hasAttribute("async") && !s.hasAttribute("defer")
        );
        if (blockingHeadScripts.length > 0 || blockingYt.length > 0) {
          addHit("tech-14", pageUrl, `${blockingHeadScripts.length + blockingYt.length} blocking script(s) without async/defer`);
        }

        // Images missing width/height
        const imgsNoSize = Array.from(doc.querySelectorAll("img")).filter(
          (img) => !img.getAttribute("width") || !img.getAttribute("height")
        );
        if (imgsNoSize.length > 0) {
          addHit("tech-15", pageUrl, `${imgsNoSize.length} image(s) missing width/height`);
        }

        // Heavy HTML > 250 KB
        if (htmlSizeBytes > 250 * 1024) {
          addHit("tech-16", pageUrl, `${Math.round(htmlSizeBytes / 1024)} KB HTML`);
        }

        // Missing security headers
        if (!res.headers.get("content-security-policy") || !res.headers.get("x-frame-options")) {
          addHit("tech-18", pageUrl, "Missing CSP and/or X-Frame-Options header");
        }

        // Links analysis
        const anchors = Array.from(doc.querySelectorAll("a[href]"));
        const internalLinks: { href: string; text: string }[] = [];
        let utmCount = 0;
        let deadLinks = 0;
        let httpLinks = 0;
        let vagueLinks = 0;
        let bareUrlLinks = 0;

        for (const a of anchors) {
          const rawHref = (a.getAttribute("href") || "").trim();
          const aText = (a.textContent || "").replace(/\s+/g, " ").trim();
          if (!rawHref || rawHref === "#" || /^javascript:/i.test(rawHref)) {
            deadLinks++;
            continue;
          }
          if (/^http:\/\//i.test(rawHref)) httpLinks++;

          let resolvedHref = rawHref;
          try {
            resolvedHref = new URL(rawHref, finalUrl || pageUrl).href;
          } catch {
            continue;
          }

          if (resolvedHref.startsWith(origin)) {
            internalLinks.push({ href: resolvedHref, text: aText });
            if (/[?&]utm_/i.test(resolvedHref)) utmCount++;
            if (["learn more", "here", "read more", "click here", "more"].includes(aText.toLowerCase())) {
              vagueLinks++;
            }
            if (/^https?:\/\//i.test(aText) && !pageUrl.includes("/llm-info")) {
              bareUrlLinks++;
            }
            // Discover additional internal pages (bounded when sitemap already supplied URLs to avoid infinite facet loops)
            const norm = normalizeKey(resolvedHref);
            const allowLinkExpand = sitemapUrlCount === 0
              ? discoveredUrls.length < maxLinkDiscovery
              : (!crawlAllSitemap && discoveredUrls.length < maxPages);
            if (!queuedSet.has(norm) && allowLinkExpand && !/\.(pdf|png|jpg|jpeg|webp|svg|zip|xml)(\?|$)/i.test(norm)) {
              queuedSet.add(norm);
              discoveredUrls.push(resolvedHref.split("#")[0]);
            }
          }
        }

        if (utmCount > 0) addHit("tech-3", pageUrl, `${utmCount} internal link(s) with UTM tags`);
        if (deadLinks > 0) addHit("tech-12", pageUrl, `${deadLinks} empty / '#' / javascript: link(s)`);
        if (httpLinks > 0) addHit("tech-19", pageUrl, `${httpLinks} insecure http:// link(s)`);
        if (vagueLinks > 0) addHit("links-10", pageUrl, `${vagueLinks} vague anchor text link(s)`);
        if (bareUrlLinks > 0) addHit("links-13", pageUrl, `${bareUrlLinks} bare URL link text(s)`);

        // Body-only links (exclude header, nav, footer) for "in its text" checks
        const bodyLinkClone = doc.body?.cloneNode(true) as Element | undefined;
        bodyLinkClone?.querySelectorAll("header, nav, footer, [role='navigation']").forEach((el) => el.remove());
        const bodyLinks: { href: string; text: string }[] = [];
        for (const a of Array.from(bodyLinkClone?.querySelectorAll("a[href]") || [])) {
          const rawHref = (a.getAttribute("href") || "").trim();
          if (!rawHref || rawHref === "#" || /^javascript:/i.test(rawHref)) continue;
          try {
            const resolved = new URL(rawHref, finalUrl || pageUrl).href;
            if (resolved.startsWith(origin)) {
              bodyLinks.push({ href: resolved, text: (a.textContent || "").replace(/\s+/g, " ").trim() });
            }
          } catch { /* ignore */ }
        }

        // Page-type specific body-link checks (excluding header/nav/footer)
        const pathname = new URL(pageUrl).pathname.toLowerCase();
        const linksToProduct = bodyLinks.some((l) =>
          PRODUCT_PATH_PREFIXES.some((p) => new URL(l.href).pathname.toLowerCase().startsWith(p))
        );
        if (pathname.startsWith("/blog/") && !linksToProduct) {
          addHit("links-1", pageUrl, "Blog post body has 0 links to product pages");
        }
        if (/esign|e-sign|electronic-sign/i.test(`${pathname} ${title}`) && pathname.startsWith("/blog/") && !linksToProduct) {
          addHit("links-2", pageUrl, "eSignature post body does not link to product page");
        }
        if (pathname.startsWith("/alternative/") && !bodyLinks.some((l) => new URL(l.href).pathname.toLowerCase().startsWith("/pricing"))) {
          addHit("links-6", pageUrl, "Comparison page body does not link to /pricing");
        }
        const compPostSlugs = [
          "docusign-api-pricing", "docusign-for-hr", "docusign-iam-pricing",
          "docusign-not-working-troubleshooting-tips", "is-docusign-hipaa-compliant",
          "what-is-a-docusign-envelope", "what-is-docusign",
          "dropbox-sign-pricing", "zoho-sign-pricing",
        ];
        if (compPostSlugs.some((s) => pathname.includes(s)) && !bodyLinks.some((l) => new URL(l.href).pathname.toLowerCase().startsWith("/alternative/"))) {
          addHit("links-7", pageUrl, "Competitor post body does not link to /alternative/... comparison page");
        }
        if (pathname.startsWith("/case-study/") && !linksToProduct) {
          addHit("links-8", pageUrl, "Customer story body does not link to any product/integration");
        }
        if (pathname.startsWith("/blog/") && /contract/i.test(pathname) && !bodyLinks.some((l) => {
          const lp = new URL(l.href).pathname.toLowerCase();
          return lp.includes("contract-management") || lp.includes("contract-insights");
        })) {
          addHit("links-9", pageUrl, "Contract post body does not link to contract product page");
        }

        // Brand facts & Conversion text checks
        if (/\b(free\s+plan|free\s+forever|3\s+documents?\s+per\s+month)\b/i.test(visibleText)) {
          addHit("brand-3", pageUrl, "Mentions free plan / free forever / 3 documents per month");
        }
        if (/\$(?:8|12|15|25)\b/.test(visibleText) && /business|pricing|plan/i.test(visibleText)) {
          addHit("brand-4", pageUrl, "Mentions stale price ($8/$12/$15/$25)");
        }
        if (/save\s+30%\s+on\s+all\s+plans|save\s+(?:25|33)%\s+with\s+yearly/i.test(visibleText)) {
          addHit("brand-5", pageUrl, "Old saving claim (25%/33%/Save 30% On All Plans)");
        }
        if (/black\s+friday/i.test(visibleText)) {
          addHit("brand-9", pageUrl, "Contains 'Black Friday' banner/text");
        }
        const oldComp = visibleText.match(/\b(HelloSign|Eversign|RightSignature|eSign Genie)\b/);
        if (oldComp && !new RegExp(`formerly\\s+${oldComp[1]}`, "i").test(visibleText)) {
          addHit("brand-10", pageUrl, `Mentions old competitor name "${oldComp[1]}"`);
        }
        const oldPlan = visibleText.match(/\b(Business Plus|Build Your Plan)\b/i);
        if (oldPlan) {
          addHit("brand-10a", pageUrl, `Mentions old plan name "${oldPlan[1]}"`);
        }
        if (/hipaa\s+certifi(ed|cations?)/i.test(visibleText)) {
          addHit("brand-10e", pageUrl, "Contains 'HIPAA certified/certifications'");
        }
        if (/\bDocuSign\b/.test(visibleText)) {
          addHit("brand-11", pageUrl, "Uses camelCase 'DocuSign' instead of 'Docusign'");
        }
        if (/\b48,000(?!\+)/.test(visibleText)) {
          addHit("brand-12", pageUrl, "Contains '48,000' without '+'");
        }
        const typo = visibleText.match(/\b(Managing Dirfector|eSigntaure|annouced|forgivness|HIPPA|upto)\b/i);
        if (typo) {
          addHit("brand-15", pageUrl, `Typo found: "${typo[1]}"`);
        }
        if (/\bsigneasy\b/.test(visibleText)) {
          addHit("conv-14", pageUrl, "Lowercase 'signeasy' found in copy");
        }
        if (/start\s+esign\s+trial/i.test(visibleText)) {
          addHit("conv-button-words", pageUrl, "Uses 'Start eSign Trial' wording");
        }
        if (/trust\s*seal/i.test(visibleText)) {
          addHit("brand-trust-seal", pageUrl, visibleText.match(/.{0,30}trust\s*seal.{0,50}/i)?.[0] || "Mentions Trust Seal");
        }
        if (/\b(1M\+\s*(?:active\s+users|professionals)|10\s*million\s*users|130,000|100,000\s*business)/i.test(visibleText)) {
          addHit("brand-user-numbers", pageUrl, visibleText.match(/\b(1M\+\s*(?:active\s+users|professionals)|10\s*million\s*users|130,000|100,000\s*business)/i)?.[0] || "User number variance");
        }
        if (ldScripts.some((s) => /twitter\.com\/signeasy/i.test(s.textContent || ""))) {
          addHit("brand-twitter-schema", pageUrl, "JSON-LD contains twitter.com/signeasy");
        }
        if (/\b(within\s+48\s+hours|under\s+24\s+hours)\b/i.test(visibleText)) {
          addHit("brand-setup-time", pageUrl, visibleText.match(/\b(within\s+48\s+hours|under\s+24\s+hours)\b/i)?.[0] || "Setup time");
        }
        if (/\b3\s+documents?\s+free\b/i.test(visibleText)) {
          addHit("conv-3-docs-free", pageUrl, "Contains '3 documents free'");
        }
        if (/best\s+in\s+the\s+world/i.test(visibleText)) {
          addHit("conv-best-in-world", pageUrl, "Contains 'best in the world'");
        }
        if (/\b(salary\s+updates|changes\s+in\s+salary)\b/i.test(visibleText)) {
          addHit("conv-salary-quote", pageUrl, visibleText.match(/\b(salary\s+updates|changes\s+in\s+salary)\b/i)?.[0] || "Salary quote");
        }
        if (/\b(slow\s+customer\s+support|clunky\s+ui)\b/i.test(visibleText)) {
          addHit("conv-rival-facts", pageUrl, visibleText.match(/\b(slow\s+customer\s+support|clunky\s+ui)\b/i)?.[0] || "Rival claim");
        }
        if (/(is\s+a\s+best\s+docusign\s+alternative|an\s+easy-to-use\s+esignatures)/i.test(visibleText)) {
          addHit("conv-grammar-slips", pageUrl, visibleText.match(/(is\s+a\s+best\s+docusign\s+alternative|an\s+easy-to-use\s+esignatures)/i)?.[0] || "Grammar slip");
        }

        // Sitemap content checks
        const normPage = normalizeKey(pageUrl);
        const inSitemap = sitemapEntryMap.has(normPage);
        if (inSitemap) {
          if (canonical && normalizeKey(canonical) !== normPage) {
            addHit("sitemap-2", pageUrl, `Canonical points to ${canonical}`);
          }
          if (noindex) {
            addHit("sitemap-4", pageUrl, "Listed in sitemap with noindex");
          }
          if (/\b(covid|ppp\s+loan|blackberry|ios\s+7|201[5-9]|202[0-2])\b/i.test(`${title} ${h1}`)) {
            addHit("sitemap-5", pageUrl, `Dated title/H1: "${title || h1}"`);
          }
          if (wordCount < 150) {
            addHit("sitemap-7", pageUrl, `Thin page: ${wordCount} words`);
          }
        }

        crawledRecords.push({
          url: pageUrl,
          finalUrl,
          statusCode: res.status,
          htmlSizeBytes,
          title,
          description,
          h1,
          wordCount,
          canonical,
          noindex,
          internalLinks,
          inlinksCount: 0,
          inSitemap,
        });
      } catch {
        failedPages++;
      }
    }
  };

  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, discoveredUrls.length) }, () => worker()));

  // 3. Probe lost / expected paths
  await Promise.allSettled(
    LOST_PROBE_PATHS.map(async (p) => {
      const probeUrl = `${origin}${p}`;
      try {
        const { response: res, finalUrl, redirectChain } = await safeFetchWithSsrfCheck(probeUrl, {
          headers: BROWSER_HEADERS,
          signal: AbortSignal.timeout(8000),
        });
        if (res.status === 404 || res.status >= 400) {
          addHit("lost-paths", probeUrl, `HTTP ${res.status} Not Found`);
        } else if (redirectChain.length > 2) {
          addHit("lost-paths", probeUrl, `Multi-hop redirect (${redirectChain.length} hops) -> ${finalUrl}`);
        }
      } catch {
        // ignore network timeout
      }
    })
  );

  // 4. Cross-page link graph & duplicate H1s
  const recordByKey = new Map<string, CrawledPageRecord>();
  const h1Groups = new Map<string, string[]>();
  for (const rec of crawledRecords) {
    recordByKey.set(normalizeKey(rec.url), rec);
    if (rec.h1) {
      const hk = rec.h1.toLowerCase();
      if (!h1Groups.has(hk)) h1Groups.set(hk, []);
      h1Groups.get(hk)!.push(rec.url);
    }
  }

  for (const rec of crawledRecords) {
    const srcKey = normalizeKey(rec.url);
    const seenTargets = new Set<string>();
    for (const l of rec.internalLinks) {
      const tKey = normalizeKey(l.href);
      if (tKey !== srcKey && !seenTargets.has(tKey)) {
        seenTargets.add(tKey);
        const targetRec = recordByKey.get(tKey);
        if (targetRec) targetRec.inlinksCount++;
      }
    }
  }

  const rootKey = normalizeKey(targetUrl);
  for (const rec of crawledRecords) {
    if (normalizeKey(rec.url) !== rootKey) {
      if (rec.inlinksCount === 0) addHit("links-4", rec.url, "0 internal inlinks from crawled pages");
      else if (rec.inlinksCount === 1) addHit("links-5", rec.url, "Only 1 internal inlink");
    }
    if (rec.noindex && rec.inlinksCount > 0) {
      addHit("lost-4", rec.url, `Noindex page still has ${rec.inlinksCount} internal inlink(s)`);
    }
  }

  for (const [hk, urls] of h1Groups.entries()) {
    if (urls.length > 1) {
      for (const u of urls) {
        addHit("sitemap-8", u, `Duplicate H1 ("${hk.slice(0, 50)}") shared across ${urls.length} pages`);
      }
    }
  }

  const issues: SuperCustomIssue[] = ISSUE_DEFS.map((def) => ({
    ...def,
    affectedUrls: issueMap.get(def.id) || [],
  }));

  return {
    success: true,
    targetUrl,
    origin,
    pagesScanned: crawledRecords.length,
    failedPages,
    totalUrlsDiscovered: discoveredUrls.length,
    durationMs: Date.now() - startTime,
    partial,
    issues,
  };
}
