import { safeFetchWithSsrfCheck } from "./ssrfValidator.js";
import type { SitemapExtractionResult, SitemapUrlEntry } from "../src/types";

export const DEFAULT_MAX_SITEMAP_URLS = 5000000;
export const DEFAULT_MAX_SITEMAP_LINKS = 7;
export const DEFAULT_MAX_SITEMAP_DEPTH = 7;

export interface ExtractSitemapOptions {
  sitemapUrl?: string;
  url?: string;
  xml?: string;
  sitemapXml?: string;
  maxUrls?: number;
  maxSitemapLinks?: number;
  maxDepth?: number;
}

/**
 * Unescapes standard XML entities & CDATA
 */
export function cleanXmlString(raw: string): string {
  if (!raw) return "";
  let s = raw.trim();
  // Strip CDATA if present
  s = s.replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1");
  // Unescape standard entities
  s = s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'");
  // Numeric character references e.g. &#38; or &#x26;
  s = s.replace(/&#(\d+);/g, (_, dec) => {
    try {
      return String.fromCharCode(parseInt(dec, 10));
    } catch {
      return "";
    }
  });
  s = s.replace(/&#x([0-9a-f]+);/gi, (_, hex) => {
    try {
      return String.fromCharCode(parseInt(hex, 16));
    } catch {
      return "";
    }
  });
  return s.trim();
}

/**
 * Check if the XML is a sitemap index (links to other sitemaps) vs a urlset
 */
export function isSitemapIndex(xml: string): boolean {
  return /<sitemapindex[\s>]/i.test(xml);
}

/**
 * Check if text looks like an XML document
 */
export function isXmlContent(text: string): boolean {
  const trimmed = text.trim();
  return (
    trimmed.startsWith("<?xml") ||
    /<(urlset|sitemapindex)[\s>]/i.test(trimmed) ||
    (trimmed.startsWith("<") && /<\/loc>/i.test(trimmed))
  );
}

/**
 * Parse page URLs from a <urlset> XML block with metadata (<loc>, <lastmod>, <changefreq>, <priority>)
 */
