import { useState, useMemo } from "react";
import {
  FileCode2,
  Search,
  Copy,
  Check,
  Download,
  ExternalLink,
  Loader2,
  AlertCircle,
  Play,
  Layers,
  ArrowRight,
  RefreshCw,
  FileText,
  ChevronDown,
  ChevronUp,
  X,
  Sparkles,
  Lock,
} from "lucide-react";
import { extractSitemapApi } from "@/lib/api";
import { assertCanExport, useExportAccess } from "@/lib/exportAccess";
import type { SitemapExtractionResult } from "@/types";

interface SitemapExtractorProps {
  onSendToBatchAudit?: (urls: string[]) => void;
  onExtractMetaForUrls?: (urls: string[]) => void;
  onAuditSinglePage?: (url: string) => void;
  onCheckCredit?: () => Promise<{ allowed: boolean; message?: string }>;
  onConsumeCredit?: () => Promise<{ allowed: boolean; message?: string }>;
  initialUrl?: string;
  onClose?: () => void;
  isInline?: boolean;
}

export function SitemapExtractor({
  onSendToBatchAudit,
  onExtractMetaForUrls,
  onAuditSinglePage,
  onCheckCredit,
  onConsumeCredit,
  initialUrl = "",
  onClose,
  isInline = true,
}: SitemapExtractorProps) {
  const [inputMode, setInputMode] = useState<"url" | "xml">("url");
  const [sitemapUrl, setSitemapUrl] = useState(initialUrl);
  const [rawXml, setRawXml] = useState("");
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SitemapExtractionResult | null>(null);

  // Filter & Search state
  const [searchQuery, setSearchQuery] = useState("");
  const [selectedUrls, setSelectedUrls] = useState<Set<string>>(new Set());
  const [filterMode, setFilterMode] = useState<"all" | "selected" | "with-date">("all");
  const [sourceFilter, setSourceFilter] = useState<string>("all");
  const [showSitemapList, setShowSitemapList] = useState(false);

  // Pagination state
  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);

  // Copy feedback state
  const [copiedAll, setCopiedAll] = useState(false);
  const [copiedUrl, setCopiedUrl] = useState<string | null>(null);

  const handleExtract = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setError(null);

    const cleanUrl = sitemapUrl.trim();
    const cleanXml = rawXml.trim();

    if (inputMode === "url" && !cleanUrl) {
      setError("Please enter a sitemap URL or website domain.");
      return;
    }
    if (inputMode === "xml" && !cleanXml) {
      setError("Please paste raw sitemap XML content.");
      return;
    }

    setLoading(true);
    try {
      if (onCheckCredit) {
        const creditCheck = await onCheckCredit();
        if (!creditCheck.allowed) {
          setError(creditCheck.message || "Credit limit reached.");
          return;
        }
      }

      const res = await extractSitemapApi(
        inputMode === "url"
          ? { sitemapUrl: cleanUrl }
          : { xml: cleanXml, sitemapUrl: cleanUrl || "pasted-xml" }
      );

      if (!res.success) {
        throw new Error(res.error || "Failed to extract URLs from sitemap.");
      }

      setResult(res);
      setSelectedUrls(new Set(res.urlStrings));
      setSourceFilter("all");
      setCurrentPage(1);
      if (onConsumeCredit) await onConsumeCredit();
    } catch (err: unknown) {
      const msg = err instanceof Error ? err.message : "Error extracting sitemap.";
      setError(msg);
      setResult(null);
    } finally {
      setLoading(false);
    }
  };

  const uniqueSources = useMemo(() => {
    if (!result?.urls) return [];
    const set = new Set<string>();
    for (const u of result.urls) {
      if (u.sitemapSource) set.add(u.sitemapSource);
    }
    return Array.from(set);
  }, [result?.urls]);

  // Filtered URLs list
  const filteredUrls = useMemo(() => {
    if (!result?.urls) return [];
    let list = result.urls;

    if (sourceFilter !== "all") {
      list = list.filter((u) => u.sitemapSource === sourceFilter);
    }

    if (filterMode === "selected") {
      list = list.filter((u) => selectedUrls.has(u.loc));
    } else if (filterMode === "with-date") {
      list = list.filter((u) => Boolean(u.lastmod));
    }

    if (searchQuery.trim()) {
      const q = searchQuery.trim().toLowerCase();
      list = list.filter((u) => u.loc.toLowerCase().includes(q));
    }

    return list;
  }, [result?.urls, sourceFilter, filterMode, selectedUrls, searchQuery]);

  // Paginated list
  const totalPages = Math.max(1, Math.ceil(filteredUrls.length / pageSize));
  const paginatedUrls = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredUrls.slice(start, start + pageSize);
  }, [filteredUrls, currentPage, pageSize]);

  // Selection actions
  const toggleSelectUrl = (loc: string) => {
    setSelectedUrls((prev) => {
      const next = new Set(prev);
      if (next.has(loc)) {
        next.delete(loc);
      } else {
        next.add(loc);
      }
      return next;
    });
  };

  const allFilteredSelected =
    filteredUrls.length > 0 && filteredUrls.every((u) => selectedUrls.has(u.loc));

  const toggleSelectAll = () => {
    if (allFilteredSelected) {
      setSelectedUrls((prev) => {
        const next = new Set(prev);
        for (const u of filteredUrls) next.delete(u.loc);
        return next;
      });
    } else {
      setSelectedUrls((prev) => {
        const next = new Set(prev);
        for (const u of filteredUrls) next.add(u.loc);
        return next;
      });
    }
  };

  // Copy to clipboard
  const handleCopyUrls = (urlsToCopy: string[]) => {
    if (!urlsToCopy.length) return;
    navigator.clipboard.writeText(urlsToCopy.join("\n"));
    setCopiedAll(true);
    setTimeout(() => setCopiedAll(false), 2500);
  };

  const handleCopySingle = (url: string) => {
    navigator.clipboard.writeText(url);
    setCopiedUrl(url);
    setTimeout(() => setCopiedUrl(null), 2000);
  };

  const { canExport, tooltip: exportTooltip } = useExportAccess();

  // Export TXT
  const handleExportTxt = () => {
    if (!assertCanExport()) return;
    const list = selectedUrls.size > 0
      ? result?.urlStrings.filter((u) => selectedUrls.has(u)) || []
      : result?.urlStrings || [];
    if (!list.length) return;

    const blob = new Blob([list.join("\n")], { type: "text/plain;charset=utf-8" });
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = `sitemap-urls-${Date.now()}.txt`;
    a.click();
    URL.revokeObjectURL(blobUrl);
  };

  // Export CSV (with formula-injection protection & UTF-8 BOM)
  const handleExportCsv = () => {
    if (!assertCanExport()) return;
    const list = selectedUrls.size > 0
      ? (result?.urls || []).filter((u) => selectedUrls.has(u.loc))
      : result?.urls || [];
    if (!list.length) return;

    const escapeCsvCell = (raw: string | null | undefined) => {
      let s = String(raw ?? "");
      if (/^[=+\-@\t\r]/.test(s)) {
        s = `'${s}`;
      }
      return `"${s.replace(/"/g, '""')}"`;
    };

    const headers = ["URL", "Last Modified", "Change Frequency", "Priority", "Source Sitemap"];
    const rows = list.map((u) => [
      escapeCsvCell(u.loc),
      escapeCsvCell(u.lastmod),
      escapeCsvCell(u.changefreq),
      escapeCsvCell(u.priority),
      escapeCsvCell(u.sitemapSource),
    ]);

    const csvContent = "\uFEFF" + [headers.join(","), ...rows.map((r) => r.join(","))].join("\n");
    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8" });
    const blobUrl = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = blobUrl;
    a.download = `sitemap-urls-${Date.now()}.csv`;
    a.click();
    URL.revokeObjectURL(blobUrl);
  };

  const handleSendBatch = () => {
    const list = selectedUrls.size > 0
      ? result?.urlStrings.filter((u) => selectedUrls.has(u)) || []
      : result?.urlStrings || [];
    if (list.length > 0 && onSendToBatchAudit) {
      onSendToBatchAudit(list);
    }
  };

  const handleSendToMeta = () => {
    const list = selectedUrls.size > 0
      ? result?.urlStrings.filter((u) => selectedUrls.has(u)) || []
      : result?.urlStrings || [];
    if (list.length > 0 && onExtractMetaForUrls) {
      onExtractMetaForUrls(list);
    }
  };

  return (
    <div className={`w-full ${isInline ? "" : "bg-white rounded-3xl border border-slate-200/90 p-6 shadow-xl"}`}>
      {/* Header bar */}
      <div className="flex items-center justify-between gap-3 mb-5">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-teal-500 to-emerald-600 flex items-center justify-center text-white shadow-md shadow-teal-500/20">
            <FileCode2 className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-base font-extrabold text-slate-800 tracking-tight">
                Sitemap URL Extractor
              </h3>
              <span className="text-[10px] font-bold text-teal-700 bg-teal-50 px-2 py-0.5 rounded-full border border-teal-200/50 uppercase tracking-wider">
                XML Tool
              </span>
            </div>
          </div>
        </div>

        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-xl text-slate-400 hover:text-slate-600 hover:bg-slate-100 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        )}
      </div>

      {/* Input Mode Selector */}
      <div className="flex items-center gap-2 mb-4 p-1 bg-slate-100/80 rounded-xl border border-slate-200/80 w-fit">
        <button
          type="button"
          onClick={() => setInputMode("url")}
          className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
            inputMode === "url"
              ? "bg-white text-slate-800 shadow-xs"
              : "text-slate-500 hover:text-slate-800"
          }`}
        >
          Sitemap URL or Domain
        </button>
        <button
          type="button"
          onClick={() => setInputMode("xml")}
          className={`px-3 py-1.5 rounded-lg text-xs font-bold transition-all ${
            inputMode === "xml"
              ? "bg-white text-slate-800 shadow-xs"
              : "text-slate-500 hover:text-slate-800"
          }`}
        >
          Paste Raw XML
        </button>
      </div>

      {/* Extraction Form */}
      <form onSubmit={handleExtract} className="space-y-4">
        {inputMode === "url" ? (
          <div>
            <label className="text-xs font-bold text-slate-600 block mb-1.5">
              Sitemap URL or Domain
            </label>
            <div className="relative group">
              <div className="absolute left-4 top-1/2 -translate-y-1/2 flex items-center gap-1.5 pointer-events-none">
                <FileCode2 className="w-4 h-4 text-teal-600" />
                <span className="text-xs font-bold text-slate-400 select-none">https://</span>
              </div>
              <input
                type="text"
                value={sitemapUrl.replace(/^https?:\/\//i, "")}
                onChange={(e) => {
                  if (error) setError(null);
                  const val = e.target.value.trim();
                  setSitemapUrl(val ? `https://${val.replace(/^https?:\/\//i, "")}` : "");
                }}
                placeholder="example.com/sitemap.xml or example.com"
                disabled={loading}
                className="w-full pl-28 pr-10 py-3 rounded-2xl border border-slate-200 bg-white text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-4 focus:ring-teal-500/10 focus:border-teal-500 transition-all shadow-xs text-sm font-medium"
              />
              {sitemapUrl && !loading && (
                <button
                  type="button"
                  onClick={() => {
                    setSitemapUrl("");
                    setError(null);
                  }}
                  className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 p-1 rounded-lg"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>

            <div className="flex items-center gap-2 mt-2 flex-wrap">
              <span className="text-[11px] text-slate-400 font-medium">Quick examples:</span>
              <button
                type="button"
                onClick={() => setSitemapUrl("https://cloudconsultancy.in/sitemap.xml")}
                className="text-[11px] text-teal-600 hover:text-teal-700 bg-teal-50/70 hover:bg-teal-100/70 px-2 py-0.5 rounded-md border border-teal-200/50 transition font-medium"
              >
                cloudconsultancy.in/sitemap.xml
              </button>
              <button
                type="button"
                onClick={() => setSitemapUrl("https://example.com/sitemap.xml")}
                className="text-[11px] text-teal-600 hover:text-teal-700 bg-teal-50/70 hover:bg-teal-100/70 px-2 py-0.5 rounded-md border border-teal-200/50 transition font-medium"
              >
                example.com/sitemap.xml
              </button>
            </div>
          </div>
        ) : (
          <div>
            <label className="text-xs font-bold text-slate-600 block mb-1.5">
              Paste Raw Sitemap XML (&lt;urlset&gt; or &lt;sitemapindex&gt;)
            </label>
            <textarea
              value={rawXml}
              onChange={(e) => {
                if (error) setError(null);
                setRawXml(e.target.value);
              }}
              placeholder={`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n  <url>\n    <loc>https://example.com/page-1</loc>\n  </url>\n</urlset>`}
              disabled={loading}
              rows={5}
              className="w-full px-4 py-3 rounded-2xl border border-slate-200 bg-white text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-4 focus:ring-teal-500/10 focus:border-teal-500 transition-all shadow-xs text-xs font-mono resize-y"
            />
          </div>
        )}

        {/* Error notification */}
        {error && (
          <div className="flex items-start gap-2.5 p-3.5 rounded-2xl bg-rose-50 text-rose-800 border border-rose-200 text-xs font-medium animate-fade-in">
            <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5 text-rose-600" />
            <div className="space-y-1">
              <span className="font-bold">{error}</span>
              <p className="text-[11px] text-rose-600">
                Tip: Verify the sitemap exists by loading it directly in your browser or check /robots.txt.
              </p>
            </div>
          </div>
        )}

        {/* Submit Button */}
        <div className="flex items-center gap-3">
          <button
            type="submit"
            disabled={loading || (inputMode === "url" ? !sitemapUrl.trim() : !rawXml.trim())}
            className="inline-flex items-center justify-center gap-2 px-6 py-3 rounded-2xl bg-gradient-to-r from-teal-600 via-teal-500 to-emerald-600 hover:from-teal-500 hover:to-emerald-500 text-white font-bold text-xs shadow-md shadow-teal-500/20 hover:shadow-lg hover:shadow-teal-500/30 disabled:opacity-50 disabled:cursor-not-allowed transition-all active:scale-[0.98] cursor-pointer"
          >
            {loading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>Extracting Sitemap URLs...</span>
              </>
            ) : (
              <>
                <Search className="w-4 h-4" />
                <span>Extract Page URLs</span>
              </>
            )}
          </button>

          {result && (
            <button
              type="button"
              onClick={() => handleExtract()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3.5 py-3 rounded-2xl border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-bold transition active:scale-95"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>Re-extract</span>
            </button>
          )}
        </div>
      </form>

      {/* Discovered URLs View */}
      {result && (
        <div className="mt-6 pt-6 border-t border-slate-200/80 space-y-4 animate-fade-in">
          {/* Summary Badges Bar */}
          <div className="flex items-center justify-between gap-3 flex-wrap bg-slate-50/80 p-3.5 rounded-2xl border border-slate-200/80">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-teal-100 text-teal-800 text-xs font-extrabold border border-teal-200/50">
                <Sparkles className="w-3.5 h-3.5 text-teal-600" />
                {result.totalUrls} Page URLs Discovered
              </span>

              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-100 text-slate-700 text-xs font-bold border border-slate-200">
                {result.isIndex ? "Sitemap Index" : "Single Sitemap (urlset)"}
              </span>

              {result.sitemapsChecked.length > 1 && (
                <button
                  type="button"
                  onClick={() => setShowSitemapList(!showSitemapList)}
                  className="inline-flex items-center gap-1 px-3 py-1 rounded-full bg-emerald-50 text-emerald-800 text-xs font-semibold hover:bg-emerald-100 border border-emerald-200/50 transition cursor-pointer"
                >
                  <Layers className="w-3.5 h-3.5" />
                  <span>{result.sitemapsChecked.length} Sitemaps Resolved (Max 7 Child Links)</span>
                  {showSitemapList ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                </button>
              )}

              {result.durationMs !== undefined && (
                <span className="text-[11px] text-slate-400 font-medium">
                  in {(result.durationMs / 1000).toFixed(2)}s
                </span>
              )}
            </div>

            {/* Quick Bulk Actions */}
            <div className="flex items-center gap-2 flex-wrap">
              <button
                type="button"
                onClick={() => handleCopyUrls(Array.from(selectedUrls))}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-slate-200 hover:border-slate-300 text-slate-700 font-bold text-xs shadow-xs hover:bg-slate-50 transition active:scale-95 cursor-pointer"
                title="Copy selected or all URLs to clipboard"
              >
                {copiedAll ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5 text-slate-500" />}
                <span>{copiedAll ? `Copied (${selectedUrls.size})` : `Copy (${selectedUrls.size})`}</span>
              </button>

              <button
                type="button"
                onClick={handleExportTxt}
                aria-disabled={!canExport}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border font-bold text-xs shadow-xs transition ${
                  canExport
                    ? "bg-white border-slate-200 hover:border-slate-300 text-slate-700 hover:bg-slate-50 active:scale-95 cursor-pointer"
                    : "bg-slate-100 border-slate-200 text-slate-500 opacity-75 cursor-not-allowed"
                }`}
                title={!canExport ? exportTooltip : "Download plain text file"}
              >
                {!canExport ? <Lock className="w-3.5 h-3.5 text-slate-400" /> : <FileText className="w-3.5 h-3.5 text-slate-500" />}
                <span>Export TXT</span>
              </button>

              <button
                type="button"
                onClick={handleExportCsv}
                aria-disabled={!canExport}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border font-bold text-xs shadow-xs transition ${
                  canExport
                    ? "bg-white border-slate-200 hover:border-slate-300 text-slate-700 hover:bg-slate-50 active:scale-95 cursor-pointer"
                    : "bg-slate-100 border-slate-200 text-slate-500 opacity-75 cursor-not-allowed"
                }`}
                title={!canExport ? exportTooltip : "Download CSV file with metadata"}
              >
                {!canExport ? <Lock className="w-3.5 h-3.5 text-slate-400" /> : <Download className="w-3.5 h-3.5 text-slate-500" />}
                <span>Export CSV</span>
              </button>

              {onExtractMetaForUrls && (
                <button
                  type="button"
                  onClick={handleSendToMeta}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white font-bold text-xs shadow-sm shadow-indigo-500/20 transition active:scale-95 cursor-pointer"
                  title="Extract Title, Meta Description & H1 for selected URLs"
                >
                  <FileText className="w-3.5 h-3.5" />
                  <span>Extract Title / Meta / H1</span>
                </button>
              )}

              {onSendToBatchAudit && (
                <button
                  type="button"
                  onClick={handleSendBatch}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-teal-600 hover:bg-teal-700 text-white font-bold text-xs shadow-sm shadow-teal-500/20 transition active:scale-95 cursor-pointer"
                  title="Populate into Multiple Pages / Batch Audit"
                >
                  <ArrowRight className="w-3.5 h-3.5" />
                  <span>Send to Batch Audit</span>
                </button>
              )}
            </div>
          </div>

          {/* Collapsible Sitemaps Tree */}
          {showSitemapList && result.sitemapsChecked.length > 1 && (
            <div className="p-3 rounded-2xl bg-slate-50 border border-slate-200 text-xs space-y-1 animate-fade-in font-mono">
              <p className="font-bold text-slate-700 font-sans mb-1.5">Inspected Sitemaps Hierarchy:</p>
              {result.sitemapsChecked.map((sm, idx) => (
                <div key={sm} className="flex items-center gap-2 text-slate-600 truncate pl-2">
                  <span className="text-slate-400 font-sans">{idx === 0 ? "Root:" : "↳ Child:"}</span>
                  <a href={sm} target="_blank" rel="noopener noreferrer" className="hover:text-teal-600 truncate hover:underline">
                    {sm}
                  </a>
                </div>
              ))}
            </div>
          )}

          {/* Search & Filter Toolbar */}
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <div className="relative flex-1 min-w-[240px]">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => {
                  setSearchQuery(e.target.value);
                  setCurrentPage(1);
                }}
                placeholder="Search extracted URLs by keyword or path..."
                className="w-full pl-9 pr-4 py-2 rounded-xl border border-slate-200 bg-white text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 transition shadow-xs"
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

            <div className="flex items-center gap-2">
              <div className="flex p-0.5 bg-slate-100 rounded-xl border border-slate-200 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => {
                    setFilterMode("all");
                    setCurrentPage(1);
                  }}
                  className={`px-2.5 py-1 rounded-lg transition ${
                    filterMode === "all" ? "bg-white text-slate-800 shadow-xs" : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  All ({result.urls.length})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFilterMode("selected");
                    setCurrentPage(1);
                  }}
                  className={`px-2.5 py-1 rounded-lg transition ${
                    filterMode === "selected" ? "bg-white text-slate-800 shadow-xs" : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  Selected ({selectedUrls.size})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setFilterMode("with-date");
                    setCurrentPage(1);
                  }}
                  className={`px-2.5 py-1 rounded-lg transition ${
                    filterMode === "with-date" ? "bg-white text-slate-800 shadow-xs" : "text-slate-500 hover:text-slate-800"
                  }`}
                >
                  With Date ({result.urls.filter((u) => u.lastmod).length})
                </button>
              </div>

              {uniqueSources.length > 1 && (
                <select
                  value={sourceFilter}
                  onChange={(e) => {
                    setSourceFilter(e.target.value);
                    setCurrentPage(1);
                  }}
                  className="max-w-[200px] px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-500/20 truncate"
                  title="Filter by source sitemap"
                >
                  <option value="all">All Sitemaps ({uniqueSources.length})</option>
                  {uniqueSources.map((src) => (
                    <option key={src} value={src}>
                      {src.replace(/^https?:\/\//, "")}
                    </option>
                  ))}
                </select>
              )}

              {/* Page size dropdown */}
              <select
                value={pageSize}
                onChange={(e) => {
                  setPageSize(Number(e.target.value));
                  setCurrentPage(1);
                }}
                className="px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-teal-500/20"
              >
                <option value={25}>25 / page</option>
                <option value={50}>50 / page</option>
                <option value={100}>100 / page</option>
                <option value={500}>500 / page</option>
                <option value={1000}>1,000 / page</option>
                <option value={5000}>5,000 / page</option>
              </select>
            </div>
          </div>

          {/* URLs Table */}
          <div className="border border-slate-200 rounded-2xl overflow-hidden shadow-xs bg-white">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs border-collapse">
                <thead>
                  <tr className="bg-slate-50/90 border-b border-slate-200 text-slate-600 font-extrabold uppercase tracking-wider text-[10px]">
                    <th className="py-2.5 px-3 w-10 text-center">
                      <input
                        type="checkbox"
                        checked={allFilteredSelected}
                        onChange={toggleSelectAll}
                        className="w-3.5 h-3.5 rounded text-teal-600 focus:ring-teal-500 border-slate-300"
                      />
                    </th>
                    <th className="py-2.5 px-2 w-12 text-slate-400">#</th>
                    <th className="py-2.5 px-3">Page URL (&lt;loc&gt;)</th>
                    <th className="py-2.5 px-3 w-32">Last Modified</th>
                    <th className="py-2.5 px-3 w-28">Frequency</th>
                    <th className="py-2.5 px-3 w-24">Priority</th>
                    <th className="py-2.5 px-3 w-24 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 font-mono text-[11px]">
                  {paginatedUrls.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-slate-400 font-sans">
                        No URLs matching the search filter.
                      </td>
                    </tr>
                  ) : (
                    paginatedUrls.map((entry, idx) => {
                      const absoluteIdx = (currentPage - 1) * pageSize + idx + 1;
                      const isSelected = selectedUrls.has(entry.loc);

                      return (
                        <tr
                          key={entry.loc}
                          className={`hover:bg-teal-50/40 transition-colors ${
                            isSelected ? "bg-teal-50/20" : ""
                          }`}
                        >
                          <td className="py-2.5 px-3 text-center">
                            <input
                              type="checkbox"
                              checked={isSelected}
                              onChange={() => toggleSelectUrl(entry.loc)}
                              className="w-3.5 h-3.5 rounded text-teal-600 focus:ring-teal-500 border-slate-300"
                            />
                          </td>
                          <td className="py-2.5 px-2 text-slate-400 font-sans text-[10px]">
                            {absoluteIdx}
                          </td>
                          <td className="py-2.5 px-3 text-slate-800 font-medium break-all max-w-md">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate">{entry.loc}</span>
                              <a
                                href={entry.loc}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-slate-400 hover:text-teal-600 flex-shrink-0 transition"
                                title="Open URL in new tab"
                              >
                                <ExternalLink className="w-3 h-3" />
                              </a>
                            </div>
                          </td>
                          <td className="py-2.5 px-3 text-slate-500 text-[10px] whitespace-nowrap font-sans">
                            {entry.lastmod ? (
                              <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                                {entry.lastmod.split("T")[0]}
                              </span>
                            ) : (
                              <span className="text-slate-300">—</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-slate-500 text-[10px] whitespace-nowrap font-sans">
                            {entry.changefreq ? (
                              <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 font-semibold">
                                {entry.changefreq}
                              </span>
                            ) : (
                              <span className="text-slate-300">—</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-slate-500 text-[10px] whitespace-nowrap font-sans">
                            {entry.priority ? (
                              <span className="px-1.5 py-0.5 rounded bg-amber-50 text-amber-800 font-semibold">
                                {entry.priority}
                              </span>
                            ) : (
                              <span className="text-slate-300">—</span>
                            )}
                          </td>
                          <td className="py-2.5 px-3 text-right whitespace-nowrap font-sans">
                            <div className="flex items-center justify-end gap-1.5">
                              <button
                                type="button"
                                onClick={() => handleCopySingle(entry.loc)}
                                className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition"
                                title="Copy single URL"
                              >
                                {copiedUrl === entry.loc ? (
                                  <Check className="w-3.5 h-3.5 text-emerald-600" />
                                ) : (
                                  <Copy className="w-3.5 h-3.5" />
                                )}
                              </button>

                              {onAuditSinglePage && (
                                <button
                                  type="button"
                                  onClick={() => onAuditSinglePage(entry.loc)}
                                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-teal-50 hover:bg-teal-100 text-teal-700 font-bold text-[10px] transition"
                                  title="Audit this single page"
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

            {/* Pagination footer */}
            {totalPages > 1 && (
              <div className="flex items-center justify-between p-3 border-t border-slate-200 bg-slate-50/70 text-xs">
                <span className="text-slate-500">
                  Showing {(currentPage - 1) * pageSize + 1} to{" "}
                  {Math.min(currentPage * pageSize, filteredUrls.length)} of {filteredUrls.length} URLs
                </span>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
                    disabled={currentPage === 1}
                    className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition"
                  >
                    Previous
                  </button>
                  <span className="px-2 font-bold text-slate-700">
                    Page {currentPage} of {totalPages}
                  </span>
                  <button
                    type="button"
                    onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
                    disabled={currentPage === totalPages}
                    className="px-2.5 py-1 rounded-lg border border-slate-200 bg-white font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-40 disabled:cursor-not-allowed transition"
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
