import { parseHTML } from "linkedom";
import { safeFetchWithSsrfCheck } from "./ssrfValidator.js";
import { extractSitemapUrls } from "./sitemapExtractor.js";
import type { RedirectExtractionResult, RedirectHop, RedirectingLinkEntry } from "../src/types.js";

export interface ExtractRedirectsOptions {
  url?: string;
  pageUrls?: string[];
  mode?: "crawl" | "single" | "batch";
  maxPages?: number;
}

interface RedirectProbeResult {
  isRedirect: boolean;
  isBroken: boolean;
  statusCode: number;
  finalStatusCode: number;
  redirectTarget: string;
  finalUrl: string;
  hops: number;
  isLoop: boolean;
  chain: RedirectHop[];
}

const DEFAULT_MAX_PAGES = 5000000;
const HARD_MAX_PAGES = 5000000;
const SITEMAP_MAX_DEPTH = 7;
const IS_SERVERLESS = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
const SOFT_TIME_BUDGET_MS = IS_SERVERLESS ? 300000 : 24 * 60 * 60 * 1000; // 5 mins per batch on Vercel, 24h on localhost

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "Accept-Encoding": "gzip, deflate, br",
  "Connection": "keep-alive",
};

const TWO_PART_TLDS = new Set([
  "co.uk", "org.uk", "ac.uk", "gov.uk", "net.uk", "me.uk", "ltd.uk", "edu.uk",
  "com.au", "net.au", "org.au", "edu.au", "gov.au",
  "co.in", "net.in", "org.in", "firm.in", "gov.in", "ac.in", "nic.in",
  "co.nz", "co.jp", "co.kr", "co.za", "ac.za", "co.il", "co.id", "co.th", "co.ke",
  "com.br", "com.mx", "com.sg", "com.hk", "com.cn", "net.cn", "org.cn",
  "com.tr", "com.tw", "com.my", "com.ph", "com.vn", "com.ua", "com.ar",
  "com.co", "com.pe", "com.pk", "com.bd", "com.ng",
]);

/**
 * Extracts the registrable root domain so all subdomains (e.g. blog.example.com,
 * app.example.com, www.example.com, example.com) are treated as part of the same site.
 */
export function getRootDomain(hostname: string): string {
  const clean = hostname.toLowerCase().replace(/^www\./, "").replace(/\.+$/, "");
  const parts = clean.split(".").filter(Boolean);
  if (parts.length <= 2) return clean;
  const lastTwo = `${parts[parts.length - 2]}.${parts[parts.length - 1]}`;
  if (TWO_PART_TLDS.has(lastTwo) && parts.length >= 3) {
    return `${parts[parts.length - 3]}.${lastTwo}`;
  }
  return lastTwo;
}

function normalizeUrlWithoutHash(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.hash = "";
    return parsed.href;
  } catch {
    return rawUrl.split("#")[0].trim();
  }
}

function isSameSite(urlA: string, rootHost: string): boolean {
  try {
    const parsed = new URL(urlA);
    const hostA = parsed.hostname.toLowerCase().replace(/\.+$/, "");
    const rootDomain = getRootDomain(rootHost);
    return hostA === rootDomain || hostA.endsWith(`.${rootDomain}`);
  } catch {
    return false;
  }
}

function isSkippableHref(href: string): boolean {
  const trimmed = href.trim().toLowerCase();
  return (
    !trimmed ||
    trimmed.startsWith("#") ||
    trimmed.startsWith("mailto:") ||
    trimmed.startsWith("tel:") ||
    trimmed.startsWith("javascript:") ||
    trimmed.startsWith("data:") ||
    trimmed.startsWith("blob:")
  );
}

/**
 * Extracts all internal <a href="..."> links from a page's HTML.
 */
