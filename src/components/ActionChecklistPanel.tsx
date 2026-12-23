import { useState, useMemo, useEffect } from "react";
import {
  ClipboardList,
  FileSpreadsheet,
  Search,
  ChevronDown,
  ChevronRight,
  Copy,
  Check,
  ExternalLink,
  Download,
  AlertCircle,
  AlertTriangle,
  Info,
  Plus,
  X,
  Tag,
} from "lucide-react";
import {
  downloadCsv,
  downloadMultiTabWorkbook,
  buildIssueCsvFilename,
  generateSingleIssueUrlsCsv,
  type WorkbookSheet,
} from "@/lib/csv";
import {
  ACTION_GROUPS,
  ACTION_OWNERS,
  buildGeneralizedActionChecklist,
  type ActionAuditPageInput,
  type ActionGroup,
  type ActionOwner,
  type ActionPriority,
} from "@/lib/actionChecklist";

interface ActionChecklistPanelProps {
  pages: ActionAuditPageInput[];
  baseUrl: string;
}

function getHostname(url: string): string {
  try {
    return new URL(url).hostname || "site";
  } catch {
    return "site";
  }
}

export function ActionChecklistPanel({ pages, baseUrl }: ActionChecklistPanelProps) {
  const host = useMemo(() => getHostname(baseUrl), [baseUrl]);
  const storageKey = `audit-watchlist-${host}`;

  const [groupFilter, setGroupFilter] = useState<"All" | ActionGroup>("All");
  const [priorityFilter, setPriorityFilter] = useState<"All" | ActionPriority>("All");
  const [ownerFilter, setOwnerFilter] = useState<"All" | ActionOwner>("All");
  const [onlyWithHits, setOnlyWithHits] = useState(true);
  const [searchQuery, setSearchQuery] = useState("");
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [urlLimits, setUrlLimits] = useState<Record<string, number>>({});
  const URL_PAGE_SIZE = 50;

  // Per-domain custom brand / copy watchlist persisted in localStorage
  const [watchTerms, setWatchTerms] = useState<string[]>(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Array.isArray(parsed)) return parsed.map(String).filter(Boolean);
      }
    } catch {
      // ignore storage errors
    }
    return [];
  });
  const [watchInput, setWatchInput] = useState("");
  const [showWatchlist, setShowWatchlist] = useState(false);

  useEffect(() => {
    try {
      const saved = localStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved);
        setWatchTerms(Array.isArray(parsed) ? parsed.map(String).filter(Boolean) : []);
      } else {
        setWatchTerms([]);
      }
    } catch {
      setWatchTerms([]);
    }
  }, [storageKey]);

  const persistWatchTerms = (next: string[]) => {
    setWatchTerms(next);
    try {
      localStorage.setItem(storageKey, JSON.stringify(next));
    } catch {
      // ignore
    }
  };

  const handleAddWatchTerms = (e: React.FormEvent) => {
    e.preventDefault();
    const parts = watchInput
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    if (parts.length === 0) return;
    const merged = Array.from(new Set([...watchTerms, ...parts]));
    persistWatchTerms(merged);
    setWatchInput("");
  };

  const handleRemoveWatchTerm = (term: string) => {
    persistWatchTerms(watchTerms.filter((t) => t !== term));
  };

  const allIssues = useMemo(
    () => buildGeneralizedActionChecklist(pages, watchTerms),
    [pages, watchTerms]
  );

  const filteredIssues = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return allIssues.filter((iss) => {
      if (onlyWithHits && iss.affectedUrls.length === 0) return false;
      if (groupFilter !== "All" && iss.listGroup !== groupFilter) return false;
      if (priorityFilter !== "All" && iss.priority !== priorityFilter) return false;
      if (ownerFilter !== "All" && iss.owner !== ownerFilter) return false;
      if (q) {
        const hay = `${iss.listGroup} ${iss.problem} ${iss.whatToDo} ${iss.owner} ${iss.affectedUrls
          .map((u) => `${u.url} ${u.evidence}`)
          .join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [allIssues, groupFilter, priorityFilter, ownerFilter, onlyWithHits, searchQuery]);

  const activeCount = allIssues.filter((i) => i.affectedUrls.length > 0).length;
  const seriousCount = allIssues.filter((i) => i.priority === "Serious" && i.affectedUrls.length > 0).length;
  const nextCount = allIssues.filter((i) => i.priority === "Next" && i.affectedUrls.length > 0).length;
  const smallCount = allIssues.filter((i) => i.priority === "Small" && i.affectedUrls.length > 0).length;

  const handleExportMultiTab = () => {
    const withUrls = filteredIssues.filter((i) => i.affectedUrls.length > 0);
    if (withUrls.length === 0) return;

    const sheets: WorkbookSheet[] = [
      {
        name: "Issues Summary",
        headers: ["#", "List", "Priority", "Problem", "What To Do", "Owner", "Affected URLs"],
        rows: withUrls.map((iss, idx) => [
          idx + 1,
          iss.listGroup,
          iss.priority,
          iss.problem,
          iss.whatToDo,
          iss.owner,
          iss.affectedUrls.length,
        ]),
      },
      ...withUrls.map((iss) => ({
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

    downloadMultiTabWorkbook(`${host}-action-checklist.xlsx`, sheets);
  };

  return (
    <div className="space-y-4">
      {/* Header Banner */}
      <div className="p-4 sm:p-5 rounded-2xl bg-gradient-to-r from-indigo-50 via-white to-violet-50 border border-indigo-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-xl bg-indigo-600 text-white flex items-center justify-center shrink-0">
            <ClipboardList className="w-4.5 h-4.5" />
          </div>
          <div>
            <h3 className="text-sm font-extrabold text-slate-900">
              Generalized Action Checklist
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              Prioritized fixes across Technical, Links, Lost Pages, Sitemap, Conversion &amp; UX, and Brand Hygiene — with evidence under every URL.
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => setShowWatchlist((prev) => !prev)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-indigo-200 bg-white hover:bg-indigo-50 text-indigo-700 text-xs font-bold cursor-pointer"
          >
            <Tag className="w-3.5 h-3.5" />
            Brand Watchlist{watchTerms.length > 0 ? ` (${watchTerms.length})` : ""}
          </button>

          <button
            type="button"
            onClick={handleExportMultiTab}
            disabled={filteredIssues.every((i) => i.affectedUrls.length === 0)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
          >
            <FileSpreadsheet className="w-4 h-4" />
            Export All Issues (.xlsx)
          </button>
        </div>
      </div>

      {/* Collapsible Custom Brand / Copy Watchlist */}
      {showWatchlist && (
        <div className="p-4 rounded-2xl bg-white border border-indigo-200 shadow-xs space-y-3">
          <div>
            <div className="text-xs font-bold text-slate-800">
              Custom Brand &amp; Copy Watchlist ({host})
            </div>
            <p className="text-[11px] text-slate-500 mt-0.5">
              Add comma-separated phrases to scan across titles, descriptions, headings, CTAs, schema, and issue details (e.g. deprecated plan names, old prices, former brand names, or disallowed claims). Saved locally for this domain.
            </p>
          </div>

          <form onSubmit={handleAddWatchTerms} className="flex flex-col sm:flex-row gap-2">
            <input
              type="text"
              value={watchInput}
              onChange={(e) => setWatchInput(e.target.value)}
              placeholder="e.g. free forever, $9/mo, old brand name, HIPAA certified"
              className="flex-1 px-3 py-2 rounded-xl border border-slate-200 bg-slate-50 focus:bg-white text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-1 px-4 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              Add Rules
            </button>
          </form>

          {watchTerms.length > 0 && (
            <div className="flex flex-wrap gap-1.5">
              {watchTerms.map((term) => (
                <span
                  key={term}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-indigo-50 text-indigo-700 text-xs font-semibold border border-indigo-100"
                >
                  {term}
                  <button
                    type="button"
                    onClick={() => handleRemoveWatchTerm(term)}
                    aria-label={`Remove ${term}`}
                    className="text-indigo-400 hover:text-rose-600 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
              <button
                type="button"
                onClick={() => persistWatchTerms([])}
                className="text-[11px] font-semibold text-slate-400 hover:text-rose-600 px-2 py-1 cursor-pointer"
              >
                Clear all
              </button>
            </div>
          )}
        </div>
      )}

      {/* Summary KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs">
          <div className="text-[11px] font-bold uppercase text-slate-400">Pages Audited</div>
          <div className="text-2xl font-black text-slate-800 mt-1">{pages.length}</div>
          <div className="text-[11px] text-slate-400 truncate">{host}</div>
        </div>
        <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs">
          <div className="text-[11px] font-bold uppercase text-slate-400">Active Issues</div>
          <div className="text-2xl font-black text-indigo-700 mt-1">{activeCount}</div>
          <div className="text-[11px] text-slate-400">of {allIssues.length} checks</div>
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

      {/* Filters Toolbar */}
      <div className="p-4 rounded-2xl bg-white border border-slate-200 shadow-xs space-y-3">
        <div className="flex flex-wrap gap-1.5">
          {ACTION_GROUPS.map((g) => (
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
            onChange={(e) => setPriorityFilter(e.target.value as "All" | ActionPriority)}
            aria-label="Filter by priority"
            className="px-3 py-2 text-xs font-bold rounded-xl border border-slate-200 bg-slate-50 text-slate-700"
          >
            <option value="All">All Priorities</option>
            <option value="Serious">Serious Only</option>
            <option value="Next">Next Only</option>
            <option value="Small">Small Only</option>
          </select>

          <select
            value={ownerFilter}
            onChange={(e) => setOwnerFilter(e.target.value as "All" | ActionOwner)}
            aria-label="Filter by owner"
            className="px-3 py-2 text-xs font-bold rounded-xl border border-slate-200 bg-slate-50 text-slate-700"
          >
            {ACTION_OWNERS.map((owner) => (
              <option key={owner} value={owner}>
                {owner === "All" ? "All Owners" : owner}
              </option>
            ))}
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

      {/* Expandable Issues List */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-xs divide-y divide-slate-100 overflow-hidden">
        {filteredIssues.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-400">
            No matching issues found. Uncheck &ldquo;Only issues with affected URLs&rdquo; to inspect passing checks too.
          </div>
        ) : (
          filteredIssues.map((iss) => {
            const isOpen = expandedId === iss.id;
            const urls = iss.affectedUrls.map((u) => u.url);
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
                        {iss.isCustomWatchlist && (
                          <span className="px-2 py-0.5 rounded-md bg-violet-100 text-[10px] font-bold text-violet-800">
                            Watchlist
                          </span>
                        )}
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
                          {copiedId === iss.id ? (
                            <Check className="w-3 h-3 text-emerald-600" />
                          ) : (
                            <Copy className="w-3 h-3" />
                          )}
                          {copiedId === iss.id ? "Copied All URLs" : "Copy All URLs"}
                        </button>
                      )}
                    </div>

                    {iss.affectedUrls.length === 0 ? (
                      <div className="text-slate-400">No affected URLs detected on audited pages.</div>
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
  );
}
