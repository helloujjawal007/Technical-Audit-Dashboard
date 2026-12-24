import { useState, useMemo, useRef } from "react";
import {
  Search, Download, Columns3, ArrowUpDown, ArrowUp, ArrowDown,
  ExternalLink, AlertCircle, AlertTriangle, Info,
  CheckCircle2, Wrench, FileSpreadsheet, Layers, Globe,
  ChevronDown, ChevronRight, Copy, Check, ListFilter, FolderArchive, Lock
} from "lucide-react";
import { useExportAccess } from "@/lib/exportAccess";
import type { CrawlPageResult } from "@/types";
import { CATEGORY_META } from "@/types";
import { SCREAMING_FROG_CATEGORIES, getIssueCatalogEntry, normalizeH1Check, type ScreamingFrogCategory } from "@/lib/issueCatalog";
import { exportScreamingFrogZip } from "@/lib/suiteExports";
import {
  downloadCsv,
  downloadMultiTabWorkbook,
  buildIssueCsvFilename,
  generateSfTabCsv,
  generateIssuesOverviewCsv,
  generateSingleIssueUrlsCsv,
  generateRedirectChainsCsv,
  generateCanonicalErrorsCsv,
  generateHreflangReportCsv,
  generateOrphanPagesCsv,
  generateInsecureContentCsv,
  generateNearDuplicatesCsv,
  generateAllInlinksCsv,
  generateAllOutlinksCsv,
  generateCrawlOverviewCsv,
  type WorkbookSheet,
} from "@/lib/csv";
import { SemrushFixModal } from "@/components/semrush/SemrushFixModal";
import { getIssueGuidance, type SemrushBottleneck } from "@/components/semrush/semrushTypes";

interface ScreamingFrogExplorerProps {
  pages: CrawlPageResult[];
  baseUrl: string;
}

type ColumnKey =
  | "url"
  | "statusCode"
  | "indexability"
  | "indexabilityStatus"
  | "title"
  | "titleLen"
  | "titlePx"
  | "description"
  | "descLen"
  | "descPx"
  | "h1"
  | "wordCount"
  | "crawlDepth"
  | "inlinks"
  | "outlinks"
  | "linkScore"
  | "canonical"
  | "responseTimeMs"
  | "issuesCount";

interface ColumnDef {
  key: ColumnKey;
  label: string;
  width: string;
  defaultVisible: boolean;
}

const ALL_COLUMNS: ColumnDef[] = [
  { key: "url", label: "Address (URL)", width: "min-w-[260px]", defaultVisible: true },
  { key: "statusCode", label: "Status", width: "w-20", defaultVisible: true },
  { key: "indexability", label: "Indexability", width: "w-28", defaultVisible: true },
  { key: "indexabilityStatus", label: "Indexability Status", width: "w-36", defaultVisible: true },
  { key: "title", label: "Title 1", width: "min-w-[200px]", defaultVisible: true },
  { key: "titleLen", label: "Title Len", width: "w-20", defaultVisible: true },
  { key: "titlePx", label: "Title Px", width: "w-20", defaultVisible: true },
  { key: "description", label: "Meta Description 1", width: "min-w-[220px]", defaultVisible: false },
  { key: "descLen", label: "Desc Len", width: "w-20", defaultVisible: false },
  { key: "descPx", label: "Desc Px", width: "w-20", defaultVisible: false },
  { key: "h1", label: "H1-1", width: "min-w-[180px]", defaultVisible: true },
  { key: "wordCount", label: "Word Count", width: "w-24", defaultVisible: true },
  { key: "crawlDepth", label: "Crawl Depth", width: "w-24", defaultVisible: true },
  { key: "inlinks", label: "Inlinks", width: "w-20", defaultVisible: true },
  { key: "outlinks", label: "Outlinks", width: "w-20", defaultVisible: false },
  { key: "linkScore", label: "Link Score", width: "w-24", defaultVisible: true },
  { key: "canonical", label: "Canonical Link", width: "min-w-[200px]", defaultVisible: false },
  { key: "responseTimeMs", label: "TTFB (ms)", width: "w-24", defaultVisible: false },
  { key: "issuesCount", label: "Issues", width: "w-20", defaultVisible: true },
];

type DetailTab = "details" | "inlinks" | "outlinks" | "images" | "serp" | "schema" | "headers" | "html";

const ROW_HEIGHT = 40;
const VISIBLE_WINDOW = 40;

