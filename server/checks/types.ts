import type { Document } from "linkedom";
import type { ScreamingFrogCategory } from "../../src/lib/issueCatalog.js";

export interface SfIssue {
  id: string;
  category: ScreamingFrogCategory;
  status: "pass" | "warn" | "fail" | "info";
  label: string;
  detail: string;
  value?: string;
}

export interface PageCheckInput {
  url: string;
  finalUrl: string;
  statusCode: number;
  statusText: string;
  contentType: string;
  html: string;
  doc: Document;
  bodyText: string;
  headers: Record<string, string>;
  responseTimeMs: number;
  htmlSizeBytes: number;
  redirectChain: string[];
  redirectType?: "permanent" | "temporary" | "meta-refresh" | "javascript" | "none";
  blockedByRobots?: boolean;
  lastModified?: string | null;
  crawlTimestamp?: string;
}

export interface PageCheckContext {
  baseOrigin: string;
  robotsContent?: string | null;
  sitemapUrls?: Set<string>;
  stripTrackingParams?: boolean;
  userAgent?: string;
  customExtractionRules?: CustomExtractionRule[];
  customSearchRules?: CustomSearchRule[];
}

export interface CustomExtractionRule {
  name: string;
  type: "css" | "regex" | "xpath";
  selector: string;
  attribute?: string; // e.g. "href", "content", "text"
}

export interface CustomSearchRule {
  name: string;
  mode: "contains" | "does-not-contain";
  pattern: string;
  isRegex?: boolean;
}

export interface CrawlConfig {
  userAgent?: "googlebot-smartphone" | "googlebot-desktop" | "bingbot" | "chrome" | "custom";
  customUserAgent?: string;
  respectNofollow?: boolean;
  crawlSubdomains?: boolean;
  stripTrackingParams?: boolean;
  maxDepth?: number;
  maxUrls?: number;
  includeRegex?: string;
  excludeRegex?: string;
  crawlDelayMs?: number;
}

export interface LinkEdge {
  sourceUrl: string;
  targetUrl: string;
  anchorText: string;
  rel: string;
  isInternal: boolean;
  position: "nav" | "body" | "footer" | "unknown";
}

export type IndexabilityState = "Indexable" | "Non-Indexable";

export interface PageGraphNode {
  normalizedUrl: string;
  url: string;
  statusCode: number;
  contentType: string;
  indexability: IndexabilityState;
  indexabilityStatus: string;
  title: string | null;
  titlePx: number;
  description: string | null;
  descriptionPx: number;
  h1: string | null;
  h2s: string[];
  wordCount: number;
  textRatio: number;
  canonicalUrl: string | null;
  contentHash: string;
  simhash: bigint;
  crawlDepth: number;
  inlinks: LinkEdge[];
  outlinks: LinkEdge[];
  externalOutlinksCount: number;
  linkScore: number;
  closestSimilarityMatch: { url: string; similarity: number } | null;
  nearDuplicatesCount: number;
  redirectUrl: string | null;
  redirectType: string;
  responseTimeMs: number;
  sizeBytes: number;
  lastModified: string | null;
  crawlTimestamp: string;
  hreflangs: { lang: string; href: string }[];
  pagination: { next: string | null; prev: string | null };
  directives: string[];
  issues: SfIssue[];
}