export function extractInternalLinksFromHtml(
  html: string,
  pageUrl: string,
  rootHost: string
): Array<{ url: string; anchorText: string }> {
  const { document } = parseHTML(html);

  // Respect <base href="..."> when resolving relative URLs
  let baseUrl = pageUrl;
  const baseEl = document.querySelector("base[href]");
  if (baseEl) {
    const rawBase = (baseEl.getAttribute("href") || "").trim();
    if (rawBase) {
      try {
        const resolvedBase = new URL(rawBase, pageUrl);
        if (resolvedBase.protocol === "http:" || resolvedBase.protocol === "https:") {
          baseUrl = resolvedBase.href;
        }
      } catch {
        // Ignore malformed <base> href
      }
    }
  }

  const anchors = document.querySelectorAll("a[href]");
  const results: Array<{ url: string; anchorText: string }> = [];
  const seenOnPage = new Set<string>();

  for (const a of anchors) {
    const rawHref = (a.getAttribute("href") || "").trim();
    if (isSkippableHref(rawHref)) continue;

    let resolved: string;
    try {
      const parsed = new URL(rawHref, baseUrl);
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") continue;
      parsed.hash = "";
      resolved = parsed.href;
    } catch {
      continue;
    }

    if (!isSameSite(resolved, rootHost)) continue;
    // Skip common non-HTML static asset extensions to focus on page/route links
    if (/\.(png|jpe?g|gif|webp|svg|ico|woff2?|ttf|eot|css|js|mp4|mp3|zip)(\?|$)/i.test(resolved)) {
      continue;
    }

    if (!seenOnPage.has(resolved)) {
      seenOnPage.add(resolved);
      const anchorText = (a.textContent || "").replace(/\s+/g, " ").trim().slice(0, 120);
      results.push({ url: resolved, anchorText });
    }
  }

  return results;
}

/**
 * Probes a single URL without auto-following redirects so we capture exact 3xx status and Location target.
 * Follows up to 10 hops manually to compute finalUrl, hop count, full chain, and loop detection.
 */
async function probeRedirectStatus(targetUrl: string): Promise<RedirectProbeResult> {
  const maxHops = 10;
  let currentUrl = targetUrl;
  let firstStatusCode = 0;
  let firstTarget = "";
  let hops = 0;
  let isLoop = false;
  const chain: RedirectHop[] = [];
  const visited = new Set<string>([currentUrl]);

  let finalStatusCode = 0;
  for (let i = 0; i < maxHops; i++) {
    let res: Response | null = null;
    try {
      const headAttempt = await safeFetchWithSsrfCheck(currentUrl, {
        method: "HEAD",
        followRedirects: false,
        headers: BROWSER_HEADERS,
        signal: AbortSignal.timeout(6000),
      });
      res = headAttempt.response;

      // Some servers/WAFs block or misreport HEAD with 400, 403, 404, 405, or 501; retry with GET
      if (
        res.status === 400 ||
        res.status === 403 ||
        res.status === 404 ||
        res.status === 405 ||
        res.status === 501
      ) {
        res.body?.cancel().catch(() => {});
        const getAttempt = await safeFetchWithSsrfCheck(currentUrl, {
          method: "GET",
          followRedirects: false,
          headers: BROWSER_HEADERS,
          signal: AbortSignal.timeout(6000),
        });
        res = getAttempt.response;
      }
    } catch {
      break;
    }

    if (!res) break;
    // Drain/cancel body to prevent socket/memory leaks during probing
    res.body?.cancel().catch(() => {});

    const isRedirect = res.status >= 300 && res.status < 400;
    const location = res.headers.get("location");
    if (hops === 0 && !isRedirect) {
      firstStatusCode = res.status;
    }
    finalStatusCode = res.status;

    if (isRedirect && location) {
      let nextUrl: string;
      try {
        nextUrl = new URL(location, currentUrl).href;
      } catch {
        break;
      }

      chain.push({ url: currentUrl, statusCode: res.status });
      if (hops === 0) {
        firstStatusCode = res.status;
        firstTarget = nextUrl;
      }
      hops++;

      if (visited.has(nextUrl)) {
        isLoop = true;
        currentUrl = nextUrl;
        break;
      }
      visited.add(nextUrl);
      currentUrl = nextUrl;
      continue;
    }

    if (hops > 0) {
      chain.push({ url: currentUrl, statusCode: res.status });
    }
    break;
  }

  return {
    isRedirect: hops > 0 && firstStatusCode >= 300 && firstStatusCode < 400,
    isBroken: firstStatusCode >= 400 || finalStatusCode >= 400,
    statusCode: firstStatusCode,
    finalStatusCode,
    redirectTarget: firstTarget || (firstStatusCode >= 400 ? `(HTTP ${firstStatusCode} Broken)` : ""),
    finalUrl: currentUrl,
    hops,
    isLoop,
    chain,
  };
}

