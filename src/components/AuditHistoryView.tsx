import { useMemo, useState } from "react";
import {
  Search,
  Globe,
  FileSearch,
  List,
  FlaskConical,
  Trash2,
  ExternalLink,
  RefreshCw,
  Filter,
  X,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Loader2,
  ArrowUpDown,
  Layers,
} from "lucide-react";
import { scoreColor, type AuditRow } from "@/types";
import { ConfirmDialog } from "@/components/ConfirmDialog";

interface AuditHistoryViewProps {
  audits: AuditRow[];
  loading: boolean;
  selectedId: string | null;
  onSelect: (audit: AuditRow, domainAudits?: AuditRow[]) => void;
  onDelete: (id: string) => Promise<void> | void;
  onDeleteMany: (ids: string[]) => Promise<void> | void;
  onRefresh: () => void;
}

type TypeFilter = "all" | "single" | "crawl" | "multiple" | "staging";
type ScoreBand = "all" | "healthy" | "fair" | "critical";
type StatusFilter = "all" | "completed" | "running" | "failed";
type SortBy = "newest" | "oldest" | "score_desc" | "score_asc" | "domain_asc";

const TYPE_OPTIONS: {
  key: TypeFilter;
  label: string;
  icon: typeof Globe;
  badgeClass: string;
}[] = [
  { key: "all", label: "All Types", icon: Layers, badgeClass: "bg-slate-100 text-slate-700" },
  { key: "single", label: "Single", icon: Globe, badgeClass: "bg-blue-50 text-blue-700 border border-blue-200/60" },
  { key: "crawl", label: "Site Crawl", icon: FileSearch, badgeClass: "bg-emerald-50 text-emerald-700 border border-emerald-200/60" },
  { key: "multiple", label: "Multiple", icon: List, badgeClass: "bg-violet-50 text-violet-700 border border-violet-200/60" },
  { key: "staging", label: "Staging", icon: FlaskConical, badgeClass: "bg-amber-50 text-amber-700 border border-amber-200/60" },
];

function getDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

function getPath(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname === "/" ? "/" : u.pathname + u.search;
  } catch {
    return "";
  }
}

