import { useState, useMemo, useEffect } from "react";
import {
  Sparkles,
  AlertTriangle,
  Layers,
  Link2,
  Boxes,
  Gauge,
  FileEdit,
  ListChecks,
  FileText,
  ClipboardList,
  Lock,
} from "lucide-react";
import { assertCanExport, useExportAccess } from "@/lib/exportAccess";
import { Checklist } from "@/components/Checklist";
import { SocialPreviewCard } from "@/components/SocialPreviewCard";
import { FileViewer } from "@/components/FileViewer";
import { KeywordPanel } from "@/components/KeywordPanel";
import { PageSpeedPanel } from "@/components/PageSpeedPanel";
import { UpdatedContentPanel } from "@/components/UpdatedContentPanel";
import { GooglePropertiesPanel } from "@/components/GooglePropertiesPanel";
import { InternalLinkStatusPanel } from "@/components/InternalLinkStatusPanel";
import { type AuditResult, type CustomAuditData } from "@/types";
import { SendToOutreachModal } from "@/components/SendToOutreachModal";
import { ClientAuditReport } from "@/components/ClientAuditReport";
import { ActionChecklistPanel } from "@/components/ActionChecklistPanel";
import {
  SuiteSwitcher,
  getStoredAuditSuite,
  setStoredAuditSuite,
  type AuditSuite,
} from "@/components/SuiteSwitcher";
import { ScreamingFrogExplorer } from "@/components/crawl/ScreamingFrogExplorer";
import { AhrefsSiteAuditView } from "@/components/ahrefs/AhrefsSiteAuditView";
import type { CrawlPageResult } from "@/types";

// SEMrush Extended Suite
import {
  buildSemrushPillars,
  getTopBottlenecks,
  type SemrushPillarId,
  type SemrushBottleneck,
} from "@/components/semrush/semrushTypes";
import { SemrushHeader } from "@/components/semrush/SemrushHeader";
import { SemrushOverview } from "@/components/semrush/SemrushOverview";
import { SemrushIssuesTable } from "@/components/semrush/SemrushIssuesTable";
import { SemrushThematicReports } from "@/components/semrush/SemrushThematicReports";
import { SemrushArchitecturePanel } from "@/components/semrush/SemrushArchitecturePanel";
import { SemrushSchemaInspector } from "@/components/semrush/SemrushSchemaInspector";
import { SemrushFixModal } from "@/components/semrush/SemrushFixModal";

interface ResultsViewProps {
  result: AuditResult;
  url: string;
  auditId?: string;
  selectedSuites?: AuditSuite[];
  onDelete?: () => void;
  onCreateSiteDashboard?: (url: string, title?: string | null) => void;
}

type SemrushTab =
  | "overview"
  | "client-report"
  | "issues"
  | "thematic"
  | "architecture"
  | "schema"
  | "performance"
  | "content"
  | "checklist"
  | "action-checklist"
  | "files"
  | "custom-audit";

interface TabMeta {
  id: SemrushTab;
  label: string;
  icon: typeof Sparkles;
  badge?: (res: AuditResult) => string | number | null;
}

const SEMRUSH_TABS: TabMeta[] = [
  { id: "overview", label: "Overview", icon: Sparkles },
  { id: "client-report", label: "Client Audit Report", icon: FileText },
  {
    id: "issues",
    label: "Issues & Inlinks",
    icon: AlertTriangle,
    badge: (res) =>
      (res.checks || []).filter((c) => c.status === "fail" || c.status === "warn").length || null,
  },
  { id: "thematic", label: "Thematic Reports", icon: Layers },
  { id: "architecture", label: "Site Architecture & Links", icon: Link2 },
  { id: "schema", label: "Structured Data & SERP", icon: Boxes },
  { id: "performance", label: "Core Web Vitals & Speed", icon: Gauge },
  { id: "content", label: "Content & Keywords", icon: FileEdit },
  { id: "checklist", label: "Remediation Checklist", icon: ListChecks },
  { id: "action-checklist", label: "Action Checklist", icon: ClipboardList },
  { id: "files", label: "Crawler Files", icon: FileText },
  { id: "custom-audit", label: "Custom Audit", icon: Layers },
];

