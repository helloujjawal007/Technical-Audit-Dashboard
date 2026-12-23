import type { PageCheckContext, PageCheckInput, SfIssue } from "./types.js";

export interface ActionChecklistPageExtras {
  ctaLabels: string[];
  faqMismatchCount: number;
  unlabeledFormFields: number;
  deadLinksCount: number;
  internalUtmLinksCount: number;
  insecureHttpLinksCount: number;
  vagueAnchorLinksCount: number;
  bareUrlAnchorLinksCount: number;
  blockingScriptsCount: number;
}

const COMMERCIAL_PATH_PREFIXES = [
  "/pricing",
  "/plans",
  "/product",
  "/products",
  "/features",
  "/solutions",
  "/services",
  "/platform",
  "/demo",
  "/request-demo",
  "/contact",
  "/contact-sales",
  "/signup",
  "/sign-up",
  "/trial",
  "/get-started",
  "/integrations",
  "/api",
  "/shop",
  "/store",
  "/buy",
];

const CONVERSION_PATH_PREFIXES = [
  "/pricing",
  "/plans",
  "/demo",
  "/request-demo",
  "/contact",
  "/contact-sales",
  "/signup",
  "/sign-up",
  "/trial",
  "/get-started",
  "/book-a-demo",
];

const VAGUE_ANCHORS = new Set([
  "learn more",
  "here",
  "read more",
  "click here",
  "more",
  "details",
  "view more",
  "see more",
]);

const COMMON_TYPOS = [
  "teh",
  "recieve",
  "seperate",
  "occured",
  "definately",
  "accomodate",
  "goverment",
  "enviroment",
  "persistant",
  "calender",
  "annouced",
  "forgivness",
  "dirfector",
  "esigntaure",
  "hippa",
  "upto",
  "untill",
  "sucess",
  "buisness",
  "managment",
  "experiance",
  "impliment",
  "availabe",
  "beleive",
  "refered",
  "adress",
  "commited",
  "begining",
  "neccessary",
  "publically",
  "wich",
  "thier",
  "freind",
];

const TYPO_REGEX = new RegExp(`\\b(${COMMON_TYPOS.join("|")})\\b`, "gi");
const DATE_FIELDS = ["datePublished", "dateModified", "uploadDate", "startDate"];
const ISO_DATE_PREFIX = /^\d{4}-\d{2}-\d{2}/;

function isSafeHttpUrl(rawHref: string, base: string): URL | null {
  try {
    return new URL(rawHref, base);
  } catch {
    return null;
  }
}

