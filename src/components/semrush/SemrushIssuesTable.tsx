import { useState, useMemo, Fragment } from "react";
import {
  Search,
  X,
  XCircle,
  AlertTriangle,
  Info,
  Wrench,
  Download,
  CheckCircle2,
  ListFilter,
  ChevronDown,
  ChevronRight,
  Copy,
  Check,
  ExternalLink,
  FolderArchive,
  Lock,
} from "lucide-react";
import { useExportAccess } from "@/lib/exportAccess";
import type { AuditResult, CheckResult } from "@/types";
import { getIssueGuidance, type SemrushBottleneck } from "./semrushTypes";
import { csvEscape, downloadCsv, generateSingleIssueUrlsCsv, downloadMultiTabWorkbook, buildIssueCsvFilename, type WorkbookSheet } from "@/lib/csv";
import { exportSemrushZip } from "@/lib/suiteExports";
import { normalizeH1Check } from "@/lib/issueCatalog";

function extractAffectedUrlsForCheck(check: CheckResult, result: AuditResult, pageUrl: string): string[] {
  const urls = new Set<string>();
  const addIfUrl = (u?: string | null) => {
    if (!u) return;
    const trimmed = u.trim();
    if (/^https?:\/\//i.test(trimmed)) urls.add(trimmed);
    else if (trimmed.startsWith("/")) {
      try { urls.add(new URL(trimmed, pageUrl).href); } catch { /* ignore */ }
    }
  };

  if (check.id === "broken-links") {
    for (const l of result.internalLinkStatuses || []) {
      if ((l.status ?? 0) === 0 || (l.status ?? 0) >= 400) addIfUrl(l.href);
    }
  } else if (check.id === "redirected-internal-links" || check.id === "redirect-chain" || check.id === "redirect-followed") {
    for (const l of result.internalLinkStatuses || []) {
      if (l.redirect || ((l.status ?? 0) >= 300 && (l.status ?? 0) < 400)) addIfUrl(l.href);
    }
    for (const u of result.redirectChain || []) addIfUrl(u);
  } else if (check.id === "img-alt" || check.id === "a11y-img-alt") {
    for (const img of result.images || []) {
      if (!img.alt && img.src) addIfUrl(img.src);
    }
  } else if (check.id === "cls-image-dimensions" || check.id === "perf-img-dims") {
    for (const img of result.images || []) {
      if ((!img.width || !img.height) && img.src) addIfUrl(img.src);
    }
  } else if (check.id === "external-nofollow") {
    for (const l of result.linkAnalysis?.external || []) {
      if (!l.rel.includes("nofollow") && !l.rel.includes("sponsored") && !l.rel.includes("ugc")) {
        addIfUrl(l.href);
      }
    }
  } else if (check.id === "internal-nofollow-trap") {
    for (const l of result.linkAnalysis?.internal || []) {
      if (l.rel.includes("nofollow")) addIfUrl(l.href);
    }
  }

  if (check.value) {
    for (const line of check.value.split(/[\n,]+/)) {
      const t = line.trim();
      if (/^https?:\/\//i.test(t)) urls.add(t);
    }
  }

  if (urls.size === 0) urls.add(pageUrl);
  return Array.from(urls);
}

interface SemrushIssuesTableProps {
  result: AuditResult;
  url: string;
  onOpenFixModal: (bottleneck: SemrushBottleneck) => void;
  resolvedIds?: Set<string>;
  onToggleResolve?: (checkId: string) => void;
}

function getGranularLabel(check: CheckResult): string {
  const d = (check.detail || "").toLowerCase();
  if (check.id === "title") {
    if (d.includes("missing")) return "Title Missing";
    if (d.includes("short")) return "Title Too Short (< 30 chars)";
    if (d.includes("long")) return "Title Too Long (> 60 chars)";
  }
  if (check.id === "meta-description") {
    if (d.includes("missing")) return "Meta Description Missing";
    if (d.includes("short")) return "Meta Description Too Short";
    if (d.includes("long")) return "Meta Description Too Long";
  }
  if (check.id === "status") {
    if (d.includes("404")) return "404 Not Found";
    if (/\b4\d\d\b/.test(d)) return "4xx Client Error";
    if (/\b5\d\d\b/.test(d)) return "5xx Server Error";
    if (d.includes("301")) return "301 Permanent Redirect";
    if (/\b3\d\d\b/.test(d)) return "3xx Redirect";
  }
  return check.label;
}

export function SemrushIssuesTable({
  result,
  url,
  onOpenFixModal,
  resolvedIds,
  onToggleResolve,
}: SemrushIssuesTableProps) {
  const { canExport, tooltip: exportTooltip } = useExportAccess();
  const [severityFilter, setSeverityFilter] = useState<"all" | "errors" | "warnings" | "notices">("all");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedIssueIds, setExpandedIssueIds] = useState<Set<string>>(() => new Set());
  const [expandAllIssues, setExpandAllIssues] = useState(false);
  const [copiedIssueId, setCopiedIssueId] = useState<string | null>(null);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  const toggleIssueExpanded = (id: string) => {
    setExpandAllIssues(false);
    setExpandedIssueIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  // Filter issues into actionable items (errors, warnings, notices)
  const allIssues = useMemo(() => {
    const checks = result.checks || [];
    return checks
      .filter((c) => c.status === "fail" || c.status === "warn" || c.status === "info")
      .map((rawCheck) => {
        const normalized = normalizeH1Check(rawCheck);
        const check = { ...normalized, label: getGranularLabel(normalized) };
        const guidance = getIssueGuidance(check);
        const severity: "error" | "warning" | "notice" =
          check.status === "fail"
            ? "error"
            : check.status === "warn"
            ? "warning"
            : "notice";
        return {
          check,
          guidance,
          affectedUrls: extractAffectedUrlsForCheck(check, result, url),
          severity,
        };
      })
      .sort((a, b) => {
        const order = { error: 0, warning: 1, notice: 2 };
        if (order[a.severity] !== order[b.severity]) {
          return order[a.severity] - order[b.severity];
        }
        return b.guidance.impactBoost - a.guidance.impactBoost;
      });
  }, [result, url]);

  const errorCount = allIssues.filter((i) => i.severity === "error").length;
  const warnCount = allIssues.filter((i) => i.severity === "warning").length;
  const noticeCount = allIssues.filter((i) => i.severity === "notice").length;

  // Filtered issues based on tab, category and search
  const filteredIssues = useMemo(() => {
    return allIssues.filter((item) => {
      // Severity
      if (severityFilter === "errors" && item.severity !== "error") return false;
      if (severityFilter === "warnings" && item.severity !== "warning") return false;
      if (severityFilter === "notices" && item.severity !== "notice") return false;

      // Category
      if (categoryFilter !== "all" && item.check.category !== categoryFilter) return false;

      // Search Query
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const matchesLabel = item.check.label.toLowerCase().includes(q);
        const matchesDetail = item.check.detail.toLowerCase().includes(q);
        const matchesCategory = item.check.category.toLowerCase().includes(q);
        if (!matchesLabel && !matchesDetail && !matchesCategory) return false;
      }

      return true;
    });
  }, [allIssues, severityFilter, categoryFilter, searchQuery]);

  // Export CSV
  const handleExportCsv = () => {
    const headers = ["Issue", "Severity", "Category", "Detail", "Impact Boost", "Affected URLs"];
    const rows = filteredIssues.map((i) => [
      i.check.label,
      i.severity,
      i.check.category,
      i.check.detail,
      `+${i.guidance.impactBoost}%`,
      i.affectedUrls.join(" | "),
    ]);
    const csvContent = [headers, ...rows].map((r) => r.map(csvEscape).join(",")).join("\r\n");
    downloadCsv(`semrush-issues-${new URL(url).hostname}.csv`, csvContent);
  };

  // Export Multi-Tab Excel Workbook (one tab per issue with proper tab names)
  const handleExportMultiTab = () => {
    const sheets: WorkbookSheet[] = [
      {
        name: "Issues Summary",
        headers: ["#", "Issue Name", "Severity", "Category", "URLs Affected", "What Is Wrong", "Why It Matters", "How To Fix"],
        rows: filteredIssues.map((i, idx) => [
          idx + 1,
          i.check.label,
          i.severity === "error" ? "Critical" : i.severity === "warning" ? "Warning" : "Notice",
          i.check.category,
          i.affectedUrls.length,
          i.check.detail,
          i.guidance.whyItMatters,
          i.guidance.howToFix,
        ]),
      },
      ...filteredIssues.map((i) => ({
        name: i.check.label,
        headers: ["#", "Affected Page URL", "Issue", "Severity", "What Is Wrong", "How To Fix"],
        rows: i.affectedUrls.map((u, idx) => [
          idx + 1,
          u,
          i.check.label,
          i.severity === "error" ? "Critical" : i.severity === "warning" ? "Warning" : "Notice",
          i.check.detail,
          i.guidance.howToFix,
        ]),
      })),
    ];
    const host = (() => {
      try { return new URL(url).hostname; } catch { return "site"; }
    })();
    downloadMultiTabWorkbook(`${host}-issues-by-tab.xlsx`, sheets);
  };

  return (
    <div className="space-y-4">
      {/* Top Filter Bar */}
      <div className="p-4 rounded-3xl border border-slate-200/90 bg-white shadow-xs space-y-3">
        {/* Severity Tabs (SEMrush Signature) */}
        <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
          <div className="flex items-center gap-1.5 p-1 bg-slate-100/90 rounded-2xl">
            <button
              type="button"
              onClick={() => setSeverityFilter("all")}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                severityFilter === "all"
                  ? "bg-slate-900 text-white shadow-xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <span>All Issues</span>
              <span className={`text-[10px] px-1.5 py-0.2 rounded-full ${severityFilter === "all" ? "bg-white/20 text-white" : "bg-slate-200 text-slate-700"}`}>
                {allIssues.length}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setSeverityFilter("errors")}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                severityFilter === "errors"
                  ? "bg-rose-600 text-white shadow-xs"
                  : "text-rose-700 hover:bg-rose-50"
              }`}
            >
              <XCircle className="w-3.5 h-3.5" />
              <span>Errors</span>
              <span className={`text-[10px] px-1.5 py-0.2 rounded-full ${severityFilter === "errors" ? "bg-white/20 text-white" : "bg-rose-100 text-rose-800"}`}>
                {errorCount}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setSeverityFilter("warnings")}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                severityFilter === "warnings"
                  ? "bg-amber-600 text-white shadow-xs"
                  : "text-amber-700 hover:bg-amber-50"
              }`}
            >
              <AlertTriangle className="w-3.5 h-3.5" />
              <span>Warnings</span>
              <span className={`text-[10px] px-1.5 py-0.2 rounded-full ${severityFilter === "warnings" ? "bg-white/20 text-white" : "bg-amber-100 text-amber-800"}`}>
                {warnCount}
              </span>
            </button>

            <button
              type="button"
              onClick={() => setSeverityFilter("notices")}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                severityFilter === "notices"
                  ? "bg-sky-600 text-white shadow-xs"
                  : "text-sky-700 hover:bg-sky-50"
              }`}
            >
              <Info className="w-3.5 h-3.5" />
              <span>Notices</span>
              <span className={`text-[10px] px-1.5 py-0.2 rounded-full ${severityFilter === "notices" ? "bg-white/20 text-white" : "bg-sky-100 text-sky-800"}`}>
                {noticeCount}
              </span>
            </button>
          </div>

          <div className="flex items-center gap-2 flex-wrap">
            {filteredIssues.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  if (expandAllIssues) {
                    setExpandAllIssues(false);
                    setExpandedIssueIds(new Set());
                  } else {
                    setExpandAllIssues(true);
                    setExpandedIssueIds(new Set(filteredIssues.map((i) => i.check.id)));
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-orange-700 font-bold text-xs shadow-xs transition cursor-pointer"
              >
                <span>{expandAllIssues ? "Collapse all URLs" : "Expand all URLs"}</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleExportCsv}
              disabled={filteredIssues.length === 0}
              aria-disabled={!canExport}
              title={!canExport ? exportTooltip : "Export issues CSV"}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border font-bold text-xs shadow-xs transition disabled:opacity-50 ${
                canExport
                  ? "border-slate-200 bg-white hover:bg-slate-50 text-slate-700 cursor-pointer"
                  : "border-slate-200 bg-slate-100 text-slate-500 cursor-not-allowed"
              }`}
            >
              {!canExport ? <Lock className="w-3.5 h-3.5 text-slate-400" /> : <Download className="w-3.5 h-3.5 text-slate-500" />}
              <span>Export Issues CSV</span>
            </button>

            <button
              type="button"
              onClick={() =>
                exportSemrushZip(
                  [{ url: result.url || url, status: "completed", result, error: null }],
                  result.url || url
                )
              }
              disabled={filteredIssues.length === 0}
              aria-disabled={!canExport}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl font-bold text-xs shadow-xs transition disabled:opacity-50 ${
                canExport
                  ? "bg-orange-600 hover:bg-orange-700 text-white cursor-pointer"
                  : "bg-slate-200 text-slate-600 hover:bg-slate-300/80 cursor-not-allowed"
              }`}
              title={!canExport ? exportTooltip : "Download all Semrush reports and per-issue affected URL CSVs in one ZIP"}
            >
              {!canExport ? <Lock className="w-3.5 h-3.5" /> : <FolderArchive className="w-3.5 h-3.5" />}
              <span>Export All ZIP</span>
            </button>

            <button
              type="button"
              onClick={handleExportMultiTab}
              disabled={filteredIssues.length === 0}
              aria-disabled={!canExport}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl font-bold text-xs shadow-xs transition disabled:opacity-50 ${
                canExport
                  ? "bg-emerald-600 hover:bg-emerald-700 text-white cursor-pointer"
                  : "bg-slate-200 text-slate-600 hover:bg-slate-300/80 cursor-not-allowed"
              }`}
              title={!canExport ? exportTooltip : "Download an Excel workbook with one named tab per issue"}
            >
              {!canExport ? <Lock className="w-3.5 h-3.5" /> : <Download className="w-3.5 h-3.5" />}
              <span>Export Multi-Tab (.xlsx)</span>
            </button>
          </div>
        </div>

        {/* Search & Category Filter Row */}
        <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3">
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search issues by name, category, or detail..."
              className="w-full pl-9 pr-8 py-2 text-xs rounded-xl border border-slate-200 bg-slate-50 focus:bg-white text-slate-800 placeholder-slate-400 focus:outline-none focus:ring-2 focus:ring-orange-500/20 focus:border-orange-500 transition"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery("")}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-0.5"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex items-center gap-2">
            <ListFilter className="w-4 h-4 text-slate-400 flex-shrink-0" />
            <select
              value={categoryFilter}
              onChange={(e) => setCategoryFilter(e.target.value)}
              className="text-xs font-semibold rounded-xl border border-slate-200 bg-slate-50 py-2 px-3 text-slate-700 outline-none focus:ring-2 focus:ring-orange-500/20 cursor-pointer"
            >
              <option value="all">All Categories</option>
              <option value="technical">Technical SEO</option>
              <option value="on-page">On-Page SEO</option>
              <option value="performance">Performance</option>
              <option value="accessibility">Accessibility</option>
              <option value="best-practices">Best Practices</option>
              <option value="off-page">Off-Page SEO</option>
            </select>
          </div>
        </div>
      </div>

      {/* Issues Table */}
      <div className="rounded-3xl border border-slate-200/90 bg-white overflow-hidden shadow-xs">
        {filteredIssues.length === 0 ? (
          <div className="p-12 text-center text-slate-400 text-xs space-y-1">
            <p className="font-semibold text-slate-600 text-sm">No issues found matching your filters</p>
            <p>Try resetting the search query or selecting a different severity tab.</p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-400 border-b border-slate-100 uppercase tracking-wider font-bold text-[10px]">
                <tr>
                  <th className="py-3 px-4">Issue Description</th>
                  <th className="py-3 px-3">Type</th>
                  <th className="py-3 px-3">Category</th>
                  <th className="py-3 px-3 text-center">Score Boost</th>
                  <th className="py-3 px-3 text-center">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-slate-700">
                {filteredIssues.map((item) => {
                  const { check, guidance, severity, affectedUrls } = item;
                  const isResolved = resolvedIds?.has(check.id);
                  const isExpanded = expandAllIssues || expandedIssueIds.has(check.id);
                  const isAllCopied = copiedIssueId === check.id;

                  return (
                    <Fragment key={check.id}>
                      <tr
                        onClick={() => toggleIssueExpanded(check.id)}
                        className={`hover:bg-slate-50/80 transition-colors cursor-pointer ${
                          isResolved ? "bg-emerald-50/30 text-slate-400" : ""
                        } ${isExpanded ? "bg-orange-50/40" : ""}`}
                      >
                        {/* Issue name & detail */}
                        <td className="py-3 px-4 min-w-[280px]">
                          <div className="flex items-start gap-2.5">
                            <div className="mt-0.5 flex-shrink-0 text-slate-400">
                              {isExpanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                            </div>
                            <div className="mt-0.5 flex-shrink-0">
                              {severity === "error" ? (
                                <XCircle className="w-4 h-4 text-rose-500" />
                              ) : severity === "warning" ? (
                                <AlertTriangle className="w-4 h-4 text-amber-500" />
                              ) : (
                                <Info className="w-4 h-4 text-sky-500" />
                              )}
                            </div>
                            <div>
                              <div className="flex items-center gap-2 flex-wrap">
                                <span
                                  className={`font-bold ${
                                    isResolved ? "line-through text-slate-400" : "text-slate-900"
                                  }`}
                                >
                                  {check.label}
                                </span>
                                <span className="text-[10px] font-bold px-1.5 py-0.5 rounded-md bg-slate-100 text-slate-600">
                                  {affectedUrls.length} URL{affectedUrls.length !== 1 ? "s" : ""}
                                </span>
                                {isResolved && (
                                  <span className="text-[10px] font-black uppercase px-1.5 py-0.2 rounded bg-emerald-100 text-emerald-800">
                                    Resolved
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-slate-500 mt-0.5 leading-relaxed max-w-xl">
                                {check.detail}
                              </p>
                            </div>
                          </div>
                        </td>

                        {/* Severity Badge */}
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span
                            className={`inline-block text-[10px] font-black uppercase px-2 py-0.5 rounded-full ${
                              severity === "error"
                                ? "bg-rose-100 text-rose-800"
                                : severity === "warning"
                                ? "bg-amber-100 text-amber-800"
                                : "bg-sky-100 text-sky-800"
                            }`}
                          >
                            {severity}
                          </span>
                        </td>

                        {/* Category */}
                        <td className="py-3 px-3 whitespace-nowrap text-[11px] font-semibold text-slate-500">
                          {check.category}
                        </td>

                        {/* Score Boost */}
                        <td className="py-3 px-3 whitespace-nowrap text-center">
                          <span className="inline-block text-[11px] font-extrabold text-emerald-600 bg-emerald-50 border border-emerald-200/60 px-2 py-0.5 rounded-lg">
                            +{guidance.impactBoost}%
                          </span>
                        </td>

                        {/* Action */}
                        <td className="py-3 px-3 whitespace-nowrap text-center" onClick={(e) => e.stopPropagation()}>
                          <div className="inline-flex items-center gap-1.5">
                            {onToggleResolve && (
                              <button
                                type="button"
                                onClick={() => onToggleResolve(check.id)}
                                className={`p-1.5 rounded-lg transition cursor-pointer ${
                                  isResolved
                                    ? "text-emerald-700 bg-emerald-100 hover:bg-emerald-200"
                                    : "text-slate-400 hover:text-emerald-600 hover:bg-emerald-50"
                                }`}
                                title={isResolved ? "Mark pending" : "Mark resolved"}
                              >
                                <CheckCircle2 className="w-4 h-4" />
                              </button>
                            )}

                            <button
                              type="button"
                              onClick={() => {
                                const host = (() => {
                                  try { return new URL(url).hostname; } catch { return "site"; }
                                })();
                                downloadCsv(
                                  buildIssueCsvFilename(check.label, host),
                                  generateSingleIssueUrlsCsv(
                                    check.id,
                                    check.label,
                                    affectedUrls.map((u) => ({ url: u, detail: check.detail }))
                                  )
                                );
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold text-xs shadow-xs transition cursor-pointer"
                              title="Export affected URLs for this issue"
                            >
                              <Download className="w-3 h-3" />
                              <span>Export CSV</span>
                            </button>

                            <button
                              type="button"
                              onClick={() => onOpenFixModal(item)}
                              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-gradient-to-r from-orange-500 to-amber-600 hover:from-orange-600 hover:to-amber-700 text-white font-bold text-xs shadow-xs transition active:scale-95 cursor-pointer"
                            >
                              <Wrench className="w-3 h-3" />
                              <span>Why & Fix</span>
                            </button>
                          </div>
                        </td>
                      </tr>

                      {!isExpanded && affectedUrls.length > 0 && (
                        <tr className="bg-slate-50/40">
                          <td colSpan={5} className="px-10 py-2 text-[11px]">
                            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                              <span className="font-semibold text-slate-500">Affected URLs:</span>
                              {affectedUrls.slice(0, 3).map((affectedUrl) => (
                                <a
                                  key={affectedUrl}
                                  href={affectedUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="font-mono text-orange-700 hover:underline truncate max-w-[260px]"
                                >
                                  {affectedUrl}
                                </a>
                              ))}
                              {affectedUrls.length > 3 && (
                                <button
                                  type="button"
                                  onClick={() => toggleIssueExpanded(check.id)}
                                  className="font-semibold text-slate-600 hover:text-orange-700 cursor-pointer"
                                >
                                  +{affectedUrls.length - 3} more
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      )}

                      {isExpanded && (
                        <tr className="bg-slate-50/90">
                          <td colSpan={5} className="px-6 py-3.5 border-t border-slate-100">
                            <div className="space-y-2.5">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <span className="text-xs font-bold text-slate-700">
                                  Affected URLs ({affectedUrls.length})
                                </span>
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    onClick={() => {
                                      navigator.clipboard.writeText(affectedUrls.join("\n"));
                                      setCopiedIssueId(check.id);
                                      setTimeout(() => setCopiedIssueId(null), 2000);
                                    }}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-[11px] font-bold text-slate-700 cursor-pointer"
                                  >
                                    {isAllCopied ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                                    {isAllCopied ? "Copied All" : "Copy All URLs"}
                                  </button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const host = (() => {
                                        try { return new URL(url).hostname; } catch { return "site"; }
                                      })();
                                      downloadCsv(
                                        buildIssueCsvFilename(check.label, host),
                                        generateSingleIssueUrlsCsv(
                                          check.id,
                                          check.label,
                                          affectedUrls.map((u) => ({ url: u, detail: check.detail }))
                                        )
                                      );
                                    }}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold cursor-pointer"
                                  >
                                    <Download className="w-3 h-3" />
                                    Export URLs CSV
                                  </button>
                                </div>
                              </div>

                              <div className="max-h-48 overflow-y-auto rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
                                {affectedUrls.map((affectedUrl) => (
                                  <div key={affectedUrl} className="px-3 py-2 flex items-center justify-between gap-2">
                                    <a
                                      href={affectedUrl}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="text-xs font-medium text-indigo-700 hover:underline truncate"
                                    >
                                      {affectedUrl}
                                    </a>
                                    <div className="flex items-center gap-1.5 shrink-0">
                                      <button
                                        type="button"
                                        onClick={() => {
                                          navigator.clipboard.writeText(affectedUrl);
                                          setCopiedUrl(affectedUrl);
                                          setTimeout(() => setCopiedUrl(null), 2000);
                                        }}
                                        className="p-1 rounded hover:bg-slate-100 text-slate-400 hover:text-slate-700 cursor-pointer"
                                        title="Copy URL"
                                      >
                                        {copiedUrl === affectedUrl ? (
                                          <Check className="w-3.5 h-3.5 text-emerald-600" />
                                        ) : (
                                          <Copy className="w-3.5 h-3.5" />
                                        )}
                                      </button>
                                      <a
                                        href={affectedUrl}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="p-1 rounded hover:bg-slate-100 text-slate-400 hover:text-indigo-600"
                                        title="Open URL"
                                      >
                                        <ExternalLink className="w-3.5 h-3.5" />
                                      </a>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