export function parseUrlsetXml(xml: string, sitemapSource: string): SitemapUrlEntry[] {
  const results: SitemapUrlEntry[] = [];
  const seen = new Set<string>();

  // Extract <url> blocks
  const urlBlockRegex = /<url[\s>]([\s\S]*?)<\/url>/gi;
  let match: RegExpExecArray | null;

  while ((match = urlBlockRegex.exec(xml)) !== null) {
    const block = match[1];

    const locMatch = /<loc>([\s\S]*?)<\/loc>/i.exec(block);
    if (!locMatch) continue;

    const loc = cleanXmlString(locMatch[1]);
    if (!loc || !/^https?:\/\//i.test(loc)) continue;

    const key = loc.toLowerCase().replace(/\/+$/, "");
    if (seen.has(key)) continue;
    seen.add(key);

    const lastmodMatch = /<lastmod>([\s\S]*?)<\/lastmod>/i.exec(block);
    const changefreqMatch = /<changefreq>([\s\S]*?)<\/changefreq>/i.exec(block);
    const priorityMatch = /<priority>([\s\S]*?)<\/priority>/i.exec(block);

    results.push({
      loc,
      lastmod: lastmodMatch ? cleanXmlString(lastmodMatch[1]) : null,
      changefreq: changefreqMatch ? cleanXmlString(changefreqMatch[1]).toLowerCase() : null,
      priority: priorityMatch ? cleanXmlString(priorityMatch[1]) : null,
      sitemapSource,
    });
  }

  // Fallback if <url> blocks weren't captured properly (e.g. malformed XML with bare <loc>)
  if (results.length === 0) {
    const bareLocRegex = /<loc>([^<]+)<\/loc>/gi;
    let bareMatch: RegExpExecArray | null;
    while ((bareMatch = bareLocRegex.exec(xml)) !== null) {
      const loc = cleanXmlString(bareMatch[1]);
      if (loc && /^https?:\/\//i.test(loc)) {
        const key = loc.toLowerCase().replace(/\/+$/, "");
        if (!seen.has(key)) {
          seen.add(key);
          results.push({
            loc,
            lastmod: null,
            changefreq: null,
            priority: null,
            sitemapSource,
          });
        }
      }
    }
  }

  return results;
}

/**
 * Parse child sitemap URLs from a <sitemapindex> XML block
 */
export function parseSitemapIndexXml(xml: string): { loc: string; lastmod?: string | null }[] {
  const results: { loc: string; lastmod?: string | null }[] = [];
  const seen = new Set<string>();

  const sitemapBlockRegex = /<sitemap[\s>]([\s\S]*?)<\/sitemap>/gi;
  let match: RegExpExecArray | null;

  while ((match = sitemapBlockRegex.exec(xml)) !== null) {
    const block = match[1];
    const locMatch = /<loc>([\s\S]*?)<\/loc>/i.exec(block);
    if (!locMatch) continue;

    const loc = cleanXmlString(locMatch[1]);
    if (!loc || !/^https?:\/\//i.test(loc)) continue;

    const key = loc.toLowerCase().replace(/\/+$/, "");
    if (seen.has(key)) continue;
    seen.add(key);

    const lastmodMatch = /<lastmod>([\s\S]*?)<\/lastmod>/i.exec(block);
    results.push({
      loc,
      lastmod: lastmodMatch ? cleanXmlString(lastmodMatch[1]) : null,
    });
  }

  // Fallback for bare <loc> inside <sitemapindex>
  if (results.length === 0) {
    const bareLocRegex = /<loc>([^<]+)<\/loc>/gi;
    let bareMatch: RegExpExecArray | null;
    while ((bareMatch = bareLocRegex.exec(xml)) !== null) {
      const loc = cleanXmlString(bareMatch[1]);
      if (loc && /^https?:\/\//i.test(loc)) {
        const key = loc.toLowerCase().replace(/\/+$/, "");
        if (!seen.has(key)) {
          seen.add(key);
          results.push({ loc, lastmod: null });
        }
      }
    }
  }

  return results;
}

/**
 * Parse plain-text sitemaps (one URL per line)
 */
export function parseTextSitemap(text: string, sitemapSource: string): SitemapUrlEntry[] {
  const results: SitemapUrlEntry[] = [];
  const seen = new Set<string>();
  const lines = text.split(/[\r\n]+/);

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    if (/^https?:\/\//i.test(trimmed)) {
      const key = trimmed.toLowerCase().replace(/\/+$/, "");
      if (!seen.has(key)) {
        seen.add(key);
        results.push({
          loc: trimmed,
          lastmod: null,
          changefreq: null,
          priority: null,
          sitemapSource,
        });
      }
    }
  }
  return results;
}

/**
 * Fetch sitemap content safely with SSRF protection
 */
async function fetchSitemapUrl(url: string): Promise<{ content: string | null; finalUrl: string | null; error?: string }> {
  try {
    const { response: res, finalUrl } = await safeFetchWithSsrfCheck(url, {
      maxSizeBytes: 50 * 1024 * 1024, // 50 MB standard XML sitemap limit
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
        "Accept": "application/xml,text/xml,text/plain,*/*",
        "Accept-Encoding": "gzip, deflate, br",
        "Connection": "keep-alive",
      },
      signal: AbortSignal.timeout(15000),
    });

    if (res.ok) {
      const text = await res.text();
      return { content: text, finalUrl };
    }
    return { content: null, finalUrl, error: `HTTP ${res.status} ${res.statusText}` };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { content: null, finalUrl: null, error: msg };
  }
}

/**
 * Discover sitemaps for a domain if only domain or bad path was provided
 */
async function discoverSitemapForDomain(baseUrl: string): Promise<{ content: string; url: string } | null> {
  let origin: string;
  try {
    const parsed = new URL(baseUrl);
    origin = `${parsed.protocol}//${parsed.host}`;
  } catch {
    origin = baseUrl.replace(/\/+$/, "");
  }

  // 1. Try robots.txt first to check declared Sitemap: lines
  try {
    const robotsRes = await fetchSitemapUrl(`${origin}/robots.txt`);
    if (robotsRes.content) {
      const sitemapMatches = robotsRes.content.matchAll(/^\s*Sitemap:\s*(\S+)/gim);
      for (const sm of sitemapMatches) {
        const declaredUrl = sm[1].trim();
        if (/^https?:\/\//i.test(declaredUrl)) {
          const declaredRes = await fetchSitemapUrl(declaredUrl);
          if (declaredRes.content && (isXmlContent(declaredRes.content) || declaredRes.content.includes("http"))) {
            return { content: declaredRes.content, url: declaredRes.finalUrl || declaredUrl };
          }
        }
      }
    }
  } catch {
    // continue to candidate paths
  }

  // 2. Try common sitemap paths
  const candidatePaths = [
    "/sitemap.xml",
    "/sitemap_index.xml",
    "/wp-sitemap.xml",
    "/sitemap-index.xml",
    "/sitemaps/sitemap.xml",
  ];

  for (const path of candidatePaths) {
    const testUrl = `${origin}${path}`;
    const res = await fetchSitemapUrl(testUrl);
    if (res.content && (isXmlContent(res.content) || res.content.includes("http"))) {
      return { content: res.content, url: res.finalUrl || testUrl };
    }
  }

  return null;
}

