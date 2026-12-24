import { useState, useMemo } from "react";
import {
  Sparkles,
  Play,
  Loader2,
  Download,
  FileSpreadsheet,
  Search,
  ChevronDown,
  ChevronRight,
  Copy,
  Check,
  ExternalLink,
  AlertCircle,
  AlertTriangle,
  Info,
} from "lucide-react";
import {
  downloadCsv,
  downloadMultiTabWorkbook,
  buildIssueCsvFilename,
  generateSingleIssueUrlsCsv,
  type WorkbookSheet,
} from "@/lib/csv";
import { getAuthHeaders } from "@/lib/platformApi";

interface SuperCustomAffectedUrl {
  url: string;
  evidence: string;
}

interface SuperCustomIssue {
  id: string;
  listGroup: string;
  itemNumber: string;
  priority: "Serious" | "Next" | "Small";
  problem: string;
  whatToDo: string;
  owner: string;
  affectedUrls: SuperCustomAffectedUrl[];
}

interface SuperCustomAuditResult {
  success: boolean;
  targetUrl: string;
  origin: string;
  pagesScanned: number;
  failedPages: number;
  totalUrlsDiscovered: number;
  durationMs: number;
  partial?: boolean;
  issues: SuperCustomIssue[];
  error?: string;
}

const LIST_GROUPS = [
  "All",
  "1 Technical",
  "2 Links",
  "3 Lost pages",
  "4 Sitemap",
  "5 Conversion (main pages)",
  "6 Brand facts",
  "7 Conversion (tools, comparisons)",
];

interface SuperCustomPagesProps {
  onCheckCredit?: () => Promise<{ allowed: boolean; message?: string }>;
  onConsumeCredit?: () => Promise<{ allowed: boolean; message?: string }>;
}

