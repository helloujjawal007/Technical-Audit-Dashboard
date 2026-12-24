import type { CrawlPageResult, CheckResult } from "../types.js";
import { CATEGORY_META } from "../types.js";
import {
  SCREAMING_FROG_CATEGORIES,
  getIssueCatalogEntry,
  normalizeH1Check,
} from "./issueCatalog.js";
import {
  csvEscape,
  generateCrawlCsv,
  generateCrawlOverviewCsv,
  generateIssuesOverviewCsv,
  generateRedirectChainsCsv,
  generateCanonicalErrorsCsv,
  generateHreflangReportCsv,
  generateOrphanPagesCsv,
  generateInsecureContentCsv,
  generateNearDuplicatesCsv,
  generateAllInlinksCsv,
  generateAllOutlinksCsv,
  generateSfTabCsv,
  generateSingleIssueUrlsCsv,
  generateRedirectedInternalLinksCsv,
  getRedirectedInternalLinks,
} from "./csv.js";
import { createZipStore } from "./xlsx.js";
import { buildSemrushPillars, getIssueGuidance } from "../components/semrush/semrushTypes.js";
import { assertCanExport } from "./exportAccess.js";

const UTF8_BOM = "\uFEFF";
const encoder = new TextEncoder();

export interface ZipTextFile {
  name: string;
  content: string;
}

export function getHostSlug(baseUrl: string): string {
  try {
    return new URL(baseUrl).hostname.replace(/^www\./, "").replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "") || "site";
  } catch {
    return baseUrl.replace(/^https?:\/\//i, "").replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").slice(0, 48) || "site";
  }
}

function slugifyFileName(raw: string): string {
  return (
    raw
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "issue"
  );
}

function csvFromRows(headers: string[], rows: (string | number | null | undefined)[][]): string {
  const lines = [
    headers.map(csvEscape).join(","),
    ...rows.map((r) => r.map(csvEscape).join(",")),
  ];
  return `${UTF8_BOM}${lines.join("\r\n")}`;
}

function ensureBom(text: string): string {
  return text.startsWith(UTF8_BOM) ? text : `${UTF8_BOM}${text}`;
}

/**
 * Deduplicates entry paths inside a ZIP archive so OS unzip tools never overwrite files.
 */
function dedupeZipEntries(files: ZipTextFile[]): { name: string; data: Uint8Array }[] {
  const used = new Set<string>();
  const out: { name: string; data: Uint8Array }[] = [];
  for (const file of files) {
    const cleanPath = file.name.replace(/^\/+/, "").replace(/\\/g, "/");
    let candidate = cleanPath;
    if (used.has(candidate.toLowerCase())) {
      const dot = cleanPath.lastIndexOf(".");
      const stem = dot > -1 ? cleanPath.slice(0, dot) : cleanPath;
      const ext = dot > -1 ? cleanPath.slice(dot) : "";
      let n = 2;
      while (used.has(`${stem}-${n}${ext}`.toLowerCase())) n++;
      candidate = `${stem}-${n}${ext}`;
    }
    used.add(candidate.toLowerCase());
    out.push({
      name: candidate,
      data: encoder.encode(ensureBom(file.content)),
    });
  }
  return out;
}

export function buildZipBytes(files: ZipTextFile[]): Uint8Array {
  return createZipStore(dedupeZipEntries(files));
}

