import type { PageCheckInput, SfIssue } from "./types.js";

export interface HreflangEntry {
  lang: string;
  href: string;
  source: "html" | "header";
}

export interface HreflangPaginationSummary {
  hreflangs: HreflangEntry[];
  pagination: { next: string | null; prev: string | null };
  issues: SfIssue[];
}

const BCP47_REGEX = /^(x-default|[a-z]{2,3}(?:-[A-Z][a-z]{3})?(?:-(?:[A-Z]{2}|\d{3}))?)$/;

function getHeader(headers: Record<string, string>, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

export function runHreflangPaginationChecks(page: PageCheckInput): HreflangPaginationSummary {
  const { doc, headers } = page;
  const issues: SfIssue[] = [];
  const currentUrl = page.finalUrl || page.url;

  const hreflangs: HreflangEntry[] = [];
  const htmlEls = Array.from(doc.querySelectorAll('link[rel="alternate" i][hreflang]'));
  for (const el of htmlEls) {
    const lang = (el.getAttribute("hreflang") || "").trim();
    const rawHref = (el.getAttribute("href") || "").trim();
    if (!lang || !rawHref) {
      issues.push({
        id: "hreflang",
        category: "Hreflang",
        status: "warn",
        label: "Hreflang Missing Attribute",
        detail: "Hreflang <link> tag is missing hreflang or href value.",
      });
      continue;
    }
    try {
      const resolved = new URL(rawHref, currentUrl).href;
      hreflangs.push({ lang, href: resolved, source: "html" });
    } catch {
      issues.push({
        id: "hreflang",
        category: "Hreflang",
        status: "warn",
        label: "Invalid Hreflang URL",
        detail: `Malformed hreflang href: ${rawHref}`,
        value: rawHref,
      });
    }
  }

  // HTTP Link header hreflang
  const linkHeader = getHeader(headers, "link");
  if (linkHeader) {
    for (const part of linkHeader.split(",")) {
      const match = part.match(/<([^>]+)>[^;]*;\s*rel=["']?alternate["']?[^;]*;\s*hreflang=["']?([^"';\s]+)["']?/i);
      if (match) {
        try {
          hreflangs.push({ lang: match[2].trim(), href: new URL(match[1].trim(), currentUrl).href, source: "header" });
        } catch {
          // ignore
        }
      }
    }
  }

  if (hreflangs.length > 0) {
    const seenLangs = new Set<string>();
    const dupLangs: string[] = [];
    const invalidCodes: string[] = [];
    let hasSelf = false;
    let hasXDefault = false;

    for (const entry of hreflangs) {
      const lowerLang = entry.lang.toLowerCase();
      if (lowerLang === "x-default") hasXDefault = true;
      if (entry.href === currentUrl) hasSelf = true;

      // Normalize casing for BCP-47 check: lang lowercase, region uppercase
      const parts = entry.lang.split("-");
      const normalizedCode =
        lowerLang === "x-default"
          ? "x-default"
          : parts.length === 2
            ? `${parts[0].toLowerCase()}-${parts[1].toUpperCase()}`
            : entry.lang.toLowerCase();

      if (!BCP47_REGEX.test(normalizedCode)) {
        invalidCodes.push(entry.lang);
      }
      if (seenLangs.has(lowerLang)) {
        dupLangs.push(entry.lang);
      }
      seenLangs.add(lowerLang);
    }

    if (invalidCodes.length > 0) {
      issues.push({
        id: "hreflang",
        category: "Hreflang",
        status: "warn",
        label: "Incorrect Hreflang Language/Region Code",
        detail: `Invalid hreflang code(s): ${invalidCodes.join(", ")}`,
        value: invalidCodes.join(", "),
      });
    }
    if (dupLangs.length > 0) {
      issues.push({
        id: "hreflang-multiple-entries",
        category: "Hreflang",
        status: "fail",
        label: "Hreflang Multiple Entries for Same Language",
        detail: `Duplicate hreflang codes found: ${Array.from(new Set(dupLangs)).join(", ")}`,
        value: dupLangs.join(", "),
      });
    }
    if (!hasSelf) {
      issues.push({
        id: "hreflang-missing-self",
        category: "Hreflang",
        status: "warn",
        label: "Hreflang Missing Self-Reference",
        detail: `Page has ${hreflangs.length} hreflang tag(s) but does not reference itself (${currentUrl}).`,
        value: currentUrl,
      });
    }
    if (!hasXDefault) {
      issues.push({
        id: "hreflang-missing-x-default",
        category: "Hreflang",
        status: "info",
        label: "Hreflang Missing x-default",
        detail: "No x-default fallback hreflang annotation present.",
      });
    }
  }

  // Pagination (rel=next / rel=prev)
  const nextRaw = doc.querySelector('link[rel="next" i]')?.getAttribute("href")?.trim() || null;
  const prevRaw = doc.querySelector('link[rel="prev" i]')?.getAttribute("href")?.trim() || null;
  let nextUrl: string | null = null;
  let prevUrl: string | null = null;

  try {
    if (nextRaw) nextUrl = new URL(nextRaw, currentUrl).href;
  } catch {
    nextUrl = nextRaw;
  }
  try {
    if (prevRaw) prevUrl = new URL(prevRaw, currentUrl).href;
  } catch {
    prevUrl = prevRaw;
  }

  if (nextUrl === currentUrl || prevUrl === currentUrl || (nextUrl && prevUrl && nextUrl === prevUrl)) {
    issues.push({
      id: "pagination-loop",
      category: "Pagination",
      status: "warn",
      label: "Pagination Loop / Sequence Error",
      detail: "rel='next' or rel='prev' points to the current page or to the same URL.",
      value: `next=${nextUrl || "none"}, prev=${prevUrl || "none"}`,
    });
  }

  return {
    hreflangs,
    pagination: { next: nextUrl, prev: prevUrl },
    issues,
  };
}