async function traverseAndExtract(params: {
  initialContent: string;
  rootUrl: string;
  maxUrls: number;
  maxDepth: number;
  warnings: string[];
}): Promise<{ pageEntries: SitemapUrlEntry[]; sitemapsChecked: string[]; isIndex: boolean }> {
  const { initialContent, rootUrl, maxUrls, maxDepth, warnings } = params;
  const sitemapsChecked: string[] = [rootUrl];
  const visitedSitemaps = new Set<string>([rootUrl.toLowerCase().replace(/\/+$/, "")]);
  const pageEntries: SitemapUrlEntry[] = [];
  const seen = new Set<string>();
  const isIndex = isSitemapIndex(initialContent);

  const collectUrlsFromContent = (content: string, sourceUrl: string) => {
    const parsed = isXmlContent(content)
      ? parseUrlsetXml(content, sourceUrl)
      : parseTextSitemap(content, sourceUrl);

    for (const entry of parsed) {
      const key = entry.loc.toLowerCase().replace(/\/+$/, "");
      if (!seen.has(key)) {
        seen.add(key);
        pageEntries.push(entry);
        if (pageEntries.length >= maxUrls) break;
      }
    }
  };

  const traverseIndex = async (indexContent: string, currentDepth: number): Promise<void> => {
    if (currentDepth >= maxDepth || pageEntries.length >= maxUrls) return;

    const childSitemaps = parseSitemapIndexXml(indexContent).filter((child) => {
      const norm = child.loc.toLowerCase().replace(/\/+$/, "");
      if (visitedSitemaps.has(norm)) return false;
      visitedSitemaps.add(norm);
      return true;
    });

    const chunkSize = 5;
    for (let i = 0; i < childSitemaps.length && pageEntries.length < maxUrls; i += chunkSize) {
      const chunk = childSitemaps.slice(i, Math.min(i + chunkSize, childSitemaps.length));
      const fetchResults = await Promise.allSettled(
        chunk.map(async (child) => {
          sitemapsChecked.push(child.loc);
          const childRes = await fetchSitemapUrl(child.loc);
          return { childUrl: child.loc, content: childRes.content, error: childRes.error };
        })
      );

      for (const res of fetchResults) {
        if (res.status === "fulfilled" && res.value.content) {
          const { childUrl, content } = res.value;
          if (isSitemapIndex(content)) {
            if (currentDepth + 1 < maxDepth) {
              await traverseIndex(content, currentDepth + 1);
            } else {
              warnings.push(`Reached max penetration depth (${maxDepth}) at nested sitemap index: ${childUrl}`);
            }
          } else {
            collectUrlsFromContent(content, childUrl);
          }
        } else if (res.status === "fulfilled" && res.value.error) {
          warnings.push(`Child sitemap ${res.value.childUrl} could not be loaded: ${res.value.error}`);
        }
        if (pageEntries.length >= maxUrls) break;
      }
    }
  };

  if (!isIndex) {
    collectUrlsFromContent(initialContent, rootUrl);
  } else {
    await traverseIndex(initialContent, 0);
  }

  return { pageEntries, sitemapsChecked, isIndex };
}

/**
 * Core engine: Extract all page URLs from an entered sitemap (URL or raw XML)
 */
