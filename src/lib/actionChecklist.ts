import type { AuditResult } from "@/types";

export type ActionPriority = "Serious" | "Next" | "Small";

export type ActionOwner = "Dev / Web" | "Content" | "SEO" | "Design / UX" | "Legal / Ops";

export type ActionGroup =
  | "1 Technical"
  | "2 Links"
  | "3 Lost pages"
  | "4 Sitemap"
  | "5 Conversion & UX"
  | "6 Content & Brand Hygiene";

export const ACTION_GROUPS: ("All" | ActionGroup)[] = [
  "All",
  "1 Technical",
  "2 Links",
  "3 Lost pages",
  "4 Sitemap",
  "5 Conversion & UX",
  "6 Content & Brand Hygiene",
];

export const ACTION_OWNERS: ("All" | ActionOwner)[] = [
  "All",
  "Dev / Web",
  "Content",
  "SEO",
  "Design / UX",
  "Legal / Ops",
];

export interface ActionAffectedUrl {
  url: string;
  evidence: string;
}

export interface ActionChecklistIssue {
  id: string;
  listGroup: ActionGroup;
  itemNumber: string;
  priority: ActionPriority;
  problem: string;
  whatToDo: string;
  owner: ActionOwner;
  affectedUrls: ActionAffectedUrl[];
  isCustomWatchlist?: boolean;
}

export interface ActionAuditPageInput {
  url: string;
  result?: AuditResult | null;
  error?: string | null;
}

interface RuleDef {
  id: string;
  listGroup: ActionGroup;
  itemNumber: string;
  priority: ActionPriority;
  problem: string;
  whatToDo: string;
  owner: ActionOwner;
}