export function runGeneralizedActionChecklistChecks(
  page: PageCheckInput,
  ctx: PageCheckContext
): { issues: SfIssue[]; extras: ActionChecklistPageExtras } {
  const { doc, htmlSizeBytes } = page;
  const issues: SfIssue[] = [];
  const baseUrl = page.finalUrl || page.url;
  const origin = ctx.baseOrigin;

  let pathname = "/";
  let pageIsHttps = false;
  try {
    const parsedPage = new URL(baseUrl);
    pathname = parsedPage.pathname.toLowerCase();
    pageIsHttps = parsedPage.protocol === "https:";
  } catch {
    // ignore invalid URL
  }

  // Extract visible copy and body-only internal links in a single zero-clone DOM walk
  const SKIP_TEXT_TAGS = new Set(["SCRIPT", "STYLE", "NOSCRIPT", "CODE", "PRE"]);
  const SKIP_CHROME_TAGS = new Set(["HEADER", "NAV", "FOOTER"]);
  const textParts: string[] = [];
  const bodyInternalPaths: string[] = [];

  const walkNode = (node: Node, insideChrome: boolean) => {
    // Node.TEXT_NODE === 3
    if (node.nodeType === 3) {
      const val = node.nodeValue;
      if (val && val.trim()) textParts.push(val);
      return;
    }
    // Node.ELEMENT_NODE === 1
    if (node.nodeType !== 1) return;
    const el = node as Element;
    const tag = (el.tagName || "").toUpperCase();
    if (SKIP_TEXT_TAGS.has(tag)) return;

    const nextChrome =
      insideChrome ||
      SKIP_CHROME_TAGS.has(tag) ||
      (el.getAttribute("role") || "").toLowerCase() === "navigation";

    if (!nextChrome && tag === "A") {
      const rawHref = (el.getAttribute("href") || "").trim();
      if (rawHref && rawHref !== "#" && !/^javascript:/i.test(rawHref)) {
        const resolved = isSafeHttpUrl(rawHref, baseUrl);
        if (resolved && origin && resolved.origin === origin) {
          bodyInternalPaths.push(resolved.pathname.toLowerCase());
        }
      }
    }

    const children = el.childNodes;
    for (let i = 0; i < children.length; i++) {
      walkNode(children[i], nextChrome);
    }
  };

  if (doc.body) {
    walkNode(doc.body, false);
  }
  const visibleText = textParts.join(" ").replace(/\s+/g, " ").trim();
  const visibleLower = visibleText.toLowerCase();

  // 1. Structured data: non-ISO dates & FAQPage mismatch
  const ldScripts = Array.from(doc.querySelectorAll('script[type="application/ld+json" i]'));
  const badDates: string[] = [];
  const faqQuestions: string[] = [];

  const inspectSchemaNode = (node: Record<string, unknown>) => {
    for (const field of DATE_FIELDS) {
      if (node[field] !== undefined) {
        const val = String(node[field] ?? "").trim();
        if (!val || !ISO_DATE_PREFIX.test(val)) {
          badDates.push(`${field}: "${val || "empty"}"`);
        }
      }
    }
    const rawType = node["@type"];
    const types = Array.isArray(rawType) ? rawType.map(String) : rawType ? [String(rawType)] : [];
    if (types.some((t) => /FAQPage$/i.test(t)) && Array.isArray(node.mainEntity)) {
      for (const item of node.mainEntity) {
        if (item && typeof item === "object" && "name" in item) {
          const q = String((item as { name?: unknown }).name || "").trim();
          if (q.length > 8) faqQuestions.push(q);
        }
      }
    }
    if (Array.isArray(node["@graph"])) {
      for (const child of node["@graph"]) {
        if (child && typeof child === "object") inspectSchemaNode(child as Record<string, unknown>);
      }
    }
  };

  for (const script of ldScripts) {
    const raw = (script.textContent || "").trim();
    if (!raw) continue;
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        for (const item of parsed) {
          if (item && typeof item === "object") inspectSchemaNode(item as Record<string, unknown>);
        }
      } else if (parsed && typeof parsed === "object") {
        inspectSchemaNode(parsed as Record<string, unknown>);
      }
    } catch {
      // invalid JSON-LD is already reported by structuredData.ts
    }
  }

  if (badDates.length > 0) {
    issues.push({
      id: "schema-non-iso-dates",
      category: "Structured Data",
      status: "warn",
      label: "Non-ISO Date in Structured Data",
      detail: `Structured data date field(s) not formatted as YYYY-MM-DD: ${badDates.slice(0, 4).join(", ")}`,
      value: badDates[0],
    });
  }

  const missingFaqQuestions = faqQuestions.filter(
    (q) => !visibleLower.includes(q.toLowerCase().slice(0, 30))
  );
  if (missingFaqQuestions.length > 0) {
    issues.push({
      id: "faq-schema-mismatch",
      category: "Structured Data",
      status: "warn",
      label: "FAQ Schema Questions Missing from Visible Copy",
      detail: `${missingFaqQuestions.length} FAQPage question(s) not matched in visible text, e.g. "${missingFaqQuestions[0].slice(0, 70)}"`,
      value: String(missingFaqQuestions.length),
    });
  }

  // 2. Form fields missing accessible label
  const inputs = Array.from(doc.querySelectorAll("input, select, textarea")).filter((el) => {
    const type = (el.getAttribute("type") || "text").toLowerCase();
    return !["hidden", "submit", "button", "reset", "image"].includes(type);
  });
  const unlabeled = inputs.filter((el) => {
    const id = el.getAttribute("id");
    const hasFor = id ? Boolean(doc.querySelector(`label[for="${id.replace(/"/g, '\\"')}"]`)) : false;
    const hasWrap = Boolean(el.closest("label"));
    const hasAria = Boolean(el.getAttribute("aria-label")?.trim() || el.getAttribute("aria-labelledby")?.trim());
    return !hasFor && !hasWrap && !hasAria;
  });
  if (unlabeled.length > 0) {
    issues.push({
      id: "form-missing-labels",
      category: "Accessibility",
      status: "warn",
      label: "Form Fields Missing Accessible Labels",
      detail: `${unlabeled.length} form field(s) missing <label for>, wrapping <label>, aria-label, or aria-labelledby.`,
      value: String(unlabeled.length),
    });
  }

  // 3. Hidden / pop-up heading appearing before main H1
  const allH1s = Array.from(doc.querySelectorAll("h1"));
  if (allH1s.length > 1) {
    const firstH1Text = (allH1s[0].textContent || "").replace(/\s+/g, " ").trim();
    if (/^(thank\s*you|success|cookie|we value your privacy|welcome back|oops|subscribed)/i.test(firstH1Text)) {
      issues.push({
        id: "hidden-popup-h1",
        category: "H1",
        status: "info",
        label: "Modal / Pop-up H1 Before Main Heading",
        detail: `First <h1> appears to be a modal or status message: "${firstH1Text.slice(0, 60)}" (out of ${allH1s.length} H1 tags).`,
        value: firstH1Text.slice(0, 60),
      });
    }
  }

  // 4. Render-blocking <head> scripts & YouTube/embed scripts without async/defer
  const blockingHeadScripts = Array.from(doc.querySelectorAll("head script[src]")).filter(
    (s) =>
      !s.hasAttribute("async") &&
      !s.hasAttribute("defer") &&
      (s.getAttribute("type") || "").toLowerCase() !== "module"
  );
  const blockingEmbedScripts = Array.from(
    doc.querySelectorAll("script[src*='youtube'], script[src*='youtu.be'], script[src*='vimeo']")
  ).filter((s) => !s.hasAttribute("async") && !s.hasAttribute("defer"));
  const blockingSet = new Set([...blockingHeadScripts, ...blockingEmbedScripts]);
  if (blockingSet.size > 0) {
    issues.push({
      id: "render-blocking-scripts",
      category: "PageSpeed",
      status: "warn",
      label: "Render-Blocking Scripts Without async/defer",
      detail: `${blockingSet.size} external script(s) in <head> or video embeds load synchronously without async/defer.`,
      value: String(blockingSet.size),
    });
  }

  // 5. Heavy HTML payload (> 250 KB)
  if (htmlSizeBytes > 250 * 1024) {
    issues.push({
      id: "heavy-html-size",
      category: "PageSpeed",
      status: "warn",
      label: "Heavy HTML Document (> 250 KB)",
      detail: `Raw HTML is ${Math.round(htmlSizeBytes / 1024)} KB (threshold: 250 KB). Consider trimming inline DOM/JSON bloat.`,
      value: `${Math.round(htmlSizeBytes / 1024)} KB`,
    });
  }

  // 6. Anchor-level link checks (UTM internal links, dead links, insecure http://, vague anchor, bare URL)
  const anchors = Array.from(doc.querySelectorAll("a[href]"));
  let internalUtmLinksCount = 0;
  let deadLinksCount = 0;
  let insecureHttpLinksCount = 0;
  let vagueAnchorLinksCount = 0;
  let bareUrlAnchorLinksCount = 0;
  const sampleUtm: string[] = [];
  const sampleVague: string[] = [];

  for (const a of anchors) {
    const rawHref = (a.getAttribute("href") || "").trim();
    const anchorText = (a.textContent || "").replace(/\s+/g, " ").trim();

    if (!rawHref || rawHref === "#" || /^javascript:/i.test(rawHref)) {
      deadLinksCount++;
      continue;
    }

    if (pageIsHttps && /^http:\/\//i.test(rawHref)) {
      insecureHttpLinksCount++;
    }

    const resolved = isSafeHttpUrl(rawHref, baseUrl);
    if (!resolved) continue;

    const isInternal = origin && resolved.origin === origin;
    if (isInternal && /[?&](utm_|gclid=|fbclid=)/i.test(resolved.search)) {
      internalUtmLinksCount++;
      if (sampleUtm.length < 3) sampleUtm.push(resolved.pathname + resolved.search);
    }

    if (anchorText && VAGUE_ANCHORS.has(anchorText.toLowerCase())) {
      vagueAnchorLinksCount++;
      if (sampleVague.length < 3) sampleVague.push(`"${anchorText}"`);
    }

    if (
      anchorText &&
      /^https?:\/\//i.test(anchorText) &&
      !pathname.includes("/llm-info") &&
      !pathname.endsWith("/llms.txt")
    ) {
      bareUrlAnchorLinksCount++;
    }
  }

  if (internalUtmLinksCount > 0) {
    issues.push({
      id: "internal-utm-links",
      category: "Links",
      status: "warn",
      label: "Internal Links With Tracking / UTM Parameters",
      detail: `${internalUtmLinksCount} internal link(s) carry UTM/tracking params${sampleUtm.length ? ` (e.g. ${sampleUtm[0]})` : ""}.`,
      value: String(internalUtmLinksCount),
    });
  }
  if (deadLinksCount > 0) {
    issues.push({
      id: "dead-empty-links",
      category: "Links",
      status: "warn",
      label: "Dead / Empty Anchor Links",
      detail: `${deadLinksCount} link(s) use empty href, '#', or javascript: pseudo-URLs.`,
      value: String(deadLinksCount),
    });
  }
  if (insecureHttpLinksCount > 0) {
    issues.push({
      id: "insecure-http-links",
      category: "Protocol",
      status: "warn",
      label: "Insecure http:// Links on HTTPS Page",
      detail: `${insecureHttpLinksCount} anchor link(s) still point to http:// instead of https://.`,
      value: String(insecureHttpLinksCount),
    });
  }
  if (vagueAnchorLinksCount > 0) {
    issues.push({
      id: "vague-anchor-text",
      category: "Links",
      status: "warn",
      label: "Vague Link Anchor Text",
      detail: `${vagueAnchorLinksCount} link(s) use generic anchor text${sampleVague.length ? ` (${sampleVague.join(", ")})` : ""}.`,
      value: String(vagueAnchorLinksCount),
    });
  }
  if (bareUrlAnchorLinksCount > 0) {
    issues.push({
      id: "bare-url-anchor-text",
      category: "Links",
      status: "info",
      label: "Bare URL Used as Link Text",
      detail: `${bareUrlAnchorLinksCount} link(s) display a raw http(s):// URL instead of descriptive anchor text.`,
      value: String(bareUrlAnchorLinksCount),
    });
  }

  // 7. Body-only internal link checks (already collected in zero-clone walk above)

  const isEditorialPage =
    /^\/(blog|articles?|guides?|resources?|news|insights?|learn|case-stud(y|ies)|posts?)\//i.test(pathname);
  const linksToCommercial = bodyInternalPaths.some((p) =>
    COMMERCIAL_PATH_PREFIXES.some((prefix) => p.startsWith(prefix))
  );
  if (isEditorialPage && !linksToCommercial && bodyInternalPaths.length >= 0) {
    issues.push({
      id: "content-missing-commercial-links",
      category: "Links",
      status: "warn",
      label: "Content Page Has No Body Link to Product/Service Pages",
      detail: "Editorial/resource page body contains 0 internal links to core commercial pages (e.g. /pricing, /product, /features, /solutions, /contact).",
      value: pathname,
    });
  }

  const isComparisonPage =
    /^\/(alternatives?|compare|vs)\//i.test(pathname) || /-vs-|-alternative\b/i.test(pathname);
  const linksToConversion = bodyInternalPaths.some((p) =>
    CONVERSION_PATH_PREFIXES.some((prefix) => p.startsWith(prefix))
  );
  if (isComparisonPage && !linksToConversion) {
    issues.push({
      id: "comparison-missing-conversion-link",
      category: "Links",
      status: "warn",
      label: "Comparison Page Missing Conversion / Pricing Link",
      detail: "Comparison/alternative page body does not link to /pricing, /demo, /contact, or /signup.",
      value: pathname,
    });
  }

  // 8. Dated title / H1 references
  const titleText = (doc.querySelector("title")?.textContent || "").trim();
  const h1Text = (doc.querySelector("h1")?.textContent || "").trim();
  const datedMatch = `${titleText} ${h1Text}`.match(
    /\b(covid(?:-19)?|ppp\s+loan|blackberry|ios\s+[5-9]|internet\s+explorer|flash\s+player|201[5-9]|202[0-3])\b/i
  );
  if (datedMatch) {
    issues.push({
      id: "dated-page-title",
      category: "Content",
      status: "info",
      label: "Dated Year or Legacy Reference in Title/H1",
      detail: `Found "${datedMatch[0]}" in page title or H1 — review whether content needs refreshing or pruning.`,
      value: datedMatch[0],
    });
  }

  // 9. Generalized spelling typos
  const typoHits = Array.from(new Set((visibleText.match(TYPO_REGEX) || []).map((t) => t.toLowerCase())));
  if (typoHits.length > 0) {
    issues.push({
      id: "spelling-typos",
      category: "Content",
      status: "warn",
      label: "Possible Spelling Mistakes in Copy",
      detail: `Detected potential typo(s): ${typoHits.slice(0, 6).join(", ")}`,
      value: typoHits.slice(0, 6).join(", "),
    });
  }

  // 10. Unsubstantiated superlatives
  const superlativeMatch = visibleText.match(
    /\b(best in the world|#1 in the world|world'?s best|100%\s+guaranteed)\b/i
  );
  if (superlativeMatch) {
    issues.push({
      id: "unsubstantiated-superlatives",
      category: "Content",
      status: "info",
      label: "Unsubstantiated Superlative Claim",
      detail: `Contains "${superlativeMatch[0]}" — consider replacing with verifiable proof or specifics.`,
      value: superlativeMatch[0],
    });
  }

  // 11. Stale seasonal / promo banners
  const promoMatch = visibleText.match(
    /\b(black friday|cyber monday|holiday sale|boxing day sale|new year sale)\b/i
  );
  if (promoMatch) {
    issues.push({
      id: "stale-promo-banner",
      category: "Content",
      status: "info",
      label: "Seasonal / Promo Banner Copy Detected",
      detail: `Contains "${promoMatch[0]}" — verify the promotion is still active.`,
      value: promoMatch[0],
    });
  }

  // 12. Collect compact CTA labels for cross-page wording consistency check
  const ctaCandidates = new Set<string>();
  const ctaNodes = Array.from(doc.querySelectorAll("a, button"));
  for (const el of ctaNodes) {
    if (ctaCandidates.size >= 12) break;
    const label = (el.textContent || "").replace(/\s+/g, " ").trim();
    if (label.length < 4 || label.length > 36) continue;
    if (/^(start|try|get|book|request|contact|sign\s*up|schedule|buy|download|watch)\b/i.test(label)) {
      ctaCandidates.add(label);
    }
  }

  return {
    issues,
    extras: {
      ctaLabels: Array.from(ctaCandidates),
      faqMismatchCount: missingFaqQuestions.length,
      unlabeledFormFields: unlabeled.length,
      deadLinksCount,
      internalUtmLinksCount,
      insecureHttpLinksCount,
      vagueAnchorLinksCount,
      bareUrlAnchorLinksCount,
      blockingScriptsCount: blockingSet.size,
    },
  };
}