export function SuperCustomPages({ onCheckCredit, onConsumeCredit }: SuperCustomPagesProps = {}) {
  const [targetUrl, setTargetUrl] = useState("https://signeasy.com/home-page");
  const [maxPages, setMaxPages] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<SuperCustomAuditResult | null>(null);

  const [groupFilter, setGroupFilter] = useState("All");
  const [priorityFilter, setPriorityFilter] = useState<"All" | "Serious" | "Next" | "Small">("All");
  const [onlyWithHits, setOnlyWithHits] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [urlLimits, setUrlLimits] = useState<Record<string, number>>({});
  const URL_PAGE_SIZE = 50;

  const handleRun = async (e: React.FormEvent) => {
    e.preventDefault();
    if (loading) return;
    setLoading(true);
    setError(null);
    try {
      if (onCheckCredit) {
        const creditCheck = await onCheckCredit();
        if (!creditCheck.allowed) {
          setError(creditCheck.message || "Credit limit reached.");
          return;
        }
      }

      const authHeaders = await getAuthHeaders();
      const res = await fetch("/api/super-custom-audit", {
        method: "POST",
        headers: { ...authHeaders, "Content-Type": "application/json" },
        body: JSON.stringify({ url: targetUrl.trim(), maxPages }),
      });
      const data = (await res.json()) as SuperCustomAuditResult;
      if (!res.ok || !data.success) {
        throw new Error(data.error || `Request failed (${res.status})`);
      }
      setResult(data);
      if (onConsumeCredit) await onConsumeCredit();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to run Super Custom Pages audit.");
    } finally {
      setLoading(false);
    }
  };

  const filteredIssues = useMemo(() => {
    if (!result) return [];
    const q = searchQuery.trim().toLowerCase();
    return result.issues.filter((iss) => {
      if (onlyWithHits && iss.affectedUrls.length === 0) return false;
      if (groupFilter !== "All" && iss.listGroup !== groupFilter) return false;
      if (priorityFilter !== "All" && iss.priority !== priorityFilter) return false;
      if (q) {
        const hay = `${iss.listGroup} ${iss.problem} ${iss.whatToDo} ${iss.owner} ${iss.affectedUrls.map((u) => `${u.url} ${u.evidence}`).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [result, groupFilter, priorityFilter, onlyWithHits, searchQuery]);

  const handleExportAllMultiTab = () => {
    if (!result) return;
    const issuesWithUrls = filteredIssues.filter((i) => i.affectedUrls.length > 0);
    const sheets: WorkbookSheet[] = [
      {
        name: "Issues Summary",
        headers: ["#", "List", "Priority", "Problem", "What To Do", "Owner", "Affected URLs"],
        rows: issuesWithUrls.map((iss, idx) => [
          idx + 1,
          iss.listGroup,
          iss.priority,
          iss.problem,
          iss.whatToDo,
          iss.owner,
          iss.affectedUrls.length,
        ]),
      },
      ...issuesWithUrls.map((iss) => ({
        name: `${iss.listGroup.split(" ")[1] || iss.listGroup} #${iss.itemNumber} ${iss.problem.slice(0, 18)}`,
        headers: ["#", "Affected URL", "Evidence / Details", "Priority", "Problem", "What To Do", "Owner"],
        rows: iss.affectedUrls.map((hit, idx) => [
          idx + 1,
          hit.url,
          hit.evidence,
          iss.priority,
          iss.problem,
          iss.whatToDo,
          iss.owner,
        ]),
      })),
    ];
    const host = (() => {
      try { return new URL(result.targetUrl).hostname; } catch { return "site"; }
    })();
    downloadMultiTabWorkbook(`${host}-super-custom-issues.xlsx`, sheets);
  };

  const issuesWithHitsCount = result ? result.issues.filter((i) => i.affectedUrls.length > 0).length : 0;
  const seriousCount = result ? result.issues.filter((i) => i.priority === "Serious" && i.affectedUrls.length > 0).length : 0;
  const nextCount = result ? result.issues.filter((i) => i.priority === "Next" && i.affectedUrls.length > 0).length : 0;
  const smallCount = result ? result.issues.filter((i) => i.priority === "Small" && i.affectedUrls.length > 0).length : 0;

  return (
    <div className="space-y-6">
      {/* Header & Launch Form */}
      <div className="bg-white rounded-3xl border border-slate-200/90 p-6 shadow-xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-2xl bg-gradient-to-tr from-indigo-600 to-violet-600 flex items-center justify-center text-white shadow-sm">
              <Sparkles className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-lg font-extrabold text-slate-900">Super Custom Pages</h1>
              <p className="text-xs text-slate-500">
                Dedicated site-wide audit for Signeasy checklist fixes — isolated from standard Audit Studio, with affected URLs under every issue.
              </p>
            </div>
          </div>
        </div>

        <form onSubmit={handleRun} className="flex flex-col sm:flex-row gap-3">
          <input
            type="url"
            required
            value={targetUrl}
            onChange={(e) => setTargetUrl(e.target.value)}
            placeholder="https://signeasy.com/home-page"
            className="flex-1 px-4 py-2.5 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white text-sm text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
          <select
            value={maxPages}
            onChange={(e) => setMaxPages(Number(e.target.value))}
            aria-label="Max pages to scan"
            className="px-3 py-2.5 rounded-xl border border-slate-200 bg-slate-50 text-xs font-bold text-slate-700"
          >
            <option value={0}>All sitemap pages</option>
            <option value={100}>Up to 100 pages</option>
            <option value={500}>Up to 500 pages</option>
            <option value={1000}>Up to 1,000 pages</option>
            <option value={2000}>Up to 2,000 pages</option>
          </select>
          <button
            type="submit"
            disabled={loading}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-sm font-bold shadow-xs disabled:opacity-50 cursor-pointer"
          >
            {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Play className="w-4 h-4" />}
            {loading ? "Scanning Site..." : "Run Super Custom Audit"}
          </button>
        </form>

        {error && (
          <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-xs font-semibold text-rose-700 flex items-center gap-2">
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{error}</span>
          </div>
        )}
      </div>

      {/* Results */}
      {result && (
        <div className="space-y-4">
          {/* Summary Stats */}
          <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs">
              <div className="text-[11px] font-bold uppercase text-slate-400">Pages Scanned</div>
              <div className="text-2xl font-black text-slate-800 mt-1">{result.pagesScanned}</div>
              <div className="text-[11px] text-slate-400">
                {result.totalUrlsDiscovered} discovered • {(result.durationMs / 1000).toFixed(1)}s
                {result.partial ? " • partial (time limit)" : ""}
              </div>
            </div>
            <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs">
              <div className="text-[11px] font-bold uppercase text-slate-400">Active Issues</div>
              <div className="text-2xl font-black text-indigo-700 mt-1">{issuesWithHitsCount}</div>
              <div className="text-[11px] text-slate-400">of {result.issues.length} checks</div>
            </div>
            <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs">
              <div className="text-[11px] font-bold uppercase text-rose-500">Serious</div>
              <div className="text-2xl font-black text-rose-700 mt-1">{seriousCount}</div>
            </div>
            <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs">
              <div className="text-[11px] font-bold uppercase text-amber-500">Next</div>
              <div className="text-2xl font-black text-amber-700 mt-1">{nextCount}</div>
            </div>
            <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs">
              <div className="text-[11px] font-bold uppercase text-sky-500">Small</div>
              <div className="text-2xl font-black text-sky-700 mt-1">{smallCount}</div>
            </div>
          </div>

          {/* Filter & Export Toolbar */}
          <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap gap-1.5">
                {LIST_GROUPS.map((g) => (
                  <button
                    key={g}
                    type="button"
                    onClick={() => setGroupFilter(g)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition cursor-pointer ${
                      groupFilter === g
                        ? "bg-indigo-600 text-white"
                        : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                    }`}
                  >
                    {g}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={handleExportAllMultiTab}
                disabled={filteredIssues.every((i) => i.affectedUrls.length === 0)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
              >
                <FileSpreadsheet className="w-4 h-4" />
                Export All Issues (.xlsx Multi-Tab)
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="relative flex-1 min-w-[220px]">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search issue, fix, owner, or affected URL..."
                  className="w-full pl-9 pr-3 py-2 text-xs rounded-xl border border-slate-200 bg-slate-50 focus:bg-white focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>

              <select
                value={priorityFilter}
                onChange={(e) => setPriorityFilter(e.target.value as "All" | "Serious" | "Next" | "Small")}
                className="px-3 py-2 text-xs font-bold rounded-xl border border-slate-200 bg-slate-50 text-slate-700"
              >
                <option value="All">All Priorities</option>
                <option value="Serious">Serious Only</option>
                <option value="Next">Next Only</option>
                <option value="Small">Small Only</option>
              </select>

              <label className="flex items-center gap-1.5 text-xs font-semibold text-slate-600 cursor-pointer">
                <input
                  type="checkbox"
                  checked={onlyWithHits}
                  onChange={(e) => setOnlyWithHits(e.target.checked)}
                />
                Only issues with affected URLs
              </label>
            </div>
          </div>

          {/* Issues List */}
          <div className="rounded-2xl border border-slate-200 bg-white shadow-xs divide-y divide-slate-100 overflow-hidden">
            {filteredIssues.length === 0 ? (
              <div className="p-10 text-center text-xs text-slate-400">
                No matching issues found.
              </div>
            ) : (
              filteredIssues.map((iss) => {
                const isOpen = expandedId === iss.id;
                const urls = iss.affectedUrls.map((u) => u.url);
                const host = (() => {
                  try { return new URL(result.targetUrl).hostname; } catch { return "site"; }
                })();
                return (
                  <div key={iss.id} className="text-xs">
                    <div
                      role="button"
                      tabIndex={0}
                      onClick={() => setExpandedId(isOpen ? null : iss.id)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          setExpandedId(isOpen ? null : iss.id);
                        }
                      }}
                      className="p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50 cursor-pointer"
                    >
                      <div className="flex items-start gap-2.5 min-w-0">
                        {isOpen ? (
                          <ChevronDown className="w-4 h-4 text-slate-400 mt-0.5 shrink-0" />
                        ) : (
                          <ChevronRight className="w-4 h-4 text-slate-400 mt-0.5 shrink-0" />
                        )}
                        {iss.priority === "Serious" ? (
                          <AlertCircle className="w-4 h-4 text-rose-500 mt-0.5 shrink-0" />
                        ) : iss.priority === "Next" ? (
                          <AlertTriangle className="w-4 h-4 text-amber-500 mt-0.5 shrink-0" />
                        ) : (
                          <Info className="w-4 h-4 text-sky-500 mt-0.5 shrink-0" />
                        )}
                        <div className="min-w-0 space-y-1">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="px-2 py-0.5 rounded-md bg-slate-100 text-[10px] font-bold text-slate-600">
                              {iss.listGroup} #{iss.itemNumber}
                            </span>
                            <span
                              className={`px-2 py-0.5 rounded-md text-[10px] font-black uppercase ${
                                iss.priority === "Serious"
                                  ? "bg-rose-100 text-rose-800"
                                  : iss.priority === "Next"
                                    ? "bg-amber-100 text-amber-800"
                                    : "bg-sky-100 text-sky-800"
                              }`}
                            >
                              {iss.priority}
                            </span>
                            <span className="px-2 py-0.5 rounded-md bg-indigo-50 text-[10px] font-bold text-indigo-700">
                              {iss.owner}
                            </span>
                          </div>
                          <div className="font-bold text-slate-900 text-sm">{iss.problem}</div>
                          <div className="text-slate-500">Fix: {iss.whatToDo}</div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2 shrink-0" onClick={(e) => e.stopPropagation()}>
                        <span className="px-2.5 py-1 rounded-lg bg-slate-100 font-bold text-slate-700">
                          {iss.affectedUrls.length} URL{iss.affectedUrls.length !== 1 ? "s" : ""}
                        </span>
                        {iss.affectedUrls.length > 0 && (
                          <button
                            type="button"
                            onClick={() =>
                              downloadCsv(
                                buildIssueCsvFilename(`${iss.listGroup}-${iss.itemNumber}-${iss.problem}`, host),
                                generateSingleIssueUrlsCsv(
                                  iss.id,
                                  iss.problem,
                                  iss.affectedUrls.map((u) => ({ url: u.url, detail: u.evidence }))
                                )
                              )
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold cursor-pointer"
                          >
                            <Download className="w-3.5 h-3.5" />
                            Export CSV
                          </button>
                        )}
                      </div>
                    </div>

                    {isOpen && (
                      <div className="px-6 pb-4 pt-3 bg-slate-50 border-t border-slate-100 space-y-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-bold text-slate-700">
                            Affected URLs ({iss.affectedUrls.length})
                          </span>
                          {iss.affectedUrls.length > 0 && (
                            <button
                              type="button"
                              onClick={() => {
                                navigator.clipboard.writeText(urls.join("\n"));
                                setCopiedId(iss.id);
                                setTimeout(() => setCopiedId(null), 2000);
                              }}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 font-bold text-slate-700 cursor-pointer"
                            >
                              {copiedId === iss.id ? <Check className="w-3 h-3 text-emerald-600" /> : <Copy className="w-3 h-3" />}
                              {copiedId === iss.id ? "Copied All URLs" : "Copy All URLs"}
                            </button>
                          )}
                        </div>

                        {iss.affectedUrls.length === 0 ? (
                          <div className="text-slate-400">No affected URLs detected on crawled pages.</div>
                        ) : (
                          (() => {
                            const visibleLimit = urlLimits[iss.id] || URL_PAGE_SIZE;
                            const visibleHits = iss.affectedUrls.slice(0, visibleLimit);
                            const remaining = iss.affectedUrls.length - visibleHits.length;
                            return (
                              <div className="space-y-2">
                                <div className="max-h-64 overflow-y-auto rounded-xl border border-slate-200 bg-white divide-y divide-slate-100">
                                  {visibleHits.map((hit) => (
                                    <div key={hit.url} className="px-3 py-2 flex items-center justify-between gap-3">
                                      <div className="min-w-0">
                                        <a
                                          href={hit.url}
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className="font-medium text-indigo-700 hover:underline truncate block"
                                        >
                                          {hit.url}
                                        </a>
                                        <div className="text-[11px] text-slate-500 truncate">{hit.evidence}</div>
                                      </div>
                                      <a
                                        href={hit.url}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="text-slate-400 hover:text-indigo-600 shrink-0"
                                        aria-label={`Open ${hit.url}`}
                                      >
                                        <ExternalLink className="w-3.5 h-3.5" />
                                      </a>
                                    </div>
                                  ))}
                                </div>
                                {remaining > 0 && (
                                  <div className="flex items-center justify-between text-[11px] text-slate-500 px-1">
                                    <span>
                                      Showing {visibleHits.length} of {iss.affectedUrls.length} URLs
                                    </span>
                                    <div className="flex items-center gap-2">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setUrlLimits((prev) => ({
                                            ...prev,
                                            [iss.id]: (prev[iss.id] || URL_PAGE_SIZE) + URL_PAGE_SIZE,
                                          }))
                                        }
                                        className="font-bold text-indigo-600 hover:underline cursor-pointer"
                                      >
                                        Show {Math.min(URL_PAGE_SIZE, remaining)} more
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() =>
                                          setUrlLimits((prev) => ({
                                            ...prev,
                                            [iss.id]: iss.affectedUrls.length,
                                          }))
                                        }
                                        className="font-bold text-slate-600 hover:underline cursor-pointer"
                                      >
                                        Show all
                                      </button>
                                    </div>
                                  </div>
                                )}
                              </div>
                            );
                          })()
                        )}
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>
        </div>
      )}
    </div>
  );
}