function formatDate(iso: string): string {
  const d = new Date(iso);
  return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

interface DisplayRow {
  id: string;
  primary: AuditRow;
  domainAudits?: AuditRow[];
  ids: string[];
  domain: string;
  path: string;
  type: string;
  score: number | null;
  status: string;
  createdAt: string;
  pageCount: number;
}

export function AuditHistoryView({
  audits,
  loading,
  selectedId,
  onSelect,
  onDelete,
  onDeleteMany,
  onRefresh,
}: AuditHistoryViewProps) {
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<TypeFilter>("all");
  const [confirmState, setConfirmState] = useState<{
    message: string;
    onConfirm: () => Promise<void> | void;
  } | null>(null);
  const [scoreBand, setScoreBand] = useState<ScoreBand>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("all");
  const [sortBy, setSortBy] = useState<SortBy>("newest");
  const [groupCrawls, setGroupCrawls] = useState(true);
  const [checkedIds, setCheckedIds] = useState<Set<string>>(new Set());
  const [deleting, setDeleting] = useState(false);
  const [visibleLimit, setVisibleLimit] = useState(25);

  // KPI metrics
  const metrics = useMemo(() => {
    const completed = audits.filter((a) => a.status === "completed" && a.score !== null);
    const avgScore =
      completed.length > 0
        ? Math.round(completed.reduce((sum, a) => sum + (a.score || 0), 0) / completed.length)
        : 0;
    const healthy = completed.filter((a) => (a.score || 0) >= 80).length;
    const critical = completed.filter((a) => (a.score || 0) < 60).length;
    const uniqueDomains = new Set(audits.map((a) => getDomain(a.url))).size;
    return { total: audits.length, avgScore, healthy, critical, uniqueDomains };
  }, [audits]);

  // Build normalized rows (optionally grouping crawl/staging by domain)
  const displayRows = useMemo<DisplayRow[]>(() => {
    const rows: DisplayRow[] = [];
    const domainBuckets = new Map<string, AuditRow[]>();

    for (const a of audits) {
      const t = a.audit_type || "single";
      if (groupCrawls && (t === "crawl" || t === "staging")) {
        const key = `${t}::${getDomain(a.url)}`;
        const arr = domainBuckets.get(key) || [];
        arr.push(a);
        domainBuckets.set(key, arr);
      } else {
        rows.push({
          id: a.id,
          primary: a,
          ids: [a.id],
          domain: getDomain(a.url),
          path: getPath(a.url),
          type: t,
          score: a.score,
          status: a.status,
          createdAt: a.created_at,
          pageCount: 1,
        });
      }
    }

    for (const [, bucket] of domainBuckets.entries()) {
      const latest = bucket[0];
      const scored = bucket.filter((b) => b.score !== null);
      const avgScore =
        scored.length > 0
          ? Math.round(scored.reduce((s, b) => s + (b.score || 0), 0) / scored.length)
          : latest.score;
      const anyRunning = bucket.some((b) => b.status === "running" || b.status === "pending");
      const allFailed = bucket.every((b) => b.status === "failed");

      rows.push({
        id: latest.id,
        primary: latest,
        domainAudits: bucket,
        ids: bucket.map((b) => b.id),
        domain: getDomain(latest.url),
        path: `${bucket.length} ${bucket.length === 1 ? "page" : "pages"} crawled`,
        type: latest.audit_type || "crawl",
        score: avgScore,
        status: anyRunning ? "running" : allFailed ? "failed" : latest.status,
        createdAt: latest.created_at,
        pageCount: bucket.length,
      });
    }

    return rows;
  }, [audits, groupCrawls]);

  // Type counts for filter pills
  const typeCounts = useMemo(() => {
    const counts: Record<TypeFilter, number> = {
      all: displayRows.length,
      single: 0,
      crawl: 0,
      multiple: 0,
      staging: 0,
    };
    for (const r of displayRows) {
      if (r.type in counts) {
        counts[r.type as TypeFilter] += 1;
      }
    }
    return counts;
  }, [displayRows]);

  // Filtered & sorted rows
  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = displayRows.filter((row) => {
      if (typeFilter !== "all" && row.type !== typeFilter) return false;

      if (statusFilter !== "all") {
        if (statusFilter === "running" && row.status !== "running" && row.status !== "pending") return false;
        if (statusFilter !== "running" && row.status !== statusFilter) return false;
      }

      if (scoreBand !== "all") {
        if (row.score === null) return false;
        if (scoreBand === "healthy" && row.score < 80) return false;
        if (scoreBand === "fair" && (row.score < 50 || row.score >= 80)) return false;
        if (scoreBand === "critical" && row.score >= 50) return false;
      }

      if (q) {
        const hay = `${row.domain} ${row.primary.url} ${row.primary.title || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }

      return true;
    });

    list.sort((a, b) => {
      switch (sortBy) {
        case "oldest":
          return new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime();
        case "score_desc":
          return (b.score ?? -1) - (a.score ?? -1);
        case "score_asc":
          return (a.score ?? 999) - (b.score ?? 999);
        case "domain_asc":
          return a.domain.localeCompare(b.domain);
        case "newest":
        default:
          return new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime();
      }
    });

    return list;
  }, [displayRows, typeFilter, statusFilter, scoreBand, search, sortBy]);

  const visibleRows = filteredRows.slice(0, visibleLimit);
  const hasActiveFilters =
    search.trim() !== "" || typeFilter !== "all" || scoreBand !== "all" || statusFilter !== "all";

  const resetFilters = () => {
    setSearch("");
    setTypeFilter("all");
    setScoreBand("all");
    setStatusFilter("all");
  };

  const toggleRowCheck = (ids: string[]) => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      const allIn = ids.every((id) => next.has(id));
      if (allIn) ids.forEach((id) => next.delete(id));
      else ids.forEach((id) => next.add(id));
      return next;
    });
  };

  const allVisibleChecked =
    visibleRows.length > 0 && visibleRows.every((r) => r.ids.every((id) => checkedIds.has(id)));

  const toggleAllVisible = () => {
    setCheckedIds((prev) => {
      const next = new Set(prev);
      if (allVisibleChecked) {
        visibleRows.forEach((r) => r.ids.forEach((id) => next.delete(id)));
      } else {
        visibleRows.forEach((r) => r.ids.forEach((id) => next.add(id)));
      }
      return next;
    });
  };

  const handleBulkDelete = () => {
    const ids = Array.from(checkedIds);
    if (ids.length === 0) return;
    setConfirmState({
      message: `Permanently delete ${ids.length} selected audit record(s)? This cannot be undone.`,
      onConfirm: async () => {
        setDeleting(true);
        try {
          await onDeleteMany(ids);
          setCheckedIds(new Set());
        } finally {
          setDeleting(false);
          setConfirmState(null);
        }
      },
    });
  };

  return (
    <div className="space-y-5">
      {/* KPI Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white rounded-2xl border border-slate-200/90 p-4 shadow-2xs">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
            Total Audits
          </p>
          <div className="mt-1.5 flex items-baseline justify-between">
            <span className="text-2xl font-extrabold text-slate-900 tabular-nums">
              {metrics.total}
            </span>
            <span className="text-[11px] font-semibold text-slate-500">
              {metrics.uniqueDomains} domains
            </span>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/90 p-4 shadow-2xs">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
            Avg Health Score
          </p>
          <div className="mt-1.5 flex items-baseline justify-between">
            <span className={`text-2xl font-extrabold tabular-nums ${scoreColor(metrics.avgScore)}`}>
              {metrics.avgScore}
              <span className="text-xs font-semibold text-slate-400">/100</span>
            </span>
            <span className="text-[11px] font-semibold text-slate-500">Completed</span>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/90 p-4 shadow-2xs">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
            Healthy (80+)
          </p>
          <div className="mt-1.5 flex items-baseline justify-between">
            <span className="text-2xl font-extrabold text-emerald-600 tabular-nums">
              {metrics.healthy}
            </span>
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-emerald-700 bg-emerald-50 px-2 py-0.5 rounded-full">
              <CheckCircle2 className="w-3 h-3" /> Passing
            </span>
          </div>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/90 p-4 shadow-2xs">
          <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">
            Needs Attention (&lt;60)
          </p>
          <div className="mt-1.5 flex items-baseline justify-between">
            <span className="text-2xl font-extrabold text-rose-600 tabular-nums">
              {metrics.critical}
            </span>
            <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-rose-700 bg-rose-50 px-2 py-0.5 rounded-full">
              <AlertTriangle className="w-3 h-3" /> Actionable
            </span>
          </div>
        </div>
      </div>

      {/* CRM Filter & Control Card */}
      <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs overflow-hidden">
        <div className="p-4 border-b border-slate-100 space-y-3.5">
          {/* Top row: Search + Dropdown Filters + Actions */}
          <div className="flex flex-col md:flex-row md:items-center gap-3">
            {/* Search Input */}
            <div className="relative flex-1 min-w-0">
              <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search by domain, URL, or page title..."
                className="w-full pl-10 pr-9 py-2 rounded-xl border border-slate-200 bg-slate-50/60 focus:bg-white text-xs font-medium text-slate-800 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-teal-500/20 focus:border-teal-500 transition"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch("")}
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 rounded-md text-slate-400 hover:text-slate-700 cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>

            {/* Filter Selects */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-xs">
                <Filter className="w-3.5 h-3.5 text-slate-400" />
                <select
                  value={scoreBand}
                  onChange={(e) => setScoreBand(e.target.value as ScoreBand)}
                  className="bg-transparent text-xs font-semibold text-slate-700 focus:outline-none cursor-pointer"
                >
                  <option value="all">All Scores</option>
                  <option value="healthy">Healthy (80+)</option>
                  <option value="fair">Fair (50–79)</option>
                  <option value="critical">Critical (&lt;50)</option>
                </select>
              </div>

              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
                className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 focus:outline-none cursor-pointer"
              >
                <option value="all">All Status</option>
                <option value="completed">Completed</option>
                <option value="running">Running</option>
                <option value="failed">Failed</option>
              </select>

              <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-xs">
                <ArrowUpDown className="w-3.5 h-3.5 text-slate-400" />
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as SortBy)}
                  className="bg-transparent text-xs font-semibold text-slate-700 focus:outline-none cursor-pointer"
                >
                  <option value="newest">Newest First</option>
                  <option value="oldest">Oldest First</option>
                  <option value="score_desc">Score: High → Low</option>
                  <option value="score_asc">Score: Low → High</option>
                  <option value="domain_asc">Domain A → Z</option>
                </select>
              </div>

              <button
                type="button"
                onClick={onRefresh}
                className="p-2 rounded-xl border border-slate-200 bg-white text-slate-500 hover:text-slate-900 hover:bg-slate-50 transition cursor-pointer"
                title="Refresh audits"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
              </button>
            </div>
          </div>

          {/* Bottom row: Type Filter Chips + Group Toggle + Bulk Bar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-1.5">
              {TYPE_OPTIONS.map((opt) => {
                const Icon = opt.icon;
                const active = typeFilter === opt.key;
                const count = typeCounts[opt.key];
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onClick={() => setTypeFilter(opt.key)}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold transition cursor-pointer ${
                      active
                        ? "bg-slate-900 text-white shadow-2xs"
                        : "bg-slate-100/80 text-slate-600 hover:bg-slate-200/70 hover:text-slate-900"
                    }`}
                  >
                    <Icon className="w-3.5 h-3.5" />
                    <span>{opt.label}</span>
                    <span
                      className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold tabular-nums ${
                        active ? "bg-white/20 text-white" : "bg-white text-slate-600"
                      }`}
                    >
                      {count}
                    </span>
                  </button>
                );
              })}

              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={resetFilters}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-semibold text-rose-600 hover:bg-rose-50 transition cursor-pointer"
                >
                  <X className="w-3.5 h-3.5" />
                  Clear filters
                </button>
              )}
            </div>

            <div className="flex items-center gap-3">
              <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-600 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={groupCrawls}
                  onChange={(e) => setGroupCrawls(e.target.checked)}
                  className="rounded border-slate-300 text-teal-600 focus:ring-teal-500"
                />
                Group crawls by domain
              </label>

              {checkedIds.size > 0 && (
                <div className="flex items-center gap-2 pl-3 border-l border-slate-200">
                  <span className="text-xs font-bold text-slate-700 tabular-nums">
                    {checkedIds.size} selected
                  </span>
                  <button
                    type="button"
                    disabled={deleting}
                    onClick={handleBulkDelete}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold disabled:opacity-50 transition cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    {deleting ? "Deleting..." : "Delete"}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {/* CRM Data Table */}
        {loading && audits.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-20 text-slate-400">
            <Loader2 className="w-7 h-7 animate-spin text-teal-500 mb-2" />
            <p className="text-xs font-medium">Loading audit records...</p>
          </div>
        ) : filteredRows.length === 0 ? (
          <div className="flex flex-col items-center justify-center py-16 px-4 text-center">
            <div className="w-12 h-12 rounded-2xl bg-slate-100 flex items-center justify-center text-slate-400 mb-3">
              <Search className="w-5 h-5" />
            </div>
            <p className="text-sm font-bold text-slate-700">No matching audits found</p>
            <p className="text-xs text-slate-400 mt-1 max-w-sm">
              {hasActiveFilters
                ? "Try adjusting your search query or clearing active filters."
                : "Run your first website audit in Audit Studio to see records here."}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-slate-50/80 border-b border-slate-200/80 text-[11px] font-bold uppercase tracking-wider text-slate-500">
                  <th className="py-3 pl-4 pr-2 w-10">
                    <input
                      type="checkbox"
                      checked={allVisibleChecked}
                      onChange={toggleAllVisible}
                      className="rounded border-slate-300 text-teal-600 focus:ring-teal-500 cursor-pointer"
                      aria-label="Select all visible audits"
                    />
                  </th>
                  <th className="py-3 px-3">Domain / URL</th>
                  <th className="py-3 px-3">Type</th>
                  <th className="py-3 px-3">Health Score</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-3">Date</th>
                  <th className="py-3 pl-3 pr-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 text-xs">
                {visibleRows.map((row) => {
                  const isRowChecked = row.ids.every((id) => checkedIds.has(id));
                  const isSelected = row.ids.includes(selectedId || "");
                  const typeMeta =
                    TYPE_OPTIONS.find((t) => t.key === row.type) || TYPE_OPTIONS[1];
                  const TypeIcon = typeMeta.icon;

                  return (
                    <tr
                      key={row.id}
                      onClick={() => onSelect(row.primary, row.domainAudits)}
                      className={`group transition-colors cursor-pointer ${
                        isSelected
                          ? "bg-teal-50/60"
                          : "hover:bg-slate-50/90"
                      }`}
                    >
                      <td
                        className="py-3.5 pl-4 pr-2"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <input
                          type="checkbox"
                          checked={isRowChecked}
                          onChange={() => toggleRowCheck(row.ids)}
                          className="rounded border-slate-300 text-teal-600 focus:ring-teal-500 cursor-pointer"
                        />
                      </td>

                      <td className="py-3.5 px-3 max-w-[340px]">
                        <div className="flex items-center gap-2.5 min-w-0">
                          <div className="w-8 h-8 rounded-lg bg-slate-100 border border-slate-200/70 flex items-center justify-center text-slate-500 font-bold text-xs flex-shrink-0">
                            {row.domain.charAt(0).toUpperCase()}
                          </div>
                          <div className="min-w-0">
                            <p className="font-bold text-slate-900 truncate group-hover:text-teal-700 transition-colors">
                              {row.domain}
                            </p>
                            <p className="text-[11px] text-slate-400 truncate font-mono">
                              {row.primary.title || row.path}
                            </p>
                          </div>
                        </div>
                      </td>

                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <span
                          className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-[11px] font-bold ${typeMeta.badgeClass}`}
                        >
                          <TypeIcon className="w-3 h-3" />
                          <span>{typeMeta.label}</span>
                          {row.pageCount > 1 && (
                            <span className="ml-0.5 px-1.5 py-0.2 rounded-full bg-white/80 text-[10px] tabular-nums">
                              {row.pageCount}
                            </span>
                          )}
                        </span>
                      </td>

                      <td className="py-3.5 px-3 whitespace-nowrap">
                        {row.score !== null ? (
                          <div className="flex items-center gap-2.5">
                            <span className={`font-extrabold text-sm tabular-nums ${scoreColor(row.score)}`}>
                              {row.score}
                            </span>
                            <div className="w-16 h-1.5 rounded-full bg-slate-100 overflow-hidden hidden sm:block">
                              <div
                                className={`h-full rounded-full ${
                                  row.score >= 80
                                    ? "bg-emerald-500"
                                    : row.score >= 50
                                    ? "bg-amber-500"
                                    : "bg-rose-500"
                                }`}
                                style={{ width: `${Math.min(100, Math.max(0, row.score))}%` }}
                              />
                            </div>
                          </div>
                        ) : (
                          <span className="text-slate-400 font-medium">—</span>
                        )}
                      </td>

                      <td className="py-3.5 px-3 whitespace-nowrap">
                        {row.status === "completed" ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200/60">
                            <CheckCircle2 className="w-3 h-3" />
                            Completed
                          </span>
                        ) : row.status === "running" || row.status === "pending" ? (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-amber-50 text-amber-700 border border-amber-200/60">
                            <Loader2 className="w-3 h-3 animate-spin" />
                            Running
                          </span>
                        ) : (
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-rose-50 text-rose-700 border border-rose-200/60">
                            <XCircle className="w-3 h-3" />
                            Failed
                          </span>
                        )}
                      </td>

                      <td className="py-3.5 px-3 whitespace-nowrap">
                        <p className="font-semibold text-slate-700">{formatDate(row.createdAt)}</p>
                        <p className="text-[11px] text-slate-400">{formatTime(row.createdAt)}</p>
                      </td>

                      <td
                        className="py-3.5 pl-3 pr-4 text-right whitespace-nowrap"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => onSelect(row.primary, row.domainAudits)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold text-teal-700 bg-teal-50 hover:bg-teal-100 transition cursor-pointer"
                          >
                            <span>Open</span>
                            <ExternalLink className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmState({
                                message:
                                  row.ids.length > 1
                                    ? `Permanently delete all ${row.ids.length} pages for ${row.domain}?`
                                    : `Permanently delete audit for ${row.domain}?`,
                                onConfirm: async () => {
                                  setDeleting(true);
                                  try {
                                    if (row.ids.length > 1) await onDeleteMany(row.ids);
                                    else await onDelete(row.primary.id);
                                  } finally {
                                    setDeleting(false);
                                    setConfirmState(null);
                                  }
                                },
                              });
                            }}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition cursor-pointer"
                            title="Delete"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {/* Footer Pagination */}
        {filteredRows.length > visibleLimit && (
          <div className="p-3.5 border-t border-slate-100 bg-slate-50/50 flex items-center justify-between text-xs text-slate-500">
            <span>
              Showing <strong className="text-slate-800">{visibleRows.length}</strong> of{" "}
              <strong className="text-slate-800">{filteredRows.length}</strong> records
            </span>
            <button
              type="button"
              onClick={() => setVisibleLimit((v) => v + 25)}
              className="px-3.5 py-1.5 rounded-xl bg-white border border-slate-200 font-bold text-slate-700 hover:bg-slate-50 transition cursor-pointer"
            >
              Load 25 more
            </button>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={Boolean(confirmState)}
        message={confirmState?.message || ""}
        busy={deleting}
        onConfirm={() => confirmState?.onConfirm()}
        onCancel={() => {
          if (!deleting) setConfirmState(null);
        }}
      />
    </div>
  );
}