export function downloadZip(filename: string, files: ZipTextFile[]): number {
  if (!assertCanExport()) return 0;
  const bytes = buildZipBytes(files);
  const safeBytes = new Uint8Array(bytes.byteLength);
  safeBytes.set(bytes);
  const blob = new Blob([safeBytes], { type: "application/zip" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename.endsWith(".zip") ? filename : `${filename}.zip`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  return files.length;
}

interface AggregatedIssue {
  id: string;
  label: string;
  category: string;
  status: "fail" | "warn" | "info";
  priority: "high" | "medium" | "low";
  fix: string;
  why: string;
  entries: { url: string; detail: string }[];
  seenUrls: Set<string>;
}

function collectNormalizedIssues(pages: CrawlPageResult[], includeSfIssues: boolean): AggregatedIssue[] {
  const completed = pages.filter((p) => p.status === "completed" && p.result);
  const map = new Map<string, AggregatedIssue>();

  const pushIssue = (
    id: string,
    label: string,
    category: string,
    status: "fail" | "warn" | "info",
    priority: "high" | "medium" | "low",
    url: string,
    detail: string,
    checkObj: CheckResult
  ) => {
    const key = `${status}::${id}`;
    if (!map.has(key)) {
      const guidance = getIssueGuidance(checkObj);
      map.set(key, {
        id,
        label,
        category,
        status,
        priority,
        fix: guidance.howToFix,
        why: guidance.whyItMatters,
        entries: [],
        seenUrls: new Set(),
      });
    }
    const bucket = map.get(key)!;
    if (!bucket.seenUrls.has(url)) {
      bucket.seenUrls.add(url);
      bucket.entries.push({ url, detail });
    }
  };

  for (const p of completed) {
    const r = p.result!;
    const sf = r.sfData;
    const seenIdsOnPage = new Set<string>();

    if (includeSfIssues) {
      for (const iss of sf?.sfIssues || []) {
        if (iss.status === "pass") continue;
        const normalized = normalizeH1Check({
          id: iss.id,
          label: iss.label,
          status: iss.status,
          detail: iss.detail,
        });
        const cat = getIssueCatalogEntry(normalized.id);
        const prio =
          cat?.priority ||
          (normalized.status === "fail" ? "high" : normalized.status === "warn" ? "medium" : "low");
        const status: "fail" | "warn" | "info" =
          normalized.status === "fail" ? "fail" : normalized.status === "warn" ? "warn" : "info";
        seenIdsOnPage.add(normalized.id);
        pushIssue(
          normalized.id,
          cat?.name || normalized.label,
          cat?.category || iss.category || "Technical",
          status,
          prio,
          p.url,
          normalized.detail,
          { id: normalized.id, label: cat?.name || normalized.label, category: "technical", status, detail: normalized.detail }
        );
      }
    }

    for (const rawCheck of r.checks || []) {
      const c = normalizeH1Check(rawCheck);
      if (c.status === "pass") continue;
      if (includeSfIssues && seenIdsOnPage.has(c.id)) continue;
      const cat = getIssueCatalogEntry(c.id);
      const prio =
        cat?.priority || (c.status === "fail" ? "high" : c.status === "warn" ? "medium" : "low");
      const status: "fail" | "warn" | "info" =
        c.status === "fail" ? "fail" : c.status === "warn" ? "warn" : "info";
      const catLabel = includeSfIssues
        ? cat?.category || CATEGORY_META[c.category]?.label || "Technical"
        : CATEGORY_META[c.category]?.label || "Technical";
      pushIssue(c.id, cat?.name || c.label, catLabel, status, prio, p.url, c.detail, c);
    }
  }

  const order: Record<"fail" | "warn" | "info", number> = { fail: 0, warn: 1, info: 2 };
  return Array.from(map.values()).sort(
    (a, b) => order[a.status] - order[b.status] || b.entries.length - a.entries.length
  );
}

/**
 * Generates all Screaming Frog CSV files and bundles them in a single ZIP archive.
 */
export function buildScreamingFrogZipFiles(pages: CrawlPageResult[]): ZipTextFile[] {
  const completed = pages.filter((p) => p.status === "completed" && p.result);
  const issues = collectNormalizedIssues(completed, true);

  const files: ZipTextFile[] = [
    { name: "00-crawl-overview.csv", content: generateCrawlOverviewCsv(completed) },
    { name: "01-issues-overview.csv", content: generateIssuesOverviewCsv(completed) },
    { name: "02-internal-urls.csv", content: generateCrawlCsv(completed) },
    { name: "03-redirect-chains.csv", content: generateRedirectChainsCsv(completed) },
    { name: "04-canonical-errors.csv", content: generateCanonicalErrorsCsv(completed) },
    { name: "05-hreflang-report.csv", content: generateHreflangReportCsv(completed) },
    { name: "06-orphan-pages.csv", content: generateOrphanPagesCsv(completed) },
    { name: "07-insecure-content.csv", content: generateInsecureContentCsv(completed) },
    { name: "08-near-duplicates.csv", content: generateNearDuplicatesCsv(completed) },
    { name: "09-all-inlinks.csv", content: generateAllInlinksCsv(completed) },
    { name: "10-all-outlinks.csv", content: generateAllOutlinksCsv(completed) },
  ];

  // Category tabs
  for (const cat of SCREAMING_FROG_CATEGORIES) {
    const tabPages = completed.filter((p) => {
      if (cat === "Internal") return true;
      if (cat === "External") {
        return (p.result?.sfData?.externalOutlinksCount ?? p.result?.linkAnalysis?.external?.length ?? 0) > 0;
      }
      return (p.result?.sfData?.sfIssues || []).some((i) => i.category === cat);
    });
    if (tabPages.length > 0) {
      files.push({
        name: `tabs/${slugifyFileName(cat)}.csv`,
        content: generateSfTabCsv(tabPages, cat),
      });
    }
  }

  // Per-issue affected URL CSVs
  for (const iss of issues) {
    const sevLabel = iss.status === "fail" ? "error" : iss.status === "warn" ? "warning" : "notice";
    files.push({
      name: `issues/${sevLabel}-${slugifyFileName(iss.label)}.csv`,
      content: generateSingleIssueUrlsCsv(iss.id, iss.label, iss.entries),
    });
  }

  return files;
}

export function exportScreamingFrogZip(pages: CrawlPageResult[], baseUrl: string): number {
  const hostSlug = getHostSlug(baseUrl);
  return downloadZip(`${hostSlug}-screaming-frog-all-csvs.zip`, buildScreamingFrogZipFiles(pages));
}

/**
 * Generates all Ahrefs Site Audit CSV files and bundles them in a single ZIP archive.
 */
export function buildAhrefsZipFiles(pages: CrawlPageResult[]): ZipTextFile[] {
  const completed = pages.filter((p) => p.status === "completed" && p.result);
  const issues = collectNormalizedIssues(completed, false);

  let status2xx = 0;
  let status3xx = 0;
  let status4xx = 0;
  let status5xx = 0;
  let indexable = 0;
  let nonIndexable = 0;
  let errorFree = 0;

  const explorerRows: (string | number)[][] = [];
  const categoryMap = new Map<string, { errors: number; warnings: number; notices: number }>();

  for (const p of completed) {
    const r = p.result!;
    const code = r.sfData?.statusCode ?? 200;
    if (code >= 500) status5xx++;
    else if (code >= 400) status4xx++;
    else if (code >= 300) status3xx++;
    else status2xx++;

    const isIdx = r.noindex?.indexable !== false && r.sfData?.indexability !== "Non-Indexable";
    if (isIdx) indexable++;
    else nonIndexable++;

    const normalizedChecks = (r.checks || []).map((c) => normalizeH1Check(c));
    const errCount = normalizedChecks.filter((c) => c.status === "fail").length;
    const warnCount = normalizedChecks.filter((c) => c.status === "warn").length;
    if (errCount === 0 && code < 400) errorFree++;

    explorerRows.push([
      p.url,
      code,
      isIdx ? "Indexable" : "Non-Indexable",
      r.score,
      errCount,
      warnCount,
      r.title || "",
      r.headings?.find((h) => h.level === 1)?.text || "",
      r.sfData?.wordCount ?? 0,
      r.sfData?.inlinksCount ?? r.linkAnalysis?.internal?.length ?? 0,
      r.sfData?.outlinksCount ?? r.linkAnalysis?.external?.length ?? 0,
      r.sfData?.crawlDepth ?? 0,
    ]);
  }

  for (const iss of issues) {
    if (!categoryMap.has(iss.category)) {
      categoryMap.set(iss.category, { errors: 0, warnings: 0, notices: 0 });
    }
    const b = categoryMap.get(iss.category)!;
    if (iss.status === "fail") b.errors += iss.entries.length;
    else if (iss.status === "warn") b.warnings += iss.entries.length;
    else b.notices += iss.entries.length;
  }

  const healthScore =
    completed.length === 1
      ? completed[0].result!.score
      : completed.length > 0
      ? Math.round((errorFree / completed.length) * 100)
      : 0;

  const files: ZipTextFile[] = [
    {
      name: "00-ahrefs-health-overview.csv",
      content: csvFromRows(
        ["Metric", "Value"],
        [
          ["Health Score", `${healthScore}%`],
          ["Internal URLs Crawled", completed.length],
          ["Indexable URLs", indexable],
          ["Non-Indexable URLs", nonIndexable],
          ["2xx OK", status2xx],
          ["3xx Redirect", status3xx],
          ["4xx Client Error", status4xx],
          ["5xx Server Error", status5xx],
          ["Error Issue Types", issues.filter((i) => i.status === "fail").length],
          ["Warning Issue Types", issues.filter((i) => i.status === "warn").length],
          ["Notice Issue Types", issues.filter((i) => i.status === "info").length],
        ]
      ),
    },
    {
      name: "01-ahrefs-page-explorer.csv",
      content: csvFromRows(
        ["URL", "HTTP Status", "Indexability", "Health Score", "Errors", "Warnings", "Title", "H1", "Words", "Inlinks", "Outlinks", "Crawl Depth"],
        explorerRows
      ),
    },
    {
      name: "02-ahrefs-issues-summary.csv",
      content: csvFromRows(
        ["Issue", "Severity", "Category", "Affected URLs", "How To Fix", "Sample URLs"],
        issues.map((i) => [
          i.label,
          i.status === "fail" ? "Error" : i.status === "warn" ? "Warning" : "Notice",
          i.category,
          i.entries.length,
          i.fix,
          i.entries.slice(0, 5).map((e) => e.url).join(" | "),
        ])
      ),
    },
    {
      name: "03-ahrefs-category-breakdown.csv",
      content: csvFromRows(
        ["Category", "Errors", "Warnings", "Notices", "Total"],
        Array.from(categoryMap.entries()).map(([cat, c]) => [
          cat,
          c.errors,
          c.warnings,
          c.notices,
          c.errors + c.warnings + c.notices,
        ])
      ),
    },
  ];

  for (const iss of issues) {
    const sev = iss.status === "fail" ? "error" : iss.status === "warn" ? "warning" : "notice";
    files.push({
      name: `issues/${sev}-${slugifyFileName(iss.label)}.csv`,
      content: csvFromRows(
        ["Affected URL", "Issue", "Severity", "Category", "Detail", "How To Fix"],
        iss.entries.map((e) => [e.url, iss.label, sev, iss.category, e.detail, iss.fix])
      ),
    });
  }

  return files;
}

export function exportAhrefsZip(pages: CrawlPageResult[], baseUrl: string): number {
  const hostSlug = getHostSlug(baseUrl);
  return downloadZip(`${hostSlug}-ahrefs-all-csvs.zip`, buildAhrefsZipFiles(pages));
}

/**
 * Generates all Semrush Site Audit CSV files and bundles them in a single ZIP archive.
 */
export function buildSemrushZipFiles(pages: CrawlPageResult[]): ZipTextFile[] {
  const completed = pages.filter((p) => p.status === "completed" && p.result);
  const issues = collectNormalizedIssues(completed, false);
  const avgScore =
    completed.length > 0
      ? Math.round(completed.reduce((sum, p) => sum + (p.result?.score || 0), 0) / completed.length)
      : 0;

  const redirectedLinks = getRedirectedInternalLinks(pages);

  // Thematic pillar averages
  const pillarTotals = new Map<string, { label: string; scoreSum: number; count: number; fails: number; warns: number; passes: number }>();
  for (const p of completed) {
    for (const pillar of buildSemrushPillars(p.result!)) {
      if (!pillarTotals.has(pillar.id)) {
        pillarTotals.set(pillar.id, {
          label: pillar.label,
          scoreSum: 0,
          count: 0,
          fails: 0,
          warns: 0,
          passes: 0,
        });
      }
      const b = pillarTotals.get(pillar.id)!;
      b.scoreSum += pillar.score;
      b.count += 1;
      b.fails += pillar.failCount;
      b.warns += pillar.warnCount;
      b.passes += pillar.passedCount;
    }
  }

  // Duplicates & Missing
  const titleMap = new Map<string, string[]>();
  const descMap = new Map<string, string[]>();
  const h1Map = new Map<string, string[]>();
  const dupMissRows: (string | number)[][] = [];

  for (const p of completed) {
    const r = p.result!;
    const t = r.title?.trim();
    const d = r.description?.trim();
    const h1 = r.headings?.find((h) => h.level === 1)?.text?.trim();
    if (!t) dupMissRows.push(["Missing", "Page Title", p.url, "No <title> tag found"]);
    else {
      const k = t.toLowerCase();
      if (!titleMap.has(k)) titleMap.set(k, []);
      titleMap.get(k)!.push(p.url);
    }
    if (!d) dupMissRows.push(["Missing", "Meta Description", p.url, "No meta description found"]);
    else {
      const k = d.toLowerCase();
      if (!descMap.has(k)) descMap.set(k, []);
      descMap.get(k)!.push(p.url);
    }
    if (!h1) dupMissRows.push(["Missing", "H1 Heading", p.url, "No non-empty <h1> tag found"]);
    else {
      const k = h1.toLowerCase();
      if (!h1Map.has(k)) h1Map.set(k, []);
      h1Map.get(k)!.push(p.url);
    }
  }
  for (const [val, urls] of titleMap.entries()) {
    if (urls.length > 1) {
      for (const u of urls) dupMissRows.push(["Duplicate", "Page Title", u, val]);
    }
  }
  for (const [val, urls] of descMap.entries()) {
    if (urls.length > 1) {
      for (const u of urls) dupMissRows.push(["Duplicate", "Meta Description", u, val]);
    }
  }
  for (const [val, urls] of h1Map.entries()) {
    if (urls.length > 1) {
      for (const u of urls) dupMissRows.push(["Duplicate", "H1 Heading", u, val]);
    }
  }

  const files: ZipTextFile[] = [
    {
      name: "00-semrush-site-health-overview.csv",
      content: csvFromRows(
        ["Metric", "Value"],
        [
          ["Average Site Health Score", `${avgScore}%`],
          ["Pages Crawled", pages.length],
          ["Completed Pages", completed.length],
          ["Errors (Issue Types)", issues.filter((i) => i.status === "fail").length],
          ["Warnings (Issue Types)", issues.filter((i) => i.status === "warn").length],
          ["Notices (Issue Types)", issues.filter((i) => i.status === "info").length],
          ["Redirected Internal Links", redirectedLinks.length],
        ]
      ),
    },
    {
      name: "01-semrush-thematic-pillars.csv",
      content: csvFromRows(
        ["Pillar", "Avg Score", "Errors", "Warnings", "Passed Checks"],
        Array.from(pillarTotals.values()).map((b) => [
          b.label,
          `${b.count > 0 ? Math.round(b.scoreSum / b.count) : 0}%`,
          b.fails,
          b.warns,
          b.passes,
        ])
      ),
    },
    {
      name: "02-semrush-all-issues-summary.csv",
      content: csvFromRows(
        ["Issue", "Severity", "Category", "Affected URLs", "Why It Matters", "How To Fix"],
        issues.map((i) => [
          i.label,
          i.status === "fail" ? "Error" : i.status === "warn" ? "Warning" : "Notice",
          i.category,
          i.entries.length,
          i.why,
          i.fix,
        ])
      ),
    },
    {
      name: "03-semrush-all-urls-audit.csv",
      content: generateCrawlCsv(completed),
    },
    {
      name: "04-semrush-duplicates-and-missing.csv",
      content: csvFromRows(["Type", "Element", "Affected URL", "Value / Detail"], dupMissRows),
    },
    {
      name: "05-semrush-redirected-internal-links.csv",
      content: generateRedirectedInternalLinksCsv(pages),
    },
  ];

  for (const iss of issues) {
    const sev = iss.status === "fail" ? "error" : iss.status === "warn" ? "warning" : "notice";
    files.push({
      name: `issues/${sev}-${slugifyFileName(iss.label)}.csv`,
      content: csvFromRows(
        ["Affected URL", "Issue", "Severity", "Category", "Detail", "Why It Matters", "How To Fix"],
        iss.entries.map((e) => [e.url, iss.label, sev, iss.category, e.detail, iss.why, iss.fix])
      ),
    });
  }

  return files;
}

export function exportSemrushZip(pages: CrawlPageResult[], baseUrl: string): number {
  const hostSlug = getHostSlug(baseUrl);
  return downloadZip(`${hostSlug}-semrush-all-csvs.zip`, buildSemrushZipFiles(pages));
}
