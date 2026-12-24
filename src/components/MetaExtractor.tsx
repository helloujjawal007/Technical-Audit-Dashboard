import { useState, useMemo, useRef, useEffect } from "react";
import {
  FileText,
  Search,
  Copy,
  Check,
  Download,
  Loader2,
  AlertCircle,
  ExternalLink,
  RefreshCw,
  X,
  Play,
  Square,
  Sparkles,
  Lock,
} from "lucide-react";
import { extractMetaApi } from "@/lib/api";
import { assertCanExport, useExportAccess } from "@/lib/exportAccess";
import type { MetaExtractionEntry, MetaExtractionResult } from "@/types";

interface MetaExtractorProps {
  initialUrls?: string;
  onAuditSinglePage?: (url: string) => void;
  onCheckCredit?: () => Promise<{ allowed: boolean; message?: string }>;
  onConsumeCredit?: () => Promise<{ allowed: boolean; message?: string }>;
}

export function MetaExtractor({ initialUrls = "", onAuditSinglePage, onCheckCredit, onConsumeCredit }: MetaExtractorProps) {
  const [urlsInput, setUrlsInput] = useState(initialUrls);
  const [loading, setLoading] = useState(false);
  const [progressText, setProgressText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<MetaExtractionResult | null>(null);
  const stopRef = useRef(false);

  const [searchQuery, setSearchQuery] = useState("");
  const [issueFilter, setIssueFilter] = useState<"all" | "missing-title" | "missing-desc" | "h1-issues" | "errors">("all");
  const [copiedAll, setCopiedAll] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 50;

  useEffect(() => {
    if (initialUrls) {
      setUrlsInput(initialUrls);
    }
  }, [initialUrls]);

  const parsedUrls = useMemo(() => {
    const list = urlsInput
      .split(/[\n,]+/)
      .map((u) => u.trim())
      .filter(Boolean);
    return Array.from(new Set(list));
  }, [urlsInput]);

  const handleStop = () => {
    stopRef.current = true;
    setProgressText("Stopping after current batch...");
  };

  const handleExtract = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setError(null);
    stopRef.current = false;

    if (parsedUrls.length === 0) {
      setError("Please enter or paste at least one URL.");
      return;
    }

    setLoading(true);
    setCurrentPage(1);
    setProgressText("");

    try {
      if (onCheckCredit) {
        const creditCheck = await onCheckCredit();
        if (!creditCheck.allowed) {
          setError(creditCheck.message || "Credit limit reached.");
          return;
        }
      }

      const CHUNK_SIZE = 30;
      const mergedEntries: MetaExtractionEntry[] = [];
      let totalDurationMs = 0;
      const allWarnings: string[] = [];

      for (let i = 0; i < parsedUrls.length && !stopRef.current; i += CHUNK_SIZE) {
        const chunk = parsedUrls.slice(i, i + CHUNK_SIZE);
        setProgressText(
          `Extracting Title, Description & H1 (${Math.min(i + chunk.length, parsedUrls.length)} / ${parsedUrls.length} URLs)...`
        );

        let batchRes: MetaExtractionResult;
        try {
          batchRes = await extractMetaApi({ urls: chunk });
        } catch (batchErr: unknown) {
          const msg = batchErr instanceof Error ? batchErr.message : "Batch extraction failed.";
          if (mergedEntries.length === 0) {
            setError(msg);
            setResult(null);
            return;
          }
          allWarnings.push(msg);
          continue;
        }

        totalDurationMs += batchRes.durationMs;
        if (batchRes.warnings) allWarnings.push(...batchRes.warnings);
        mergedEntries.push(...batchRes.entries);

        let missingTitleCount = 0;
        let missingDescriptionCount = 0;
        let missingH1Count = 0;
        let multipleH1Count = 0;
        let failedCount = 0;

        for (const item of mergedEntries) {
          if (item.error) {
            failedCount++;
            continue;
          }
          if (!item.title) missingTitleCount++;
          if (!item.description) missingDescriptionCount++;
          if (item.h1Count === 0) missingH1Count++;
          if (item.h1Count > 1) multipleH1Count++;
        }

        setResult({
          success: failedCount < mergedEntries.length,
          totalRequested: parsedUrls.length,
          totalProcessed: mergedEntries.length,
          missingTitleCount,
          missingDescriptionCount,
          missingH1Count,
          multipleH1Count,
          failedCount,
          entries: [...mergedEntries],
          warnings: allWarnings.length > 0 ? [...allWarnings] : undefined,
          durationMs: totalDurationMs,
        });
      }

      if (stopRef.current) {
        allWarnings.push(`Extraction stopped by user at ${mergedEntries.length} of ${parsedUrls.length} URLs.`);
        setResult((prev) => (prev ? { ...prev, warnings: [...allWarnings] } : prev));
      }
      if (mergedEntries.length > 0 && onConsumeCredit) {
        await onConsumeCredit();
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to extract Title, Description & H1.");
    } finally {
      setLoading(false);
      setProgressText("");
    }
  };

  const filteredEntries = useMemo(() => {
    if (!result?.entries) return [];
    const q = searchQuery.trim().toLowerCase();
    return result.entries.filter((entry) => {
      if (issueFilter === "missing-title" && (entry.error || entry.title)) return false;
      if (issueFilter === "missing-desc" && (entry.error || entry.description)) return false;
      if (issueFilter === "h1-issues" && (entry.error || entry.h1Count === 1)) return false;
      if (issueFilter === "errors" && !entry.error) return false;
      if (!q) return true;
      return (
        entry.url.toLowerCase().includes(q) ||
        (entry.title && entry.title.toLowerCase().includes(q)) ||
        (entry.description && entry.description.toLowerCase().includes(q)) ||
        (entry.h1 && entry.h1.toLowerCase().includes(q)) ||
        (entry.error && entry.error.toLowerCase().includes(q))
      );
    });
  }, [result, searchQuery, issueFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredEntries.length / pageSize));
  const paginatedEntries = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredEntries.slice(start, start + pageSize);
  }, [filteredEntries, currentPage]);

  const handleCopyAll = async () => {
    if (filteredEntries.length === 0) return;
    const text = filteredEntries
      .map((e) => `${e.url}\t${e.statusCode}\t${e.title || ""}\t${e.description || ""}\t${e.h1 || ""}`)
      .join("\n");
    await navigator.clipboard.writeText(text);
    setCopiedAll(true);
    setTimeout(() => setCopiedAll(false), 2000);
  };

  const handleCopySingle = async (key: string, text: string) => {
    await navigator.clipboard.writeText(text);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  };

  const { canExport, tooltip: exportTooltip } = useExportAccess();

  const handleExportCsv = () => {
    if (!assertCanExport()) return;
    if (filteredEntries.length === 0) return;
    const headers = [
      "URL",
      "Status",
      "Title",
      "Title Length",
      "Meta Description",
      "Description Length",
      "H1",
      "H1 Count",
      "All H1s",
      "Canonical",
      "Error",
    ];
    const escapeCsv = (val: string | number | null | undefined) => {
      let s = String(val ?? "");
      if (/^[=+\-@\t\r]/.test(s)) {
        s = `'${s}`;
      }
      if (s.includes(",") || s.includes('"') || s.includes("\n")) {
        return `"${s.replace(/"/g, '""')}"`;
      }
      return s;
    };

    const rows = filteredEntries.map((e) =>
      [
        escapeCsv(e.url),
        escapeCsv(e.statusCode),
        escapeCsv(e.title),
        escapeCsv(e.titleLength),
        escapeCsv(e.description),
        escapeCsv(e.descriptionLength),
        escapeCsv(e.h1),
        escapeCsv(e.h1Count),
        escapeCsv(e.h1List.join(" | ")),
        escapeCsv(e.canonical),
        escapeCsv(e.error),
      ].join(",")
    );

    const csv = "\uFEFF" + [headers.join(","), ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `meta_h1_extract_${Date.now()}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="w-full space-y-5">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center text-white shadow-md shadow-indigo-500/20">
            <FileText className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-base font-extrabold text-slate-800 tracking-tight">
                Title, Description &amp; H1 Extractor
              </h3>
              <span className="text-[10px] font-bold text-indigo-700 bg-indigo-50 px-2 py-0.5 rounded-full border border-indigo-200/60 uppercase tracking-wider">
                Meta &amp; H1
              </span>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              Extract exact &lt;title&gt;, meta description, and &lt;h1&gt; tags for selected URLs
            </p>
          </div>
        </div>
      </div>

      {/* Form */}
      <form onSubmit={handleExtract} className="space-y-3">
        <div>
          <div className="flex items-center justify-between mb-1.5">
            <label className="text-xs font-bold text-slate-600">
              Selected URLs (one per line or comma-separated)
            </label>
            <div className="flex items-center gap-2">
              <span className="text-[11px] font-semibold text-slate-500">
                {parsedUrls.length} unique URL{parsedUrls.length === 1 ? "" : "s"}
              </span>
              {urlsInput && !loading && (
                <button
                  type="button"
                  onClick={() => {
                    setUrlsInput("");
                    setError(null);
                  }}
                  className="text-[11px] font-semibold text-slate-400 hover:text-slate-600 inline-flex items-center gap-0.5"
                >
                  <X className="w-3 h-3" />
                  Clear
                </button>
              )}
            </div>
          </div>
          <textarea
            rows={5}
            value={urlsInput}
            onChange={(e) => {
              if (error) setError(null);
              setUrlsInput(e.target.value);
            }}
            disabled={loading}
            placeholder={"https://example.com/\nhttps://example.com/about\nhttps://example.com/pricing"}
            className="w-full px-4 py-3 rounded-2xl border border-slate-200 bg-white text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-4 focus:ring-indigo-500/10 focus:border-indigo-500 transition-all shadow-xs text-xs font-mono leading-relaxed"
          />
        </div>

        {error && (
          <div className="p-3.5 rounded-2xl bg-rose-50 border border-rose-200 flex items-start gap-2.5 text-rose-700 text-xs font-medium">
            <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}

        {loading && progressText && (
          <div className="p-3 rounded-2xl bg-indigo-50/70 border border-indigo-200/80 flex items-center gap-2.5 text-indigo-800 text-xs font-semibold">
            <Loader2 className="w-4 h-4 animate-spin flex-shrink-0" />
            <span>{progressText}</span>
          </div>
        )}

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="submit"
            disabled={loading || parsedUrls.length === 0}
            className="flex-1 min-w-[200px] py-3 px-5 rounded-2xl bg-gradient-to-r from-indigo-600 to-violet-600 hover:from-indigo-700 hover:to-violet-700 disabled:opacity-60 disabled:cursor-not-allowed text-white font-bold text-sm shadow-lg shadow-indigo-500/20 transition-all flex items-center justify-center gap-2 cursor-pointer"
          >
            {loading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Extracting Meta &amp; H1...</span>
              </>
            ) : (
              <>
                <Sparkles className="w-4 h-4" />
                <span>Extract Title, Description &amp; H1</span>
              </>
            )}
          </button>

          {loading && (
            <button
              type="button"
              onClick={handleStop}
              className="inline-flex items-center gap-1.5 px-4 py-3 rounded-2xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold transition active:scale-95"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              <span>Stop</span>
            </button>
          )}

          {result && !loading && (
            <button
              type="button"
              onClick={() => handleExtract()}
              className="inline-flex items-center gap-1.5 px-3.5 py-3 rounded-2xl border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-bold transition active:scale-95"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Re-extract</span>
            </button>
          )}
        </div>
      </form>

      {/* Results */}
      {result && (
        <div className="pt-5 border-t border-slate-200/80 space-y-4 animate-fade-in">
          {/* Summary Pills */}
          <div className="flex items-center justify-between gap-3 flex-wrap bg-slate-50/80 p-3.5 rounded-2xl border border-slate-200/80">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-indigo-100 text-indigo-800 text-xs font-extrabold border border-indigo-200/70">
                {result.totalProcessed} URL{result.totalProcessed === 1 ? "" : "s"} Extracted
              </span>
              {result.missingTitleCount > 0 && (
                <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-rose-100 text-rose-800 text-xs font-bold border border-rose-200/70">
                  {result.missingTitleCount} Missing Title
                </span>
              )}
              {result.missingDescriptionCount > 0 && (
                <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 text-xs font-bold border border-amber-200/70">
                  {result.missingDescriptionCount} Missing Desc
                </span>
              )}
              {result.missingH1Count > 0 && (
                <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-amber-100 text-amber-800 text-xs font-bold border border-amber-200/70">
                  {result.missingH1Count} Missing H1
                </span>
              )}
              {result.multipleH1Count > 0 && (
                <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-orange-100 text-orange-800 text-xs font-bold border border-orange-200/70">
                  {result.multipleH1Count} Multiple H1
                </span>
              )}
              {result.failedCount > 0 && (
                <span className="inline-flex items-center px-2.5 py-1 rounded-full bg-slate-200 text-slate-700 text-xs font-bold">
                  {result.failedCount} Failed
                </span>
              )}
              <span className="text-[11px] text-slate-400 font-medium">
                {(result.durationMs / 1000).toFixed(2)}s
              </span>
            </div>

            {filteredEntries.length > 0 && (
              <div className="flex items-center gap-2 flex-wrap">
                <button
                  type="button"
                  onClick={handleCopyAll}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-bold transition shadow-xs active:scale-95"
                >
                  {copiedAll ? (
                    <>
                      <Check className="w-3.5 h-3.5 text-emerald-600" />
                      <span className="text-emerald-700">Copied!</span>
                    </>
                  ) : (
                    <>
                      <Copy className="w-3.5 h-3.5 text-slate-500" />
                      <span>Copy All</span>
                    </>
                  )}
                </button>
                <button
                  type="button"
                  onClick={handleExportCsv}
                  aria-disabled={!canExport}
                  title={!canExport ? exportTooltip : "Download CSV export"}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-bold transition shadow-xs ${
                    canExport
                      ? "border-slate-200 bg-white hover:bg-slate-50 text-slate-700 active:scale-95 cursor-pointer"
                      : "border-slate-200 bg-slate-100 text-slate-500 opacity-75 cursor-not-allowed"
                  }`}
                >
                  {!canExport ? <Lock className="w-3.5 h-3.5 text-slate-400" /> : <Download className="w-3.5 h-3.5 text-slate-500" />}
                  <span>Export CSV</span>
                </button>
              </div>
            )}
          </div>

          {/* Search & Filter */}
          <div className="flex items-center gap-3 flex-wrap">
            <div className="relative flex-1 min-w-[220px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setCurrentPage(1);
                }}
                placeholder="Search by URL, title, description, or H1..."
                className="w-full pl-10 pr-8 py-2 rounded-xl border border-slate-200 bg-white text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => {
                    setSearchQuery("");
                    setCurrentPage(1);
                  }}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            <div className="inline-flex p-0.5 bg-slate-100 rounded-xl border border-slate-200 text-[11px] font-bold flex-wrap">
              {(
                [
                  ["all", "All"],
                  ["missing-title", "Missing Title"],
                  ["missing-desc", "Missing Desc"],
                  ["h1-issues", "H1 Issues"],
                  ["errors", "Errors"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setIssueFilter(key);
                    setCurrentPage(1);
                  }}
                  className={`px-2.5 py-1.5 rounded-lg transition ${
                    issueFilter === key
                      ? "bg-white text-slate-800 shadow-xs"
                      : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          {/* Table */}
          <div className="rounded-2xl border border-slate-200 overflow-hidden bg-white">
            <div className="max-h-[480px] overflow-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead className="bg-slate-50 border-b border-slate-200 sticky top-0 z-10">
                  <tr>
                    <th className="py-2.5 px-3 font-bold text-slate-600 w-10">#</th>
                    <th className="py-2.5 px-3 font-bold text-slate-600 min-w-[200px]">URL</th>
                    <th className="py-2.5 px-3 font-bold text-slate-600 min-w-[200px]">Title</th>
                    <th className="py-2.5 px-3 font-bold text-slate-600 min-w-[240px]">Meta Description</th>
                    <th className="py-2.5 px-3 font-bold text-slate-600 min-w-[180px]">H1</th>
                    <th className="py-2.5 px-3 font-bold text-slate-600 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {paginatedEntries.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-8 text-center text-slate-400 text-xs">
                        No entries match your filter.
                      </td>
                    </tr>
                  ) : (
                    paginatedEntries.map((entry, idx) => {
                      const rowNum = (currentPage - 1) * pageSize + idx + 1;
                      return (
                        <tr key={entry.url} className="hover:bg-indigo-50/20 transition-colors align-top">
                          <td className="py-2.5 px-3 text-slate-400 font-mono text-[11px]">{rowNum}</td>
                          <td className="py-2.5 px-3 font-mono text-[11px] text-slate-700 break-all max-w-[240px]">
                            <a
                              href={entry.url}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="hover:text-indigo-700 hover:underline inline-flex items-center gap-1"
                            >
                              <span>{entry.url}</span>
                              <ExternalLink className="w-3 h-3 text-slate-300 flex-shrink-0" />
                            </a>
                            <div className="mt-1">
                              <span
                                className={`inline-flex items-center px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                  entry.error
                                    ? "bg-rose-100 text-rose-700"
                                    : entry.statusCode >= 200 && entry.statusCode < 300
                                      ? "bg-emerald-100 text-emerald-700"
                                      : "bg-amber-100 text-amber-800"
                                }`}
                              >
                                {entry.statusCode > 0 ? `HTTP ${entry.statusCode}` : "Error"}
                              </span>
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-slate-800 max-w-[260px]">
                            {entry.error ? (
                              <span className="text-rose-600 text-[11px]">{entry.error}</span>
                            ) : entry.title ? (
                              <div>
                                <div className="font-medium leading-snug">{entry.title}</div>
                                <span
                                  className={`inline-block mt-1 text-[10px] font-bold px-1.5 py-0.5 rounded ${
                                    entry.titleLength >= 30 && entry.titleLength <= 60
                                      ? "bg-emerald-50 text-emerald-700"
                                      : "bg-amber-50 text-amber-700"
                                  }`}
                                >
                                  {entry.titleLength} chars
                                </span>
                              </div>
                            ) : (
                              <span className="inline-flex px-2 py-0.5 rounded bg-rose-50 text-rose-700 font-bold text-[10px]">
                                Missing Title
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-slate-600 max-w-[300px]">
                            {entry.error ? (
                              <span className="text-slate-300">—</span>
                            ) : entry.description ? (
                              <div>
                                <div className="leading-snug">{entry.description}</div>
                                <span
                                  className={`inline-block mt-1 text-[10px] font-bold px-1.5 py-0.5 rounded ${
                                    entry.descriptionLength >= 120 && entry.descriptionLength <= 160
                                      ? "bg-emerald-50 text-emerald-700"
                                      : "bg-amber-50 text-amber-700"
                                  }`}
                                >
                                  {entry.descriptionLength} chars
                                </span>
                              </div>
                            ) : (
                              <span className="inline-flex px-2 py-0.5 rounded bg-amber-50 text-amber-700 font-bold text-[10px]">
                                Missing Description
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-slate-800 max-w-[240px]">
                            {entry.error ? (
                              <span className="text-slate-300">—</span>
                            ) : entry.h1Count > 0 ? (
                              <div>
                                <div className="font-medium leading-snug">{entry.h1}</div>
                                <span
                                  className={`inline-block mt-1 text-[10px] font-bold px-1.5 py-0.5 rounded ${
                                    entry.h1Count === 1
                                      ? "bg-emerald-50 text-emerald-700"
                                      : "bg-orange-50 text-orange-700"
                                  }`}
                                >
                                  {entry.h1Count} H1{entry.h1Count > 1 ? "s" : ""}
                                </span>
                                {entry.h1List.length > 1 && (
                                  <div className="mt-1 text-[10px] text-slate-400">
                                    +{entry.h1List.length - 1} more: {entry.h1List.slice(1).join(" | ")}
                                  </div>
                                )}
                              </div>
                            ) : (
                              <span className="inline-flex px-2 py-0.5 rounded bg-rose-50 text-rose-700 font-bold text-[10px]">
                                Missing H1
                              </span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right whitespace-nowrap">
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  handleCopySingle(
                                    entry.url,
                                    `${entry.url}\t${entry.title || ""}\t${entry.description || ""}\t${entry.h1 || ""}`
                                  )
                                }
                                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition"
                                title="Copy URL, Title, Description & H1"
                              >
                                {copiedKey === entry.url ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                              </button>
                              {onAuditSinglePage && (
                                <button
                                  type="button"
                                  onClick={() => onAuditSinglePage(entry.url)}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-indigo-50 hover:bg-indigo-100 text-indigo-700 font-bold text-[10px] transition"
                                  title="Audit this page"
                                >
                                  <Play className="w-2.5 h-2.5 fill-current" />
                                  <span>Audit</span>
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            {totalPages > 1 && (
              <div className="flex items-center justify-between px-4 py-2.5 bg-slate-50 border-t border-slate-200 text-xs">
                <span className="text-slate-500 font-medium">
                  Page {currentPage} of {totalPages} ({filteredEntries.length} rows)
                </span>
                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    disabled={currentPage === 1}
                    className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-slate-700 font-semibold disabled:opacity-40"
                  >
                    Prev
                  </button>
                  <button
                    type="button"
                    onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                    disabled={currentPage === totalPages}
                    className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white text-slate-700 font-semibold disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
