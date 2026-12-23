import zlib from "node:zlib";
import { safeFetchWithSsrfCheck } from "./ssrfValidator.js";
import type { SitemapExtractionResult, SitemapUrlEntry } from "../src/types.js";

export const DEFAULT_MAX_SITEMAP_URLS = 5000000;
export const DEFAULT_MAX_SITEMAP_DEPTH = 25;
const MAX_DECOMPRESSED_BYTES = 50 * 1024 * 1024; // 50 MB zip-bomb guard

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
 * Normalize a URL for deduplication: lowercase scheme & host only, preserve path & query case.
 */
export function normalizeSitemapUrlKey(rawUrl: string): string {
  const trimmed = rawUrl.trim();
  try {
    const parsed = new URL(trimmed);
    const protocol = parsed.protocol.toLowerCase();
    const host = parsed.host.toLowerCase();
    const pathname = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, "") : parsed.pathname;
    return `${protocol}//${host}${pathname}${parsed.search}`;
  } catch {
    return trimmed.replace(/\/+$/, "");
  }
}

/**
 * Safely decompress gzip-encoded sitemap buffers (e.g. .xml.gz) with a 50MB output cap.
 */
export function decompressIfGzipped(buffer: Buffer): string {
  if (buffer.length >= 2 && buffer[0] === 0x1f && buffer[1] === 0x8b) {
    const decompressed = zlib.gunzipSync(buffer, { maxOutputLength: MAX_DECOMPRESSED_BYTES });
    return decompressed.toString("utf8");
  }
  return buffer.toString("utf8");
}

/**
 * Check if the XML is a sitemap index (links to other sitemaps) vs a urlset
 */
export function isSitemapIndex(xml: string): boolean {
  return /<(?:[a-zA-Z0-9_-]+:)?sitemapindex[\s>]/i.test(xml);
}

/**
 * Check if text looks like an XML document (including RSS/Atom sitemaps)
 */
export function isXmlContent(text: string): boolean {
  const trimmed = text.trim();
  return (
    trimmed.startsWith("<?xml") ||
    /<(?:[a-zA-Z0-9_-]+:)?(urlset|sitemapindex|rss|feed)[\s>]/i.test(trimmed) ||
    (trimmed.startsWith("<") && /<\/(?:[a-zA-Z0-9_-]+:)?(loc|link)>/i.test(trimmed))
  );
}

/**
 * Parse page URLs from RSS 2.0 (<item><link>) or Atom (<entry><link href="...">) feeds
 */
