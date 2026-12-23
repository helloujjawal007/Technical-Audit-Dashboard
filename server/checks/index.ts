import { runUrlChecks } from "./urlUtils.js";
import { runTitlesMetaChecks } from "./titlesMeta.js";
import { runProtocolSecurityChecks } from "./protocolSecurity.js";
import { runCanonicalsDirectivesChecks } from "./canonicalsDirectives.js";
import { runImageChecks, type ImageDetail } from "./images.js";
import { runContentChecks } from "./contentDuplicates.js";
import { runHreflangPaginationChecks, type HreflangEntry } from "./hreflangPagination.js";
import { runStructuredDataChecks, type StructuredDataEntry } from "./structuredData.js";
import { runHtmlValidationSocialChecks } from "./htmlValidationSocial.js";
import { runCustomExtraction, runCustomSearch, type CustomExtractionResult, type CustomSearchResult } from "./customExtraction.js";
import { runGeneralizedActionChecklistChecks, type ActionChecklistPageExtras } from "./actionChecklist.js";
import type { IndexabilityState, PageCheckContext, PageCheckInput, SfIssue } from "./types.js";

export * from "./types.js";
export * from "./pixelWidth.js";
export * from "./urlUtils.js";
export * from "./pageGraph.js";
export * from "./contentDuplicates.js";
export * from "./customExtraction.js";

export interface SinglePageSfResult {
  titlePx: number;
  descriptionPx: number;
  metaKeywords: string | null;
  indexability: IndexabilityState;
  indexabilityStatus: string;
  canonicalUrl: string | null;
  canonicalType: "self-referencing" | "canonicalised" | "missing" | "multiple" | "invalid";
  directives: string[];
  wordCount: number;
  textRatio: number;
  contentHash: string;
  simhashHex: string;
  fleschScore: number;
  isSoft404: boolean;
  hasLoremIpsum: boolean;
  isSpaShell: boolean;
  hreflangs: HreflangEntry[];
  pagination: { next: string | null; prev: string | null };
  imageDetails: ImageDetail[];
  backgroundImages: string[];
  structuredData: StructuredDataEntry[];
  customExtractions: CustomExtractionResult[];
  customSearchMatches: CustomSearchResult[];
  ctaLabels: string[];
  actionChecklistExtras: ActionChecklistPageExtras;
  sfIssues: SfIssue[];
}

