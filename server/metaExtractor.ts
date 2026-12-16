import { parseHTML } from "linkedom";
import { safeFetchWithSsrfCheck } from "./ssrfValidator.js";
import type { MetaExtractionEntry, MetaExtractionResult } from "../src/types.js";

const DEFAULT_MAX_META_URLS = 5000;
const CONCURRENCY = 15;

const BROWSER_HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8",
  "Accept-Language": "en-US,en;q=0.9",
  "Accept-Encoding": "gzip, deflate, br",
  "Connection": "keep-alive",
};

export interface ParsedMetaHtml {
  title: string | null;
  description: string | null;
  h1: string | null;
  h1List: string[];
  h1Count: number;
  canonical: string | null;
}

/**
 * Extracts Title, Meta Description, H1(s), and Canonical URL from an HTML string.
 */
export function parseMetaAndH1FromHtml(html: string, pageUrl?: string): ParsedMetaHtml {
  const { document } = parseHTML(html);

  const rawTitle = document.querySelector("title")?.textContent ?? "";
  const title = rawTitle.replace(/\s+/g, " ").trim() || null;

  let rawDesc: string | null = null;
  const metaEls = document.querySelectorAll("meta[name], meta[property]");
  for (const meta of metaEls) {
    const nameAttr = (meta.getAttribute("name") || "").trim().toLowerCase();
    if (nameAttr === "description") {
      rawDesc = meta.getAttribute("content");
      break;
    }
  }
  const description = rawDesc ? rawDesc.replace(/\s+/g, " ").trim() || null : null;

  const h1List = Array.from(document.querySelectorAll("h1"))
    .map((el) => (el.textContent || "").replace(/\s+/g, " ").trim())
    .filter(Boolean);

  const h1 = h1List.length > 0 ? h1List[0] : null;

  let canonical: string | null = null;
  const canonicalEl = document.querySelector('link[rel="canonical"]');
  const rawCanonical = canonicalEl?.getAttribute("href")?.trim();
  if (rawCanonical) {
    try {
      canonical = pageUrl ? new URL(rawCanonical, pageUrl).href : rawCanonical;
    } catch {
      canonical = rawCanonical;
    }
  }

  return {
    title,
    description,
    h1,
    h1List,
    h1Count: h1List.length,
    canonical,
  };
}

function normalizeInputUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const withProto = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(withProto);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    parsed.hash = "";
    return parsed.href;
  } catch {
    return null;
  }
}

export interface ExtractMetaOptions {
  urls: string[];
  maxUrls?: number;
}

/**
 * Fetches each selected URL concurrently (with SSRF protection) and extracts
 * Title, Meta Description, H1, and HTTP status.
 */
export async function extractMetaForUrls(options: ExtractMetaOptions): Promise<MetaExtractionResult> {
  const startTime = Date.now();
  const maxUrls =
    options.maxUrls && options.maxUrls > 0 ? Math.min(options.maxUrls, DEFAULT_MAX_META_URLS) : DEFAULT_MAX_META_URLS;

  const rawList = Array.isArray(options.urls) ? options.urls : [];
  const normalizedList: string[] = [];
  const seen = new Set<string>();
  const warnings: string[] = [];

  for (const raw of rawList) {
    const norm = normalizeInputUrl(String(raw));
    if (!norm) continue;
    if (!seen.has(norm)) {
      seen.add(norm);
      normalizedList.push(norm);
      if (normalizedList.length >= maxUrls) break;
    }
  }

  if (normalizedList.length === 0) {
    return {
      success: false,
      totalRequested: 0,
      totalProcessed: 0,
      missingTitleCount: 0,
      missingDescriptionCount: 0,
      missingH1Count: 0,
      multipleH1Count: 0,
      failedCount: 0,
      entries: [],
      error: "Please provide at least one valid HTTP/HTTPS URL.",
      durationMs: Date.now() - startTime,
    };
  }

  if (rawList.length > maxUrls) {
    warnings.push(`Processed the first ${maxUrls} unique URLs.`);
  }

  const entries: MetaExtractionEntry[] = new Array(normalizedList.length);
  let nextIdx = 0;

  const worker = async () => {
    while (nextIdx < normalizedList.length) {
      const idx = nextIdx++;
      const targetUrl = normalizedList[idx];

      try {
        const { response, finalUrl } = await safeFetchWithSsrfCheck(targetUrl, {
          method: "GET",
          headers: BROWSER_HEADERS,
          signal: AbortSignal.timeout(10000),
        });

        const statusCode = response.status;
        const effectiveUrl = finalUrl || targetUrl;

        if (!response.ok) {
          response.body?.cancel().catch(() => {});
          entries[idx] = {
            url: targetUrl,
            finalUrl: effectiveUrl,
            statusCode,
            title: null,
            titleLength: 0,
            description: null,
            descriptionLength: 0,
            h1: null,
            h1List: [],
            h1Count: 0,
            canonical: null,
            error: `HTTP ${statusCode} ${response.statusText}`.trim(),
          };
          continue;
        }

        const contentType = (response.headers.get("content-type") || "").toLowerCase();
        if (contentType && !contentType.includes("text/html") && !contentType.includes("application/xhtml")) {
          response.body?.cancel().catch(() => {});
          entries[idx] = {
            url: targetUrl,
            finalUrl: effectiveUrl,
            statusCode,
            title: null,
            titleLength: 0,
            description: null,
            descriptionLength: 0,
            h1: null,
            h1List: [],
            h1Count: 0,
            canonical: null,
            error: `Non-HTML content-type: ${contentType}`,
          };
          continue;
        }

        const html = await response.text();
        const parsed = parseMetaAndH1FromHtml(html, effectiveUrl);

        entries[idx] = {
          url: targetUrl,
          finalUrl: effectiveUrl,
          statusCode,
          title: parsed.title,
          titleLength: parsed.title ? parsed.title.length : 0,
          description: parsed.description,
          descriptionLength: parsed.description ? parsed.description.length : 0,
          h1: parsed.h1,
          h1List: parsed.h1List,
          h1Count: parsed.h1Count,
          canonical: parsed.canonical,
        };
      } catch (err: unknown) {
        const msg = err instanceof Error ? err.message : String(err);
        entries[idx] = {
          url: targetUrl,
          finalUrl: targetUrl,
          statusCode: 0,
          title: null,
          titleLength: 0,
          description: null,
          descriptionLength: 0,
          h1: null,
          h1List: [],
          h1Count: 0,
          canonical: null,
          error: msg,
        };
      }
    }
  };

  const workers = Array.from({ length: Math.min(CONCURRENCY, normalizedList.length) }, () => worker());
  await Promise.all(workers);

  let missingTitleCount = 0;
  let missingDescriptionCount = 0;
  let missingH1Count = 0;
  let multipleH1Count = 0;
  let failedCount = 0;

  for (const e of entries) {
    if (e.error) {
      failedCount++;
      continue;
    }
    if (!e.title) missingTitleCount++;
    if (!e.description) missingDescriptionCount++;
    if (e.h1Count === 0) missingH1Count++;
    if (e.h1Count > 1) multipleH1Count++;
  }

  return {
    success: failedCount < entries.length,
    totalRequested: normalizedList.length,
    totalProcessed: entries.length,
    missingTitleCount,
    missingDescriptionCount,
    missingH1Count,
    multipleH1Count,
    failedCount,
    entries,
    warnings: warnings.length > 0 ? warnings : undefined,
    error: failedCount === entries.length ? entries[0]?.error || "All URLs failed to fetch." : undefined,
    durationMs: Date.now() - startTime,
  };
}
