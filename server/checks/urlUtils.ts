import type { PageCheckInput, SfIssue } from "./types.js";

const TRACKING_PARAMS = new Set([
  "utm_source", "utm_medium", "utm_campaign", "utm_term", "utm_content",
  "gclid", "fbclid", "msclkid", "mc_cid", "mc_eid", "_ga",
]);

/**
 * Normalizes a URL: lowercase scheme+host, strip hash fragment, optionally strip
 * tracking parameters, preserve path case.
 */
export function normalizeCrawlUrl(
  rawUrl: string,
  options?: { baseHref?: string; stripTrackingParams?: boolean }
): string {
  try {
    const parsed = options?.baseHref ? new URL(rawUrl, options.baseHref) : new URL(rawUrl);
    parsed.hash = "";
    parsed.protocol = parsed.protocol.toLowerCase();
    parsed.hostname = parsed.hostname.toLowerCase();
    if (options?.stripTrackingParams) {
      for (const key of [...parsed.searchParams.keys()]) {
        if (TRACKING_PARAMS.has(key.toLowerCase())) {
          parsed.searchParams.delete(key);
        }
      }
    }
    return parsed.href;
  } catch {
    return rawUrl.split("#")[0].trim();
  }
}

/**
 * Normalizes a URL into a canonical comparison key for duplicate-variant detection
 * (strips www., trailing slash, protocol, and hash).
 */
export function urlVariantKey(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase().replace(/^www\./, "");
    const path = parsed.pathname.length > 1 ? parsed.pathname.replace(/\/+$/, "") : parsed.pathname;
    return `${host}${path}${parsed.search}`;
  } catch {
    return rawUrl.toLowerCase();
  }
}

export function runUrlChecks(page: PageCheckInput): SfIssue[] {
  const issues: SfIssue[] = [];
  const raw = page.url;
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return issues;
  }

  const pathname = parsed.pathname;

  // Non-ASCII characters
  if (/[^\x20-\x7E]/.test(raw) || /%[89A-Fa-f][0-9A-Fa-f]/.test(raw)) {
    issues.push({
      id: "url-non-ascii",
      category: "URL",
      status: "warn",
      label: "URL Contains Non-ASCII Characters",
      detail: `URL contains non-ASCII or percent-encoded characters: ${raw}`,
      value: raw,
    });
  }

  // Underscores
  if (pathname.includes("_")) {
    issues.push({
      id: "url-underscores",
      category: "URL",
      status: "info",
      label: "URL Contains Underscores",
      detail: `URL path contains underscores (_): ${pathname}`,
      value: pathname,
    });
  }

  // Uppercase
  if (/[A-Z]/.test(pathname)) {
    issues.push({
      id: "url-uppercase",
      category: "URL",
      status: "warn",
      label: "URL Contains Uppercase Characters",
      detail: `URL path contains uppercase characters: ${pathname}`,
      value: pathname,
    });
  }

  // Multiple slashes
  if (/\/\/+/.test(pathname)) {
    issues.push({
      id: "url-multiple-slashes",
      category: "URL",
      status: "warn",
      label: "URL Contains Multiple Slashes",
      detail: `URL path contains consecutive slashes: ${pathname}`,
      value: pathname,
    });
  }

  // Repetitive path segments
  const segments = pathname.split("/").filter(Boolean);
  let hasRepetitive = false;
  for (let i = 1; i < segments.length; i++) {
    if (segments[i].toLowerCase() === segments[i - 1].toLowerCase()) {
      hasRepetitive = true;
      break;
    }
  }
  if (hasRepetitive) {
    issues.push({
      id: "url-repetitive-path",
      category: "URL",
      status: "warn",
      label: "Repetitive Path Segments",
      detail: `URL repeats consecutive path segments: ${pathname}`,
      value: pathname,
    });
  }

  // Contains space
  if (raw.includes(" ") || raw.includes("%20")) {
    issues.push({
      id: "url-contains-space",
      category: "URL",
      status: "warn",
      label: "URL Contains Spaces",
      detail: `URL contains spaces or %20 encoding: ${raw}`,
      value: raw,
    });
  }

  // Internal search URLs
  const hasSearchParam = ["s", "q", "search", "query", "keyword"].some((k) => parsed.searchParams.has(k));
  if (hasSearchParam || /\/search(?:\/|$)/i.test(pathname)) {
    issues.push({
      id: "url-internal-search",
      category: "URL",
      status: "warn",
      label: "Internal Search URL",
      detail: `URL appears to be an internal search results page: ${raw}`,
      value: raw,
    });
  }

  // Parameters
  if (parsed.search.length > 0) {
    issues.push({
      id: "url-parameters",
      category: "URL",
      status: "info",
      label: "URL Contains Query Parameters",
      detail: `URL has query string: ${parsed.search}`,
      value: parsed.search,
    });
  }

  // Over 115 chars
  if (raw.length > 115) {
    issues.push({
      id: "url-over-115-chars",
      category: "URL",
      status: "info",
      label: "URL Over 115 Characters",
      detail: `URL length is ${raw.length} characters (recommended <= 115).`,
      value: String(raw.length),
    });
  }

  return issues;
}