export function runAllSinglePageSfChecks(
  page: PageCheckInput,
  ctx: PageCheckContext
): SinglePageSfResult {
  const urlIssues = runUrlChecks(page);
  const titlesMeta = runTitlesMetaChecks(page);
  const protocolIssues = runProtocolSecurityChecks(page);
  const canonicalsDirs = runCanonicalsDirectivesChecks(page);
  const images = runImageChecks(page);
  const content = runContentChecks(page);
  const hreflangPag = runHreflangPaginationChecks(page);
  const structuredData = runStructuredDataChecks(page);
  const htmlSocialIssues = runHtmlValidationSocialChecks(page);
  const actionChecklist = runGeneralizedActionChecklistChecks(page, ctx);

  const customExtractions = ctx.customExtractionRules?.length
    ? runCustomExtraction(page, ctx.customExtractionRules)
    : [];
  const customSearchMatches = ctx.customSearchRules?.length
    ? runCustomSearch(page, ctx.customSearchRules)
    : [];

  const responseIssues: SfIssue[] = [];
  if (page.blockedByRobots) {
    responseIssues.push({
      id: "blocked-by-robots",
      category: "Response Codes",
      status: "warn",
      label: "Blocked by robots.txt",
      detail: `URL is disallowed by robots.txt (${page.url}).`,
    });
  } else if (page.statusCode === 0) {
    responseIssues.push({
      id: "response-no-response",
      category: "Response Codes",
      status: "fail",
      label: "No Response / Timeout",
      detail: `Server did not respond for ${page.url}.`,
    });
  } else if (page.statusCode >= 500) {
    responseIssues.push({
      id: "response-5xx",
      category: "Response Codes",
      status: "fail",
      label: `Server Error (${page.statusCode})`,
      detail: `HTTP ${page.statusCode} ${page.statusText}`,
      value: String(page.statusCode),
    });
  } else if (page.statusCode === 404) {
    responseIssues.push({
      id: "response-404",
      category: "Response Codes",
      status: "fail",
      label: "404 Not Found",
      detail: `HTTP 404 ${page.statusText || "Not Found"}`,
      value: "404",
    });
  } else if (page.statusCode >= 400) {
    responseIssues.push({
      id: "response-4xx",
      category: "Response Codes",
      status: "fail",
      label: `Client Error 4xx (${page.statusCode})`,
      detail: `HTTP ${page.statusCode} ${page.statusText}`,
      value: String(page.statusCode),
    });
  } else if (page.statusCode === 301) {
    responseIssues.push({
      id: "redirect-301",
      category: "Response Codes",
      status: "info",
      label: "301 Permanent Redirect",
      detail: `301 Redirects to ${page.finalUrl}`,
      value: page.finalUrl,
    });
  } else if (page.statusCode === 308) {
    responseIssues.push({
      id: "redirect-3xx-permanent",
      category: "Response Codes",
      status: "info",
      label: `Permanent Redirect (${page.statusCode})`,
      detail: `Redirects to ${page.finalUrl}`,
      value: page.finalUrl,
    });
  } else if (page.statusCode >= 300 && page.statusCode < 400) {
    responseIssues.push({
      id: "redirect-3xx-temporary",
      category: "Response Codes",
      status: "warn",
      label: `3xx Temporary Redirect (${page.statusCode})`,
      detail: `Redirects to ${page.finalUrl}`,
      value: page.finalUrl,
    });
  }

  // Meta refresh & JS redirect checks
  const metaRefresh = page.doc.querySelector('meta[http-equiv="refresh" i]')?.getAttribute("content");
  if (metaRefresh && /url=/i.test(metaRefresh)) {
    responseIssues.push({
      id: "redirect-meta-refresh",
      category: "Response Codes",
      status: "warn",
      label: "Meta Refresh Redirect",
      detail: `Meta refresh directive detected: ${metaRefresh}`,
      value: metaRefresh,
    });
  }

  if (page.redirectChain.length > 1) {
    const uniqueChain = new Set(page.redirectChain);
    if (uniqueChain.size < page.redirectChain.length) {
      responseIssues.push({
        id: "redirect-loop",
        category: "Response Codes",
        status: "fail",
        label: "Redirect Loop",
        detail: `Circular redirect chain detected (${page.redirectChain.join(" -> ")})`,
      });
    } else {
      responseIssues.push({
        id: "redirect-chain",
        category: "Response Codes",
        status: "warn",
        label: "Redirect Chain",
        detail: `Redirected through ${page.redirectChain.length} hops.`,
        value: page.redirectChain.join(" -> "),
      });
    }
  }

  const sfIssues: SfIssue[] = [
    ...responseIssues,
    ...urlIssues,
    ...titlesMeta.issues,
    ...protocolIssues,
    ...canonicalsDirs.issues,
    ...images.issues,
    ...content.issues,
    ...hreflangPag.issues,
    ...structuredData.issues,
    ...htmlSocialIssues,
    ...actionChecklist.issues,
  ];

  return {
    titlePx: titlesMeta.titlePx,
    descriptionPx: titlesMeta.descriptionPx,
    metaKeywords: titlesMeta.metaKeywords,
    indexability: canonicalsDirs.indexability,
    indexabilityStatus: canonicalsDirs.indexabilityStatus,
    canonicalUrl: canonicalsDirs.canonicalUrl,
    canonicalType: canonicalsDirs.canonicalType,
    directives: canonicalsDirs.directives,
    wordCount: content.wordCount,
    textRatio: content.textRatio,
    contentHash: content.contentHash,
    simhashHex: content.simhash.toString(16),
    fleschScore: content.fleschScore,
    isSoft404: content.isSoft404,
    hasLoremIpsum: content.hasLoremIpsum,
    isSpaShell: content.isSpaShell,
    hreflangs: hreflangPag.hreflangs,
    pagination: hreflangPag.pagination,
    imageDetails: images.images,
    backgroundImages: images.backgroundImages,
    structuredData: structuredData.entries,
    customExtractions,
    customSearchMatches,
    ctaLabels: actionChecklist.extras.ctaLabels,
    actionChecklistExtras: actionChecklist.extras,
    sfIssues,
  };
}
