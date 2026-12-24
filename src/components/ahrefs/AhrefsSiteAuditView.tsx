import { useMemo, useState } from "react";
import {
  Search,
  Download,
  ExternalLink,
  AlertCircle,
  AlertTriangle,
  Info,
  ChevronDown,
  ChevronRight,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Copy,
  Check,
  ClipboardList,
  LayoutGrid,
  ListChecks,
  Globe,
  FolderArchive,
  Lock,
} from "lucide-react";
import { useExportAccess } from "@/lib/exportAccess";
import type { CrawlPageResult, CheckResult } from "@/types";
import { CATEGORY_META } from "@/types";
import { downloadCsv, buildIssueCsvFilename } from "@/lib/csv";
import { exportAhrefsZip } from "@/lib/suiteExports";
import { ActionChecklistPanel } from "@/components/ActionChecklistPanel";
import { normalizeH1Check } from "@/lib/issueCatalog";

interface AhrefsSiteAuditViewProps {
  pages: CrawlPageResult[];
  baseUrl: string;
}

type AhrefsTab = "overview" | "issues" | "explorer" | "action-checklist";
type Severity = "error" | "warning" | "notice";
type ExplorerFilter = "all" | "errors" | "non-indexable" | "missing-title" | "missing-h1";
type SortCol = "url" | "status" | "health" | "words" | "inlinks" | "outlinks" | "depth";

interface GroupedIssue {
  id: string;
  label: string;
  severity: Severity;
  category: string;
  detail: string;
  fix: string;
  urls: { url: string; detail: string }[];
}

const FIX_TIPS: Record<string, string> = {
  title: "Write a unique, descriptive title (50–60 characters) with the primary keyword near the front.",
  "meta-description": "Add a concise meta description (120–160 characters) summarizing the page value to improve CTR.",
  h1: "Add exactly one visible, descriptive H1 heading matching the primary page topic.",
  "h1-missing": "Add exactly one visible, descriptive H1 heading matching the primary page topic.",
  "h1-empty": "Add descriptive text inside the <h1> tag, or remove the empty tag and wrap the main headline in <h1>.",
  "h1-multiple": "Keep one primary H1 for the main topic and demote extra H1 tags to H2 or H3 headings.",
  headings: "Keep headings nested sequentially (H1 → H2 → H3) without skipping levels.",
  canonical: "Specify one self-referencing or preferred absolute canonical URL in the HTML <head>.",
  "img-alt": "Add descriptive alt text to meaningful images and leave decorative image alt attributes empty.",
  "internal-links": "Add contextual internal links with clear anchor text pointing to related priority pages.",
  "structured-data": "Include valid JSON-LD schema matching visible page content (Organization, Article, Product, FAQ).",
  noindex: "Remove noindex meta/header directives on pages you want indexed in organic search.",
  https: "Serve all pages over HTTPS and issue permanent 301 redirects from HTTP equivalents.",
  "robots-meta": "Declare an explicit <meta name=\"robots\" content=\"index, follow\"> directive in the <head>.",
  "author-publisher": "Add author/publisher metadata or Person/Organization JSON-LD to strengthen E-E-A-T signals.",
};

function severityFromStatus(status: CheckResult["status"]): Severity | null {
  if (status === "fail") return "error";
  if (status === "warn") return "warning";
  if (status === "info") return "notice";
  return null;
}

function HealthRing({ score }: { score: number }) {
  const clamped = Math.max(0, Math.min(100, Math.round(score)));
  const size = 92;
  const stroke = 8;
  const r = (size - stroke) / 2;
  const circ = 2 * Math.PI * r;
  const offset = circ * (1 - clamped / 100);
  const strokeColor =
    clamped >= 85
      ? "#15803D"
      : clamped >= 60
      ? "#1D4ED8"
      : clamped >= 40
      ? "#D97706"
      : "#DC2626";

  return (
    <div className="relative inline-flex items-center justify-center shrink-0" style={{ width: size, height: size }}>
      <svg width={size} height={size} className="-rotate-90">
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="#E2E8F0"
          strokeWidth={stroke}
        />
        <circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke={strokeColor}
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={offset}
          style={{ transition: "stroke-dashoffset 0.5s ease" }}
        />
      </svg>
      <div className="absolute inset-0 flex flex-col items-center justify-center">
        <span className="text-2xl font-bold tracking-tight text-slate-900 font-mono tabular-nums">
          {clamped}
        </span>
      </div>
    </div>
  );
}

const SEVERITY_META: Record<
  Severity,
  { label: string; textClass: string; barClass: string; icon: typeof AlertCircle }
> = {
  error: {
    label: "Error",
    textClass: "text-red-700",
    barClass: "bg-red-600",
    icon: AlertCircle,
  },
  warning: {
    label: "Warning",
    textClass: "text-amber-700",
    barClass: "bg-amber-500",
    icon: AlertTriangle,
  },
  notice: {
    label: "Notice",
    textClass: "text-blue-700",
    barClass: "bg-blue-600",
    icon: Info,
  },
};