const RULE_DEFS: RuleDef[] = [
  // 1 Technical
  {
    id: "tech-schema-invalid",
    listGroup: "1 Technical",
    itemNumber: "1",
    priority: "Serious",
    problem: "Structured data (JSON-LD) has syntax or validation errors.",
    whatToDo: "Fix invalid JSON syntax, trailing characters, or missing required Schema.org properties.",
    owner: "Dev / Web",
  },
  {
    id: "tech-missing-title-meta",
    listGroup: "1 Technical",
    itemNumber: "2",
    priority: "Serious",
    problem: "Missing Title tag and/or Meta Description.",
    whatToDo: "Write a unique <title> (50–60 chars) and <meta name='description'> (120–155 chars).",
    owner: "SEO",
  },
  {
    id: "tech-internal-utm",
    listGroup: "1 Technical",
    itemNumber: "3",
    priority: "Next",
    problem: "Internal links carry campaign / UTM or ad-click tracking tags.",
    whatToDo: "Strip UTM, gclid, and fbclid query parameters from internal links and banners.",
    owner: "Dev / Web",
  },
  {
    id: "tech-no-schema",
    listGroup: "1 Technical",
    itemNumber: "4",
    priority: "Next",
    problem: "No structured data (JSON-LD / Microdata / RDFa) detected.",
    whatToDo: "Add appropriate Schema.org JSON-LD markup matching the visible content.",
    owner: "SEO",
  },
  {
    id: "tech-missing-og",
    listGroup: "1 Technical",
    itemNumber: "5",
    priority: "Next",
    problem: "Missing Open Graph share metadata (og:image, og:title, or og:description).",
    whatToDo: "Set og:image, og:title, and og:description in the page template for clean social previews.",
    owner: "Dev / Web",
  },
  {
    id: "tech-schema-dates",
    listGroup: "1 Technical",
    itemNumber: "6",
    priority: "Next",
    problem: "Structured data dates are empty or not in ISO YYYY-MM-DD format.",
    whatToDo: "Format datePublished, dateModified, uploadDate, and startDate as YYYY-MM-DD.",
    owner: "Dev / Web",
  },
  {
    id: "tech-title-long",
    listGroup: "1 Technical",
    itemNumber: "7",
    priority: "Next",
    problem: "Page title too long (> 60 chars) — likely truncated in search results.",
    whatToDo: "Shorten titles to ~50–60 characters with the primary keyword first.",
    owner: "SEO",
  },
  {
    id: "tech-desc-short",
    listGroup: "1 Technical",
    itemNumber: "8a",
    priority: "Next",
    problem: "Meta description too short (< 120 chars).",
    whatToDo: "Expand meta descriptions to 120–155 characters with a clear value proposition.",
    owner: "Content",
  },
  {
    id: "tech-desc-long",
    listGroup: "1 Technical",
    itemNumber: "8b",
    priority: "Next",
    problem: "Meta description too long (> 155 chars).",
    whatToDo: "Trim meta descriptions to 120–155 characters so search snippets stay complete.",
    owner: "Content",
  },
  {
    id: "tech-faq-mismatch",
    listGroup: "1 Technical",
    itemNumber: "9",
    priority: "Next",
    problem: "FAQPage schema questions are missing from or differ from visible page text.",
    whatToDo: "Ensure every question in FAQPage JSON-LD appears verbatim in visible page copy.",
    owner: "Content",
  },
  {
    id: "tech-form-labels",
    listGroup: "1 Technical",
    itemNumber: "10",
    priority: "Next",
    problem: "Form fields lack an accessible label for screen readers.",
    whatToDo: "Add <label for=...>, a wrapping <label>, aria-label, or aria-labelledby to every input.",
    owner: "Design / UX",
  },
  {
    id: "tech-popup-h1",
    listGroup: "1 Technical",
    itemNumber: "11",
    priority: "Small",
    problem: "Modal / pop-up heading (e.g. 'Thank you' or cookie notice) appears before main H1.",
    whatToDo: "Change modal/banner headings from <h1> to <p>, <div>, or lower semantic heading.",
    owner: "Dev / Web",
  },
  {
    id: "tech-dead-links",
    listGroup: "1 Technical",
    itemNumber: "12",
    priority: "Small",
    problem: "Dead / empty anchor links (href='#', empty, or javascript:).",
    whatToDo: "Assign a real destination URL or convert non-navigation controls to <button>.",
    owner: "Dev / Web",
  },
  {
    id: "tech-lorem-ipsum",
    listGroup: "1 Technical",
    itemNumber: "13",
    priority: "Small",
    problem: "'Lorem ipsum' placeholder filler text left on page.",
    whatToDo: "Delete placeholder blocks or replace them with approved copy.",
    owner: "Content",
  },
  {
    id: "tech-blocking-scripts",
    listGroup: "1 Technical",
    itemNumber: "14",
    priority: "Small",
    problem: "Render-blocking <head> or video embed scripts missing async/defer.",
    whatToDo: "Add defer/async or lazy-load non-critical and embed scripts.",
    owner: "Dev / Web",
  },
  {
    id: "tech-img-dimensions",
    listGroup: "1 Technical",
    itemNumber: "15",
    priority: "Small",
    problem: "Images missing explicit width and height attributes (CLS layout-shift risk).",
    whatToDo: "Set width and height attributes on images in shared page templates.",
    owner: "Dev / Web",
  },
  {
    id: "tech-heavy-html",
    listGroup: "1 Technical",
    itemNumber: "16",
    priority: "Small",
    problem: "Heavy HTML document (> 250 KB raw HTML).",
    whatToDo: "Paginate large listings and trim inline JSON/SVG/DOM bloat.",
    owner: "Dev / Web",
  },
  {
    id: "tech-security-headers",
    listGroup: "1 Technical",
    itemNumber: "17",
    priority: "Small",
    problem: "Optional security headers missing (CSP, X-Frame-Options, or HSTS).",
    whatToDo: "Configure security headers at your hosting, CDN, or reverse-proxy layer.",
    owner: "Dev / Web",
  },
  {
    id: "tech-http-links",
    listGroup: "1 Technical",
    itemNumber: "18",
    priority: "Small",
    problem: "Insecure http:// links inside an HTTPS page.",
    whatToDo: "Upgrade internal and external http:// links to https:// where supported.",
    owner: "Dev / Web",
  },

  // 2 Links
  {
    id: "links-content-no-commercial",
    listGroup: "2 Links",
    itemNumber: "1",
    priority: "Serious",
    problem: "Editorial/resource page body has no link to any core commercial/product page.",
    whatToDo: "Add at least one contextual body link to a relevant product, service, or pricing page.",
    owner: "Content",
  },
  {
    id: "links-orphan",
    listGroup: "2 Links",
    itemNumber: "2",
    priority: "Serious",
    problem: "Orphan page (0 internal inlinks from other crawled pages).",
    whatToDo: "Add contextual internal links pointing to this URL from relevant hubs or navigation.",
    owner: "SEO",
  },
  {
    id: "links-weak",
    listGroup: "2 Links",
    itemNumber: "3",
    priority: "Next",
    problem: "Weakly linked page (only 1 internal inlink across crawled pages).",
    whatToDo: "Add a second contextual internal link or merge/redirect if the page is obsolete.",
    owner: "SEO",
  },
  {
    id: "links-comparison-no-conversion",
    listGroup: "2 Links",
    itemNumber: "4",
    priority: "Next",
    problem: "Comparison / alternative page body does not link to pricing, demo, or contact.",
    whatToDo: "Link every comparison page to /pricing, /demo, /contact, or /signup.",
    owner: "Content",
  },
  {
    id: "links-vague-anchor",
    listGroup: "2 Links",
    itemNumber: "5",
    priority: "Next",
    problem: "Vague link anchor text ('Learn more', 'here', 'Read more', 'Click here').",
    whatToDo: "Replace generic labels with descriptive anchor text naming the destination topic.",
    owner: "Content",
  },
  {
    id: "links-bare-url",
    listGroup: "2 Links",
    itemNumber: "6",
    priority: "Small",
    problem: "Bare raw URL used as visible link text.",
    whatToDo: "Replace raw https:// URLs in copy with concise descriptive link labels.",
    owner: "Content",
  },

  // 3 Lost pages
  {
    id: "lost-http-error",
    listGroup: "3 Lost pages",
    itemNumber: "1",
    priority: "Serious",
    problem: "Page returned 4xx/5xx error or failed to load.",
    whatToDo: "Restore the page or add a direct 301 redirect to the closest relevant live URL.",
    owner: "Dev / Web",
  },
  {
    id: "lost-redirect-chain",
    listGroup: "3 Lost pages",
    itemNumber: "2",
    priority: "Next",
    problem: "Redirect chain or loop detected.",
    whatToDo: "Update links and server rules to point directly to the final 200 OK URL.",
    owner: "Dev / Web",
  },
  {
    id: "lost-noindex-inlinks",
    listGroup: "3 Lost pages",
    itemNumber: "3",
    priority: "Next",
    problem: "Noindex page still receives internal inlinks from other crawled pages.",
    whatToDo: "Remove noindex if it should rank, or remove/update internal links pointing to it.",
    owner: "SEO",
  },

  // 4 Sitemap
  {
    id: "sitemap-canonical-mismatch",
    listGroup: "4 Sitemap",
    itemNumber: "1",
    priority: "Next",
    problem: "URL canonicalises to a different page (remove from XML sitemap if listed).",
    whatToDo: "Only include self-referencing canonical, indexable 200 OK URLs in sitemap.xml.",
    owner: "SEO",
  },
  {
    id: "sitemap-noindex",
    listGroup: "4 Sitemap",
    itemNumber: "2",
    priority: "Next",
    problem: "URL is marked noindex while potentially listed in sitemap.",
    whatToDo: "Remove noindex or exclude the URL from your XML sitemap.",
    owner: "SEO",
  },
  {
    id: "sitemap-dated-title",
    listGroup: "4 Sitemap",
    itemNumber: "3",
    priority: "Next",
    problem: "Dated year or legacy reference detected in Title/H1.",
    whatToDo: "Review traffic; refresh content for the current year, redirect, or prune.",
    owner: "Content",
  },
  {
    id: "sitemap-bulk-lastmod",
    listGroup: "4 Sitemap",
    itemNumber: "4",
    priority: "Small",
    problem: "Bulk identical last-modified date shared across many URLs.",
    whatToDo: "Update lastmod timestamps only when meaningful page content actually changes.",
    owner: "Dev / Web",
  },
  {
    id: "sitemap-thin-content",
    listGroup: "4 Sitemap",
    itemNumber: "5",
    priority: "Small",
    problem: "Very short / thin page (< 150 words).",
    whatToDo: "Expand with helpful copy or exclude utility/demo pages from search indexing.",
    owner: "Content",
  },
  {
    id: "sitemap-duplicate-h1",
    listGroup: "4 Sitemap",
    itemNumber: "6",
    priority: "Small",
    problem: "Duplicate H1 heading shared across multiple pages.",
    whatToDo: "Write a distinct, descriptive H1 heading for each URL.",
    owner: "Content",
  },

  // 5 Conversion & UX
  {
    id: "conv-cta-variance",
    listGroup: "5 Conversion & UX",
    itemNumber: "1",
    priority: "Small",
    problem: "CTA button wording varies across pages for the same intent.",
    whatToDo: "Standardize primary action labels (e.g., pick one label for Trial, Demo, or Contact).",
    owner: "Design / UX",
  },
  {
    id: "conv-img-alt",
    listGroup: "5 Conversion & UX",
    itemNumber: "2",
    priority: "Next",
    problem: "Images missing descriptive alt text.",
    whatToDo: "Add concise alt descriptions to meaningful images (empty alt='' for decorative icons).",
    owner: "Content",
  },

  // 6 Content & Brand Hygiene
  {
    id: "hygiene-typos",
    listGroup: "6 Content & Brand Hygiene",
    itemNumber: "1",
    priority: "Next",
    problem: "Possible spelling mistakes detected in visible page copy.",
    whatToDo: "Proofread the flagged text and correct spelling errors.",
    owner: "Content",
  },
  {
    id: "hygiene-superlatives",
    listGroup: "6 Content & Brand Hygiene",
    itemNumber: "2",
    priority: "Small",
    problem: "Unsubstantiated superlative claims ('best in the world', '#1 in the world').",
    whatToDo: "Replace broad claims with concrete capabilities, metrics, or dated third-party proof.",
    owner: "Legal / Ops",
  },
  {
    id: "hygiene-promo-banner",
    listGroup: "6 Content & Brand Hygiene",
    itemNumber: "3",
    priority: "Small",
    problem: "Seasonal / promotional banner wording found on page.",
    whatToDo: "Verify the promotion is still live; remove or swap out expired campaign banners.",
    owner: "Content",
  },
];