export function parseRssOrAtomXml(xml: string, sitemapSource: string): SitemapUrlEntry[] {
  const results: SitemapUrlEntry[] = [];
  const seen = new Set<string>();

  // RSS 2.0 <item>
  const itemRegex = /<item(?:\s[^>]*)?>([\s\S]*?)<\/item>/gi;
  let match: RegExpExecArray | null;
  while ((match = itemRegex.exec(xml)) !== null) {
    const block = match[1];
    const linkMatch = /<link(?:\s[^>]*)?>([\s\S]*?)<\/link>/i.exec(block);
    if (!linkMatch) continue;
    const loc = cleanXmlString(linkMatch[1]);
    if (!loc || !/^https?:\/\//i.test(loc)) continue;
    const key = normalizeSitemapUrlKey(loc);
    if (seen.has(key)) continue;
    seen.add(key);
    const pubDateMatch = /<(?:pubDate|dc:date)(?:\s[^>]*)?>([\s\S]*?)<\/(?:pubDate|dc:date)>/i.exec(block);
    results.push({
      loc,
      lastmod: pubDateMatch ? cleanXmlString(pubDateMatch[1]) : null,
      changefreq: null,
      priority: null,
      sitemapSource,
    });
  }

  // Atom <entry>
  if (results.length === 0) {
    const entryRegex = /<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/gi;
    while ((match = entryRegex.exec(xml)) !== null) {
      const block = match[1];
      const hrefMatch = /<link\b[^>]*\bhref=["']([^"']+)["'][^>]*>/i.exec(block);
      if (!hrefMatch) continue;
      const loc = cleanXmlString(hrefMatch[1]);
      if (!loc || !/^https?:\/\//i.test(loc)) continue;
      const key = normalizeSitemapUrlKey(loc);
      if (seen.has(key)) continue;
      seen.add(key);
      const updatedMatch = /<(?:updated|published)(?:\s[^>]*)?>([\s\S]*?)<\/(?:updated|published)>/i.exec(block);
      results.push({
        loc,
        lastmod: updatedMatch ? cleanXmlString(updatedMatch[1]) : null,
        changefreq: null,
        priority: null,
        sitemapSource,
      });
    }
  }

  return results;
}

/**
 * Parse page URLs from a <urlset> XML block with metadata (<loc>, <lastmod>, <changefreq>, <priority>)
 * Supports XML namespaces (e.g. <sm:url>, <sm:loc>) and RSS/Atom fallback.
 */
export function parseUrlsetXml(xml: string, sitemapSource: string): SitemapUrlEntry[] {
  const results: SitemapUrlEntry[] = [];
  const seen = new Set<string>();

  // Extract <url> blocks (namespace-aware)
  const urlBlockRegex = /<(?:[a-zA-Z0-9_-]+:)?url(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?url>/gi;
  let match: RegExpExecArray | null;

  while ((match = urlBlockRegex.exec(xml)) !== null) {
    const block = match[1];

    const locMatch = /<(?:[a-zA-Z0-9_-]+:)?loc(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?loc>/i.exec(block);
    if (!locMatch) continue;

    const loc = cleanXmlString(locMatch[1]);
    if (!loc || !/^https?:\/\//i.test(loc)) continue;

    const key = normalizeSitemapUrlKey(loc);
    if (seen.has(key)) continue;
    seen.add(key);

    const lastmodMatch = /<(?:[a-zA-Z0-9_-]+:)?lastmod(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?lastmod>/i.exec(block);
    const changefreqMatch = /<(?:[a-zA-Z0-9_-]+:)?changefreq(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?changefreq>/i.exec(block);
    const priorityMatch = /<(?:[a-zA-Z0-9_-]+:)?priority(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?priority>/i.exec(block);

    results.push({
      loc,
      lastmod: lastmodMatch ? cleanXmlString(lastmodMatch[1]) : null,
      changefreq: changefreqMatch ? cleanXmlString(changefreqMatch[1]).toLowerCase() : null,
      priority: priorityMatch ? cleanXmlString(priorityMatch[1]) : null,
      sitemapSource,
    });
  }

  // Fallback for RSS 2.0 / Atom feeds used as sitemaps
  if (results.length === 0 && /<(?:rss|feed)[\s>]/i.test(xml)) {
    return parseRssOrAtomXml(xml, sitemapSource);
  }

  // Fallback if <url> blocks weren't captured properly (e.g. malformed XML with bare <loc>)
  if (results.length === 0) {
    const bareLocRegex = /<(?:[a-zA-Z0-9_-]+:)?loc(?:\s[^>]*)?>([^<]+)<\/(?:[a-zA-Z0-9_-]+:)?loc>/gi;
    let bareMatch: RegExpExecArray | null;
    while ((bareMatch = bareLocRegex.exec(xml)) !== null) {
      const loc = cleanXmlString(bareMatch[1]);
      if (loc && /^https?:\/\//i.test(loc)) {
        const key = normalizeSitemapUrlKey(loc);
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

  const sitemapBlockRegex = /<(?:[a-zA-Z0-9_-]+:)?sitemap(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?sitemap>/gi;
  let match: RegExpExecArray | null;

  while ((match = sitemapBlockRegex.exec(xml)) !== null) {
    const block = match[1];
    const locMatch = /<(?:[a-zA-Z0-9_-]+:)?loc(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?loc>/i.exec(block);
    if (!locMatch) continue;

    const loc = cleanXmlString(locMatch[1]);
    if (!loc || !/^https?:\/\//i.test(loc)) continue;

    const key = normalizeSitemapUrlKey(loc);
    if (seen.has(key)) continue;
    seen.add(key);

    const lastmodMatch = /<(?:[a-zA-Z0-9_-]+:)?lastmod(?:\s[^>]*)?>([\s\S]*?)<\/(?:[a-zA-Z0-9_-]+:)?lastmod>/i.exec(block);
    results.push({
      loc,
      lastmod: lastmodMatch ? cleanXmlString(lastmodMatch[1]) : null,
    });
  }

  // Fallback for bare <loc> inside <sitemapindex>
  if (results.length === 0) {
    const bareLocRegex = /<(?:[a-zA-Z0-9_-]+:)?loc(?:\s[^>]*)?>([^<]+)<\/(?:[a-zA-Z0-9_-]+:)?loc>/gi;
    let bareMatch: RegExpExecArray | null;
    while ((bareMatch = bareLocRegex.exec(xml)) !== null) {
      const loc = cleanXmlString(bareMatch[1]);
      if (loc && /^https?:\/\//i.test(loc)) {
        const key = normalizeSitemapUrlKey(loc);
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
      const key = normalizeSitemapUrlKey(trimmed);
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
 * Fetch sitemap content safely with SSRF protection and .xml.gz decompression
 */
async function fetchSitemapUrl(url: string): Promise<{ content: string | null; finalUrl: string | null; error?: string }> {
  try {
    const { response: res, finalUrl } = await safeFetchWithSsrfCheck(url, {
      maxSizeBytes: MAX_DECOMPRESSED_BYTES,
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
        "Accept": "application/xml,text/xml,application/gzip,text/plain,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.9",
        "Accept-Encoding": "gzip, deflate, br",
        "Connection": "keep-alive",
      },
      signal: AbortSignal.timeout(15000),
    });

    if (res.ok) {
      const ab = await res.arrayBuffer();
      const buf = Buffer.from(ab);
      const text = decompressIfGzipped(buf);
      return { content: text, finalUrl };
    }
    return { content: null, finalUrl, error: `HTTP ${res.status} ${res.statusText}` };
  } catch (err: unknown) {
    const msg = err instanceof Error ? err.message : String(err);
    return { content: null, finalUrl: null, error: msg };
  }
}

/**
 * Discover sitemaps for a domain if only domain or bad path was provided.
 * Supports multiple Sitemap: directives in robots.txt and common paths (.xml, .xml.gz, .txt).
 */
async function discoverSitemapsForDomain(baseUrl: string): Promise<Array<{ content: string; url: string }>> {
  let origin: string;
  try {
    const parsed = new URL(baseUrl);
    origin = `${parsed.protocol}//${parsed.host}`;
  } catch {
    origin = baseUrl.replace(/\/+$/, "");
  }

  const discovered: Array<{ content: string; url: string }> = [];
  const seenUrls = new Set<string>();

  // 1. Try robots.txt first to check all declared Sitemap: lines
  try {
    const robotsRes = await fetchSitemapUrl(`${origin}/robots.txt`);
    if (robotsRes.content) {
      const sitemapMatches = Array.from(robotsRes.content.matchAll(/^\s*Sitemap:\s*(\S+)/gim));
      const candidateUrls = sitemapMatches
        .map((sm) => sm[1].trim())
        .filter((u) => /^https?:\/\//i.test(u));

      if (candidateUrls.length > 0) {
        const chunkSize = 10;
        for (let i = 0; i < candidateUrls.length; i += chunkSize) {
          const chunk = candidateUrls.slice(i, i + chunkSize);
          const results = await Promise.allSettled(
            chunk.map(async (declaredUrl) => {
              const declaredRes = await fetchSitemapUrl(declaredUrl);
              if (declaredRes.content && (isXmlContent(declaredRes.content) || declaredRes.content.includes("http"))) {
                return { content: declaredRes.content, url: declaredRes.finalUrl || declaredUrl };
              }
              return null;
            })
          );
          for (const r of results) {
            if (r.status === "fulfilled" && r.value) {
              const key = normalizeSitemapUrlKey(r.value.url);
              if (!seenUrls.has(key)) {
                seenUrls.add(key);
                discovered.push(r.value);
              }
            }
          }
        }
        if (discovered.length > 0) {
          return discovered;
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
    "/sitemap.xml.gz",
    "/sitemap_index.xml.gz",
    "/sitemap.txt",
  ];

  for (const path of candidatePaths) {
    const testUrl = `${origin}${path}`;
    const res = await fetchSitemapUrl(testUrl);
    if (res.content && (isXmlContent(res.content) || res.content.includes("http"))) {
      discovered.push({ content: res.content, url: res.finalUrl || testUrl });
      return discovered;
    }
  }

  return discovered;
}

async function traverseAndExtract(params: {
  initialContent: string;
  rootUrl: string;
  additionalRoots?: Array<{ content: string; url: string }>;
  maxUrls: number;
  maxDepth: number;
  maxSitemapLinks?: number;
  warnings: string[];
}): Promise<{ pageEntries: SitemapUrlEntry[]; sitemapsChecked: string[]; isIndex: boolean }> {
  const { initialContent, rootUrl, additionalRoots = [], maxUrls, maxDepth, maxSitemapLinks, warnings } = params;
  const sitemapsChecked: string[] = [rootUrl];
  const visitedSitemaps = new Set<string>([normalizeSitemapUrlKey(rootUrl)]);
  const pageEntries: SitemapUrlEntry[] = [];
  const seen = new Set<string>();
  const isIndex = isSitemapIndex(initialContent) || additionalRoots.length > 0;

  const collectUrlsFromContent = (content: string, sourceUrl: string) => {
    const parsed = isXmlContent(content)
      ? parseUrlsetXml(content, sourceUrl)
      : parseTextSitemap(content, sourceUrl);

    for (const entry of parsed) {
      const key = normalizeSitemapUrlKey(entry.loc);
      if (!seen.has(key)) {
        seen.add(key);
        pageEntries.push(entry);
        if (pageEntries.length >= maxUrls) break;
      }
    }
  };

  const traverseIndex = async (indexContent: string, currentDepth: number): Promise<void> => {
    if (currentDepth >= maxDepth || pageEntries.length >= maxUrls) return;
    if (maxSitemapLinks && sitemapsChecked.length >= maxSitemapLinks) return;

    const childSitemaps = parseSitemapIndexXml(indexContent).filter((child) => {
      const norm = normalizeSitemapUrlKey(child.loc);
      if (visitedSitemaps.has(norm)) return false;
      visitedSitemaps.add(norm);
      return true;
    });

    const chunkSize = 5;
    for (let i = 0; i < childSitemaps.length && pageEntries.length < maxUrls; i += chunkSize) {
      if (maxSitemapLinks && sitemapsChecked.length >= maxSitemapLinks) {
        warnings.push(`Reached maxSitemapLinks limit (${maxSitemapLinks}). Some child sitemaps were skipped.`);
        break;
      }
      const allowedRemaining = maxSitemapLinks ? Math.max(0, maxSitemapLinks - sitemapsChecked.length) : chunkSize;
      const chunk = childSitemaps.slice(i, Math.min(i + Math.min(chunkSize, allowedRemaining), childSitemaps.length));
      if (chunk.length === 0) break;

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

  if (!isSitemapIndex(initialContent)) {
    collectUrlsFromContent(initialContent, rootUrl);
  } else {
    await traverseIndex(initialContent, 0);
  }

  for (const extra of additionalRoots) {
    if (pageEntries.length >= maxUrls) break;
    const key = normalizeSitemapUrlKey(extra.url);
    if (visitedSitemaps.has(key)) continue;
    visitedSitemaps.add(key);
    sitemapsChecked.push(extra.url);
    if (isSitemapIndex(extra.content)) {
      await traverseIndex(extra.content, 0);
    } else {
      collectUrlsFromContent(extra.content, extra.url);
    }
  }

  return { pageEntries, sitemapsChecked, isIndex };
}

/**
 * Core engine: Extract all page URLs from an entered sitemap (URL or raw XML)
 */
export async function extractSitemapUrls(options: ExtractSitemapOptions): Promise<SitemapExtractionResult> {
  const startTime = Date.now();
  const maxUrls = options.maxUrls && options.maxUrls > 0 ? options.maxUrls : DEFAULT_MAX_SITEMAP_URLS;
  const maxDepth = Math.min(Math.max(1, options.maxDepth || DEFAULT_MAX_SITEMAP_DEPTH), 50);
  const maxSitemapLinks =
    options.maxSitemapLinks && options.maxSitemapLinks > 0 ? options.maxSitemapLinks : undefined;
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
      maxSitemapLinks,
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
      (/\.xml(\.gz)?(\?|$)/i.test(parsed.pathname) ||
       /\.txt(\?|$)/i.test(parsed.pathname) ||
       /sitemap/i.test(parsed.pathname));
  } catch {
    isDirectSitemapUrl = /\.xml(\.gz)?(\?|$)/i.test(targetUrl) || /sitemap/i.test(targetUrl);
  }

  // Check if target URL looks like an XML file or just a domain
  const initialRes = await fetchSitemapUrl(targetUrl);
  let resolvedSitemapUrl = targetUrl;
  let sitemapContent = initialRes.content;
  let additionalRoots: Array<{ content: string; url: string }> = [];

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
    const discovered = await discoverSitemapsForDomain(targetUrl);
    if (discovered.length > 0) {
      sitemapContent = discovered[0].content;
      resolvedSitemapUrl = discovered[0].url;
      additionalRoots = discovered.slice(1);
    } else {
      return {
        success: false,
        sitemapUrl: targetUrl,
        totalUrls: 0,
        urls: [],
        urlStrings: [],
        sitemapsChecked: [targetUrl],
        isIndex: false,
        error: `No valid XML sitemap found at ${targetUrl}. We checked /sitemap.xml, /sitemap_index.xml, /sitemap.xml.gz, and robots.txt. (${reason})`,
        durationMs: Date.now() - startTime,
      };
    }
  }

  const { pageEntries, sitemapsChecked, isIndex } = await traverseAndExtract({
    initialContent: sitemapContent,
    rootUrl: resolvedSitemapUrl,
    additionalRoots,
    maxUrls,
    maxDepth,
    maxSitemapLinks,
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
