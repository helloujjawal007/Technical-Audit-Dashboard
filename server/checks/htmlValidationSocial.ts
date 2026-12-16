import type { PageCheckInput, SfIssue } from "./types.js";

const VALID_HEAD_TAGS = new Set([
  "TITLE", "META", "LINK", "STYLE", "SCRIPT", "NOSCRIPT", "BASE", "TEMPLATE",
]);

export function runHtmlValidationSocialChecks(page: PageCheckInput): SfIssue[] {
  const { doc, html, htmlSizeBytes } = page;
  const issues: SfIssue[] = [];

  // 1. Over-size HTML (> 15 MB)
  if (htmlSizeBytes > 15 * 1024 * 1024) {
    issues.push({
      id: "html-over-15mb",
      category: "Accessibility",
      status: "fail",
      label: "Over-Size HTML (>15 MB)",
      detail: `HTML document is ${(htmlSizeBytes / (1024 * 1024)).toFixed(2)} MB (Googlebot limit is 15 MB).`,
      value: String(htmlSizeBytes),
    });
  }

  // 2. Doctype
  if (!/<!doctype\s+html/i.test(html.slice(0, 500))) {
    issues.push({
      id: "bp-doctype",
      category: "Accessibility",
      status: "warn",
      label: "Missing HTML5 Doctype",
      detail: "Document does not begin with <!DOCTYPE html>.",
    });
  }

  // 3. <html lang>
  const htmlEl = doc.querySelector("html");
  if (!htmlEl?.getAttribute("lang")?.trim()) {
    issues.push({
      id: "html-lang",
      category: "Accessibility",
      status: "warn",
      label: "Missing <html lang> Attribute",
      detail: "<html> element is missing a lang attribute.",
    });
  }

  // 4. Viewport & Charset
  if (!doc.querySelector('meta[name="viewport" i]')) {
    issues.push({
      id: "viewport",
      category: "Accessibility",
      status: "fail",
      label: "Missing Viewport Meta Tag",
      detail: "No <meta name='viewport'> tag found.",
    });
  }

  const hasCharset =
    Boolean(doc.querySelector("meta[charset]")) ||
    Boolean(doc.querySelector('meta[http-equiv="Content-Type" i]')) ||
    /charset=/i.test(page.contentType || "");
  if (!hasCharset) {
    issues.push({
      id: "charset",
      category: "Accessibility",
      status: "warn",
      label: "Missing Charset Declaration",
      detail: "No <meta charset> or Content-Type charset declared.",
    });
  }

  // 5. Multiple <head>/<body> and invalid elements in <head>
  const headCount = doc.querySelectorAll("head").length;
  const bodyCount = doc.querySelectorAll("body").length;
  const headEl = doc.querySelector("head");
  const invalidInHead: string[] = [];
  if (headEl) {
    for (const child of Array.from(headEl.children)) {
      if (!VALID_HEAD_TAGS.has(child.tagName.toUpperCase())) {
        invalidInHead.push(child.tagName.toLowerCase());
      }
    }
  }
  if (headCount > 1 || bodyCount > 1 || invalidInHead.length > 0) {
    issues.push({
      id: "head-validation",
      category: "Accessibility",
      status: "fail",
      label: "Invalid <head> or Multiple <head>/<body>",
      detail: [
        headCount > 1 ? `${headCount} <head> tags` : "",
        bodyCount > 1 ? `${bodyCount} <body> tags` : "",
        invalidInHead.length > 0 ? `Invalid element(s) in <head>: ${Array.from(new Set(invalidInHead)).join(", ")}` : "",
      ].filter(Boolean).join("; "),
    });
  }

  // 6. Open Graph & Twitter Cards
  const ogTitle = doc.querySelector('meta[property="og:title" i]')?.getAttribute("content")?.trim();
  const ogDesc = doc.querySelector('meta[property="og:description" i]')?.getAttribute("content")?.trim();
  const ogImg = doc.querySelector('meta[property="og:image" i]')?.getAttribute("content")?.trim();
  const missingOg: string[] = [];
  if (!ogTitle) missingOg.push("og:title");
  if (!ogDesc) missingOg.push("og:description");
  if (!ogImg) missingOg.push("og:image");
  if (missingOg.length > 0) {
    issues.push({
      id: "open-graph",
      category: "Open Graph & Social",
      status: missingOg.length === 3 ? "warn" : "info",
      label: "Missing Open Graph Tags",
      detail: `Missing: ${missingOg.join(", ")}`,
      value: missingOg.join(", "),
    });
  }

  const twitterCard = doc.querySelector('meta[name="twitter:card" i]')?.getAttribute("content")?.trim();
  if (!twitterCard) {
    issues.push({
      id: "twitter-cards",
      category: "Open Graph & Social",
      status: "info",
      label: "Missing Twitter Card Tag",
      detail: "No <meta name='twitter:card'> tag found.",
    });
  }

  // 7. AMP link
  const ampHref = doc.querySelector('link[rel="amphtml" i]')?.getAttribute("href")?.trim();
  if (ampHref) {
    issues.push({
      id: "amp-linked",
      category: "AMP",
      status: "info",
      label: "AMP Link Detected (Informational)",
      detail: `AMP version linked: ${ampHref}`,
      value: ampHref,
    });
  }

  return issues;
}
