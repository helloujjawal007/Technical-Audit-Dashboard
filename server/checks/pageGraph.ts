import { simhashSimilarity } from "./contentDuplicates.js";
import { normalizeCrawlUrl, urlVariantKey } from "./urlUtils.js";
import type { LinkEdge, PageGraphNode, SfIssue } from "./types.js";

export interface PageGraphSummary {
  nodes: Map<string, PageGraphNode>;
  duplicateTitles: { value: string; urls: string[] }[];
  duplicateDescriptions: { value: string; urls: string[] }[];
  duplicateH1s: { value: string; urls: string[] }[];
  duplicateH2s: { value: string; urls: string[] }[];
  exactDuplicates: { hash: string; urls: string[] }[];
  nearDuplicatePairs: { urlA: string; urlB: string; similarity: number }[];
  duplicateUrlVariants: { key: string; urls: string[] }[];
  orphanSitemapUrls: string[];
  urlsNotInSitemap: string[];
}

const MAX_EDGES_PER_PAGE = 5000;

/**
 * Computes iterative PageRank (10 iterations, damping 0.85) normalized to 0-100.
 */
export function computeInternalPageRank(nodes: Map<string, PageGraphNode>): void {
  const keys = Array.from(nodes.keys());
  const n = keys.length;
  if (n === 0) return;

  const damping = 0.85;
  let ranks = new Map<string, number>();
  for (const k of keys) ranks.set(k, 1 / n);

  for (let iter = 0; iter < 10; iter++) {
    const nextRanks = new Map<string, number>();
    let sinkRank = 0;

    for (const k of keys) {
      nextRanks.set(k, (1 - damping) / n);
      const node = nodes.get(k)!;
      const internalTargets = node.outlinks.filter((e) => e.isInternal && !e.rel.includes("nofollow") && nodes.has(e.targetUrl));
      if (internalTargets.length === 0) {
        sinkRank += ranks.get(k) || 0;
      }
    }

    const sinkShare = (damping * sinkRank) / n;
    for (const k of keys) {
      nextRanks.set(k, (nextRanks.get(k) || 0) + sinkShare);
    }

    for (const k of keys) {
      const node = nodes.get(k)!;
      const internalTargets = node.outlinks.filter((e) => e.isInternal && !e.rel.includes("nofollow") && nodes.has(e.targetUrl));
      if (internalTargets.length === 0) continue;
      const share = (damping * (ranks.get(k) || 0)) / internalTargets.length;
      for (const edge of internalTargets) {
        nextRanks.set(edge.targetUrl, (nextRanks.get(edge.targetUrl) || 0) + share);
      }
    }

    ranks = nextRanks;
  }

  let maxRank = 0;
  for (const v of ranks.values()) {
    if (v > maxRank) maxRank = v;
  }

  for (const k of keys) {
    const node = nodes.get(k)!;
    const raw = ranks.get(k) || 0;
    node.linkScore = maxRank > 0 ? Math.round((raw / maxRank) * 100) : 0;
  }
}

/**
 * Computes BFS crawl depth from startUrl over internal outlinks.
 */
export function computeCrawlDepthBfs(nodes: Map<string, PageGraphNode>, startUrl: string): void {
  const startKey = normalizeCrawlUrl(startUrl);
  for (const node of nodes.values()) {
    node.crawlDepth = -1;
  }

  if (!nodes.has(startKey)) {
    const first = nodes.keys().next().value;
    if (!first) return;
    nodes.get(first)!.crawlDepth = 0;
  } else {
    nodes.get(startKey)!.crawlDepth = 0;
  }

  const queue: string[] = [nodes.has(startKey) ? startKey : nodes.keys().next().value!];
  let head = 0;
  while (head < queue.length) {
    const curKey = queue[head++];
    const curNode = nodes.get(curKey)!;
    const nextDepth = curNode.crawlDepth + 1;
    for (const edge of curNode.outlinks) {
      if (!edge.isInternal) continue;
      const targetNode = nodes.get(edge.targetUrl);
      if (targetNode && targetNode.crawlDepth === -1) {
        targetNode.crawlDepth = nextDepth;
        queue.push(edge.targetUrl);
      }
    }
  }
}

