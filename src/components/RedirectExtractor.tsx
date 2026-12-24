import { useState, useMemo, useRef } from "react";
import {
  ArrowRightLeft,
  Globe,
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
  Layers,
  Square,
  Lock,
} from "lucide-react";
import { extractRedirectsApi, extractSitemapApi } from "@/lib/api";
import { assertCanExport, useExportAccess } from "@/lib/exportAccess";
import type { RedirectExtractionResult, RedirectingLinkEntry } from "@/types";

interface RedirectExtractorProps {
  onAuditSinglePage?: (url: string) => void;
  onCheckCredit?: () => Promise<{ allowed: boolean; message?: string }>;
  onConsumeCredit?: () => Promise<{ allowed: boolean; message?: string }>;
}

export function RedirectExtractor({ onAuditSinglePage, onCheckCredit, onConsumeCredit }: RedirectExtractorProps) {
  const [mode, setMode] = useState<"crawl" | "single" | "batch">("crawl");
  const [targetUrl, setTargetUrl] = useState("");
  const [batchUrlsInput, setBatchUrlsInput] = useState("");
  const [maxPages, setMaxPages] = useState<number>(5000000);
  const [statusFilter, setStatusFilter] = useState<"all" | "301" | "302" | "404" | "4xx" | "other" | "chains" | "loops">("all");
  const [loading, setLoading] = useState(false);
  const [progressText, setProgressText] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<RedirectExtractionResult | null>(null);
  const stopRef = useRef(false);

  const [searchQuery, setSearchQuery] = useState("");
  const [copiedAll, setCopiedAll] = useState(false);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const pageSize = 50;

  const handleStop = () => {
    stopRef.current = true;
    setProgressText("Stopping after current batch...");
  };

  const handleExtract = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setError(null);
    stopRef.current = false;

    if (mode !== "batch" && !targetUrl.trim()) {
      setError("Please enter a website or page URL.");
      return;
    }

    const parsedBatch = batchUrlsInput
      .split(/[\n,]+/)
      .map((u) => u.trim())
      .filter(Boolean);

    if (mode === "batch" && parsedBatch.length === 0) {
      setError("Please paste at least one page URL to scan.");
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

      // Single Page mode: 1 direct request
      if (mode === "single") {
        setProgressText("Scanning page & probing internal links...");
        const data = await extractRedirectsApi({
          url: targetUrl.trim(),
          mode: "single",
          maxPages: 1,
        });
        if (!data.success) {
          setError(data.error || "Failed to extract redirecting internal links.");
          setResult(null);
        } else {
          setResult(data);
          if (onConsumeCredit) await onConsumeCredit();
        }
        return;
      }

      // Multi-batch chunked execution (40 pages/batch keeps every Vercel call fast & allows unlimited scan duration up to 5M pages)
      const BATCH_CHUNK_SIZE = 40;
      const normalizeForQueue = (raw: string) => {
        const withProto = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
        try {
          const u = new URL(withProto);
          u.hash = "";
          return u.href;
        } catch {
          return withProto.split("#")[0].trim();
        }
      };

      const startNormalized =
        mode === "batch" ? normalizeForQueue(parsedBatch[0]) : normalizeForQueue(targetUrl.trim());

      const queue: string[] = [];
      const queuedOrScanned = new Set<string>();
      const discoveredSubdomainOrigins = new Set<string>([new URL(startNormalized).origin]);

      const enqueueUrl = (u: string, front = false) => {
        const norm = normalizeForQueue(u);
        if (!norm || queuedOrScanned.has(norm)) return;
        queuedOrScanned.add(norm);
        if (front) queue.unshift(norm);
        else queue.push(norm);
      };

      if (mode === "batch") {
        for (const u of parsedBatch.slice(0, maxPages)) {
          enqueueUrl(u);
        }
      } else {
        // Seed crawl queue from root sitemap (7-level penetration, up to 5M URLs)
        setProgressText("Discovering sitemap URLs (up to 7 levels deep)...");
        enqueueUrl(startNormalized);
        try {
          const origin = new URL(startNormalized).origin;
          const sitemapRes = await extractSitemapApi({
            sitemapUrl: origin,
            maxUrls: maxPages,
            maxDepth: 7,
          });
          if (sitemapRes.success && sitemapRes.urlStrings.length > 0) {
            for (const u of sitemapRes.urlStrings) {
              if (queuedOrScanned.size >= maxPages) break;
              enqueueUrl(u);
            }
          }
        } catch {
          // Proceed with homepage BFS if sitemap is missing
        }
      }

      const mergedEntries: RedirectingLinkEntry[] = [];
      const seenPairs = new Set<string>();
      const checkedLinksSet = new Set<string>();
      let totalPagesScanned = 0;
      let totalDurationMs = 0;
      const allWarnings: string[] = [];

      while (queue.length > 0 && totalPagesScanned < maxPages && !stopRef.current) {
        const remainingAllowance = maxPages - totalPagesScanned;
        const chunk = queue.splice(0, Math.min(BATCH_CHUNK_SIZE, remainingAllowance));

        setProgressText(
          `Scanning ${totalPagesScanned + chunk.length} pages (${queue.length} queued, ${mergedEntries.length} redirects found)...`
        );

        let batchRes: RedirectExtractionResult;
        try {
          batchRes = await extractRedirectsApi({
            url: startNormalized,
            pageUrls: chunk,
            mode: "batch",
            maxPages: chunk.length,
          });
        } catch (batchErr: unknown) {
          const msg = batchErr instanceof Error ? batchErr.message : "A batch failed during scan.";
          if (totalPagesScanned === 0) {
            setError(msg);
            setResult(null);
            return;
          }
          allWarnings.push(msg);
          continue;
        }

        if (!batchRes.success) {
          if (totalPagesScanned === 0) {
            setError(batchRes.error || "Failed to extract redirecting internal links.");
            setResult(null);
            return;
          }
          allWarnings.push(batchRes.error || "A batch failed during scan.");
          continue;
        }

        totalPagesScanned += batchRes.pagesScanned;
        totalDurationMs += batchRes.durationMs;

        for (const e of batchRes.entries) {
          const pairKey = `${e.pageUrl}|||${e.redirectingUrl}`;
          if (!seenPairs.has(pairKey)) {
            seenPairs.add(pairKey);
            mergedEntries.push(e);
          }
        }

        // Track unique checked links & enqueue newly discovered internal/subdomain URLs in crawl mode
        const newSubOrigins: string[] = [];
        if (batchRes.discoveredUrls) {
          for (const dUrl of batchRes.discoveredUrls) {
            checkedLinksSet.add(dUrl);
            if (mode === "crawl" && queuedOrScanned.size < maxPages) {
              try {
                const parsed = new URL(dUrl);
                if (!discoveredSubdomainOrigins.has(parsed.origin)) {
                  discoveredSubdomainOrigins.add(parsed.origin);
                  newSubOrigins.push(parsed.origin);
                }
                enqueueUrl(dUrl, false);
              } catch {
                // ignore invalid URL
              }
            }
          }
        }

        // Fetch sitemaps for any newly discovered subdomains (e.g. docs.signeasy.com)
        if (mode === "crawl" && newSubOrigins.length > 0 && queuedOrScanned.size < maxPages) {
          await Promise.allSettled(
            newSubOrigins.map(async (subOrigin) => {
              try {
                const subRes = await extractSitemapApi({
                  sitemapUrl: subOrigin,
                  maxUrls: maxPages - queuedOrScanned.size,
                  maxDepth: 7,
                });
                if (subRes.success && subRes.urlStrings.length > 0) {
                  for (const u of subRes.urlStrings) {
                    if (queuedOrScanned.size >= maxPages) break;
                    enqueueUrl(u, false);
                  }
                }
              } catch {
                // ignore
              }
            })
          );
        }

        setResult({
          success: true,
          targetUrl: startNormalized,
          mode,
          pagesScanned: totalPagesScanned,
          uniqueInternalLinksChecked: Math.max(checkedLinksSet.size, batchRes.uniqueInternalLinksChecked),
          totalRedirectingLinks: mergedEntries.length,
          redirectChainsCount: mergedEntries.filter((e) => e.hops >= 2).length,
          redirectLoopsCount: mergedEntries.filter((e) => e.isLoop).length,
          entries: [...mergedEntries],
          warnings: allWarnings.length > 0 ? [...allWarnings] : undefined,
          durationMs: totalDurationMs,
        });
      }

      if (stopRef.current) {
        allWarnings.push(`Scan stopped by user at ${totalPagesScanned} pages.`);
        setResult((prev) => (prev ? { ...prev, warnings: [...allWarnings] } : prev));
      }
      if (totalPagesScanned > 0 && onConsumeCredit) {
        await onConsumeCredit();
      }
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : "Failed to extract redirecting internal links.");
    } finally {
      setLoading(false);
      setProgressText("");
    }
  };

  const filteredEntries = useMemo(() => {
    if (!result?.entries) return [];
    const q = searchQuery.trim().toLowerCase();
    return result.entries.filter((entry) => {
      if (statusFilter === "301" && entry.statusCode !== 301) return false;
      if (statusFilter === "302" && entry.statusCode !== 302) return false;
      if (statusFilter === "404" && entry.statusCode !== 404 && entry.finalStatusCode !== 404) return false;
      if (statusFilter === "4xx" && entry.statusCode < 400 && (entry.finalStatusCode ?? 0) < 400) return false;
      if (statusFilter === "other" && (entry.statusCode === 301 || entry.statusCode === 302 || entry.statusCode >= 400)) return false;
      if (statusFilter === "chains" && entry.hops < 2) return false;
      if (statusFilter === "loops" && !entry.isLoop) return false;
      if (!q) return true;
      return (
        entry.pageUrl.toLowerCase().includes(q) ||
        entry.redirectingUrl.toLowerCase().includes(q) ||
        entry.redirectTarget.toLowerCase().includes(q) ||
        entry.finalUrl.toLowerCase().includes(q) ||
        String(entry.statusCode).includes(q) ||
        (entry.anchorText && entry.anchorText.toLowerCase().includes(q))
      );
    });
  }, [result, searchQuery, statusFilter]);

  const totalPages = Math.max(1, Math.ceil(filteredEntries.length / pageSize));
  const paginatedEntries = useMemo(() => {
    const start = (currentPage - 1) * pageSize;
    return filteredEntries.slice(start, start + pageSize);
  }, [filteredEntries, currentPage]);

  const handleCopyAll = async () => {
    if (filteredEntries.length === 0) return;
    const text = filteredEntries
      .map((e) => `${e.pageUrl}\t${e.redirectingUrl}\t${e.statusCode}\t${e.redirectTarget}`)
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
      "Page",
      "Redirecting URL",
      "Status",
      "Redirects To",
      "Final URL",
      "Hops",
      "Is Loop",
      "Redirect Chain",
      "Anchor Text",
    ];
    const escapeCsv = (val: string | number | boolean | undefined) => {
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
        escapeCsv(e.pageUrl),
        escapeCsv(e.redirectingUrl),
        escapeCsv(e.statusCode),
        escapeCsv(e.redirectTarget),
        escapeCsv(e.finalUrl),
        escapeCsv(e.hops),
        escapeCsv(Boolean(e.isLoop)),
        escapeCsv(e.chain ? e.chain.map((h) => `${h.statusCode}:${h.url}`).join(" -> ") : ""),
        escapeCsv(e.anchorText || ""),
      ].join(",")
    );

    const csv = "\uFEFF" + [headers.join(","), ...rows].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "redirecting_internal_links.csv";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="bg-white rounded-3xl border border-slate-200/80 shadow-sm p-5 sm:p-6">
      {/* Header */}
      <div className="flex items-center justify-between gap-3 mb-5">
        <div className="flex items-center gap-3">
          <div className="w-10 h-10 rounded-2xl bg-gradient-to-br from-amber-500 to-orange-600 flex items-center justify-center text-white shadow-md shadow-amber-500/20">
            <ArrowRightLeft className="w-5 h-5" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h3 className="text-base font-extrabold text-slate-800 tracking-tight">
                Redirecting Internal Links Extractor
              </h3>
              <span className="text-[10px] font-bold text-amber-700 bg-amber-50 px-2 py-0.5 rounded-full border border-amber-200/50 uppercase tracking-wider">
                3xx Finder
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Mode Switcher */}
      <div className="flex items-center justify-between gap-3 flex-wrap mb-4">
        <div className="inline-flex p-1 bg-slate-100 rounded-xl border border-slate-200/70">
          <button
            type="button"
            onClick={() => {
              setMode("crawl");
              setError(null);
            }}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition ${
              mode === "crawl"
                ? "bg-white text-slate-800 shadow-xs"
                : "text-slate-500 hover:text-slate-700"
            }`}
          >
            Full Site Crawl
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("single");
              setError(null);
            }}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition ${
              mode === "single"
                ? "bg-white text-slate-800 shadow-xs"
                : "text-slate-500 hover:text-slate-700"
            }`}
          >
            Single Page
          </button>
          <button
            type="button"
            onClick={() => {
              setMode("batch");
              setError(null);
            }}
            className={`px-3 py-1.5 rounded-lg text-xs font-bold transition ${
              mode === "batch"
                ? "bg-white text-slate-800 shadow-xs"
                : "text-slate-500 hover:text-slate-700"
            }`}
          >
            Paste Page URLs
          </button>
        </div>

        {mode !== "single" && (
          <div className="flex items-center gap-2 text-xs">
            <span className="text-slate-500 font-semibold flex items-center gap-1">
              <Layers className="w-3.5 h-3.5 text-slate-400" />
              Max Pages:
            </span>
            <select
              value={maxPages}
              onChange={(e) => setMaxPages(Number(e.target.value))}
              className="px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-bold text-slate-700 focus:outline-none focus:ring-2 focus:ring-amber-500/20"
            >
              <option value={5000000}>5,000,000 (5M - All)</option>
              <option value={500000}>500,000 pages</option>
              <option value={50000}>50,000 pages</option>
              <option value={5000}>5,000 pages</option>
              <option value={1000}>1,000 pages</option>
              <option value={500}>500 pages</option>
              <option value={100}>100 pages</option>
            </select>
          </div>
        )}
      </div>

      {/* Form */}
      <form onSubmit={handleExtract} className="space-y-4">
        {mode !== "batch" ? (
          <div>
            <label className="text-xs font-bold text-slate-600 block mb-1.5">
              {mode === "single" ? "Page URL" : "Website Domain or Starting URL"}
            </label>
            <div className="relative flex items-center">
              <div className="absolute left-3.5 flex items-center gap-1.5 text-slate-400 pointer-events-none">
                <Globe className="w-4 h-4 text-amber-500" />
              </div>
              <input
                type="text"
                value={targetUrl}
                onChange={(e) => setTargetUrl(e.target.value)}
                placeholder={
                  mode === "single"
                    ? "e.g., https://example.com/services"
                    : "e.g., https://example.com"
                }
                className="w-full pl-10 pr-10 py-3 rounded-2xl border border-slate-200 bg-slate-50/50 text-sm font-medium text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-amber-500/25 focus:border-amber-500 focus:bg-white transition"
              />
              {targetUrl && (
                <button
                  type="button"
                  onClick={() => setTargetUrl("")}
                  className="absolute right-3 p-1 rounded-full text-slate-400 hover:text-slate-600 hover:bg-slate-200/50 transition"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>
        ) : (
          <div>
            <label className="text-xs font-bold text-slate-600 block mb-1.5">
              Paste Page URLs (one per line)
            </label>
            <textarea
              value={batchUrlsInput}
              onChange={(e) => setBatchUrlsInput(e.target.value)}
              rows={5}
              placeholder={"https://example.com/\nhttps://example.com/about\nhttps://example.com/services"}
              className="w-full p-3.5 rounded-2xl border border-slate-200 bg-slate-50/50 font-mono text-xs text-slate-700 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-amber-500/25 focus:border-amber-500 focus:bg-white transition"
            />
          </div>
        )}

        {error && (
          <div className="flex items-start gap-2.5 p-3.5 rounded-2xl bg-rose-50 text-rose-800 border border-rose-200 text-xs font-medium">
            <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5 text-rose-600" />
            <span>{error}</span>
          </div>
        )}

        <div className="flex items-center gap-3 flex-wrap">
          <button
            type="submit"
            disabled={loading}
            className="flex-1 min-w-[200px] inline-flex items-center justify-center gap-2 px-5 py-3 rounded-2xl bg-gradient-to-r from-amber-500 to-orange-600 hover:from-amber-600 hover:to-orange-700 text-white text-sm font-bold shadow-md shadow-amber-500/20 transition disabled:opacity-60 disabled:cursor-not-allowed active:scale-[0.99]"
          >
            {loading ? (
              <>
                <Loader2 className="w-4 h-4 animate-spin" />
                <span>{progressText || "Scanning Pages & Probing Links..."}</span>
              </>
            ) : (
              <>
                <ArrowRightLeft className="w-4 h-4" />
                <span>Extract Redirecting Internal Links</span>
              </>
            )}
          </button>

          {loading && mode !== "single" && (
            <button
              type="button"
              onClick={handleStop}
              className="inline-flex items-center gap-1.5 px-4 py-3 rounded-2xl border border-rose-200 bg-rose-50 hover:bg-rose-100 text-rose-700 text-xs font-bold transition active:scale-95"
            >
              <Square className="w-3.5 h-3.5 fill-current" />
              <span>Stop Scan</span>
            </button>
          )}

          {result && (
            <button
              type="button"
              onClick={() => handleExtract()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3.5 py-3 rounded-2xl border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-bold transition active:scale-95"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              <span>Re-scan</span>
            </button>
          )}
        </div>
      </form>

      {/* Results View */}
      {result && (
        <div className="mt-6 pt-6 border-t border-slate-200/80 space-y-4 animate-fade-in">
          {/* Summary Pills */}
          <div className="flex items-center justify-between gap-3 flex-wrap bg-slate-50/80 p-3.5 rounded-2xl border border-slate-200/80">
            <div className="flex items-center gap-2 flex-wrap">
              <span
                className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-extrabold border ${
                  result.totalRedirectingLinks > 0
                    ? "bg-amber-100 text-amber-900 border-amber-200/70"
                    : "bg-emerald-100 text-emerald-800 border-emerald-200/70"
                }`}
              >
                <ArrowRightLeft className="w-3.5 h-3.5" />
                {result.totalRedirectingLinks} Redirecting Internal Link
                {result.totalRedirectingLinks === 1 ? "" : "s"}
              </span>

              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-100 text-slate-700 text-xs font-bold border border-slate-200">
                {result.pagesScanned} Page{result.pagesScanned === 1 ? "" : "s"} Scanned
              </span>

              <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-slate-100 text-slate-700 text-xs font-bold border border-slate-200">
                {result.uniqueInternalLinksChecked} Unique Links Checked
              </span>

              {(result.total404Links ?? 0) > 0 && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-rose-100 text-rose-800 text-xs font-extrabold border border-rose-200/70">
                  {result.total404Links} 404 Link{result.total404Links === 1 ? "" : "s"}
                </span>
              )}

              {(result.totalBrokenLinks ?? 0) > (result.total404Links ?? 0) && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-rose-50 text-rose-700 text-xs font-bold border border-rose-200/70">
                  {result.totalBrokenLinks} Broken (4xx/5xx)
                </span>
              )}

              {(result.redirectChainsCount ?? 0) > 0 && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-orange-100 text-orange-800 text-xs font-bold border border-orange-200/70">
                  {result.redirectChainsCount} Chain{result.redirectChainsCount === 1 ? "" : "s"} (2+ hops)
                </span>
              )}

              {(result.redirectLoopsCount ?? 0) > 0 && (
                <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-rose-100 text-rose-800 text-xs font-bold border border-rose-200/70">
                  {result.redirectLoopsCount} Loop{result.redirectLoopsCount === 1 ? "" : "s"}
                </span>
              )}

              <span className="text-[11px] text-slate-400 font-medium">
                {result.durationMs >= 60000
                  ? `${Math.floor(result.durationMs / 60000)}m ${Math.round((result.durationMs % 60000) / 1000)}s`
                  : `${(result.durationMs / 1000).toFixed(1)}s`}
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
                  title={!canExport ? exportTooltip : "Download redirecting links CSV"}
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

          {result.warnings && result.warnings.length > 0 && (
            <div className="p-3 rounded-xl bg-amber-50 border border-amber-200 text-[11px] text-amber-800 space-y-1">
              {result.warnings.map((w, i) => (
                <div key={i}>{w}</div>
              ))}
            </div>
          )}

          {/* Search bar + Status filter */}
          {result.entries.length > 0 && (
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
                  placeholder="Filter by page URL, redirecting URL, status (301/302), or destination..."
                  className="w-full pl-10 pr-4 py-2 rounded-xl border border-slate-200 bg-white text-xs text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500"
                />
              </div>
              <div className="inline-flex p-0.5 bg-slate-100 rounded-xl border border-slate-200 text-[11px] font-bold flex-wrap">
                {(["all", "301", "302", "404", "4xx", "other", "chains", "loops"] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    onClick={() => {
                      setStatusFilter(f);
                      setCurrentPage(1);
                    }}
                    className={`px-2.5 py-1.5 rounded-lg transition ${
                      statusFilter === f
                        ? "bg-white text-slate-800 shadow-xs"
                        : "text-slate-500 hover:text-slate-800"
                    }`}
                  >
                    {f === "all"
                      ? "All Status"
                      : f === "other"
                        ? "307/308"
                        : f === "4xx"
                          ? "4xx/5xx"
                          : f === "chains"
                            ? "Chains (2+)"
                            : f === "loops"
                              ? "Loops"
                              : f}
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Table: Page + Redirecting URL */}
          {result.entries.length === 0 ? (
            <div className="p-6 rounded-2xl border border-emerald-200 bg-emerald-50/50 text-center text-xs font-semibold text-emerald-800">
              No redirecting internal links found across {result.pagesScanned} scanned page(s) ({result.uniqueInternalLinksChecked} unique internal links checked).
            </div>
          ) : (
            <div className="rounded-2xl border border-slate-200 overflow-hidden bg-white">
              <div className="max-h-[460px] overflow-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 sticky top-0 z-10">
                    <tr>
                      <th className="py-2.5 px-3 font-bold text-slate-600 w-10">#</th>
                      <th className="py-2.5 px-3 font-bold text-slate-600">Page (Source)</th>
                      <th className="py-2.5 px-3 font-bold text-slate-600">Redirecting URL</th>
                      <th className="py-2.5 px-3 font-bold text-slate-600 whitespace-nowrap">Status</th>
                      <th className="py-2.5 px-3 font-bold text-slate-600">Redirects To</th>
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
                        const rowKey = `${entry.pageUrl}|||${entry.redirectingUrl}`;
                        return (
                          <tr key={rowKey} className="hover:bg-amber-50/20 transition-colors">
                            <td className="py-2.5 px-3 text-slate-400 font-mono text-[11px]">{rowNum}</td>
                            <td className="py-2.5 px-3 font-mono text-[11px] text-slate-700 break-all max-w-[240px]">
                              <a
                                href={entry.pageUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="hover:text-teal-700 hover:underline inline-flex items-center gap-1"
                              >
                                <span>{entry.pageUrl}</span>
                                <ExternalLink className="w-3 h-3 text-slate-300 flex-shrink-0" />
                              </a>
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[11px] text-amber-800 font-semibold break-all max-w-[240px]">
                              <a
                                href={entry.redirectingUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="hover:underline inline-flex items-center gap-1"
                              >
                                <span>{entry.redirectingUrl}</span>
                              </a>
                              {entry.anchorText && (
                                <div className="text-[10px] font-sans font-normal text-slate-400 mt-0.5 truncate max-w-[220px]">
                                  Anchor: "{entry.anchorText}"
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 whitespace-nowrap">
                              <div className="flex items-center gap-1 flex-wrap">
                                <span
                                  className={`inline-flex items-center px-2 py-0.5 rounded-md font-bold text-[10px] ${
                                    entry.isLoop || entry.statusCode >= 400 || (entry.finalStatusCode ?? 0) >= 400
                                      ? "bg-rose-100 text-rose-800"
                                      : entry.statusCode === 301 || entry.statusCode === 308
                                        ? "bg-amber-100 text-amber-800"
                                        : "bg-orange-100 text-orange-800"
                                  }`}
                                >
                                  {entry.statusCode}
                                  {entry.finalStatusCode && entry.finalStatusCode >= 400 && entry.statusCode < 400
                                    ? ` -> ${entry.finalStatusCode}`
                                    : ""}
                                  {entry.hops > 1 ? ` (${entry.hops} hops)` : ""}
                                </span>
                                {entry.isLoop && (
                                  <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-rose-600 text-white font-bold text-[9px] uppercase tracking-wider">
                                    Loop
                                  </span>
                                )}
                              </div>
                            </td>
                            <td className="py-2.5 px-3 font-mono text-[11px] text-slate-500 break-all max-w-[220px]">
                              <div>{entry.redirectTarget}</div>
                              {entry.hops > 1 && entry.finalUrl && entry.finalUrl !== entry.redirectTarget && (
                                <div className="text-[10px] text-slate-400 mt-0.5">
                                  Final: <span className="text-slate-600">{entry.finalUrl}</span>
                                </div>
                              )}
                            </td>
                            <td className="py-2.5 px-3 text-right whitespace-nowrap">
                              <div className="flex items-center justify-end gap-1.5">
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleCopySingle(rowKey, `${entry.pageUrl}\t${entry.redirectingUrl}`)
                                  }
                                  className="p-1 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 transition"
                                  title="Copy Page & Redirecting URL"
                                >
                                  {copiedKey === rowKey ? (
                                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                                  ) : (
                                    <Copy className="w-3.5 h-3.5" />
                                  )}
                                </button>
                                {onAuditSinglePage && (
                                  <button
                                    type="button"
                                    onClick={() => onAuditSinglePage(entry.pageUrl)}
                                    className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-teal-50 hover:bg-teal-100 text-teal-700 font-bold text-[10px] transition"
                                    title="Audit source page"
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
                <div className="flex items-center justify-between p-3 border-t border-slate-200 bg-slate-50/70 text-xs">
                  <span className="text-slate-500">
                    Showing {(currentPage - 1) * pageSize + 1} to{" "}
                    {Math.min(currentPage * pageSize, filteredEntries.length)} of {filteredEntries.length} entries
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
          )}
        </div>
      )}
    </div>
  );
}
