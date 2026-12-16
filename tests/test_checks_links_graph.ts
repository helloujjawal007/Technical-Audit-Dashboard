import assert from "node:assert/strict";
import { runPageGraphAggregation } from "../server/checks/pageGraph.js";
import type { PageGraphNode } from "../server/checks/types.js";

function makeNode(url: string, overrides: Partial<PageGraphNode> = {}): PageGraphNode {
  return {
    normalizedUrl: url,
    url,
    statusCode: 200,
    contentType: "text/html",
    indexability: "Indexable",
    indexabilityStatus: "Indexable",
    title: `Title ${url}`,
    titlePx: 120,
    description: `Desc ${url}`,
    descriptionPx: 200,
    h1: `H1 ${url}`,
    h2s: [],
    wordCount: 300,
    textRatio: 20,
    canonicalUrl: url,
    contentHash: `hash-${url}`,
    simhash: 1n,
    crawlDepth: 0,
    inlinks: [],
    outlinks: [],
    externalOutlinksCount: 0,
    linkScore: 0,
    closestSimilarityMatch: null,
    nearDuplicatesCount: 0,
    redirectUrl: null,
    redirectType: "none",
    responseTimeMs: 100,
    sizeBytes: 5000,
    lastModified: null,
    crawlTimestamp: new Date().toISOString(),
    hreflangs: [],
    pagination: { next: null, prev: null },
    directives: [],
    issues: [],
    ...overrides,
  };
}

const root = makeNode("https://example.com/", {
  outlinks: [
    { sourceUrl: "https://example.com/", targetUrl: "https://example.com/a", anchorText: "Page A", rel: "", isInternal: true, position: "body" },
    { sourceUrl: "https://example.com/", targetUrl: "https://example.com/b", anchorText: "", rel: "", isInternal: true, position: "body" },
  ],
  hreflangs: [{ lang: "fr", href: "https://example.com/fr" }],
});
const pageA = makeNode("https://example.com/a", {
  outlinks: [
    { sourceUrl: "https://example.com/a", targetUrl: "https://example.com/deep", anchorText: "Deep", rel: "", isInternal: true, position: "body" },
  ],
});
const pageB = makeNode("https://example.com/b", {
  canonicalUrl: "https://example.com/404",
});
const pageDeep = makeNode("https://example.com/deep");
const pageOrphan = makeNode("https://example.com/orphan");
const page404 = makeNode("https://example.com/404", {
  statusCode: 404,
  indexability: "Non-Indexable",
  indexabilityStatus: "Client Error (4xx)",
});
const pageFr = makeNode("https://example.com/fr", { hreflangs: [] }); // missing return link

const summary = runPageGraphAggregation(
  [root, pageA, pageB, pageDeep, pageOrphan, page404, pageFr],
  "https://example.com/",
  new Set(["https://example.com/", "https://example.com/orphan", "https://example.com/404"])
);

assert.equal(summary.nodes.get("https://example.com/")?.crawlDepth, 0);
assert.equal(summary.nodes.get("https://example.com/a")?.crawlDepth, 1);
assert.equal(summary.nodes.get("https://example.com/deep")?.crawlDepth, 2);
assert.ok((summary.nodes.get("https://example.com/a")?.linkScore ?? 0) > 0);
assert.ok(summary.nodes.get("https://example.com/")?.issues.some((i) => i.id === "internal-no-anchor-text"));
assert.ok(summary.nodes.get("https://example.com/")?.issues.some((i) => i.id === "hreflang-missing-return"));
assert.ok(summary.nodes.get("https://example.com/b")?.issues.some((i) => i.id === "canonical-non-indexable"));
assert.ok(summary.nodes.get("https://example.com/orphan")?.issues.some((i) => i.id === "orphan-page-no-inbound"));
assert.ok(summary.nodes.get("https://example.com/404")?.issues.some((i) => i.id === "sitemap-non-indexable"));

console.log("PASS: test_checks_links_graph");