export function ScreamingFrogExplorer({ pages, baseUrl }: ScreamingFrogExplorerProps) {
  const { canExport, tooltip: exportTooltip } = useExportAccess();
  const [selectedCategory, setSelectedCategory] = useState<ScreamingFrogCategory>("Internal");
  const [searchQuery, setSearchQuery] = useState("");
  const [indexabilityFilter, setIndexabilityFilter] = useState<"all" | "Indexable" | "Non-Indexable">("all");
  const [sortKey, setSortKey] = useState<ColumnKey>("crawlDepth");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [visibleCols, setVisibleCols] = useState<Set<ColumnKey>>(
    () => new Set(ALL_COLUMNS.filter((c) => c.defaultVisible).map((c) => c.key))
  );
  const [showColMenu, setShowColMenu] = useState(false);
  const [showExportMenu, setShowExportMenu] = useState(false);
  const [selectedUrl, setSelectedUrl] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<DetailTab>("details");
  const [scrollTop, setScrollTop] = useState(0);
  const [fixBottleneck, setFixBottleneck] = useState<SemrushBottleneck | null>(null);
  const [explorerMode, setExplorerMode] = useState<"urls" | "issues">("urls");
  const [expandedIssueIds, setExpandedIssueIds] = useState<Set<string>>(() => new Set());
  const [expandAllIssues, setExpandAllIssues] = useState(false);
  const [copiedIssueId, setCopiedIssueId] = useState<string | null>(null);
  const tableContainerRef = useRef<HTMLDivElement>(null);

  const toggleIssueExpanded = (id: string) => {
    setExpandAllIssues(false);
    setExpandedIssueIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const completedPages = useMemo(
    () => pages.filter((p) => p.status === "completed" && p.result),
    [pages]
  );

  // Category counts for left sidebar
  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const cat of SCREAMING_FROG_CATEGORIES) counts[cat] = 0;
    counts["Internal"] = completedPages.length;

    for (const p of completedPages) {
      const r = p.result!;
      const sf = r.sfData;
      if ((sf?.externalOutlinksCount ?? r.linkAnalysis?.external?.length ?? 0) > 0) {
        counts["External"] = (counts["External"] || 0) + 1;
      }
      const catsOnPage = new Set((sf?.sfIssues || []).map((i) => i.category));
      for (const c of catsOnPage) {
        if (c !== "Internal" && c !== "External") {
          counts[c] = (counts[c] || 0) + 1;
        }
      }
    }
    return counts;
  }, [completedPages]);

  // Overview stats
  const overview = useMemo(() => {
    let indexable = 0;
    let nonIndexable = 0;
    let s2xx = 0;
    let s3xx = 0;
    let s4xx = 0;
    let s5xx = 0;
    let highCount = 0;
    let medCount = 0;
    let lowCount = 0;
    const depthCounts = new Map<number, number>();
    const topIssueMap = new Map<string, { id: string; label: string; category: string; status: "fail" | "warn" | "info"; urls: string[] }>();

    for (const p of completedPages) {
      const r = p.result!;
      const sf = r.sfData;
      if (sf?.indexability === "Non-Indexable") nonIndexable++;
      else indexable++;

      const code = sf?.statusCode ?? 200;
      if (code >= 500) s5xx++;
      else if (code >= 400) s4xx++;
      else if (code >= 300) s3xx++;
      else s2xx++;

      const depth = sf?.crawlDepth ?? 0;
      depthCounts.set(depth, (depthCounts.get(depth) || 0) + 1);

      const seenIdsOnPage = new Set<string>();
      for (const rawIss of sf?.sfIssues || []) {
        if (rawIss.status === "pass") continue;
        const iss = normalizeH1Check({ id: rawIss.id, label: rawIss.label, status: rawIss.status, detail: rawIss.detail });
        seenIdsOnPage.add(iss.id);
        const cat = getIssueCatalogEntry(iss.id);
        const prio = cat?.priority || (iss.status === "fail" ? "high" : iss.status === "warn" ? "medium" : "low");
        if (prio === "high") highCount++;
        else if (prio === "medium") medCount++;
        else lowCount++;

        if (!topIssueMap.has(iss.id)) {
          topIssueMap.set(iss.id, {
            id: iss.id,
            label: cat?.name || iss.label,
            category: cat?.category || rawIss.category,
            status: iss.status === "fail" ? "fail" : iss.status === "warn" ? "warn" : "info",
            urls: [],
          });
        }
        topIssueMap.get(iss.id)!.urls.push(p.url);
      }
      for (const rawCheck of r.checks || []) {
        const c = normalizeH1Check(rawCheck);
        if (c.status === "pass" || seenIdsOnPage.has(c.id)) continue;
        const cat = getIssueCatalogEntry(c.id);
        const prio = cat?.priority || (c.status === "fail" ? "high" : c.status === "warn" ? "medium" : "low");
        if (prio === "high") highCount++;
        else if (prio === "medium") medCount++;
        else lowCount++;

        if (!topIssueMap.has(c.id)) {
          topIssueMap.set(c.id, {
            id: c.id,
            label: cat?.name || c.label,
            category: cat?.category || CATEGORY_META[c.category]?.label || "Technical",
            status: c.status === "fail" ? "fail" : c.status === "warn" ? "warn" : "info",
            urls: [],
          });
        }
        topIssueMap.get(c.id)!.urls.push(p.url);
      }
    }

    const topIssues = Array.from(topIssueMap.values())
      .sort((a, b) => b.urls.length - a.urls.length)
      .slice(0, 8);

    const depthHistogram = Array.from(depthCounts.entries()).sort((a, b) => a[0] - b[0]);

    return {
      total: completedPages.length,
      indexable,
      nonIndexable,
      s2xx,
      s3xx,
      s4xx,
      s5xx,
      highCount,
      medCount,
      lowCount,
      topIssues,
      depthHistogram,
    };
  }, [completedPages]);

  // Complete per-issue list with all affected URLs & details (merges sfIssues + r.checks fallback)
  const allIssuesList = useMemo(() => {
    const map = new Map<
      string,
      {
        id: string;
        label: string;
        category: string;
        priority: "high" | "medium" | "low";
        status: "fail" | "warn" | "info";
        entries: { url: string; detail: string }[];
        seenUrls: Set<string>;
      }
    >();

    const addIssue = (
      id: string,
      label: string,
      category: string,
      status: "fail" | "warn" | "info",
      url: string,
      detail: string
    ) => {
      if (selectedCategory !== "Internal" && selectedCategory !== "External" && category !== selectedCategory) {
        return;
      }
      const cat = getIssueCatalogEntry(id);
      const prio = cat?.priority || (status === "fail" ? "high" : status === "warn" ? "medium" : "low");
      if (!map.has(id)) {
        map.set(id, {
          id,
          label: cat?.name || label,
          category: cat?.category || category,
          priority: prio,
          status,
          entries: [],
          seenUrls: new Set(),
        });
      }
      const group = map.get(id)!;
      if (!group.seenUrls.has(url)) {
        group.seenUrls.add(url);
        group.entries.push({ url, detail });
      }
    };

    for (const p of completedPages) {
      const r = p.result!;
      const sf = r.sfData;
      const seenIdsOnPage = new Set<string>();
      for (const rawIss of sf?.sfIssues || []) {
        if (rawIss.status === "pass") continue;
        const iss = normalizeH1Check({ id: rawIss.id, label: rawIss.label, status: rawIss.status, detail: rawIss.detail });
        seenIdsOnPage.add(iss.id);
        const cat = getIssueCatalogEntry(iss.id);
        addIssue(
          iss.id,
          cat?.name || iss.label,
          cat?.category || rawIss.category,
          iss.status === "fail" ? "fail" : iss.status === "warn" ? "warn" : "info",
          p.url,
          iss.detail
        );
      }
      for (const rawCheck of r.checks || []) {
        const c = normalizeH1Check(rawCheck);
        if (c.status === "pass" || seenIdsOnPage.has(c.id)) continue;
        const cat = getIssueCatalogEntry(c.id);
        addIssue(
          c.id,
          cat?.name || c.label,
          cat?.category || CATEGORY_META[c.category]?.label || "Technical",
          c.status === "fail" ? "fail" : c.status === "warn" ? "warn" : "info",
          p.url,
          c.detail
        );
      }
    }

    const q = searchQuery.trim().toLowerCase();
    return Array.from(map.values())
      .filter((item) => {
        if (!q) return true;
        return (
          item.label.toLowerCase().includes(q) ||
          item.category.toLowerCase().includes(q) ||
          item.entries.some((e) => e.url.toLowerCase().includes(q))
        );
      })
      .sort((a, b) => b.entries.length - a.entries.length);
  }, [completedPages, selectedCategory, searchQuery]);

  const getCellValue = (p: CrawlPageResult, key: ColumnKey): string | number => {
    const r = p.result!;
    const sf = r.sfData;
    switch (key) {
      case "url": return p.url;
      case "statusCode": return sf?.statusCode ?? 200;
      case "indexability": return sf?.indexability || (r.noindex?.indexable === false ? "Non-Indexable" : "Indexable");
      case "indexabilityStatus": return sf?.indexabilityStatus || "Indexable";
      case "title": return r.title || "";
      case "titleLen": return (r.title || "").length;
      case "titlePx": return sf?.titlePx ?? 0;
      case "description": return r.description || "";
      case "descLen": return (r.description || "").length;
      case "descPx": return sf?.descriptionPx ?? 0;
      case "h1": return r.headings.find((h) => h.level === 1)?.text || "";
      case "wordCount": return sf?.wordCount ?? 0;
      case "crawlDepth": return sf?.crawlDepth ?? 0;
      case "inlinks": return sf?.inlinksCount ?? 0;
      case "outlinks": return sf?.outlinksCount ?? r.linkAnalysis?.internal?.length ?? 0;
      case "linkScore": return sf?.linkScore ?? 0;
      case "canonical": return r.canonicalUrl || "";
      case "responseTimeMs": return r.pageSpeed?.responseTimeMs ?? 0;
      case "issuesCount": return (sf?.sfIssues || []).filter((i) => i.status === "fail" || i.status === "warn").length;
    }
  };

  const filteredPages = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return completedPages
      .filter((p) => {
        const r = p.result!;
        const sf = r.sfData;
        if (selectedCategory === "External") {
          if ((sf?.externalOutlinksCount ?? r.linkAnalysis?.external?.length ?? 0) === 0) return false;
        } else if (selectedCategory !== "Internal") {
          const hasCat = (sf?.sfIssues || []).some((i) => i.category === selectedCategory);
          if (!hasCat) return false;
        }

        if (indexabilityFilter !== "all") {
          const idx = sf?.indexability || "Indexable";
          if (idx !== indexabilityFilter) return false;
        }

        if (q) {
          const hay = `${p.url} ${r.title || ""} ${r.description || ""} ${sf?.indexabilityStatus || ""}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => {
        const va = getCellValue(a, sortKey);
        const vb = getCellValue(b, sortKey);
        if (typeof va === "number" && typeof vb === "number") {
          return sortDir === "asc" ? va - vb : vb - va;
        }
        return sortDir === "asc"
          ? String(va).localeCompare(String(vb))
          : String(vb).localeCompare(String(va));
      });
  }, [completedPages, selectedCategory, indexabilityFilter, searchQuery, sortKey, sortDir]);

  const selectedPage = useMemo(
    () => completedPages.find((p) => p.url === selectedUrl) || filteredPages[0] || null,
    [completedPages, filteredPages, selectedUrl]
  );

  // Virtualisation window calculations
  const totalRows = filteredPages.length;
  const startIdx = Math.max(0, Math.floor(scrollTop / ROW_HEIGHT) - 5);
  const endIdx = Math.min(totalRows, startIdx + VISIBLE_WINDOW);
  const visibleRows = filteredPages.slice(startIdx, endIdx);
  const topPad = startIdx * ROW_HEIGHT;
  const bottomPad = Math.max(0, (totalRows - endIdx) * ROW_HEIGHT);

  const toggleSort = (key: ColumnKey) => {
    if (sortKey === key) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortKey(key);
      setSortDir("asc");
    }
  };

  const toggleColumn = (key: ColumnKey) => {
    setVisibleCols((prev) => {
      const next = new Set(prev);
      if (next.has(key)) {
        if (next.size > 1) next.delete(key);
      } else {
        next.add(key);
      }
      return next;
    });
  };

  const hostSlug = (() => {
    try { return new URL(baseUrl).hostname.replace(/[^a-z0-9.-]/gi, "_"); }
    catch { return "site"; }
  })();

  const handleOpenFix = (issueId: string, label: string, status: "fail" | "warn" | "info", urls: string[]) => {
    const checkObj = {
      id: issueId,
      label,
      category: "technical" as const,
      status,
      detail: `Affects ${urls.length} crawled URL(s).`,
    };
    setFixBottleneck({
      check: checkObj,
      guidance: getIssueGuidance(checkObj),
      affectedUrls: urls,
      severity: status === "fail" ? "error" : "warning",
    });
  };

  return (
    <div className="space-y-4">
      {/* Overview Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Indexability</div>
          <div className="mt-1 flex items-baseline gap-2">
            <span className="text-2xl font-black text-emerald-700">{overview.indexable}</span>
            <span className="text-xs font-semibold text-slate-500">Indexable</span>
            <span className="text-sm font-bold text-amber-600 ml-auto">{overview.nonIndexable} Non-Idx</span>
          </div>
          <div className="mt-2 h-2 w-full rounded-full bg-amber-100 overflow-hidden">
            <div
              className="h-full bg-emerald-500"
              style={{ width: `${overview.total > 0 ? Math.round((overview.indexable / overview.total) * 100) : 0}%` }}
            />
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Response Codes</div>
          <div className="mt-1.5 flex flex-wrap gap-1.5 text-xs font-bold">
            <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700">2xx: {overview.s2xx}</span>
            <span className="px-2 py-0.5 rounded-md bg-amber-50 text-amber-700">3xx: {overview.s3xx}</span>
            <span className="px-2 py-0.5 rounded-md bg-rose-50 text-rose-700">4xx: {overview.s4xx}</span>
            <span className="px-2 py-0.5 rounded-md bg-rose-100 text-rose-800">5xx: {overview.s5xx}</span>
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Issues by Priority</div>
          <div className="mt-1.5 flex flex-wrap gap-1.5 text-xs font-bold">
            <span className="px-2 py-0.5 rounded-md bg-rose-50 text-rose-700">High: {overview.highCount}</span>
            <span className="px-2 py-0.5 rounded-md bg-amber-50 text-amber-700">Med: {overview.medCount}</span>
            <span className="px-2 py-0.5 rounded-md bg-blue-50 text-blue-700">Low: {overview.lowCount}</span>
          </div>
        </div>

        <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs">
          <div className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Crawl Depth Distribution</div>
          <div className="mt-1.5 flex flex-wrap gap-1.5 text-xs font-semibold text-slate-700">
            {overview.depthHistogram.slice(0, 5).map(([d, cnt]) => (
              <span key={d} className="px-2 py-0.5 rounded-md bg-slate-100">
                D{d}: {cnt}
              </span>
            ))}
          </div>
        </div>
      </div>

      {/* Top Issues Bar */}
      {overview.topIssues.length > 0 && (
        <div className="p-3 rounded-2xl bg-white border border-slate-200 shadow-xs">
          <div className="text-xs font-bold text-slate-700 mb-2">Top Detected Issues (click for Why &amp; Fix):</div>
          <div className="flex flex-wrap gap-2">
            {overview.topIssues.map((iss) => (
              <button
                key={iss.id}
                type="button"
                onClick={() => handleOpenFix(iss.id, iss.label, iss.status, iss.urls)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border border-slate-200 hover:border-indigo-300 hover:bg-indigo-50/60 text-xs font-semibold text-slate-700 transition"
              >
                {iss.status === "fail" ? (
                  <AlertCircle className="w-3.5 h-3.5 text-rose-500" />
                ) : iss.status === "warn" ? (
                  <AlertTriangle className="w-3.5 h-3.5 text-amber-500" />
                ) : (
                  <Info className="w-3.5 h-3.5 text-blue-500" />
                )}
                <span>{iss.label}</span>
                <span className="px-1.5 py-0.2 rounded-full bg-slate-100 text-[10px] font-bold text-slate-600">
                  {iss.urls.length}
                </span>
              </button>
            ))}
          </div>
        </div>
      )}

      {/* Main Screaming Frog Split Workspace */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Left Sidebar: Overview Tree */}
        <aside
          aria-label="Screaming Frog Filter Tree"
          className="lg:col-span-3 rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden flex flex-col max-h-[620px]"
        >
          <div className="px-3.5 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
            <span className="text-xs font-extrabold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
              <Layers className="w-3.5 h-3.5 text-indigo-600" />
              Overview Tree
            </span>
            <span className="text-[11px] font-bold text-slate-400">{completedPages.length} URLs</span>
          </div>
          <nav className="overflow-y-auto p-1.5 space-y-0.5 flex-1">
            {SCREAMING_FROG_CATEGORIES.map((cat) => {
              const count = categoryCounts[cat] || 0;
              const active = selectedCategory === cat;
              return (
                <button
                  key={cat}
                  type="button"
                  onClick={() => {
                    setSelectedCategory(cat);
                    setScrollTop(0);
                    if (tableContainerRef.current) tableContainerRef.current.scrollTop = 0;
                  }}
                  className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded-lg text-xs font-semibold transition ${
                    active
                      ? "bg-indigo-600 text-white"
                      : "text-slate-700 hover:bg-slate-100"
                  }`}
                >
                  <span className="truncate">{cat}</span>
                  <span
                    className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold ${
                      active ? "bg-indigo-500 text-white" : "bg-slate-100 text-slate-600"
                    }`}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </nav>
        </aside>

        {/* Right Main Area: Toolbar + Virtualised Table + Bottom URL Details */}
        <div className="lg:col-span-9 flex flex-col gap-4 min-w-0">
          {/* Toolbar */}
          <div className="p-3 rounded-2xl border border-slate-200 bg-white shadow-xs flex flex-wrap items-center gap-2">
            <div className="flex gap-1 p-1 bg-slate-100 rounded-xl">
              <button
                type="button"
                onClick={() => setExplorerMode("urls")}
                className={`px-2.5 py-1 rounded-lg text-xs font-bold transition ${
                  explorerMode === "urls" ? "bg-white text-indigo-700 shadow-xs" : "text-slate-600 hover:text-slate-800"
                }`}
              >
                URLs Table ({filteredPages.length})
              </button>
              <button
                type="button"
                onClick={() => setExplorerMode("issues")}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold transition ${
                  explorerMode === "issues" ? "bg-white text-indigo-700 shadow-xs" : "text-slate-600 hover:text-slate-800"
                }`}
              >
                <ListFilter className="w-3.5 h-3.5" />
                Issues &amp; URLs ({allIssuesList.length})
              </button>
            </div>

            <div className="relative flex-1 min-w-[200px]">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                aria-label="Filter URLs, titles, descriptions"
                placeholder="Search URL, title, description, status..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full pl-8 pr-3 py-1.5 text-xs rounded-xl border border-slate-200 focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            <select
              aria-label="Filter by indexability"
              value={indexabilityFilter}
              onChange={(e) => setIndexabilityFilter(e.target.value as "all" | "Indexable" | "Non-Indexable")}
              className="px-2.5 py-1.5 text-xs font-semibold rounded-xl border border-slate-200 bg-white text-slate-700"
            >
              <option value="all">All Indexability</option>
              <option value="Indexable">Indexable Only</option>
              <option value="Non-Indexable">Non-Indexable Only</option>
            </select>

            {/* Column Chooser */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowColMenu((v) => !v)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700"
              >
                <Columns3 className="w-3.5 h-3.5" />
                Columns
              </button>
              {showColMenu && (
                <div className="absolute right-0 mt-1 w-56 max-h-72 overflow-y-auto rounded-xl border border-slate-200 bg-white shadow-lg p-2 z-30">
                  {ALL_COLUMNS.map((col) => (
                    <label
                      key={col.key}
                      className="flex items-center gap-2 px-2 py-1 text-xs text-slate-700 hover:bg-slate-50 rounded cursor-pointer"
                    >
                      <input
                        type="checkbox"
                        checked={visibleCols.has(col.key)}
                        onChange={() => toggleColumn(col.key)}
                      />
                      <span>{col.label}</span>
                    </label>
                  ))}
                </div>
              )}
            </div>

            {/* Per-Tab CSV Export */}
            <button
              type="button"
              onClick={() =>
                downloadCsv(
                  `${hostSlug}-${selectedCategory.toLowerCase().replace(/\s+/g, "-")}.csv`,
                  generateSfTabCsv(filteredPages, selectedCategory)
                )
              }
              aria-disabled={!canExport}
              title={!canExport ? exportTooltip : "Export current tab CSV"}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold ${
                canExport
                  ? "bg-emerald-700 hover:bg-emerald-800 text-white cursor-pointer"
                  : "bg-slate-200 text-slate-600 hover:bg-slate-300/80 cursor-not-allowed"
              }`}
            >
              {!canExport ? <Lock className="w-3.5 h-3.5" /> : <Download className="w-3.5 h-3.5" />}
              Export Tab CSV
            </button>

            {/* Export All CSVs as ZIP */}
            <button
              type="button"
              onClick={() => exportScreamingFrogZip(completedPages, baseUrl)}
              disabled={completedPages.length === 0}
              aria-disabled={!canExport}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold disabled:opacity-50 ${
                canExport
                  ? "bg-slate-900 hover:bg-slate-800 text-white cursor-pointer"
                  : "bg-slate-200 text-slate-600 hover:bg-slate-300/80 cursor-not-allowed"
              }`}
              title={!canExport ? exportTooltip : "Download all Screaming Frog tabs, reports, and per-issue affected URL CSVs in one ZIP"}
            >
              {!canExport ? <Lock className="w-3.5 h-3.5" /> : <FolderArchive className="w-3.5 h-3.5" />}
              Export All ZIP
            </button>

            {/* Export All Reports Dropdown */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowExportMenu((v) => !v)}
                aria-disabled={!canExport}
                title={!canExport ? exportTooltip : "Open reports export menu"}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-bold ${
                  canExport
                    ? "border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-800 cursor-pointer"
                    : "border-slate-200 bg-slate-100 text-slate-500 cursor-not-allowed"
                }`}
              >
                {!canExport ? <Lock className="w-3.5 h-3.5" /> : <FileSpreadsheet className="w-3.5 h-3.5" />}
                Reports
              </button>
              {showExportMenu && (
                <div className="absolute right-0 mt-1 w-64 rounded-xl border border-slate-200 bg-white shadow-lg p-1.5 z-30 space-y-0.5">
                  <button
                    type="button"
                    onClick={() => {
                      exportScreamingFrogZip(completedPages, baseUrl);
                      setShowExportMenu(false);
                    }}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-bold text-white bg-emerald-700 hover:bg-emerald-800 flex items-center gap-1.5 cursor-pointer"
                  >
                    <FolderArchive className="w-3.5 h-3.5" />
                    All CSVs Bundle (.zip)
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const sheets: WorkbookSheet[] = [
                        {
                          name: "Issues Overview",
                          headers: ["Issue ID", "Issue Name", "Category", "Priority", "URLs Affected"],
                          rows: allIssuesList.map((iss) => [
                            iss.id,
                            iss.label,
                            iss.category,
                            iss.priority,
                            iss.entries.length,
                          ]),
                        },
                        ...allIssuesList.map((iss) => ({
                          name: iss.label,
                          headers: ["Affected URL", "Issue", "Category", "Priority", "Detail"],
                          rows: iss.entries.map((e) => [
                            e.url,
                            iss.label,
                            iss.category,
                            iss.priority,
                            e.detail,
                          ]),
                        })),
                      ];
                      downloadMultiTabWorkbook(`${hostSlug}-issues-by-tab.xlsx`, sheets);
                      setShowExportMenu(false);
                    }}
                    className="w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-bold text-emerald-700 bg-emerald-50 hover:bg-emerald-100"
                  >
                    Multi-Tab Issues Workbook (.xlsx)
                  </button>
                  {[
                    { label: "Crawl Overview Summary", fn: () => downloadCsv(`${hostSlug}-crawl-overview.csv`, generateCrawlOverviewCsv(completedPages)) },
                    { label: "Issues Overview Report", fn: () => downloadCsv(`${hostSlug}-issues-overview.csv`, generateIssuesOverviewCsv(completedPages)) },
                    { label: "Redirect Chains & Loops", fn: () => downloadCsv(`${hostSlug}-redirect-chains.csv`, generateRedirectChainsCsv(completedPages)) },
                    { label: "Canonical Errors", fn: () => downloadCsv(`${hostSlug}-canonical-errors.csv`, generateCanonicalErrorsCsv(completedPages)) },
                    { label: "Hreflang Report", fn: () => downloadCsv(`${hostSlug}-hreflang.csv`, generateHreflangReportCsv(completedPages)) },
                    { label: "Orphan Pages", fn: () => downloadCsv(`${hostSlug}-orphan-pages.csv`, generateOrphanPagesCsv(completedPages)) },
                    { label: "Insecure Content & Headers", fn: () => downloadCsv(`${hostSlug}-insecure-content.csv`, generateInsecureContentCsv(completedPages)) },
                    { label: "Exact & Near Duplicates", fn: () => downloadCsv(`${hostSlug}-near-duplicates.csv`, generateNearDuplicatesCsv(completedPages)) },
                    { label: "All Inlinks", fn: () => downloadCsv(`${hostSlug}-all-inlinks.csv`, generateAllInlinksCsv(completedPages)) },
                    { label: "All Outlinks", fn: () => downloadCsv(`${hostSlug}-all-outlinks.csv`, generateAllOutlinksCsv(completedPages)) },
                  ].map((item) => (
                    <button
                      key={item.label}
                      type="button"
                      onClick={() => {
                        item.fn();
                        setShowExportMenu(false);
                      }}
                      className="w-full text-left px-2.5 py-1.5 rounded-lg text-xs font-semibold text-slate-700 hover:bg-indigo-50 hover:text-indigo-700"
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {explorerMode === "issues" ? (
            <div className="rounded-2xl border border-slate-200 bg-white shadow-xs divide-y divide-slate-100 max-h-[680px] overflow-y-auto">
              {allIssuesList.length > 0 && (
                <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2 sticky top-0 z-10">
                  <span className="text-xs font-semibold text-slate-600">
                    {allIssuesList.length} issue{allIssuesList.length !== 1 ? "s" : ""} · Affected URLs shown under every issue
                  </span>
                  <button
                    type="button"
                    onClick={() => {
                      if (expandAllIssues) {
                        setExpandAllIssues(false);
                        setExpandedIssueIds(new Set());
                      } else {
                        setExpandAllIssues(true);
                        setExpandedIssueIds(new Set(allIssuesList.map((i) => i.id)));
                      }
                    }}
                    className="text-xs font-bold text-emerald-700 hover:text-emerald-800 cursor-pointer"
                  >
                    {expandAllIssues ? "Collapse all URLs" : "Expand all URLs"}
                  </button>
                </div>
              )}
              {allIssuesList.length === 0 ? (
                <div className="px-4 py-12 text-center text-xs text-slate-400">
                  No issues found for {selectedCategory}.
                </div>
              ) : (
                allIssuesList.map((iss) => {
                  const isOpen = expandAllIssues || expandedIssueIds.has(iss.id);
                  const urls = iss.entries.map((e) => e.url);
                  const isCopied = copiedIssueId === iss.id;
                  return (
                    <div key={iss.id} className="text-xs">
                      <div
                        role="button"
                        tabIndex={0}
                        onClick={() => toggleIssueExpanded(iss.id)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" || e.key === " ") {
                            e.preventDefault();
                            toggleIssueExpanded(iss.id);
                          }
                        }}
                        className="px-4 py-3 flex items-center justify-between gap-3 hover:bg-slate-50 cursor-pointer"
                      >
                        <div className="flex items-center gap-2.5 min-w-0">
                          {isOpen ? (
                            <ChevronDown className="w-4 h-4 text-slate-400 shrink-0" />
                          ) : (
                            <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
                          )}
                          {iss.status === "fail" ? (
                            <AlertCircle className="w-4 h-4 text-rose-500 shrink-0" />
                          ) : iss.status === "warn" ? (
                            <AlertTriangle className="w-4 h-4 text-amber-500 shrink-0" />
                          ) : (
                            <Info className="w-4 h-4 text-blue-500 shrink-0" />
                          )}
                          <div className="min-w-0">
                            <div className="font-bold text-slate-800 truncate">{iss.label}</div>
                            <div className="text-[11px] text-slate-400">
                              {iss.category} • Priority: <span className="uppercase font-semibold">{iss.priority}</span>
                            </div>
                          </div>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="px-2.5 py-1 rounded-lg bg-slate-100 font-bold text-slate-700">
                            {iss.entries.length} URL{iss.entries.length !== 1 ? "s" : ""}
                          </span>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              downloadCsv(
                                buildIssueCsvFilename(iss.label, hostSlug),
                                generateSingleIssueUrlsCsv(iss.id, iss.label, iss.entries)
                              );
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white font-bold cursor-pointer"
                            title="Export URLs for this issue"
                          >
                            <Download className="w-3 h-3" /> Export CSV
                          </button>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleOpenFix(iss.id, iss.label, iss.status, urls);
                            }}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-50 hover:bg-emerald-100 text-emerald-800 font-bold cursor-pointer"
                          >
                            <Wrench className="w-3 h-3" /> Why &amp; Fix
                          </button>
                        </div>
                      </div>

                      {!isOpen && iss.entries.length > 0 && (
                        <div className="px-10 pb-2.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px]">
                          <span className="font-semibold text-slate-500">Affected URLs:</span>
                          {iss.entries.slice(0, 3).map((e) => (
                            <a
                              key={e.url}
                              href={e.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="font-mono text-emerald-700 hover:underline truncate max-w-[260px]"
                            >
                              {e.url}
                            </a>
                          ))}
                          {iss.entries.length > 3 && (
                            <button
                              type="button"
                              onClick={() => toggleIssueExpanded(iss.id)}
                              className="font-semibold text-slate-600 hover:text-emerald-700 cursor-pointer"
                            >
                              +{iss.entries.length - 3} more
                            </button>
                          )}
                        </div>
                      )}

                      {isOpen && (
                        <div className="px-4 pb-4 pt-2 bg-slate-50/70 border-t border-slate-100 space-y-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-bold text-slate-700">
                              Affected URLs ({iss.entries.length})
                            </span>
                            <div className="flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => {
                                  navigator.clipboard.writeText(urls.join("\n"));
                                  setCopiedIssueId(iss.id);
                                  setTimeout(() => setCopiedIssueId(null), 2000);
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 font-semibold text-slate-700"
                              >
                                {isCopied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                                {isCopied ? "Copied All" : "Copy All URLs"}
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  downloadCsv(
                                    buildIssueCsvFilename(iss.label, hostSlug),
                                    generateSingleIssueUrlsCsv(iss.id, iss.label, iss.entries)
                                  )
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-semibold"
                              >
                                <Download className="w-3 h-3" />
                                Export URLs CSV
                              </button>
                            </div>
                          </div>
                          <div className="max-h-56 overflow-y-auto rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
                            {iss.entries.map((entry) => (
                              <div key={entry.url} className="px-3 py-2 flex items-center justify-between gap-3">
                                <div className="min-w-0">
                                  <a
                                    href={entry.url}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    className="font-medium text-indigo-700 hover:underline truncate block"
                                  >
                                    {entry.url}
                                  </a>
                                  <div className="text-[11px] text-slate-500 truncate">{entry.detail}</div>
                                </div>
                                <a
                                  href={entry.url}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  aria-label={`Open ${entry.url}`}
                                  className="text-slate-400 hover:text-indigo-600 shrink-0"
                                >
                                  <ExternalLink className="w-3.5 h-3.5" />
                                </a>
                              </div>
                            ))}
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })
              )}
            </div>
          ) : (
            <>
          {/* Virtualised Data Table */}
          <div
            ref={tableContainerRef}
            onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
            className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-auto max-h-[340px]"
          >
            <table className="w-full text-left border-collapse text-xs">
              <thead className="sticky top-0 z-10 bg-slate-50 border-b border-slate-200">
                <tr>
                  {ALL_COLUMNS.filter((c) => visibleCols.has(c.key)).map((col) => (
                    <th
                      key={col.key}
                      onClick={() => toggleSort(col.key)}
                      className={`px-3 py-2.5 font-bold text-slate-600 cursor-pointer select-none whitespace-nowrap hover:bg-slate-100 ${col.width}`}
                    >
                      <span className="inline-flex items-center gap-1">
                        {col.label}
                        {sortKey === col.key ? (
                          sortDir === "asc" ? <ArrowUp className="w-3 h-3" /> : <ArrowDown className="w-3 h-3" />
                        ) : (
                          <ArrowUpDown className="w-3 h-3 opacity-30" />
                        )}
                      </span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {topPad > 0 && (
                  <tr>
                    <td colSpan={visibleCols.size} style={{ height: topPad }} />
                  </tr>
                )}
                {visibleRows.length === 0 ? (
                  <tr>
                    <td colSpan={visibleCols.size} className="px-4 py-10 text-center text-slate-400">
                      No URLs match the current filter ({selectedCategory}).
                    </td>
                  </tr>
                ) : (
                  visibleRows.map((p) => {
                    const isSelected = selectedPage?.url === p.url;
                    return (
                      <tr
                        key={p.url}
                        onClick={() => setSelectedUrl(p.url)}
                        style={{ height: ROW_HEIGHT }}
                        className={`border-b border-slate-100 cursor-pointer transition ${
                          isSelected ? "bg-indigo-50/80" : "hover:bg-slate-50"
                        }`}
                      >
                        {ALL_COLUMNS.filter((c) => visibleCols.has(c.key)).map((col) => {
                          const val = getCellValue(p, col.key);
                          if (col.key === "indexability") {
                            const ok = val === "Indexable";
                            return (
                              <td key={col.key} className="px-3 py-2 whitespace-nowrap">
                                <span
                                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                    ok ? "bg-emerald-50 text-emerald-700" : "bg-amber-50 text-amber-700"
                                  }`}
                                >
                                  {String(val)}
                                </span>
                              </td>
                            );
                          }
                          if (col.key === "statusCode") {
                            const code = Number(val);
                            const cls =
                              code >= 400
                                ? "text-rose-700 bg-rose-50"
                                : code >= 300
                                  ? "text-amber-700 bg-amber-50"
                                  : "text-emerald-700 bg-emerald-50";
                            return (
                              <td key={col.key} className="px-3 py-2 whitespace-nowrap">
                                <span className={`px-1.5 py-0.5 rounded text-[11px] font-bold ${cls}`}>{code}</span>
                              </td>
                            );
                          }
                          return (
                            <td
                              key={col.key}
                              title={String(val)}
                              className="px-3 py-2 max-w-[260px] truncate text-slate-700"
                            >
                              {String(val)}
                            </td>
                          );
                        })}
                      </tr>
                    );
                  })
                )}
                {bottomPad > 0 && (
                  <tr>
                    <td colSpan={visibleCols.size} style={{ height: bottomPad }} />
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          {/* Bottom URL Details Pane */}
          {selectedPage && selectedPage.result && (
            <div className="rounded-2xl border border-slate-200 bg-white shadow-xs overflow-hidden">
              <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <Globe className="w-4 h-4 text-indigo-600 shrink-0" />
                  <span className="text-xs font-extrabold text-slate-800 truncate">{selectedPage.url}</span>
                  <a
                    href={selectedPage.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="text-slate-400 hover:text-indigo-600"
                    aria-label="Open URL in new tab"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                  </a>
                </div>
                <div className="flex flex-wrap gap-1">
                  {(
                    [
                      ["details", "URL Details"],
                      ["inlinks", `Inlinks (${selectedPage.result.sfData?.inlinksCount ?? 0})`],
                      ["outlinks", `Outlinks (${selectedPage.result.linkAnalysis?.total ?? 0})`],
                      ["images", `Images (${selectedPage.result.images?.length ?? 0})`],
                      ["serp", "SERP Snippet"],
                      ["schema", `Structured Data (${selectedPage.result.schema?.length ?? 0})`],
                      ["headers", "HTTP Headers"],
                      ["html", "Crawl Summary"],
                    ] as [DetailTab, string][]
                  ).map(([id, label]) => (
                    <button
                      key={id}
                      type="button"
                      onClick={() => setDetailTab(id)}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition ${
                        detailTab === id
                          ? "bg-indigo-600 text-white"
                          : "text-slate-600 hover:bg-slate-200/70"
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="p-4 max-h-72 overflow-y-auto text-xs">
                {detailTab === "details" && (
                  <div className="space-y-3">
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                      <div className="p-2.5 rounded-xl bg-slate-50">
                        <div className="text-[10px] font-bold text-slate-400 uppercase">Status / Indexability</div>
                        <div className="font-bold text-slate-800 mt-0.5">
                          {selectedPage.result.sfData?.statusCode ?? 200} • {selectedPage.result.sfData?.indexabilityStatus || "Indexable"}
                        </div>
                      </div>
                      <div className="p-2.5 rounded-xl bg-slate-50">
                        <div className="text-[10px] font-bold text-slate-400 uppercase">Word Count / Text Ratio</div>
                        <div className="font-bold text-slate-800 mt-0.5">
                          {selectedPage.result.sfData?.wordCount ?? 0} words ({selectedPage.result.sfData?.textRatio ?? 0}%)
                        </div>
                      </div>
                      <div className="p-2.5 rounded-xl bg-slate-50">
                        <div className="text-[10px] font-bold text-slate-400 uppercase">Depth / Link Score</div>
                        <div className="font-bold text-slate-800 mt-0.5">
                          Depth {selectedPage.result.sfData?.crawlDepth ?? 0} • Score {selectedPage.result.sfData?.linkScore ?? 0}/100
                        </div>
                      </div>
                      <div className="p-2.5 rounded-xl bg-slate-50">
                        <div className="text-[10px] font-bold text-slate-400 uppercase">Flesch / Hash</div>
                        <div className="font-bold text-slate-800 mt-0.5 truncate">
                          Flesch {selectedPage.result.sfData?.fleschScore ?? 0} • {selectedPage.result.sfData?.contentHash?.slice(0, 8) || "-"}
                        </div>
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <div className="font-bold text-slate-700">Page Issues ({selectedPage.result.sfData?.sfIssues?.length ?? 0})</div>
                      {(selectedPage.result.sfData?.sfIssues || []).length === 0 ? (
                        <div className="flex items-center gap-1.5 text-emerald-700 font-semibold">
                          <CheckCircle2 className="w-4 h-4" /> No Screaming Frog issues flagged for this URL.
                        </div>
                      ) : (
                        <div className="divide-y divide-slate-100 border border-slate-100 rounded-xl">
                          {(selectedPage.result.sfData?.sfIssues || []).map((iss, idx) => (
                            <div key={`${iss.id}-${idx}`} className="px-3 py-2 flex items-center justify-between gap-2">
                              <div className="min-w-0">
                                <span className="font-bold text-slate-800">[{iss.category}] {iss.label}: </span>
                                <span className="text-slate-600">{iss.detail}</span>
                              </div>
                              <button
                                type="button"
                                onClick={() =>
                                  handleOpenFix(
                                    iss.id,
                                    iss.label,
                                    iss.status === "fail" ? "fail" : iss.status === "warn" ? "warn" : "info",
                                    [selectedPage.url]
                                  )
                                }
                                className="shrink-0 inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-indigo-50 text-indigo-700 font-bold hover:bg-indigo-100"
                              >
                                <Wrench className="w-3 h-3" /> Why &amp; Fix
                              </button>
                            </div>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                )}

                {detailTab === "inlinks" && (
                  <div className="space-y-1.5">
                    {(selectedPage.result.sfData?.inlinkSources || []).length === 0 ? (
                      <div className="text-slate-400">No internal inlinks recorded from crawled pages.</div>
                    ) : (
                      <table className="w-full text-left border-collapse">
                        <thead>
                          <tr className="border-b border-slate-200 text-slate-500">
                            <th className="py-1.5 pr-3">From URL</th>
                            <th className="py-1.5 pr-3">Anchor Text</th>
                            <th className="py-1.5">Rel</th>
                          </tr>
                        </thead>
                        <tbody>
                          {(selectedPage.result.sfData?.inlinkSources || []).map((edge, i) => (
                            <tr key={i} className="border-b border-slate-100">
                              <td className="py-1.5 pr-3 truncate max-w-[280px] text-indigo-700">{edge.sourceUrl}</td>
                              <td className="py-1.5 pr-3">{edge.anchorText || "(empty)"}</td>
                              <td className="py-1.5">{edge.rel || "dofollow"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                )}

                {detailTab === "outlinks" && (
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="py-1.5 pr-3">To URL</th>
                        <th className="py-1.5 pr-3">Anchor Text</th>
                        <th className="py-1.5">Rel</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(selectedPage.result.links || []).slice(0, 100).map((l, i) => (
                        <tr key={i} className="border-b border-slate-100">
                          <td className="py-1.5 pr-3 truncate max-w-[280px] text-indigo-700">{l.href}</td>
                          <td className="py-1.5 pr-3">{l.text || "(empty)"}</td>
                          <td className="py-1.5">{l.rel || "dofollow"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}

                {detailTab === "images" && (
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 text-slate-500">
                        <th className="py-1.5 pr-3">Image Src</th>
                        <th className="py-1.5 pr-3">Alt Text</th>
                        <th className="py-1.5 pr-3">Dimensions</th>
                        <th className="py-1.5">Format</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(selectedPage.result.sfData?.imageDetails || []).slice(0, 100).map((img, i) => (
                        <tr key={i} className="border-b border-slate-100">
                          <td className="py-1.5 pr-3 truncate max-w-[240px]">{img.src}</td>
                          <td className="py-1.5 pr-3">{img.alt || <span className="text-amber-600">(missing)</span>}</td>
                          <td className="py-1.5 pr-3">{img.width && img.height ? `${img.width}x${img.height}` : "Missing"}</td>
                          <td className="py-1.5">{img.isModernFormat ? "Modern" : "Legacy"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}

                {detailTab === "serp" && (
                  <div className="space-y-4">
                    <div className="p-4 rounded-xl border border-slate-200 bg-white max-w-xl">
                      <div className="text-[11px] text-emerald-700 truncate">{selectedPage.url}</div>
                      <div className="text-base font-medium text-blue-700 hover:underline mt-0.5">
                        {selectedPage.result.title || "(Missing Title)"}
                      </div>
                      <div className="text-xs text-slate-600 mt-1">
                        {selectedPage.result.description || "(Missing Meta Description)"}
                      </div>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 max-w-xl">
                      <div>
                        <div className="flex justify-between text-[11px] font-bold mb-1">
                          <span>Title Pixel Width</span>
                          <span>{selectedPage.result.sfData?.titlePx ?? 0} / 561 px</span>
                        </div>
                        <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                          <div
                            className={`h-full ${(selectedPage.result.sfData?.titlePx ?? 0) > 561 ? "bg-amber-500" : "bg-emerald-500"}`}
                            style={{ width: `${Math.min(100, Math.round(((selectedPage.result.sfData?.titlePx ?? 0) / 561) * 100))}%` }}
                          />
                        </div>
                      </div>
                      <div>
                        <div className="flex justify-between text-[11px] font-bold mb-1">
                          <span>Description Pixel Width</span>
                          <span>{selectedPage.result.sfData?.descriptionPx ?? 0} / 985 px</span>
                        </div>
                        <div className="h-2 rounded-full bg-slate-100 overflow-hidden">
                          <div
                            className={`h-full ${(selectedPage.result.sfData?.descriptionPx ?? 0) > 985 ? "bg-amber-500" : "bg-emerald-500"}`}
                            style={{ width: `${Math.min(100, Math.round(((selectedPage.result.sfData?.descriptionPx ?? 0) / 985) * 100))}%` }}
                          />
                        </div>
                      </div>
                    </div>
                  </div>
                )}

                {detailTab === "schema" && (
                  <div className="space-y-2">
                    {(selectedPage.result.schema || []).length === 0 ? (
                      <div className="text-slate-400">No structured data detected.</div>
                    ) : (
                      (selectedPage.result.schema || []).map((s, i) => (
                        <div key={i} className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
                          <div className="font-bold text-slate-800">{s.type} ({s.source})</div>
                          <pre className="mt-1 text-[11px] text-slate-600 overflow-x-auto">{s.raw.slice(0, 400)}</pre>
                        </div>
                      ))
                    )}
                  </div>
                )}

                {detailTab === "headers" && (
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                    {Object.entries(selectedPage.result.headers || {}).map(([k, v]) => (
                      <div key={k} className="p-2 rounded-lg bg-slate-50 border border-slate-100">
                        <span className="font-bold text-slate-700">{k}: </span>
                        <span className="text-slate-600 break-all">{v}</span>
                      </div>
                    ))}
                  </div>
                )}

                {detailTab === "html" && (
                  <div className="space-y-2 text-slate-600">
                    <div><span className="font-bold text-slate-800">Canonical:</span> {selectedPage.result.canonicalUrl || "None"} ({selectedPage.result.sfData?.canonicalType || "n/a"})</div>
                    <div><span className="font-bold text-slate-800">Directives:</span> {(selectedPage.result.sfData?.directives || []).join(", ") || "index, follow (default)"}</div>
                    <div><span className="font-bold text-slate-800">Hreflangs:</span> {(selectedPage.result.sfData?.hreflangs || []).map((h) => `${h.lang} -> ${h.href}`).join(" | ") || "None"}</div>
                    <div><span className="font-bold text-slate-800">SPA Shell:</span> {selectedPage.result.sfData?.isSpaShell ? "Yes (raw HTML incomplete; JS rendering needed)" : "No"}</div>
                  </div>
                )}
              </div>
            </div>
          )}
            </>
          )}
        </div>
      </div>

      {fixBottleneck && (
        <SemrushFixModal
          bottleneck={fixBottleneck}
          onClose={() => setFixBottleneck(null)}
        />
      )}
    </div>
  );
}
