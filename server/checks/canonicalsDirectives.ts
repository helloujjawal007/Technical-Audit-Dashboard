import type { IndexabilityState, PageCheckInput, SfIssue } from "./types.js";

export interface CanonicalsDirectivesSummary {
  canonicalUrl: string | null;
  canonicalType: "self-referencing" | "canonicalised" | "missing" | "multiple" | "invalid";
  directives: string[];
  hasNoindex: boolean;
  hasNofollow: boolean;
  indexability: IndexabilityState;
  indexabilityStatus: string;
  issues: SfIssue[];
}

function getHeader(headers: Record<string, string>, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

/**
 * Parses HTTP Link header for rel="canonical"
 * e.g. Link: <https://example.com/page>; rel="canonical"
 */
export function parseHttpLinkCanonical(linkHeader: string | undefined): string | null {
  if (!linkHeader) return null;
  const parts = linkHeader.split(",");
  for (const part of parts) {
    const match = part.match(/<([^>]+)>[^;]*;\s*rel=["']?canonical["']?/i);
    if (match) return match[1].trim();
  }
  return null;
}

const KNOWN_DIRECTIVES = [
  "index",
  "noindex",
  "follow",
  "nofollow",
  "noarchive",
  "nosnippet",
  "none",
  "noimageindex",
];

function parseRobotsDirectives(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const tokens = raw
    .split(",")
    .map((t) => t.trim().toLowerCase())
    .filter(Boolean);
  const result: string[] = [];
  for (const t of tokens) {
    if (
      KNOWN_DIRECTIVES.includes(t) ||
      t.startsWith("max-snippet:") ||
      t.startsWith("max-image-preview:") ||
      t.startsWith("max-video-preview:") ||
      t.startsWith("unavailable_after:")
    ) {
      result.push(t);
    }
  }
  return result;
}

export function runCanonicalsDirectivesChecks(page: PageCheckInput): CanonicalsDirectivesSummary {
  const { doc, headers } = page;
  const issues: SfIssue[] = [];
  const currentUrl = page.finalUrl || page.url;

  // 1. Canonicals
  const headCanonicals = Array.from(doc.querySelectorAll('head link[rel="canonical" i]'));
  const allCanonicals = Array.from(doc.querySelectorAll('link[rel="canonical" i]'));
  const bodyCanonicals = Array.from(doc.querySelectorAll('body link[rel="canonical" i]'));
  const httpCanonical = parseHttpLinkCanonical(getHeader(headers, "link"));

  if (bodyCanonicals.length > 0) {
    issues.push({
      id: "canonical-outside-head",
      category: "Canonicals",
      status: "fail",
      label: "Canonical Outside <head>",
      detail: `${bodyCanonicals.length} <link rel="canonical"> tag(s) found inside <body> instead of <head>.`,
      value: bodyCanonicals[0].getAttribute("href") || "",
    });
  }

  const htmlHrefs = (headCanonicals.length > 0 ? headCanonicals : allCanonicals)
    .map((el) => (el.getAttribute("href") || "").trim())
    .filter(Boolean);

  let resolvedCanonical: string | null = null;
  let canonicalType: CanonicalsDirectivesSummary["canonicalType"] = "missing";

  if (htmlHrefs.length > 1) {
    canonicalType = "multiple";
    issues.push({
      id: "duplicate-canonical",
      category: "Canonicals",
      status: "fail",
      label: "Multiple Canonical Tags",
      detail: `Found ${htmlHrefs.length} canonical tags in HTML.`,
      value: htmlHrefs.join(" | "),
    });
  }

  const primaryRawCanonical = htmlHrefs[0] || httpCanonical || null;
  if (htmlHrefs[0] && httpCanonical) {
    try {
      const a = new URL(htmlHrefs[0], currentUrl).href;
      const b = new URL(httpCanonical, currentUrl).href;
      if (a !== b) {
        canonicalType = "multiple";
        issues.push({
          id: "duplicate-canonical",
          category: "Canonicals",
          status: "fail",
          label: "Conflicting HTML and HTTP Canonicals",
          detail: `HTML canonical (${a}) differs from HTTP Link canonical (${b}).`,
          value: `${a} vs ${b}`,
        });
      }
    } catch {
      // ignore parse error here
    }
  }

  if (primaryRawCanonical) {
    if (!/^https?:\/\//i.test(primaryRawCanonical)) {
      issues.push({
        id: "canonical-relative",
        category: "Canonicals",
        status: "warn",
        label: "Relative Canonical URL",
        detail: `Canonical uses a relative path (${primaryRawCanonical}) instead of an absolute URL.`,
        value: primaryRawCanonical,
      });
    }

    try {
      const resolved = new URL(primaryRawCanonical, currentUrl);
      resolvedCanonical = resolved.href;
      if (canonicalType !== "multiple") {
        canonicalType = resolved.href === currentUrl ? "self-referencing" : "canonicalised";
      }
    } catch {
      canonicalType = "invalid";
      issues.push({
        id: "canonical",
        category: "Canonicals",
        status: "fail",
        label: "Invalid Canonical URL",
        detail: `Canonical URL is malformed: ${primaryRawCanonical}`,
        value: primaryRawCanonical,
      });
    }
  } else {
    canonicalType = "missing";
    issues.push({
      id: "missing-canonical",
      category: "Canonicals",
      status: "warn",
      label: "Missing Canonical Tag",
      detail: "No <link rel='canonical'> or HTTP Link canonical header found.",
    });
  }

  // 2. Directives (meta robots + X-Robots-Tag)
  const metaRobotsEls = Array.from(
    doc.querySelectorAll('meta[name="robots" i], meta[name="googlebot" i]')
  );
  const metaRaw = metaRobotsEls.map((e) => e.getAttribute("content") || "").join(",");
  const xRobotsRaw = getHeader(headers, "x-robots-tag") || "";

  const metaDirs = parseRobotsDirectives(metaRaw);
  const headerDirs = parseRobotsDirectives(xRobotsRaw);
  const allDirs = Array.from(new Set([...metaDirs, ...headerDirs]));

  const metaNoindex = metaDirs.includes("noindex") || metaDirs.includes("none");
  const metaIndex = metaDirs.includes("index");
  const headerNoindex = headerDirs.includes("noindex") || headerDirs.includes("none");
  const headerIndex = headerDirs.includes("index");

  const metaNofollow = metaDirs.includes("nofollow") || metaDirs.includes("none");
  const metaFollow = metaDirs.includes("follow");
  const headerNofollow = headerDirs.includes("nofollow") || headerDirs.includes("none");
  const headerFollow = headerDirs.includes("follow");

  if ((metaNoindex && headerIndex) || (metaIndex && headerNoindex) || (metaNofollow && headerFollow) || (metaFollow && headerNofollow)) {
    issues.push({
      id: "directives-conflict",
      category: "Directives",
      status: "fail",
      label: "Conflicting Robots Directives",
      detail: `Meta robots (${metaRaw || "none"}) conflicts with X-Robots-Tag (${xRobotsRaw || "none"}).`,
      value: `${metaRaw} | ${xRobotsRaw}`,
    });
  }

  const hasNoindex = metaNoindex || headerNoindex;
  const hasNofollow = metaNofollow || headerNofollow;

  if (hasNoindex) {
    issues.push({
      id: "noindex",
      category: "Directives",
      status: "warn",
      label: "Page Blocked by Noindex",
      detail: `Noindex directive detected (${headerNoindex ? "X-Robots-Tag" : "meta robots"}).`,
      value: allDirs.join(", "),
    });
  }
  if (hasNofollow) {
    issues.push({
      id: "nofollow-directive",
      category: "Directives",
      status: "warn",
      label: "Page Has Nofollow Directive",
      detail: "Nofollow directive prevents crawlers from following links on this page.",
      value: allDirs.join(", "),
    });
  }

  // 3. Indexability (Screaming Frog logic)
  let indexability: IndexabilityState = "Indexable";
  let indexabilityStatus = "Indexable";

  if (page.blockedByRobots) {
    indexability = "Non-Indexable";
    indexabilityStatus = "Blocked by robots.txt";
  } else if (page.statusCode === 0) {
    indexability = "Non-Indexable";
    indexabilityStatus = "No Response";
  } else if (page.statusCode >= 500) {
    indexability = "Non-Indexable";
    indexabilityStatus = "Server Error (5xx)";
  } else if (page.statusCode >= 400) {
    indexability = "Non-Indexable";
    indexabilityStatus = "Client Error (4xx)";
  } else if (page.statusCode >= 300 && page.statusCode < 400) {
    indexability = "Non-Indexable";
    indexabilityStatus = "Redirected";
  } else if (hasNoindex) {
    indexability = "Non-Indexable";
    indexabilityStatus = "noindex";
  } else if (canonicalType === "canonicalised" && resolvedCanonical && resolvedCanonical !== currentUrl) {
    indexability = "Non-Indexable";
    indexabilityStatus = "Canonicalised";
  }

  return {
    canonicalUrl: resolvedCanonical,
    canonicalType,
    directives: allDirs,
    hasNoindex,
    hasNofollow,
    indexability,
    indexabilityStatus,
    issues,
  };
}