export function runPageGraphAggregation(
  nodeList: PageGraphNode[],
  startUrl: string,
  sitemapUrls?: Set<string>
): PageGraphSummary {
  const nodes = new Map<string, PageGraphNode>();
  for (const node of nodeList) {
    node.normalizedUrl = normalizeCrawlUrl(node.url);
    node.inlinks = [];
    if (node.outlinks.length > MAX_EDGES_PER_PAGE) {
      node.outlinks = node.outlinks.slice(0, MAX_EDGES_PER_PAGE);
    }
    nodes.set(node.normalizedUrl, node);
  }

  // Populate inlinks
  for (const srcNode of nodes.values()) {
    for (const edge of srcNode.outlinks) {
      if (!edge.isInternal) continue;
      const targetKey = normalizeCrawlUrl(edge.targetUrl);
      edge.targetUrl = targetKey;
      const targetNode = nodes.get(targetKey);
      if (targetNode && targetNode.inlinks.length < MAX_EDGES_PER_PAGE) {
        const inEdge: LinkEdge = { ...edge, sourceUrl: srcNode.normalizedUrl };
        targetNode.inlinks.push(inEdge);
      }
    }
  }

  computeCrawlDepthBfs(nodes, startUrl);
  computeInternalPageRank(nodes);

  // Maps for cross-page duplicate detection
  const titleMap = new Map<string, string[]>();
  const descMap = new Map<string, string[]>();
  const h1Map = new Map<string, string[]>();
  const h2Map = new Map<string, string[]>();
  const hashMap = new Map<string, string[]>();
  const variantMap = new Map<string, string[]>();

  const pushMap = (map: Map<string, string[]>, key: string | null | undefined, url: string) => {
    const clean = (key || "").trim().toLowerCase();
    if (!clean) return;
    if (!map.has(clean)) map.set(clean, []);
    map.get(clean)!.push(url);
  };

  for (const node of nodes.values()) {
    pushMap(titleMap, node.title, node.url);
    pushMap(descMap, node.description, node.url);
    pushMap(h1Map, node.h1, node.url);
    for (const h2 of new Set(node.h2s.map((h) => h.trim().toLowerCase()).filter(Boolean))) {
      pushMap(h2Map, h2, node.url);
    }
    if (node.wordCount >= 30 && node.contentHash) {
      pushMap(hashMap, node.contentHash, node.url);
    }
    const vKey = urlVariantKey(node.url);
    if (!variantMap.has(vKey)) variantMap.set(vKey, []);
    variantMap.get(vKey)!.push(node.url);
  }

  const filterDups = (map: Map<string, string[]>) =>
    Array.from(map.entries())
      .filter(([, urls]) => urls.length > 1)
      .map(([value, urls]) => ({ value, urls }));

  const duplicateTitles = filterDups(titleMap);
  const duplicateDescriptions = filterDups(descMap);
  const duplicateH1s = filterDups(h1Map);
  const duplicateH2s = filterDups(h2Map);
  const exactDuplicates = Array.from(hashMap.entries())
    .filter(([, urls]) => urls.length > 1)
    .map(([hash, urls]) => ({ hash, urls }));
  const duplicateUrlVariants = Array.from(variantMap.entries())
    .filter(([, urls]) => urls.length > 1)
    .map(([key, urls]) => ({ key, urls }));

  // Near-duplicate detection via SimHash LSH banding (>= 90% similarity)
  // Splitting a 64-bit SimHash into 8 x 8-bit bands guarantees (by pigeonhole principle)
  // that any pair with <= 6 differing bits (>= 90.6% similar) collides in >= 2 bands,
  // avoiding O(N^2) pairwise scans and removing the old 1,000-node silent cap.
  const nearDuplicatePairs: { urlA: string; urlB: string; similarity: number }[] = [];
  const contentNodes = Array.from(nodes.values()).filter((n) => n.wordCount >= 50 && n.simhash !== 0n);
  const BAND_COUNT = 8;
  const bandBuckets: Map<number, number[]>[] = Array.from({ length: BAND_COUNT }, () => new Map());
  const seenPairs = new Set<string>();
  const MAX_BUCKET_SCAN = 250;

  for (let idx = 0; idx < contentNodes.length; idx++) {
    const hash = contentNodes[idx].simhash;
    for (let band = 0; band < BAND_COUNT; band++) {
      const key = Number((hash >> BigInt(band * 8)) & 0xffn);
      const bucket = bandBuckets[band].get(key);
      if (bucket) {
        const limit = Math.min(bucket.length, MAX_BUCKET_SCAN);
        for (let bi = 0; bi < limit; bi++) {
          const prevIdx = bucket[bi];
          const pairKey = `${prevIdx}:${idx}`;
          if (seenPairs.has(pairKey)) continue;
          seenPairs.add(pairKey);

          const a = contentNodes[prevIdx];
          const b = contentNodes[idx];
          if (a.contentHash === b.contentHash) continue;
          const sim = simhashSimilarity(a.simhash, b.simhash);
          if (sim >= 90) {
            nearDuplicatePairs.push({ urlA: a.url, urlB: b.url, similarity: sim });
            a.nearDuplicatesCount++;
            b.nearDuplicatesCount++;
            if (!a.closestSimilarityMatch || sim > a.closestSimilarityMatch.similarity) {
              a.closestSimilarityMatch = { url: b.url, similarity: sim };
            }
            if (!b.closestSimilarityMatch || sim > b.closestSimilarityMatch.similarity) {
              b.closestSimilarityMatch = { url: a.url, similarity: sim };
            }
          }
        }
        bucket.push(idx);
      } else {
        bandBuckets[band].set(key, [idx]);
      }
    }
  }

  // Flag cross-page issues onto each node
  const addIssue = (node: PageGraphNode, issue: SfIssue) => {
    if (!node.issues.some((i) => i.id === issue.id && i.detail === issue.detail)) {
      node.issues.push(issue);
    }
  };

  const startKey = normalizeCrawlUrl(startUrl);

  for (const node of nodes.values()) {
    if (node.title) {
      const matched = titleMap.get(node.title.trim().toLowerCase()) || [];
      if (matched.length > 1) {
        addIssue(node, {
          id: "duplicate-title",
          category: "Page Titles",
          status: "fail",
          label: "Duplicate Page Title",
          detail: `Shared across ${matched.length} pages.`,
          value: node.title,
        });
      }
    }
    if (node.description) {
      const matched = descMap.get(node.description.trim().toLowerCase()) || [];
      if (matched.length > 1) {
        addIssue(node, {
          id: "duplicate-meta-description",
          category: "Meta Description",
          status: "warn",
          label: "Duplicate Meta Description",
          detail: `Shared across ${matched.length} pages.`,
          value: node.description,
        });
      }
    }
    if (node.h1) {
      const matched = h1Map.get(node.h1.trim().toLowerCase()) || [];
      if (matched.length > 1) {
        addIssue(node, {
          id: "duplicate-h1",
          category: "H1",
          status: "warn",
          label: "Duplicate H1 Heading",
          detail: `Shared across ${matched.length} pages.`,
          value: node.h1,
        });
      }
    }
    if (node.wordCount >= 30 && node.contentHash) {
      const matched = hashMap.get(node.contentHash) || [];
      if (matched.length > 1) {
        addIssue(node, {
          id: "duplicate-content",
          category: "Content",
          status: "fail",
          label: "Exact Duplicate Content",
          detail: `Identical MD5 content hash across ${matched.length} pages.`,
          value: node.contentHash,
        });
      }
    }
    if (node.nearDuplicatesCount > 0 && node.closestSimilarityMatch) {
      addIssue(node, {
        id: "near-duplicate-content",
        category: "Content",
        status: "warn",
        label: "Near Duplicate Content (>=90% Similarity)",
        detail: `${node.closestSimilarityMatch.similarity}% similar to ${node.closestSimilarityMatch.url}.`,
        value: `${node.closestSimilarityMatch.similarity}%`,
      });
    }

    // Duplicate URL variants
    const variants = variantMap.get(urlVariantKey(node.url)) || [];
    if (variants.length > 1) {
      addIssue(node, {
        id: "url-duplicate-variants",
        category: "URL",
        status: "warn",
        label: "Duplicate URL Variants",
        detail: `${variants.length} URL variants resolve to the same path.`,
        value: variants.join(", "),
      });
    }

    // Canonical target validation
    if (node.canonicalUrl) {
      const canonNode = nodes.get(normalizeCrawlUrl(node.canonicalUrl));
      if (canonNode && (canonNode.indexability === "Non-Indexable" || canonNode.statusCode >= 300 || canonNode.statusCode === 0)) {
        addIssue(node, {
          id: "canonical-non-indexable",
          category: "Canonicals",
          status: "fail",
          label: "Canonical Points to Non-Indexable / Error URL",
          detail: `Canonical target ${node.canonicalUrl} is ${canonNode.indexabilityStatus} (HTTP ${canonNode.statusCode}).`,
          value: node.canonicalUrl,
        });
      }
    }

    // Hreflang reciprocity & target status
    for (const h of node.hreflangs) {
      const targetNode = nodes.get(normalizeCrawlUrl(h.href));
      if (targetNode) {
        if (targetNode.statusCode !== 200) {
          addIssue(node, {
            id: "hreflang-non-200",
            category: "Hreflang",
            status: "fail",
            label: "Non-200 Hreflang URL",
            detail: `Hreflang (${h.lang}) points to ${h.href} returning HTTP ${targetNode.statusCode}.`,
            value: h.href,
          });
        }
        if (targetNode.canonicalUrl && normalizeCrawlUrl(targetNode.canonicalUrl) !== targetNode.normalizedUrl) {
          addIssue(node, {
            id: "hreflang-non-canonical",
            category: "Hreflang",
            status: "warn",
            label: "Hreflang Not Using Canonical URL",
            detail: `Hreflang (${h.lang}) target ${h.href} is canonicalised to ${targetNode.canonicalUrl}.`,
            value: h.href,
          });
        }
        const hasReturn = targetNode.hreflangs.some((rh) => normalizeCrawlUrl(rh.href) === node.normalizedUrl);
        if (!hasReturn) {
          addIssue(node, {
            id: "hreflang-missing-return",
            category: "Hreflang",
            status: "fail",
            label: "Hreflang Missing Return Links",
            detail: `Target ${h.href} (${h.lang}) does not link back to ${node.url}.`,
            value: h.href,
          });
        }
      }
    }

    // Pagination target status
    for (const pUrl of [node.pagination.next, node.pagination.prev]) {
      if (!pUrl) continue;
      const pNode = nodes.get(normalizeCrawlUrl(pUrl));
      if (pNode && pNode.statusCode !== 200) {
        addIssue(node, {
          id: "pagination-non-200",
          category: "Pagination",
          status: "fail",
          label: "Non-200 Pagination URL",
          detail: `Pagination link ${pUrl} returned HTTP ${pNode.statusCode}.`,
          value: pUrl,
        });
      }
    }

    // Links checks
    const internalOut = node.outlinks.filter((e) => e.isInternal);
    if (internalOut.length === 0) {
      addIssue(node, {
        id: "orphan-page-no-internal",
        category: "Links",
        status: "warn",
        label: "Page Without Internal Outlinks",
        detail: "0 internal outlinks found on this page.",
      });
    }
    const emptyAnchorCount = internalOut.filter((e) => !e.anchorText.trim()).length;
    if (emptyAnchorCount > 0) {
      addIssue(node, {
        id: "internal-no-anchor-text",
        category: "Links",
        status: "warn",
        label: "Internal Outlinks With No Anchor Text",
        detail: `${emptyAnchorCount} internal link(s) have empty anchor text.`,
        value: String(emptyAnchorCount),
      });
    }
    if (node.externalOutlinksCount > 100) {
      addIssue(node, {
        id: "high-external-outlinks",
        category: "Links",
        status: "info",
        label: "Pages With High External Outlinks",
        detail: `Page has ${node.externalOutlinksCount} external outlinks (> 100).`,
        value: String(node.externalOutlinksCount),
      });
    }
    const localhostEdges = node.outlinks.filter((e) => /https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/i.test(e.targetUrl));
    if (localhostEdges.length > 0) {
      addIssue(node, {
        id: "localhost-links",
        category: "Links",
        status: "fail",
        label: "Localhost / Dev Links Found",
        detail: `${localhostEdges.length} link(s) point to localhost or 127.0.0.1.`,
        value: localhostEdges[0].targetUrl,
      });
    }

    // Orphan / weak page (0 or 1 internal inlink, excluding start URL)
    if (nodes.size >= 3 && node.normalizedUrl !== startKey) {
      if (node.inlinks.length === 0) {
        addIssue(node, {
          id: "orphan-page-no-inbound",
          category: "Links",
          status: "warn",
          label: "Orphan Page (No Internal Inlinks)",
          detail: "0 internal links from other crawled pages point to this URL.",
        });
      } else if (node.inlinks.length === 1) {
        addIssue(node, {
          id: "weak-page-single-inlink",
          category: "Links",
          status: "info",
          label: "Weak Internal Linking (Only 1 Inlink)",
          detail: `Only 1 internal link points here (from ${node.inlinks[0].sourceUrl}).`,
          value: node.inlinks[0].sourceUrl,
        });
      }
    }

    // Noindex page still receiving internal inlinks
    const isNoindex = node.directives.some((d) => d.toLowerCase().includes("noindex"));
    if (isNoindex && node.inlinks.length > 0) {
      addIssue(node, {
        id: "noindex-with-inlinks",
        category: "Directives",
        status: "warn",
        label: "Noindex Page With Internal Inlinks",
        detail: `Marked noindex but still receives ${node.inlinks.length} internal inlink(s) from crawled pages.`,
        value: String(node.inlinks.length),
      });
    }
  }

  // Sitemaps cross-check
  const orphanSitemapUrls: string[] = [];
  const urlsNotInSitemap: string[] = [];
  if (sitemapUrls && sitemapUrls.size > 0) {
    const normalizedSitemap = new Set(Array.from(sitemapUrls).map((u) => normalizeCrawlUrl(u)));
    for (const sUrl of normalizedSitemap) {
      const node = nodes.get(sUrl);
      if (node && node.inlinks.length === 0 && node.normalizedUrl !== startKey) {
        orphanSitemapUrls.push(node.url);
      }
      if (node && node.indexability === "Non-Indexable") {
        addIssue(node, {
          id: "sitemap-non-indexable",
          category: "Sitemaps",
          status: "fail",
          label: "Non-Indexable URL in Sitemap",
          detail: `URL is in XML sitemap but is Non-Indexable (${node.indexabilityStatus}).`,
          value: node.url,
        });
      }
    }
    for (const node of nodes.values()) {
      if (node.indexability === "Indexable" && !normalizedSitemap.has(node.normalizedUrl)) {
        urlsNotInSitemap.push(node.url);
        addIssue(node, {
          id: "sitemap-url-not-in-sitemap",
          category: "Sitemaps",
          status: "info",
          label: "Indexable URL Not in Sitemap",
          detail: "Indexable 200 OK page is not listed in the XML sitemap.",
          value: node.url,
        });
      }
    }
  }

  return {
    nodes,
    duplicateTitles,
    duplicateDescriptions,
    duplicateH1s,
    duplicateH2s,
    exactDuplicates,
    nearDuplicatePairs,
    duplicateUrlVariants,
    orphanSitemapUrls,
    urlsNotInSitemap,
  };
}