function normalizeUrlKey(u: string): string {
  try {
    const p = new URL(u);
    p.hash = "";
    const path = p.pathname.length > 1 ? p.pathname.replace(/\/+$/, "") : p.pathname;
    return `${p.protocol.toLowerCase()}//${p.hostname.toLowerCase()}${path}${p.search}`;
  } catch {
    return u.split("#")[0].toLowerCase().replace(/\/+$/, "");
  }
}

function classifyCtaIntent(label: string): string | null {
  const lower = label.toLowerCase();
  if (/trial/.test(lower)) return "Trial";
  if (/demo/.test(lower)) return "Demo";
  if (/contact/.test(lower)) return "Contact";
  if (/sign\s*up|get\s*started/.test(lower)) return "Signup";
  if (/pricing|plans/.test(lower)) return "Pricing";
  return null;
}

export function buildGeneralizedActionChecklist(
  pages: ActionAuditPageInput[],
  customWatchTerms: string[] = []
): ActionChecklistIssue[] {
  const hits = new Map<string, ActionAffectedUrl[]>();
  const dedup = new Set<string>();

  const addHit = (id: string, url: string, evidence: string) => {
    const key = `${id}|||${url}`;
    if (dedup.has(key)) return;
    dedup.add(key);
    if (!hits.has(id)) hits.set(id, []);
    hits.get(id)!.push({ url, evidence });
  };

  const h1Groups = new Map<string, string[]>();
  const lastModGroups = new Map<string, string[]>();
  const ctaByIntent = new Map<string, Map<string, string[]>>();

  for (const page of pages) {
    const { url, result, error } = page;
    if (error && !result) {
      addHit("lost-http-error", url, error);
      continue;
    }
    if (!result) continue;

    const sfIssues = result.sfData?.sfIssues || [];
    const issueById = new Map<string, typeof sfIssues>();
    for (const iss of sfIssues) {
      if (!issueById.has(iss.id)) issueById.set(iss.id, []);
      issueById.get(iss.id)!.push(iss);
    }

    const firstDetail = (id: string) => issueById.get(id)?.[0]?.detail || "";

    // Map sfIssues & checks into generalized checklist rules
    if (issueById.has("schema-validation")) addHit("tech-schema-invalid", url, firstDetail("schema-validation"));
    if (issueById.has("missing-title-tag") || issueById.has("missing-meta-description") || !result.title?.trim() || !result.description?.trim()) {
      const missingParts = [
        !result.title?.trim() ? "Title" : "",
        !result.description?.trim() ? "Meta Description" : "",
      ].filter(Boolean);
      addHit(
        "tech-missing-title-meta",
        url,
        missingParts.length > 0 ? `Missing: ${missingParts.join(" & ")}` : firstDetail("missing-title-tag") || firstDetail("missing-meta-description")
      );
    }
    if (issueById.has("internal-utm-links")) addHit("tech-internal-utm", url, firstDetail("internal-utm-links"));
    if (issueById.has("structured-data")) addHit("tech-no-schema", url, firstDetail("structured-data"));
    if (issueById.has("open-graph")) addHit("tech-missing-og", url, firstDetail("open-graph"));
    if (issueById.has("schema-non-iso-dates")) addHit("tech-schema-dates", url, firstDetail("schema-non-iso-dates"));

    const titleLen = (result.title || "").trim().length;
    if (titleLen > 60) {
      addHit("tech-title-long", url, `Title length: ${titleLen} chars`);
    } else if (issueById.has("title-over-60-chars")) {
      addHit("tech-title-long", url, firstDetail("title-over-60-chars"));
    }

    const descLen = (result.description || "").trim().length;
    if (descLen > 0 && descLen < 120) {
      addHit("tech-desc-short", url, `Description length: ${descLen} chars`);
    }
    if (descLen > 155) {
      addHit("tech-desc-long", url, `Description length: ${descLen} chars`);
    }

    if (issueById.has("faq-schema-mismatch")) addHit("tech-faq-mismatch", url, firstDetail("faq-schema-mismatch"));
    if (issueById.has("form-missing-labels")) addHit("tech-form-labels", url, firstDetail("form-missing-labels"));
    if (issueById.has("hidden-popup-h1")) addHit("tech-popup-h1", url, firstDetail("hidden-popup-h1"));
    if (issueById.has("dead-empty-links")) addHit("tech-dead-links", url, firstDetail("dead-empty-links"));
    if (issueById.has("lorem-ipsum") || result.sfData?.hasLoremIpsum) {
      addHit("tech-lorem-ipsum", url, firstDetail("lorem-ipsum") || "Lorem ipsum placeholder detected");
    }
    if (issueById.has("render-blocking-scripts")) addHit("tech-blocking-scripts", url, firstDetail("render-blocking-scripts"));
    if (issueById.has("cls-image-dimensions")) addHit("tech-img-dimensions", url, firstDetail("cls-image-dimensions"));
    if (issueById.has("heavy-html-size")) {
      addHit("tech-heavy-html", url, firstDetail("heavy-html-size"));
    } else if ((result.pageSpeed?.htmlSizeBytes || 0) > 250 * 1024) {
      addHit("tech-heavy-html", url, `${Math.round((result.pageSpeed?.htmlSizeBytes || 0) / 1024)} KB HTML`);
    }
    if (issueById.has("missing-csp") || issueById.has("missing-x-frame-options") || issueById.has("missing-hsts")) {
      const missingSec = [
        issueById.has("missing-csp") ? "CSP" : "",
        issueById.has("missing-x-frame-options") ? "X-Frame-Options" : "",
        issueById.has("missing-hsts") ? "HSTS" : "",
      ].filter(Boolean);
      addHit("tech-security-headers", url, `Missing: ${missingSec.join(", ")}`);
    }
    if (issueById.has("insecure-http-links")) addHit("tech-http-links", url, firstDetail("insecure-http-links"));

    // Links
    if (issueById.has("content-missing-commercial-links")) {
      addHit("links-content-no-commercial", url, firstDetail("content-missing-commercial-links"));
    }
    if (issueById.has("orphan-page-no-inbound")) addHit("links-orphan", url, firstDetail("orphan-page-no-inbound"));
    if (issueById.has("weak-page-single-inlink")) addHit("links-weak", url, firstDetail("weak-page-single-inlink"));
    if (issueById.has("comparison-missing-conversion-link")) {
      addHit("links-comparison-no-conversion", url, firstDetail("comparison-missing-conversion-link"));
    }
    if (issueById.has("vague-anchor-text")) addHit("links-vague-anchor", url, firstDetail("vague-anchor-text"));
    if (issueById.has("bare-url-anchor-text")) addHit("links-bare-url", url, firstDetail("bare-url-anchor-text"));

    // Lost pages & Indexability
    for (const errId of ["response-404", "response-4xx", "response-5xx", "response-no-response"]) {
      if (issueById.has(errId)) addHit("lost-http-error", url, firstDetail(errId));
    }
    if (issueById.has("redirect-chain") || issueById.has("redirect-loop")) {
      addHit("lost-redirect-chain", url, firstDetail("redirect-loop") || firstDetail("redirect-chain"));
    }
    if (issueById.has("noindex-with-inlinks")) addHit("lost-noindex-inlinks", url, firstDetail("noindex-with-inlinks"));

    // Sitemap / Content structure
    if (result.canonicalUrl && normalizeUrlKey(result.canonicalUrl) !== normalizeUrlKey(url)) {
      addHit("sitemap-canonical-mismatch", url, `Canonical points to ${result.canonicalUrl}`);
    }
    if (issueById.has("noindex") || issueById.has("sitemap-non-indexable")) {
      addHit("sitemap-noindex", url, firstDetail("sitemap-non-indexable") || firstDetail("noindex"));
    }
    if (issueById.has("dated-page-title")) addHit("sitemap-dated-title", url, firstDetail("dated-page-title"));

    const wordCount = result.sfData?.wordCount;
    if (typeof wordCount === "number" && wordCount > 0 && wordCount < 150) {
      addHit("sitemap-thin-content", url, `Thin page: ${wordCount} words`);
    }

    const firstH1 = result.headings?.find((h) => h.level === 1)?.text?.trim();
    if (firstH1) {
      const hKey = firstH1.toLowerCase();
      if (!h1Groups.has(hKey)) h1Groups.set(hKey, []);
      h1Groups.get(hKey)!.push(url);
    }

    const lm = result.sfData?.lastModified;
    if (lm) {
      const day = lm.slice(0, 10);
      if (/^\d{4}-\d{2}-\d{2}$/.test(day)) {
        if (!lastModGroups.has(day)) lastModGroups.set(day, []);
        lastModGroups.get(day)!.push(url);
      }
    }

    // Conversion & UX
    if (issueById.has("img-alt")) addHit("conv-img-alt", url, firstDetail("img-alt"));
    for (const label of result.sfData?.ctaLabels || []) {
      const intent = classifyCtaIntent(label);
      if (!intent) continue;
      if (!ctaByIntent.has(intent)) ctaByIntent.set(intent, new Map());
      const variants = ctaByIntent.get(intent)!;
      const norm = label.toLowerCase().trim();
      if (!variants.has(norm)) variants.set(norm, []);
      variants.get(norm)!.push(url);
    }

    // Content & Brand Hygiene
    if (issueById.has("spelling-typos")) addHit("hygiene-typos", url, firstDetail("spelling-typos"));
    if (issueById.has("unsubstantiated-superlatives")) {
      addHit("hygiene-superlatives", url, firstDetail("unsubstantiated-superlatives"));
    }
    if (issueById.has("stale-promo-banner")) addHit("hygiene-promo-banner", url, firstDetail("stale-promo-banner"));
  }

  // Cross-page Duplicate H1s
  for (const [hk, urls] of h1Groups.entries()) {
    if (urls.length > 1) {
      for (const u of urls) {
        addHit("sitemap-duplicate-h1", u, `Duplicate H1 ("${hk.slice(0, 55)}") shared across ${urls.length} pages`);
      }
    }
  }

  // Cross-page Bulk identical lastModified
  for (const [day, urls] of lastModGroups.entries()) {
    if (urls.length >= 20) {
      for (const u of urls) {
        addHit("sitemap-bulk-lastmod", u, `${urls.length} audited pages share identical last-modified date ${day}`);
      }
    }
  }

  // Cross-page CTA wording inconsistency
  for (const [intent, variants] of ctaByIntent.entries()) {
    if (variants.size > 1) {
      const variantList = Array.from(variants.keys())
        .slice(0, 4)
        .map((v) => `"${v}"`)
        .join(" vs ");
      for (const [label, urls] of variants.entries()) {
        for (const u of urls) {
          addHit("conv-cta-variance", u, `${intent} CTA uses "${label}" (site mixes: ${variantList})`);
        }
      }
    }
  }

  const issues: ActionChecklistIssue[] = RULE_DEFS.map((def) => ({
    ...def,
    affectedUrls: hits.get(def.id) || [],
  }));

  // Generalized Custom Brand / Copy Watchlist (user-configured for any website)
  const cleanedTerms = customWatchTerms.map((t) => t.trim()).filter(Boolean);
  cleanedTerms.forEach((term, idx) => {
    const termLower = term.toLowerCase();
    const matchedUrls: ActionAffectedUrl[] = [];

    for (const page of pages) {
      if (!page.result) continue;
      const r = page.result;
      const hayParts: { source: string; text: string }[] = [
        { source: "URL", text: page.url },
        { source: "Title", text: r.title || "" },
        { source: "Meta Description", text: r.description || "" },
        { source: "Headings", text: (r.headings || []).map((h) => h.text).join(" | ") },
        { source: "CTAs", text: (r.sfData?.ctaLabels || []).join(" | ") },
        { source: "Checks/Issues", text: (r.sfData?.sfIssues || []).map((i) => `${i.label}: ${i.detail}`).join(" | ") },
        { source: "Schema", text: (r.schema || []).map((s) => s.raw || "").join(" ") },
      ];
      const match = hayParts.find((part) => part.text.toLowerCase().includes(termLower));
      if (match) {
        const pos = match.text.toLowerCase().indexOf(termLower);
        const start = Math.max(0, pos - 25);
        const end = Math.min(match.text.length, pos + term.length + 35);
        const snippet = match.text.slice(start, end).replace(/\s+/g, " ").trim();
        matchedUrls.push({
          url: page.url,
          evidence: `Matched in ${match.source}: "${snippet}"`,
        });
      }
    }

    issues.push({
      id: `custom-watch-${idx}-${termLower.replace(/[^a-z0-9]+/g, "-")}`,
      listGroup: "6 Content & Brand Hygiene",
      itemNumber: `W${idx + 1}`,
      priority: "Next",
      problem: `Custom watchlist match: "${term}"`,
      whatToDo: `Review or replace occurrences of "${term}" to match current brand, pricing, or messaging guidelines.`,
      owner: "Content",
      affectedUrls: matchedUrls,
      isCustomWatchlist: true,
    });
  });

  return issues;
}