/**
 * Main engine: crawls target page(s), extracts internal links, probes each unique internal link
 * for 3xx redirects, and returns (pageUrl, redirectingUrl) pairs.
 */
export async function extractRedirectingLinks(
  options: ExtractRedirectsOptions
): Promise<RedirectExtractionResult> {
  const startTime = Date.now();
  const mode: "crawl" | "single" | "batch" =
    options.mode || (Array.isArray(options.pageUrls) && options.pageUrls.length > 0 ? "batch" : "crawl");
  const maxPages = Math.min(Math.max(1, options.maxPages || DEFAULT_MAX_PAGES), HARD_MAX_PAGES);
  const warnings: string[] = [];

  let targetUrl = (options.url || "").trim();
  if (!targetUrl && Array.isArray(options.pageUrls) && options.pageUrls.length > 0) {
    targetUrl = options.pageUrls[0].trim();
  }

  if (!targetUrl) {
    return {
      success: false,
      targetUrl: "",
      mode,
      pagesScanned: 0,
      uniqueInternalLinksChecked: 0,
      totalRedirectingLinks: 0,
      entries: [],
      error: "Please enter a valid website or page URL.",
      durationMs: Date.now() - startTime,
    };
  }

  if (!/^https?:\/\//i.test(targetUrl)) {
    targetUrl = `https://${targetUrl}`;
  }

  let parsedRoot: URL;
  try {
    parsedRoot = new URL(targetUrl);
  } catch {
    return {
      success: false,
      targetUrl,
      mode,
      pagesScanned: 0,
      uniqueInternalLinksChecked: 0,
      totalRedirectingLinks: 0,
      entries: [],
      error: `Invalid URL format: ${targetUrl}`,
      durationMs: Date.now() - startTime,
    };
  }

  const rootHost = parsedRoot.hostname;
  const normalizedTarget = normalizeUrlWithoutHash(parsedRoot.href);

  // 1. Determine list of pages to scan
  let pagesToScan: string[] = [];

  if (mode === "single") {
    pagesToScan = [normalizedTarget];
  } else if (mode === "batch") {
    const rawList = Array.isArray(options.pageUrls) ? options.pageUrls : [];
    pagesToScan = Array.from(
      new Set(
        rawList
          .map((u) => u.trim())
          .filter(Boolean)
          .map((u) => (/^https?:\/\//i.test(u) ? u : `https://${u}`))
          .map(normalizeUrlWithoutHash)
      )
    ).slice(0, maxPages);

    if (pagesToScan.length === 0) {
      pagesToScan = [normalizedTarget];
    }
  } else {
    // mode === "crawl": try sitemap first for fast discovery, then fallback/augment with BFS from homepage
    const discovered = new Set<string>([normalizedTarget]);
    try {
      const origin = `${parsedRoot.protocol}//${parsedRoot.host}`;
      const sitemapRes = await extractSitemapUrls({
        sitemapUrl: origin,
        maxUrls: maxPages,
        maxDepth: SITEMAP_MAX_DEPTH,
      });
      if (sitemapRes.success && sitemapRes.urlStrings.length > 0) {
        for (const u of sitemapRes.urlStrings) {
          if (discovered.size >= maxPages) break;
          if (isSameSite(u, rootHost)) {
            discovered.add(normalizeUrlWithoutHash(u));
          }
        }
      }
    } catch {
      // Fall back to internal link BFS below
    }
    pagesToScan = Array.from(discovered).slice(0, maxPages);
  }

  // 2. Fetch pages and collect (pageUrl, internalLink, anchorText)
  // Also discover subdomain sitemaps dynamically when links to subdomains (e.g. docs.example.com) are seen
  const pageLinkOccurrences: Array<{ pageUrl: string; linkUrl: string; anchorText: string }> = [];
  const uniqueInternalLinks = new Set<string>();
  const scannedPages = new Set<string>();
  let successfulPages = 0;
  let failedPagesCount = 0;
  let lastFetchError = "";
  const queue = [...pagesToScan];
  const queuedSet = new Set<string>(pagesToScan);
  const discoveredSubdomains = new Set<string>([parsedRoot.host.toLowerCase()]);

  const pageBatchSize = 10;
  while (queue.length > 0 && scannedPages.size < maxPages) {
    if (Date.now() - startTime > SOFT_TIME_BUDGET_MS * 0.6) {
      warnings.push(`Stopped scanning additional pages at ${scannedPages.size} pages to stay within execution budget.`);
      break;
    }

    const batch = queue.splice(0, Math.min(pageBatchSize, maxPages - scannedPages.size));
    const newlyDiscoveredSubdomainOrigins: string[] = [];

    await Promise.allSettled(
      batch.map(async (pageUrl) => {
        if (scannedPages.has(pageUrl)) return;
        scannedPages.add(pageUrl);

        try {
          const { response, finalUrl } = await safeFetchWithSsrfCheck(pageUrl, {
            method: "GET",
            headers: BROWSER_HEADERS,
            signal: AbortSignal.timeout(8000),
          });

          if (!response.ok) {
            response.body?.cancel().catch(() => {});
            failedPagesCount++;
            lastFetchError = `HTTP ${response.status} ${response.statusText} at ${pageUrl}`;
            return;
          }
          const contentType = (response.headers.get("content-type") || "").toLowerCase();
          if (contentType && !contentType.includes("text/html") && !contentType.includes("application/xhtml")) {
            response.body?.cancel().catch(() => {});
            return;
          }

          const html = await response.text();
          successfulPages++;
          const effectivePageUrl = normalizeUrlWithoutHash(finalUrl || pageUrl);
          const links = extractInternalLinksFromHtml(html, effectivePageUrl, rootHost);

          for (const item of links) {
            pageLinkOccurrences.push({
              pageUrl: effectivePageUrl,
              linkUrl: item.url,
              anchorText: item.anchorText,
            });
            uniqueInternalLinks.add(item.url);

            if (mode === "crawl") {
              try {
                const linkParsed = new URL(item.url);
                const linkHost = linkParsed.host.toLowerCase();
                if (!discoveredSubdomains.has(linkHost)) {
                  discoveredSubdomains.add(linkHost);
                  newlyDiscoveredSubdomainOrigins.push(`${linkParsed.protocol}//${linkParsed.host}`);
                }
              } catch {
                // ignore
              }

              if (!queuedSet.has(item.url) && scannedPages.size + queue.length < maxPages) {
                queuedSet.add(item.url);
                // Prioritize subdomain entrypoints so they aren't starved by root sitemap pages
                if (new URL(item.url).host.toLowerCase() !== parsedRoot.host.toLowerCase()) {
                  queue.unshift(item.url);
                } else {
                  queue.push(item.url);
                }
              }
            }
          }
        } catch (err: unknown) {
          failedPagesCount++;
          lastFetchError = err instanceof Error ? err.message : String(err);
        }
      })
    );

    // Fetch sitemaps for any newly discovered subdomains (e.g. docs.signeasy.com) up to 7 penetration
    if (mode === "crawl" && newlyDiscoveredSubdomainOrigins.length > 0 && scannedPages.size < maxPages) {
      await Promise.allSettled(
        newlyDiscoveredSubdomainOrigins.map(async (subOrigin) => {
          try {
            const subSitemap = await extractSitemapUrls({
              sitemapUrl: subOrigin,
              maxUrls: maxPages,
              maxDepth: SITEMAP_MAX_DEPTH,
            });
            if (subSitemap.success && subSitemap.urlStrings.length > 0) {
              for (const u of subSitemap.urlStrings) {
                if (scannedPages.size + queue.length >= maxPages) break;
                const norm = normalizeUrlWithoutHash(u);
                if (!queuedSet.has(norm) && isSameSite(norm, rootHost)) {
                  queuedSet.add(norm);
                  queue.unshift(norm);
                }
              }
            }
          } catch {
            // ignore
          }
        })
      );
    }
  }

  // If zero HTML pages were successfully fetched, report a clear failure
  if (successfulPages === 0 && failedPagesCount > 0) {
    return {
      success: false,
      targetUrl: normalizedTarget,
      mode,
      pagesScanned: 0,
      failedPagesCount,
      uniqueInternalLinksChecked: 0,
      totalRedirectingLinks: 0,
      redirectChainsCount: 0,
      redirectLoopsCount: 0,
      entries: [],
      error: `Could not scan ${normalizedTarget}: ${lastFetchError || "All target pages failed to load."}`,
      durationMs: Date.now() - startTime,
    };
  }

  if (failedPagesCount > 0) {
    warnings.push(`${failedPagesCount} page(s) could not be fetched and were skipped (last error: ${lastFetchError}).`);
  }

  // 3. Probe each unique internal link for 3xx redirects
  const probeCache = new Map<string, RedirectProbeResult>();
  const linkList = Array.from(uniqueInternalLinks);
  const probeBatchSize = 25;

  for (let i = 0; i < linkList.length; i += probeBatchSize) {
    if (Date.now() - startTime > SOFT_TIME_BUDGET_MS) {
      warnings.push(
        `Checked ${probeCache.size} of ${linkList.length} unique internal links before reaching time budget.`
      );
      break;
    }

    const chunk = linkList.slice(i, i + probeBatchSize);
    await Promise.allSettled(
      chunk.map(async (linkUrl) => {
        const probe = await probeRedirectStatus(linkUrl);
        probeCache.set(linkUrl, probe);
      })
    );
  }

  // 4. Build (pageUrl, redirectingUrl / broken 404/4xx) output entries
  const entries: RedirectingLinkEntry[] = [];
  const seenPairs = new Set<string>();
  let totalRedirectingLinks = 0;
  let totalBrokenLinks = 0;
  let total404Links = 0;
  let redirectChainsCount = 0;
  let redirectLoopsCount = 0;

  for (const occ of pageLinkOccurrences) {
    const probe = probeCache.get(occ.linkUrl);
    if (!probe || (!probe.isRedirect && !probe.isBroken)) continue;

    const pairKey = `${occ.pageUrl}|||${occ.linkUrl}`;
    if (seenPairs.has(pairKey)) continue;
    seenPairs.add(pairKey);

    if (probe.isRedirect) totalRedirectingLinks++;
    if (probe.isBroken) totalBrokenLinks++;
    if (probe.statusCode === 404 || probe.finalStatusCode === 404) total404Links++;
    if (probe.hops >= 2) redirectChainsCount++;
    if (probe.isLoop) redirectLoopsCount++;

    entries.push({
      pageUrl: occ.pageUrl,
      redirectingUrl: occ.linkUrl,
      statusCode: probe.statusCode,
      finalStatusCode: probe.finalStatusCode || undefined,
      redirectTarget: probe.redirectTarget,
      finalUrl: probe.finalUrl,
      hops: probe.hops,
      isLoop: probe.isLoop || undefined,
      chain: probe.chain.length > 0 ? probe.chain : undefined,
      anchorText: occ.anchorText || undefined,
    });
  }

  return {
    success: true,
    targetUrl: normalizedTarget,
    mode,
    pagesScanned: successfulPages,
    failedPagesCount: failedPagesCount > 0 ? failedPagesCount : undefined,
    uniqueInternalLinksChecked: probeCache.size,
    totalRedirectingLinks,
    totalBrokenLinks,
    total404Links,
    redirectChainsCount,
    redirectLoopsCount,
    entries,
    discoveredUrls: linkList,
    warnings: warnings.length > 0 ? warnings : undefined,
    durationMs: Date.now() - startTime,
  };
}
