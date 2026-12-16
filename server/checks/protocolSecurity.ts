import type { PageCheckInput, SfIssue } from "./types.js";

function getHeader(headers: Record<string, string>, name: string): string | undefined {
  const lower = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() === lower) return v;
  }
  return undefined;
}

export function runProtocolSecurityChecks(page: PageCheckInput): SfIssue[] {
  const issues: SfIssue[] = [];
  const { doc, headers } = page;
  let parsed: URL;
  try {
    parsed = new URL(page.finalUrl || page.url);
  } catch {
    return issues;
  }

  const isHttps = parsed.protocol === "https:";
  if (!isHttps) {
    issues.push({
      id: "https",
      category: "Protocol",
      status: "fail",
      label: "HTTP URL (Not HTTPS)",
      detail: `Page served over unencrypted HTTP (${parsed.href}).`,
      value: parsed.href,
    });
  }

  // Mixed content (http:// subresources on HTTPS page)
  if (isHttps) {
    const mixedUrls: string[] = [];
    const resourceEls = [
      ...Array.from(doc.querySelectorAll("img[src], script[src], iframe[src], source[src], video[src], audio[src]")).map(
        (el) => el.getAttribute("src") || ""
      ),
      ...Array.from(doc.querySelectorAll('link[rel="stylesheet"][href]')).map(
        (el) => el.getAttribute("href") || ""
      ),
    ];
    for (const src of resourceEls) {
      if (/^http:\/\//i.test(src.trim())) {
        mixedUrls.push(src.trim());
      }
    }
    if (mixedUrls.length > 0) {
      issues.push({
        id: "bp-mixed-content",
        category: "Security",
        status: "fail",
        label: "Mixed Content",
        detail: `${mixedUrls.length} insecure http:// subresource(s) loaded on HTTPS page.`,
        value: mixedUrls.slice(0, 5).join(", "),
      });
    }
  }

  // Protocol-relative links (//...)
  const protoRelative: string[] = [];
  const allRefs = [
    ...Array.from(doc.querySelectorAll("a[href], link[href]")).map((e) => e.getAttribute("href") || ""),
    ...Array.from(doc.querySelectorAll("img[src], script[src]")).map((e) => e.getAttribute("src") || ""),
  ];
  for (const ref of allRefs) {
    if (ref.trim().startsWith("//")) protoRelative.push(ref.trim());
  }
  if (protoRelative.length > 0) {
    issues.push({
      id: "protocol-relative-links",
      category: "Protocol",
      status: "info",
      label: "Protocol-Relative Links",
      detail: `${protoRelative.length} protocol-relative URL(s) starting with '//' found.`,
      value: protoRelative.slice(0, 5).join(", "),
    });
  }

  // Forms: form on HTTP URL or insecure http:// form action
  const forms = Array.from(doc.querySelectorAll("form"));
  if (forms.length > 0 && !isHttps) {
    issues.push({
      id: "form-on-http",
      category: "Security",
      status: "fail",
      label: "Form on HTTP URL",
      detail: `${forms.length} <form> element(s) served on an insecure HTTP page.`,
      value: String(forms.length),
    });
  }
  const insecureForms = forms.filter((f) => /^http:\/\//i.test((f.getAttribute("action") || "").trim()));
  if (insecureForms.length > 0) {
    issues.push({
      id: "insecure-form",
      category: "Security",
      status: "fail",
      label: "Insecure Form Action",
      detail: `${insecureForms.length} <form> element(s) submit to an http:// action URL.`,
      value: insecureForms.map((f) => f.getAttribute("action")).join(", "),
    });
  }

  // Unsafe cross-origin links (target="_blank" without rel="noopener" or "noreferrer")
  const unsafeBlankLinks: string[] = [];
  for (const a of Array.from(doc.querySelectorAll('a[target="_blank" i]'))) {
    const href = (a.getAttribute("href") || "").trim();
    if (!href || href.startsWith("#") || href.startsWith("/")) continue;
    try {
      const target = new URL(href, parsed.href);
      if (target.hostname !== parsed.hostname) {
        const rel = (a.getAttribute("rel") || "").toLowerCase().split(/\s+/);
        if (!rel.includes("noopener") && !rel.includes("noreferrer")) {
          unsafeBlankLinks.push(target.href);
        }
      }
    } catch {
      // ignore invalid href
    }
  }
  if (unsafeBlankLinks.length > 0) {
    issues.push({
      id: "unsafe-cross-origin-links",
      category: "Security",
      status: "warn",
      label: "Unsafe Cross-Origin Links",
      detail: `${unsafeBlankLinks.length} external target="_blank" link(s) missing rel="noopener" or "noreferrer".`,
      value: unsafeBlankLinks.slice(0, 5).join(", "),
    });
  }

  // Security headers
  const hsts = getHeader(headers, "strict-transport-security");
  const csp = getHeader(headers, "content-security-policy");
  const xfo = getHeader(headers, "x-frame-options");
  const xcto = getHeader(headers, "x-content-type-options");
  const refPol = getHeader(headers, "referrer-policy");

  if (isHttps && !hsts) {
    issues.push({
      id: "missing-hsts",
      category: "Security",
      status: "warn",
      label: "Missing HSTS Header",
      detail: "Strict-Transport-Security header missing on HTTPS response.",
    });
  }
  if (!csp) {
    issues.push({
      id: "missing-csp",
      category: "Security",
      status: "info",
      label: "Missing Content-Security-Policy Header",
      detail: "Content-Security-Policy header not present.",
    });
  }
  if (!xfo) {
    issues.push({
      id: "missing-x-frame-options",
      category: "Security",
      status: "info",
      label: "Missing X-Frame-Options Header",
      detail: "X-Frame-Options header not present.",
    });
  }
  if (!xcto) {
    issues.push({
      id: "missing-x-content-type-options",
      category: "Security",
      status: "info",
      label: "Missing X-Content-Type-Options Header",
      detail: "X-Content-Type-Options header not present.",
    });
  }
  if (!refPol) {
    issues.push({
      id: "missing-referrer-policy",
      category: "Security",
      status: "info",
      label: "Missing Referrer-Policy Header",
      detail: "Referrer-Policy header not present.",
    });
  }

  return issues;
}