export async function extractSitemapUrls(options: ExtractSitemapOptions): Promise<SitemapExtractionResult> {
  const startTime = Date.now();
  const maxUrls = options.maxUrls || DEFAULT_MAX_SITEMAP_URLS;
  const maxDepth = Math.min(Math.max(1, options.maxDepth || options.maxSitemapLinks || DEFAULT_MAX_SITEMAP_DEPTH), 15);
  const warnings: string[] = [];

  // Case 1: Raw XML provided directly
  const rawXml = (options.xml || options.sitemapXml || "").trim();
  if (rawXml) {
    const sourceLabel = options.sitemapUrl || "pasted-xml";
    const { pageEntries, sitemapsChecked, isIndex } = await traverseAndExtract({
      initialContent: rawXml,
      rootUrl: sourceLabel,
      maxUrls,
      maxDepth,
      warnings,
    });

    return {
      success: true,
      sitemapUrl: sourceLabel,
      totalUrls: pageEntries.length,
      urls: pageEntries,
      urlStrings: pageEntries.map((e) => e.loc),
      sitemapsChecked,
      isIndex,
      warnings: warnings.length > 0 ? warnings : undefined,
      durationMs: Date.now() - startTime,
    };
  }

  // Case 2: URL entered
  const rawUrl = (options.sitemapUrl || options.url || "").trim();
  if (!rawUrl) {
    return {
      success: false,
      sitemapUrl: "",
      totalUrls: 0,
      urls: [],
      urlStrings: [],
      sitemapsChecked: [],
      isIndex: false,
      error: "Please enter a valid sitemap URL or domain.",
      durationMs: Date.now() - startTime,
    };
  }

  let targetUrl = rawUrl;
  if (!/^https?:\/\//i.test(targetUrl)) {
    targetUrl = "https://" + targetUrl;
  }

  let isDirectSitemapUrl = false;
  try {
    const parsed = new URL(targetUrl);
    isDirectSitemapUrl =
      parsed.pathname.length > 1 &&
      (/\.xml(\?|$)/i.test(parsed.pathname) ||
       /\.txt(\?|$)/i.test(parsed.pathname) ||
       /sitemap/i.test(parsed.pathname));
  } catch {
    isDirectSitemapUrl = /\.xml(\?|$)/i.test(targetUrl) || /sitemap/i.test(targetUrl);
  }

  // Check if target URL looks like an XML file or just a domain
  const initialRes = await fetchSitemapUrl(targetUrl);
  let resolvedSitemapUrl = targetUrl;
  let sitemapContent = initialRes.content;

  if (!sitemapContent || (!isXmlContent(sitemapContent) && !sitemapContent.includes("http"))) {
    const reason =
      initialRes.error ||
      (sitemapContent
        ? "Response was not valid XML/sitemap text (possible HTML challenge or compressed/truncated stream)"
        : "Empty response or 404 Not Found");

    // If the user specified a specific sitemap URL, do NOT discover other sitemaps on the root domain
    if (isDirectSitemapUrl) {
      return {
        success: false,
        sitemapUrl: targetUrl,
        totalUrls: 0,
        urls: [],
        urlStrings: [],
        sitemapsChecked: [targetUrl],
        isIndex: false,
        error: `Could not retrieve the specified sitemap at ${targetUrl} (${reason}). Crawling was strictly restricted to this provided URL.`,
        durationMs: Date.now() - startTime,
      };
    }

    // Only if a bare domain was entered without a sitemap path, attempt discovery
    const discovered = await discoverSitemapForDomain(targetUrl);
    if (discovered) {
      sitemapContent = discovered.content;
      resolvedSitemapUrl = discovered.url;
    } else {
      return {
        success: false,
        sitemapUrl: targetUrl,
        totalUrls: 0,
        urls: [],
        urlStrings: [],
        sitemapsChecked: [targetUrl],
        isIndex: false,
        error: `No valid XML sitemap found at ${targetUrl}. We checked /sitemap.xml, /sitemap_index.xml, and robots.txt. (${reason})`,
        durationMs: Date.now() - startTime,
      };
    }
  }

  const { pageEntries, sitemapsChecked, isIndex } = await traverseAndExtract({
    initialContent: sitemapContent,
    rootUrl: resolvedSitemapUrl,
    maxUrls,
    maxDepth,
    warnings,
  });

  if (pageEntries.length === 0) {
    return {
      success: false,
      sitemapUrl: resolvedSitemapUrl,
      totalUrls: 0,
      urls: [],
      urlStrings: [],
      sitemapsChecked,
      isIndex,
      error: `Sitemap at ${resolvedSitemapUrl} was found but contained zero valid page URLs in <loc> tags.`,
      durationMs: Date.now() - startTime,
    };
  }

  return {
    success: true,
    sitemapUrl: resolvedSitemapUrl,
    totalUrls: pageEntries.length,
    urls: pageEntries,
    urlStrings: pageEntries.map((e) => e.loc),
    sitemapsChecked,
    isIndex,
    warnings: warnings.length > 0 ? warnings : undefined,
    durationMs: Date.now() - startTime,
  };
}