export function AhrefsSiteAuditView({ pages, baseUrl }: AhrefsSiteAuditViewProps) {
  const { canExport, tooltip: exportTooltip } = useExportAccess();
  const [tab, setTab] = useState<AhrefsTab>("overview");
  const [severityFilter, setSeverityFilter] = useState<"all" | Severity>("all");
  const [issueSearch, setIssueSearch] = useState("");
  const [expandedIssueIds, setExpandedIssueIds] = useState<Set<string>>(() => new Set());
  const [expandAllIssues, setExpandAllIssues] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const toggleIssueExpanded = (id: string) => {
    setExpandAllIssues(false);
    setExpandedIssueIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Page Explorer state
  const [explorerFilter, setExplorerFilter] = useState<ExplorerFilter>("all");
  const [explorerSearch, setExplorerSearch] = useState("");
  const [sortCol, setSortCol] = useState<SortCol>("health");
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");
  const [explorerPage, setExplorerPage] = useState(1);
  const PAGE_SIZE = 50;

  const completed = useMemo(
    () => pages.filter((p) => p.status === "completed" && p.result),
    [pages]
  );

  // Build Ahrefs-style metrics
  const metrics = useMemo(() => {
    let status2xx = 0;
    let status3xx = 0;
    let status4xx = 0;
    let status5xx = 0;
    let statusFailed = pages.filter((p) => p.status === "failed").length;
    let indexable = 0;
    let nonIndexable = 0;
    let pagesWithErrors = 0;

    for (const p of completed) {
      const r = p.result!;
      const code = r.sfData?.statusCode ?? 200;
      if (code >= 200 && code < 300) status2xx++;
      else if (code >= 300 && code < 400) status3xx++;
      else if (code >= 400 && code < 500) status4xx++;
      else if (code >= 500) status5xx++;

      const isIndexable = r.noindex?.indexable !== false && r.sfData?.indexability !== "Non-Indexable";
      if (isIndexable) indexable++;
      else nonIndexable++;

      const hasErr = (r.checks || []).some((c) => c.status === "fail");
      if (hasErr) pagesWithErrors++;
    }

    const totalCrawled = Math.max(1, completed.length + statusFailed);
    const errorFreeUrls = Math.max(0, completed.length - pagesWithErrors);
    // Authentic Ahrefs Health Score formula: % of internal URLs without errors (blended gracefully with avg page score for 1-page audits)
    const healthScore =
      completed.length === 1
        ? completed[0].result!.score
        : completed.length > 0
        ? Math.round((errorFreeUrls / completed.length) * 100)
        : 0;

    return {
      totalPages: pages.length,
      completedCount: completed.length,
      totalCrawled,
      status2xx,
      status3xx,
      status4xx,
      status5xx,
      statusFailed,
      indexable,
      nonIndexable,
      pagesWithErrors,
      healthScore,
    };
  }, [pages, completed]);

  // Group issues Ahrefs-style
  const groupedIssues = useMemo<GroupedIssue[]>(() => {
    const map = new Map<string, GroupedIssue>();

    for (const p of completed) {
      const checks = p.result!.checks || [];
      for (const rawCheck of checks) {
        const c = normalizeH1Check(rawCheck);
        const sev = severityFromStatus(c.status);
        if (!sev) continue;
        const catLabel = CATEGORY_META[c.category]?.label || "Technical";
        const key = `${sev}::${c.id}::${c.label}`;
        if (!map.has(key)) {
          map.set(key, {
            id: key,
            label: c.label,
            severity: sev,
            category: catLabel,
            detail: c.detail,
            fix: FIX_TIPS[c.id] || "Review the affected URLs and resolve this check to improve crawl health.",
            urls: [],
          });
        }
        const entry = map.get(key)!;
        if (!entry.urls.some((u) => u.url === p.url)) {
          entry.urls.push({ url: p.url, detail: c.detail });
        }
      }
    }

    const sevOrder: Record<Severity, number> = { error: 0, warning: 1, notice: 2 };
    return [...map.values()].sort(
      (a, b) => sevOrder[a.severity] - sevOrder[b.severity] || b.urls.length - a.urls.length
    );
  }, [completed]);

  const issueCounts = useMemo(() => {
    let errors = 0;
    let warnings = 0;
    let notices = 0;
    for (const i of groupedIssues) {
      if (i.severity === "error") errors += i.urls.length;
      else if (i.severity === "warning") warnings += i.urls.length;
      else notices += i.urls.length;
    }
    return {
      errorTypes: groupedIssues.filter((i) => i.severity === "error").length,
      warningTypes: groupedIssues.filter((i) => i.severity === "warning").length,
      noticeTypes: groupedIssues.filter((i) => i.severity === "notice").length,
      errors,
      warnings,
      notices,
    };
  }, [groupedIssues]);

  const categoryDistribution = useMemo(() => {
    const map = new Map<string, { errors: number; warnings: number; notices: number }>();
    for (const issue of groupedIssues) {
      if (!map.has(issue.category)) {
        map.set(issue.category, { errors: 0, warnings: 0, notices: 0 });
      }
      const bucket = map.get(issue.category)!;
      if (issue.severity === "error") bucket.errors += issue.urls.length;
      else if (issue.severity === "warning") bucket.warnings += issue.urls.length;
      else bucket.notices += issue.urls.length;
    }
    return [...map.entries()]
      .map(([category, counts]) => ({
        category,
        ...counts,
        total: counts.errors + counts.warnings + counts.notices,
      }))
      .sort((a, b) => b.total - a.total);
  }, [groupedIssues]);

  const filteredIssues = useMemo(() => {
    const q = issueSearch.trim().toLowerCase();
    return groupedIssues.filter((i) => {
      if (severityFilter !== "all" && i.severity !== severityFilter) return false;
      if (!q) return true;
      return (
        i.label.toLowerCase().includes(q) ||
        i.category.toLowerCase().includes(q) ||
        i.detail.toLowerCase().includes(q) ||
        i.urls.some((u) => u.url.toLowerCase().includes(q))
      );
    });
  }, [groupedIssues, severityFilter, issueSearch]);

  const explorerRows = useMemo(() => {
    return completed.map((p) => {
      const r = p.result!;
      const status = r.sfData?.statusCode ?? 200;
      const indexable = r.noindex?.indexable !== false && r.sfData?.indexability !== "Non-Indexable";
      const h1 = r.headings?.find((h) => h.level === 1)?.text?.trim() || "";
      const errorCount = (r.checks || []).filter((c) => c.status === "fail").length;
      return {
        url: p.url,
        status,
        indexable,
        health: r.score,
        errorCount,
        title: r.title?.trim() || "",
        h1,
        words: r.sfData?.wordCount ?? 0,
        inlinks: r.sfData?.inlinksCount ?? r.linkAnalysis?.internal?.length ?? 0,
        outlinks: r.sfData?.outlinksCount ?? r.linkAnalysis?.external?.length ?? 0,
        depth: r.sfData?.crawlDepth ?? 0,
      };
    });
  }, [completed]);

  const filteredExplorerRows = useMemo(() => {
    const q = explorerSearch.trim().toLowerCase();
    const rows = explorerRows.filter((row) => {
      if (explorerFilter === "errors" && row.errorCount === 0 && row.status < 400) return false;
      if (explorerFilter === "non-indexable" && row.indexable) return false;
      if (explorerFilter === "missing-title" && row.title) return false;
      if (explorerFilter === "missing-h1" && row.h1) return false;
      if (!q) return true;
      return (
        row.url.toLowerCase().includes(q) ||
        row.title.toLowerCase().includes(q) ||
        row.h1.toLowerCase().includes(q)
      );
    });

    rows.sort((a, b) => {
      let cmp = 0;
      if (sortCol === "url") cmp = a.url.localeCompare(b.url);
      else cmp = a[sortCol] - b[sortCol];
      return sortDir === "asc" ? cmp : -cmp;
    });

    return rows;
  }, [explorerRows, explorerFilter, explorerSearch, sortCol, sortDir]);

  const totalExplorerPages = Math.max(1, Math.ceil(filteredExplorerRows.length / PAGE_SIZE));
  const safeExplorerPage = Math.min(explorerPage, totalExplorerPages);
  const visibleExplorerRows = filteredExplorerRows.slice(
    (safeExplorerPage - 1) * PAGE_SIZE,
    safeExplorerPage * PAGE_SIZE
  );

  const handleSort = (col: SortCol) => {
    if (sortCol === col) setSortDir((d) => (d === "asc" ? "desc" : "asc"));
    else {
      setSortCol(col);
      setSortDir(col === "url" ? "asc" : "desc");
    }
  };

  const renderSortIcon = (col: SortCol) => {
    if (sortCol !== col) return <ArrowUpDown className="w-3 h-3 text-slate-300" />;
    return sortDir === "asc" ? (
      <ArrowUp className="w-3 h-3 text-blue-700" />
    ) : (
      <ArrowDown className="w-3 h-3 text-blue-700" />
    );
  };

  const handleExportAllIssues = () => {
    const rows = [
      ["Severity", "Category", "Issue", "Affected URLs", "% of Crawled", "How to fix"],
      ...filteredIssues.map((i) => [
        SEVERITY_META[i.severity].label,
        i.category,
        i.label,
        String(i.urls.length),
        `${Math.round((i.urls.length / Math.max(1, metrics.completedCount)) * 100)}%`,
        i.fix,
      ]),
    ];
    const csv = rows
      .map((r) => r.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(","))
      .join("\n");
    const host = (() => {
      try { return new URL(baseUrl).hostname.replace(/[^a-z0-9]/gi, "_"); } catch { return "site"; }
    })();
    downloadCsv(`ahrefs_site_audit_${host}.csv`, csv);
  };

  const handleExportSingleIssue = (issue: GroupedIssue) => {
    const rows = [
      ["Issue", "Severity", "URL", "Details"],
      ...issue.urls.map((u) => [issue.label, SEVERITY_META[issue.severity].label, u.url, u.detail]),
    ];
    const csv = rows
      .map((r) => r.map((cell) => `"${String(cell).replace(/"/g, '""')}"`).join(","))
      .join("\n");
    downloadCsv(buildIssueCsvFilename(baseUrl, `ahrefs-${issue.label}`), csv);
  };

  const copyUrls = (id: string, urls: string[]) => {
    navigator.clipboard.writeText(urls.join("\n"));
    setCopiedKey(id);
    setTimeout(() => setCopiedKey(null), 1800);
  };

  const maxIssueCount = Math.max(1, ...groupedIssues.slice(0, 10).map((i) => i.urls.length));
  const totalIndex = Math.max(1, metrics.indexable + metrics.nonIndexable);
  const indexPct = Math.round((metrics.indexable / totalIndex) * 100);
  const nonIndexPct = 100 - indexPct;

  const domain = (() => {
    try { return new URL(baseUrl).hostname.replace(/^www\./, ""); } catch { return baseUrl; }
  })();

  return (
    <div className="space-y-4">
      {/* Ahrefs Header Bar */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-blue-700 text-white flex items-center justify-center shrink-0">
              <Globe className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 text-xs text-slate-500">
                <span className="font-semibold text-blue-700">Site Audit</span>
                <span aria-hidden="true">·</span>
                <span className="truncate font-mono">{domain}</span>
              </div>
              <h2 className="text-base font-bold text-slate-900 tracking-tight">
                {domain} — Audit Overview
              </h2>
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 flex-wrap">
            <button
              type="button"
              onClick={handleExportAllIssues}
              aria-disabled={!canExport}
              title={!canExport ? exportTooltip : "Export all issues as CSV"}
              className={`inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg border text-xs font-semibold whitespace-nowrap shrink-0 ${
                canExport
                  ? "border-slate-300 bg-white hover:bg-slate-50 text-slate-700 cursor-pointer"
                  : "border-slate-200 bg-slate-100 text-slate-500 cursor-not-allowed"
              }`}
            >
              {!canExport ? <Lock className="w-3.5 h-3.5" /> : <Download className="w-3.5 h-3.5" />}
              Export CSV
            </button>
            <button
              type="button"
              onClick={() => exportAhrefsZip(completed, baseUrl)}
              disabled={completed.length === 0}
              aria-disabled={!canExport}
              className={`inline-flex items-center justify-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold whitespace-nowrap shrink-0 disabled:opacity-50 ${
                canExport
                  ? "bg-blue-700 hover:bg-blue-800 text-white cursor-pointer"
                  : "bg-slate-200 text-slate-600 hover:bg-slate-300/80 cursor-not-allowed"
              }`}
              title={!canExport ? exportTooltip : "Download all Ahrefs reports and per-issue affected URL CSVs in one ZIP"}
            >
              {!canExport ? <Lock className="w-3.5 h-3.5" /> : <FolderArchive className="w-3.5 h-3.5" />}
              Export All ZIP
            </button>
          </div>
        </div>

        {/* Authentic Ahrefs Top Summary Strip */}
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-4 divide-y md:divide-y-0 md:divide-x divide-slate-200">
          {/* Health Score */}
          <div className="p-5 flex items-center gap-4">
            <HealthRing score={metrics.healthScore} />
            <div>
              <div className="text-xs font-semibold text-slate-500">Health Score</div>
              <div className="text-sm font-bold text-slate-900 mt-0.5">
                {metrics.healthScore >= 85
                  ? "Strong"
                  : metrics.healthScore >= 60
                  ? "Good"
                  : metrics.healthScore >= 40
                  ? "Fair"
                  : "Needs Attention"}
              </div>
              <div className="text-xs text-slate-500 mt-1 tabular-nums">
                {metrics.completedCount - metrics.pagesWithErrors} of {metrics.completedCount} URLs error-free
              </div>
            </div>
          </div>

          {/* Crawled URLs */}
          <div className="p-5 flex flex-col justify-center">
            <div className="text-xs font-semibold text-slate-500">Internal URLs Crawled</div>
            <div className="text-2xl font-bold text-slate-900 font-mono tabular-nums mt-1">
              {metrics.completedCount}
            </div>
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 mt-1.5 font-mono tabular-nums">
              <span className="text-emerald-700 font-medium">2xx: {metrics.status2xx}</span>
              <span aria-hidden="true">·</span>
              <span className="text-blue-700 font-medium">3xx: {metrics.status3xx}</span>
              <span aria-hidden="true">·</span>
              <span className="text-red-700 font-medium">4xx: {metrics.status4xx}</span>
              {metrics.status5xx > 0 && (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-red-800 font-medium">5xx: {metrics.status5xx}</span>
                </>
              )}
            </div>
          </div>

          {/* Indexability Distribution */}
          <div className="p-5 flex flex-col justify-center">
            <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
              <span>Indexability</span>
              <span className="font-mono tabular-nums text-slate-900">{indexPct}% indexable</span>
            </div>
            <div className="h-2.5 w-full rounded-full bg-slate-100 overflow-hidden flex mt-3">
              <div className="bg-emerald-600 h-full" style={{ width: `${indexPct}%` }} />
              <div className="bg-amber-500 h-full" style={{ width: `${nonIndexPct}%` }} />
            </div>
            <div className="flex items-center justify-between text-xs text-slate-600 mt-2 font-mono tabular-nums">
              <span>Indexable: {metrics.indexable}</span>
              <span>Non-indexable: {metrics.nonIndexable}</span>
            </div>
          </div>

          {/* Severity Counts (clickable) */}
          <div className="p-5 grid grid-cols-3 gap-2 items-center">
            <button
              type="button"
              onClick={() => {
                setSeverityFilter("error");
                setTab("issues");
              }}
              className="text-left p-2 rounded-lg hover:bg-red-50 transition-colors cursor-pointer"
            >
              <div className="text-xs font-semibold text-red-700">Errors</div>
              <div className="text-xl font-bold text-slate-900 font-mono tabular-nums mt-0.5">
                {issueCounts.errors}
              </div>
              <div className="text-[11px] text-slate-400 tabular-nums">{issueCounts.errorTypes} types</div>
            </button>
            <button
              type="button"
              onClick={() => {
                setSeverityFilter("warning");
                setTab("issues");
              }}
              className="text-left p-2 rounded-lg hover:bg-amber-50 transition-colors cursor-pointer"
            >
              <div className="text-xs font-semibold text-amber-700">Warnings</div>
              <div className="text-xl font-bold text-slate-900 font-mono tabular-nums mt-0.5">
                {issueCounts.warnings}
              </div>
              <div className="text-[11px] text-slate-400 tabular-nums">{issueCounts.warningTypes} types</div>
            </button>
            <button
              type="button"
              onClick={() => {
                setSeverityFilter("notice");
                setTab("issues");
              }}
              className="text-left p-2 rounded-lg hover:bg-blue-50 transition-colors cursor-pointer"
            >
              <div className="text-xs font-semibold text-blue-700">Notices</div>
              <div className="text-xl font-bold text-slate-900 font-mono tabular-nums mt-0.5">
                {issueCounts.notices}
              </div>
              <div className="text-[11px] text-slate-400 tabular-nums">{issueCounts.noticeTypes} types</div>
            </button>
          </div>
        </div>

        {/* Sub-navigation bar */}
        <div className="px-4 border-t border-slate-200 flex items-center gap-1 overflow-x-auto bg-slate-50/70">
          {([
            { id: "overview", label: "Overview", icon: LayoutGrid },
            { id: "issues", label: `All Issues (${groupedIssues.length})`, icon: ListChecks },
            { id: "explorer", label: `Page Explorer (${completed.length})`, icon: Search },
            { id: "action-checklist", label: "Action Checklist", icon: ClipboardList },
          ] as { id: AhrefsTab; label: string; icon: typeof LayoutGrid }[]).map((t) => {
            const Icon = t.icon;
            const active = tab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setTab(t.id)}
                className={`relative inline-flex items-center gap-2 px-4 py-3 text-xs font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  active ? "text-blue-700" : "text-slate-600 hover:text-slate-900"
                }`}
              >
                <Icon className="w-3.5 h-3.5" />
                <span>{t.label}</span>
                {active && (
                  <span
                    aria-hidden="true"
                    className="absolute bottom-0 left-2 right-2 h-0.5 bg-blue-700"
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* OVERVIEW */}
      {tab === "overview" && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* Top 10 Issues */}
          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-900">Top Issues</h3>
              <button
                type="button"
                onClick={() => {
                  setSeverityFilter("all");
                  setTab("issues");
                }}
                className="text-xs font-semibold text-blue-700 hover:text-blue-800 cursor-pointer"
              >
                View all issues
              </button>
            </div>
            {groupedIssues.length === 0 ? (
              <div className="p-10 text-center text-sm text-slate-500">
                No issues detected across crawled URLs.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {groupedIssues.slice(0, 10).map((issue) => {
                  const meta = SEVERITY_META[issue.severity];
                  const pct = Math.max(4, Math.round((issue.urls.length / maxIssueCount) * 100));
                  return (
                    <button
                      key={issue.id}
                      type="button"
                      onClick={() => {
                        setSeverityFilter(issue.severity);
                        setExpandAllIssues(false);
                        setExpandedIssueIds(new Set([issue.id]));
                        setTab("issues");
                      }}
                      className="w-full px-5 py-3 flex items-center gap-4 hover:bg-slate-50 text-left transition-colors cursor-pointer"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className={`text-xs font-semibold ${meta.textClass} shrink-0`}>
                            {meta.label}
                          </span>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className="text-sm font-medium text-slate-900 truncate">
                            {issue.label}
                          </span>
                        </div>
                        <div className="h-1.5 w-full bg-slate-100 rounded-full overflow-hidden mt-2">
                          <div className={`h-full ${meta.barClass} rounded-full`} style={{ width: `${pct}%` }} />
                        </div>
                      </div>
                      <div className="text-right shrink-0 w-20">
                        <div className="text-sm font-bold text-slate-900 font-mono tabular-nums">
                          {issue.urls.length}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          {issue.urls.length === 1 ? "URL" : "URLs"}
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right column: Issue Distribution by Category */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200">
              <h3 className="text-sm font-bold text-slate-900">Issues by Category</h3>
            </div>
            {categoryDistribution.length === 0 ? (
              <div className="p-8 text-center text-sm text-slate-500">No category issues found.</div>
            ) : (
              <div className="p-5 space-y-4">
                {categoryDistribution.map((cat) => {
                  const errPct = (cat.errors / Math.max(1, cat.total)) * 100;
                  const warnPct = (cat.warnings / Math.max(1, cat.total)) * 100;
                  const noticePct = (cat.notices / Math.max(1, cat.total)) * 100;
                  return (
                    <div key={cat.category} className="space-y-1.5">
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-slate-800">{cat.category}</span>
                        <span className="font-mono tabular-nums text-slate-500">{cat.total}</span>
                      </div>
                      <div className="h-2 w-full bg-slate-100 rounded-full overflow-hidden flex">
                        {cat.errors > 0 && <div className="bg-red-600 h-full" style={{ width: `${errPct}%` }} />}
                        {cat.warnings > 0 && <div className="bg-amber-500 h-full" style={{ width: `${warnPct}%` }} />}
                        {cat.notices > 0 && <div className="bg-blue-600 h-full" style={{ width: `${noticePct}%` }} />}
                      </div>
                      <div className="flex items-center gap-2 text-[11px] text-slate-500 font-mono tabular-nums">
                        <span>{cat.errors} err</span>
                        <span aria-hidden="true">·</span>
                        <span>{cat.warnings} warn</span>
                        <span aria-hidden="true">·</span>
                        <span>{cat.notices} notice</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      )}

      {/* ALL ISSUES */}
      {tab === "issues" && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex flex-col md:flex-row md:items-center justify-between gap-3">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
              {(["all", "error", "warning", "notice"] as const).map((sev) => (
                <button
                  key={sev}
                  type="button"
                  onClick={() => setSeverityFilter(sev)}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    severityFilter === sev
                      ? "bg-white text-slate-900 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {sev === "all" ? "All" : `${SEVERITY_META[sev].label}s`}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2 flex-1 md:justify-end">
              <div className="relative flex-1 md:max-w-xs">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={issueSearch}
                  onChange={(e) => setIssueSearch(e.target.value)}
                  placeholder="Filter issues or URLs..."
                  className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              </div>
              {filteredIssues.length > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    if (expandAllIssues) {
                      setExpandAllIssues(false);
                      setExpandedIssueIds(new Set());
                    } else {
                      setExpandAllIssues(true);
                      setExpandedIssueIds(new Set(filteredIssues.map((i) => i.id)));
                    }
                  }}
                  className="px-3 py-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-blue-700 whitespace-nowrap cursor-pointer"
                >
                  {expandAllIssues ? "Collapse all URLs" : "Expand all URLs"}
                </button>
              )}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
                  <th className="py-2.5 px-4">Issue</th>
                  <th className="py-2.5 px-4 w-28">Severity</th>
                  <th className="py-2.5 px-4 w-36">Category</th>
                  <th className="py-2.5 px-4 w-28 text-right">URLs</th>
                  <th className="py-2.5 px-4 w-24 text-right">% Share</th>
                  <th className="py-2.5 px-4 w-28 text-right">Export</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {filteredIssues.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-10 text-center text-slate-500">
                      No matching issues found.
                    </td>
                  </tr>
                ) : (
                  filteredIssues.map((issue) => {
                    const meta = SEVERITY_META[issue.severity];
                    const SevIcon = meta.icon;
                    const expanded = expandAllIssues || expandedIssueIds.has(issue.id);
                    const share = Math.round(
                      (issue.urls.length / Math.max(1, metrics.completedCount)) * 100
                    );
                    return (
                      <FragmentRow
                        key={issue.id}
                        expanded={expanded}
                        onToggle={() => toggleIssueExpanded(issue.id)}
                        issue={issue}
                        metaLabel={meta.label}
                        metaTextClass={meta.textClass}
                        SevIcon={SevIcon}
                        share={share}
                        copiedKey={copiedKey}
                        onCopy={() => copyUrls(issue.id, issue.urls.map((u) => u.url))}
                        onExport={() => handleExportSingleIssue(issue)}
                      />
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* PAGE EXPLORER */}
      {tab === "explorer" && (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="p-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit">
              {([
                { id: "all", label: "All" },
                { id: "errors", label: "Errors" },
                { id: "non-indexable", label: "Non-indexable" },
                { id: "missing-title", label: "Missing title" },
                { id: "missing-h1", label: "Missing H1" },
              ] as { id: ExplorerFilter; label: string }[]).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => {
                    setExplorerFilter(f.id);
                    setExplorerPage(1);
                  }}
                  className={`px-3 py-1.5 rounded-md text-xs font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                    explorerFilter === f.id
                      ? "bg-white text-slate-900 shadow-xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <div className="relative flex-1 lg:max-w-xs">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={explorerSearch}
                onChange={(e) => {
                  setExplorerSearch(e.target.value);
                  setExplorerPage(1);
                }}
                placeholder="Search URL, title, or H1..."
                className="w-full pl-9 pr-3 py-2 text-xs rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-xs font-semibold text-slate-500">
                  <th className="py-2.5 px-4 min-w-[260px]">
                    <button type="button" onClick={() => handleSort("url")} className="inline-flex items-center gap-1 cursor-pointer">
                      URL {renderSortIcon("url")}
                    </button>
                  </th>
                  <th className="py-2.5 px-3 w-20 text-right">
                    <button type="button" onClick={() => handleSort("status")} className="inline-flex items-center gap-1 cursor-pointer">
                      HTTP {renderSortIcon("status")}
                    </button>
                  </th>
                  <th className="py-2.5 px-3 w-28">Indexable</th>
                  <th className="py-2.5 px-3 w-20 text-right">
                    <button type="button" onClick={() => handleSort("health")} className="inline-flex items-center gap-1 cursor-pointer">
                      Health {renderSortIcon("health")}
                    </button>
                  </th>
                  <th className="py-2.5 px-3 min-w-[200px]">Title</th>
                  <th className="py-2.5 px-3 w-20 text-right">
                    <button type="button" onClick={() => handleSort("words")} className="inline-flex items-center gap-1 cursor-pointer">
                      Words {renderSortIcon("words")}
                    </button>
                  </th>
                  <th className="py-2.5 px-3 w-20 text-right">
                    <button type="button" onClick={() => handleSort("inlinks")} className="inline-flex items-center gap-1 cursor-pointer">
                      Inlinks {renderSortIcon("inlinks")}
                    </button>
                  </th>
                  <th className="py-2.5 px-3 w-20 text-right">
                    <button type="button" onClick={() => handleSort("depth")} className="inline-flex items-center gap-1 cursor-pointer">
                      Depth {renderSortIcon("depth")}
                    </button>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {visibleExplorerRows.length === 0 ? (
                  <tr>
                    <td colSpan={8} className="py-10 text-center text-slate-500">
                      No URLs match this filter.
                    </td>
                  </tr>
                ) : (
                  visibleExplorerRows.map((row) => (
                    <tr key={row.url} className="hover:bg-slate-50 h-10">
                      <td className="px-4 py-2 max-w-[320px]">
                        <a
                          href={row.url}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1.5 text-blue-700 hover:underline font-mono truncate max-w-full"
                        >
                          <span className="truncate">{row.url}</span>
                          <ExternalLink className="w-3 h-3 shrink-0 opacity-60" />
                        </a>
                      </td>
                      <td className={`px-3 py-2 text-right font-mono tabular-nums font-semibold ${row.status >= 400 ? "text-red-700" : row.status >= 300 ? "text-amber-700" : "text-emerald-700"}`}>
                        {row.status}
                      </td>
                      <td className={`px-3 py-2 font-medium ${row.indexable ? "text-emerald-700" : "text-amber-700"}`}>
                        {row.indexable ? "Yes" : "No"}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums font-bold text-slate-900">
                        {row.health}
                      </td>
                      <td className="px-3 py-2 text-slate-700 max-w-[260px] truncate">
                        {row.title || <span className="text-red-600">Missing</span>}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-600">
                        {row.words}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-600">
                        {row.inlinks}
                      </td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-600">
                        {row.depth}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          {totalExplorerPages > 1 && (
            <div className="px-4 py-3 border-t border-slate-200 flex items-center justify-between text-xs text-slate-600">
              <span className="tabular-nums">
                Page {safeExplorerPage} of {totalExplorerPages} · {filteredExplorerRows.length} URLs
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={safeExplorerPage <= 1}
                  onClick={() => setExplorerPage((p) => Math.max(1, p - 1))}
                  className="px-3 py-1.5 rounded-md border border-slate-200 disabled:opacity-40 hover:bg-slate-50 cursor-pointer"
                >
                  Previous
                </button>
                <button
                  type="button"
                  disabled={safeExplorerPage >= totalExplorerPages}
                  onClick={() => setExplorerPage((p) => Math.min(totalExplorerPages, p + 1))}
                  className="px-3 py-1.5 rounded-md border border-slate-200 disabled:opacity-40 hover:bg-slate-50 cursor-pointer"
                >
                  Next
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {/* ACTION CHECKLIST */}
      {tab === "action-checklist" && (
        <ActionChecklistPanel
          pages={pages.map((p) => ({ url: p.url, result: p.result, error: p.error }))}
          baseUrl={baseUrl}
        />
      )}
    </div>
  );
}

function FragmentRow({
  expanded,
  onToggle,
  issue,
  metaLabel,
  metaTextClass,
  SevIcon,
  share,
  copiedKey,
  onCopy,
  onExport,
}: {
  expanded: boolean;
  onToggle: () => void;
  issue: GroupedIssue;
  metaLabel: string;
  metaTextClass: string;
  SevIcon: typeof AlertCircle;
  share: number;
  copiedKey: string | null;
  onCopy: () => void;
  onExport: () => void;
}) {
  const [urlLimit, setUrlLimit] = useState(50);
  const shown = issue.urls.slice(0, urlLimit);

  return (
    <>
      <tr className="hover:bg-slate-50">
        <td className="px-4 py-3">
          <button
            type="button"
            onClick={onToggle}
            className="inline-flex items-center gap-2 text-left font-semibold text-slate-900 hover:text-blue-700 cursor-pointer"
          >
            {expanded ? (
              <ChevronDown className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5 text-slate-400 shrink-0" />
            )}
            <span>{issue.label}</span>
          </button>
        </td>
        <td className="px-4 py-3">
          <span className={`inline-flex items-center gap-1 font-semibold ${metaTextClass}`}>
            <SevIcon className="w-3.5 h-3.5" />
            {metaLabel}
          </span>
        </td>
        <td className="px-4 py-3 text-slate-600">{issue.category}</td>
        <td className="px-4 py-3 text-right font-mono tabular-nums font-bold text-slate-900">
          {issue.urls.length}
        </td>
        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-500">
          {share}%
        </td>
        <td className="px-4 py-3 text-right">
          <button
            type="button"
            onClick={onExport}
            className="inline-flex items-center gap-1 text-blue-700 hover:underline font-semibold cursor-pointer"
          >
            <Download className="w-3 h-3" />
            CSV
          </button>
        </td>
      </tr>
      {!expanded && issue.urls.length > 0 && (
        <tr className="bg-slate-50/40">
          <td colSpan={6} className="px-10 py-2 text-[11px]">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="font-semibold text-slate-500">Affected URLs:</span>
              {issue.urls.slice(0, 3).map((u) => (
                <a
                  key={u.url}
                  href={u.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="font-mono text-blue-700 hover:underline truncate max-w-[260px]"
                >
                  {u.url}
                </a>
              ))}
              {issue.urls.length > 3 && (
                <button
                  type="button"
                  onClick={onToggle}
                  className="font-semibold text-slate-600 hover:text-blue-700 cursor-pointer"
                >
                  +{issue.urls.length - 3} more
                </button>
              )}
            </div>
          </td>
        </tr>
      )}
      {expanded && (
        <tr className="bg-slate-50/70">
          <td colSpan={6} className="px-6 py-4 space-y-3">
            <div className="flex flex-col md:flex-row md:items-start justify-between gap-3">
              <div className="space-y-1 max-w-2xl">
                <p className="text-xs text-slate-700 leading-relaxed">
                  <span className="font-bold text-slate-900">How to fix:</span> {issue.fix}
                </p>
              </div>
              <button
                type="button"
                onClick={onCopy}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-md border border-slate-300 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 whitespace-nowrap shrink-0 cursor-pointer"
              >
                {copiedKey === issue.id ? (
                  <>
                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                    Copied
                  </>
                ) : (
                  <>
                    <Copy className="w-3.5 h-3.5" />
                    Copy URLs
                  </>
                )}
              </button>
            </div>

            <div className="border border-slate-200 rounded-lg bg-white divide-y divide-slate-100 max-h-72 overflow-y-auto">
              {shown.map((u) => (
                <div key={u.url} className="px-3.5 py-2 flex flex-col sm:flex-row sm:items-center justify-between gap-1 text-xs">
                  <a
                    href={u.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="font-mono text-blue-700 hover:underline truncate inline-flex items-center gap-1"
                  >
                    <span className="truncate">{u.url}</span>
                    <ExternalLink className="w-3 h-3 shrink-0 opacity-60" />
                  </a>
                  <span className="text-slate-500 sm:text-right truncate max-w-md">
                    {u.detail}
                  </span>
                </div>
              ))}
            </div>

            {issue.urls.length > urlLimit && (
              <button
                type="button"
                onClick={() => setUrlLimit((l) => l + 50)}
                className="text-xs font-semibold text-blue-700 hover:underline cursor-pointer"
              >
                Show 50 more ({issue.urls.length - urlLimit} remaining)
              </button>
            )}
          </td>
        </tr>
      )}
    </>
  );
}