export function ResultsView({
  result,
  url,
  auditId,
  selectedSuites,
  onDelete,
  onCreateSiteDashboard,
}: ResultsViewProps) {
  const [activeSuite, setActiveSuite] = useState<AuditSuite>(() => {
    const stored = getStoredAuditSuite();
    if (selectedSuites && selectedSuites.length > 0 && !selectedSuites.includes(stored)) {
      return selectedSuites[0];
    }
    return stored;
  });
  const [tab, setTab] = useState<SemrushTab>("overview");
  const [selectedPillarId, setSelectedPillarId] = useState<SemrushPillarId>("crawlability");
  const [activeFixBottleneck, setActiveFixBottleneck] = useState<SemrushBottleneck | null>(null);

  useEffect(() => {
    if (selectedSuites && selectedSuites.length > 0 && !selectedSuites.includes(activeSuite)) {
      setActiveSuite(selectedSuites[0]);
    }
  }, [selectedSuites, activeSuite]);

  const handleSuiteChange = (next: AuditSuite) => {
    setActiveSuite(next);
    setStoredAuditSuite(next);
  };

  const singlePageCrawl = useMemo<CrawlPageResult[]>(
    () => [
      {
        url: result.url || url,
        status: "completed",
        result,
        error: null,
      },
    ],
    [result, url]
  );

  const activeIssueCount = useMemo(
    () => (result.checks || []).filter((c) => c.status === "fail" || c.status === "warn").length,
    [result.checks]
  );

  // Outreach & Webhook states
  const [showOutreachModal, setShowOutreachModal] = useState(false);

  // Resolved checklist tracker
  const [resolvedIds, setResolvedIds] = useState<Set<string>>(() => {
    if (auditId) {
      try {
        const stored = localStorage.getItem(`audit-tasks-${auditId}`);
        if (stored) return new Set(JSON.parse(stored));
      } catch {
        // ignore
      }
    }
    return new Set();
  });

  useEffect(() => {
    if (auditId) {
      try {
        localStorage.setItem(`audit-tasks-${auditId}`, JSON.stringify([...resolvedIds]));
      } catch {
        // ignore
      }
    }
  }, [resolvedIds, auditId]);

  const handleToggleResolve = (checkId: string) => {
    setResolvedIds((prev) => {
      const next = new Set(prev);
      if (next.has(checkId)) next.delete(checkId);
      else next.add(checkId);
      return next;
    });
  };

  // Derive SEMrush Pillars & Ranked Bottlenecks
  const pillars = useMemo(() => buildSemrushPillars(result), [result]);
  const bottlenecks = useMemo(() => getTopBottlenecks(result, url), [result, url]);

  const handleExportPdf = () => {
    let domain = "Domain";
    try {
      domain = new URL(url).hostname.replace(/^www\./, "").replace(/[^a-z0-9]/gi, "_");
    } catch {
      domain = url.replace(/[^a-z0-9]/gi, "_");
    }
    const originalTitle = document.title;
    document.title = `SEMrush_Technical_Audit_${domain}.pdf`;
    window.print();
    setTimeout(() => {
      document.title = originalTitle;
    }, 1200);
  };

  return (
    <div className="space-y-5 animate-fade-in">
      {/* Industry Suite Switcher: Screaming Frog | Ahrefs | Semrush */}
      <SuiteSwitcher
        activeSuite={activeSuite}
        onChange={handleSuiteChange}
        selectedSuites={selectedSuites}
        urlCount={1}
        issueCount={activeIssueCount}
      />

      {/* SCREAMING FROG SUITE */}
      {activeSuite === "screaming-frog" && (
        <ScreamingFrogExplorer pages={singlePageCrawl} baseUrl={result.url || url} />
      )}

      {/* AHREFS SUITE */}
      {activeSuite === "ahrefs" && (
        <AhrefsSiteAuditView pages={singlePageCrawl} baseUrl={result.url || url} />
      )}

      {/* SEMRUSH SUITE */}
      {activeSuite === "semrush" && (
        <>
      {/* 1. SEMrush Executive Header & Competitive Benchmark */}
      <SemrushHeader
        result={result}
        url={url}
        onExportPdf={handleExportPdf}
        onOpenOutreachModal={() => setShowOutreachModal(true)}
        onCreateSiteDashboard={onCreateSiteDashboard}
        onDelete={onDelete}
      />

      {/* 2. SEMrush Organized Tab Navigation Bar */}
      <div className="flex gap-1.5 overflow-x-auto pb-1.5 border-b border-slate-200 print:hidden scrollbar-none">
        {SEMRUSH_TABS.filter((t) => t.id !== "custom-audit" || Boolean(result.customAudit)).map((t) => {
          const Icon = t.icon;
          const isActive = tab === t.id;
          const badgeVal = t.badge ? t.badge(result) : null;

          return (
            <button
              key={t.id}
              onClick={() => setTab(t.id)}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg text-xs font-semibold transition-colors whitespace-nowrap shrink-0 cursor-pointer border ${
                isActive
                  ? "bg-orange-600 text-white border-orange-600"
                  : "bg-white text-slate-600 border-slate-200 hover:text-slate-900 hover:border-slate-300"
              }`}
            >
              <Icon className={`w-3.5 h-3.5 ${isActive ? "text-white" : "text-slate-400"}`} />
              <span>{t.label}</span>
              {badgeVal !== null && (
                <span
                  className={`text-[11px] font-mono tabular-nums ${
                    isActive ? "text-orange-100" : "text-slate-400"
                  }`}
                >
                  {badgeVal}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* 3. SEMrush Tab Content Area */}
      <div className="min-h-[400px]">
        {/* Client-Ready Report */}
        {tab === "client-report" && (
          <ClientAuditReport
            websiteUrl={url || result.url || ""}
            primaryResult={result}
            prebuiltReport={result.clientReport}
          />
        )}

        {/* Tab 1: Overview */}
        {tab === "overview" && (
          <SemrushOverview
            result={result}
            url={url}
            pillars={pillars}
            bottlenecks={bottlenecks}
            onSelectPillar={(pillarId) => {
              setSelectedPillarId(pillarId);
              setTab("thematic");
            }}
            onOpenFixModal={setActiveFixBottleneck}
            resolvedIds={resolvedIds}
            onToggleResolve={handleToggleResolve}
          />
        )}

        {/* Tab 2: Issues Explorer */}
        {tab === "issues" && (
          <SemrushIssuesTable
            result={result}
            url={url}
            onOpenFixModal={setActiveFixBottleneck}
            resolvedIds={resolvedIds}
            onToggleResolve={handleToggleResolve}
          />
        )}

        {/* Tab 3: Thematic Reports */}
        {tab === "thematic" && (
          <SemrushThematicReports
            pillars={pillars}
            url={url}
            selectedPillarId={selectedPillarId}
            onOpenFixModal={setActiveFixBottleneck}
            resolvedIds={resolvedIds}
            onToggleResolve={handleToggleResolve}
          />
        )}

        {/* Tab 4: Site Architecture & Links */}
        {tab === "architecture" && (
          <div className="space-y-6">
            <SemrushArchitecturePanel
              linkAnalysis={result.linkAnalysis}
              links={result.links}
              pageUrl={url}
            />
            {result.internalLinkStatuses && result.internalLinkStatuses.length > 0 && (
              <InternalLinkStatusPanel links={result.internalLinkStatuses} pageUrl={url || result.url} />
            )}
          </div>
        )}

        {/* Tab 5: Structured Data & SERP */}
        {tab === "schema" && (
          <div className="space-y-6">
            <SemrushSchemaInspector schemas={result.schema} url={url} />
            <SocialPreviewCard preview={result.socialPreview} url={url} />
          </div>
        )}

        {/* Tab 6: Core Web Vitals & Speed */}
        {tab === "performance" && (
          <PageSpeedPanel pageSpeed={result.pageSpeed} />
        )}

        {/* Tab 7: Content & Keywords */}
        {tab === "content" && (
          <div className="space-y-6">
            <KeywordPanel keywords={result.keywords} />
            {result.contentRecommendations && result.contentRecommendations.length > 0 && (
              <UpdatedContentPanel recommendations={result.contentRecommendations} />
            )}
            {result.googleProperties && result.googleProperties.length > 0 && (
              <GooglePropertiesPanel properties={result.googleProperties} />
            )}
          </div>
        )}

        {/* Tab 8: Remediation Checklist */}
        {tab === "checklist" && (
          <Checklist checks={result.checks} auditId={auditId} />
        )}

        {/* Tab 8b: Generalized Action Checklist */}
        {tab === "action-checklist" && (
          <ActionChecklistPanel
            pages={[{ url: result.url || url, result }]}
            baseUrl={result.url || url}
          />
        )}

        {/* Tab 9: Crawler Files */}
        {tab === "files" && (
          <div className="space-y-6">
            <FileViewer
              robotsContent={result.robotsContent}
              sitemapContent={result.sitemapContent}
              sitemapUrl={result.sitemapUrl}
            />
            <HeadersView headers={result.headers} />
          </div>
        )}

        {/* Tab 10: Custom Extraction */}
        {tab === "custom-audit" && result.customAudit && (
          <CustomAuditPanel data={result.customAudit} />
        )}
      </div>
        </>
      )}

      {/* 4. Interactive "Why & How to Fix" Prescription Modal */}
      <SemrushFixModal
        bottleneck={activeFixBottleneck}
        onClose={() => setActiveFixBottleneck(null)}
        isResolved={Boolean(activeFixBottleneck && resolvedIds.has(activeFixBottleneck.check.id))}
        onToggleResolve={handleToggleResolve}
      />

      {/* 5. Send to Outreach Modal */}
      <SendToOutreachModal
        isOpen={showOutreachModal}
        onClose={() => setShowOutreachModal(false)}
        result={result}
        targetUrl={url}
        defaultBusinessName={result.title || undefined}
      />
    </div>
  );
}

function HeadersView({ headers }: { headers?: Record<string, string> }) {
  const entries = Object.entries(headers || {});
  if (entries.length === 0) {
    return <div className="text-center py-12 text-slate-400 text-sm">No HTTP headers returned.</div>;
  }
  return (
    <div className="rounded-2xl border border-slate-200/90 bg-white overflow-hidden shadow-xs">
      <div className="p-4 border-b border-slate-100 bg-slate-50 font-bold text-xs text-slate-700">
        HTTP Response Headers ({entries.length})
      </div>
      <table className="w-full text-xs">
        <tbody className="divide-y divide-slate-100">
          {entries.map(([key, value]) => (
            <tr key={key} className="hover:bg-slate-50">
              <td className="px-4 py-2.5 text-slate-500 font-mono text-xs whitespace-nowrap align-top w-1/3">
                {key}
              </td>
              <td className="px-4 py-2.5 text-slate-800 font-mono text-xs break-all">
                {value}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function CustomAuditPanel({ data }: { data: CustomAuditData }) {
  const { canExport, tooltip: exportTooltip } = useExportAccess();

  const downloadCsv = (filename: string, headers: string[], rows: (string | number | null)[][]) => {
    if (!assertCanExport()) return;
    const escape = (val: string | number | null) => `"${String(val ?? "").replace(/"/g, '""')}"`;
    const csv = [headers, ...rows].map((row) => row.map(escape).join(",")).join("\n");
    const link = document.createElement("a");
    link.href = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
    link.download = filename;
    link.click();
    URL.revokeObjectURL(link.href);
  };

  const section = (
    title: string,
    count: number,
    children: React.ReactNode,
    headers: string[],
    rows: (string | number | null)[][],
    filename: string
  ) => (
    <section className="rounded-2xl border border-slate-200/90 bg-white overflow-hidden shadow-xs">
      <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100 bg-slate-50">
        <h3 className="text-xs font-bold text-slate-700 uppercase tracking-wider">{title}</h3>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => downloadCsv(filename, headers, rows)}
            aria-disabled={!canExport}
            title={!canExport ? exportTooltip : "Download CSV"}
            className={`inline-flex items-center gap-1 text-xs font-bold ${
              canExport ? "text-indigo-600 hover:text-indigo-800 cursor-pointer" : "text-slate-400 cursor-not-allowed"
            }`}
          >
            {!canExport && <Lock className="w-3 h-3" />}
            Export CSV
          </button>
          <span className="text-[10px] font-black text-slate-600 bg-slate-200/80 rounded-full px-2 py-0.5">
            {count}
          </span>
        </div>
      </div>
      <div className="p-4">{children}</div>
    </section>
  );

  return (
    <div className="space-y-4">
      {data.pages.length > 0 && section(
        "Page Tags (H2, Canonical & Robots)",
        data.pages.length,
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-slate-400 border-b border-slate-100 font-bold uppercase text-[10px]">
                <th className="pb-2 pr-3">Page</th>
                <th className="pb-2 pr-3">H2 Headings</th>
                <th className="pb-2 pr-3">Canonical</th>
                <th className="pb-2">Robots Meta</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {data.pages.map((p) => (
                <tr key={p.url}>
                  <td className="py-2 pr-3 text-blue-600 font-mono truncate max-w-[220px]">{p.url}</td>
                  <td className="py-2 pr-3">{p.h2.join(" | ") || "—"}</td>
                  <td className="py-2 pr-3 font-mono text-[11px]">{p.canonical || "—"}</td>
                  <td className="py-2 font-mono text-[11px]">{p.robotsMeta || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
        ["Page", "H2 Headings", "Canonical", "Robots Meta"],
        data.pages.map((p) => [p.url, p.h2.join(" | "), p.canonical, p.robotsMeta]),
        "custom-page-tags.csv"
      )}

      {data.missingAlt.length > 0 && section(
        "Missing Image Alt Text",
        data.missingAlt.length,
        <div className="overflow-x-auto max-h-64">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-slate-400 border-b border-slate-100 font-bold uppercase text-[10px]">
                <th className="pb-2 pr-3">Page</th>
                <th className="pb-2">Image Src</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {data.missingAlt.map((item, idx) => (
                <tr key={`${item.page}-${idx}`}>
                  <td className="py-2 pr-3 text-blue-600 font-mono truncate max-w-[220px]">{item.page}</td>
                  <td className="py-2 font-mono text-[11px] break-all">{item.src}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
        ["Page", "Image Src"],
        data.missingAlt.map((item) => [item.page, item.src]),
        "custom-missing-alt.csv"
      )}

      {data.redirects.length > 0 && section(
        "Redirecting URLs",
        data.redirects.length,
        <div className="overflow-x-auto max-h-64">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-slate-400 border-b border-slate-100 font-bold uppercase text-[10px]">
                <th className="pb-2 pr-3">Source</th>
                <th className="pb-2 pr-3">Status</th>
                <th className="pb-2">Target</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {data.redirects.map((r, idx) => (
                <tr key={`${r.source}-${idx}`}>
                  <td className="py-2 pr-3 text-blue-600 font-mono truncate max-w-[220px]">{r.source}</td>
                  <td className="py-2 pr-3 font-bold text-amber-700">{r.status}</td>
                  <td className="py-2 font-mono text-[11px] break-all">{r.target || "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
        ["Source", "Status", "Target"],
        data.redirects.map((r) => [r.source, r.status, r.target]),
        "custom-redirects.csv"
      )}

      {data.trackingCodes.length > 0 && section(
        "Tracking Codes",
        data.trackingCodes.length,
        <div className="overflow-x-auto max-h-64">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-slate-400 border-b border-slate-100 font-bold uppercase text-[10px]">
                <th className="pb-2 pr-3">Tracker</th>
                <th className="pb-2 pr-3">ID</th>
                <th className="pb-2">Pages</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {data.trackingCodes.map((t, idx) => (
                <tr key={`${t.type}-${idx}`}>
                  <td className="py-2 pr-3 font-bold">{t.type}</td>
                  <td className="py-2 pr-3 font-mono text-[11px]">{t.id || "—"}</td>
                  <td className="py-2 font-mono text-[11px]">{t.pages.length} page(s)</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
        ["Tracker", "ID", "Pages"],
        data.trackingCodes.map((t) => [t.type, t.id, t.pages.join(" | ")]),
        "custom-tracking-codes.csv"
      )}

      {data.forms.length > 0 && section(
        "Forms by Page",
        data.forms.length,
        <div className="overflow-x-auto max-h-64">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-slate-400 border-b border-slate-100 font-bold uppercase text-[10px]">
                <th className="pb-2 pr-3">Page</th>
                <th className="pb-2 pr-3">Method</th>
                <th className="pb-2">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-50">
              {data.forms.map((f, idx) => (
                <tr key={`${f.page}-${idx}`}>
                  <td className="py-2 pr-3 text-blue-600 font-mono truncate max-w-[220px]">{f.page}</td>
                  <td className="py-2 pr-3 font-bold">{f.method}</td>
                  <td className="py-2 font-mono text-[11px] break-all">{f.action}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>,
        ["Page", "Method", "Action"],
        data.forms.map((f) => [f.page, f.method, f.action]),
        "custom-forms.csv"
      )}
    </div>
  );
}
