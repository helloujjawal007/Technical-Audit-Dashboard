import { Bug, BarChart3, Flame, Check } from "lucide-react";

export type AuditSuite = "screaming-frog" | "ahrefs" | "semrush";

export const ALL_AUDIT_SUITES: AuditSuite[] = ["screaming-frog", "ahrefs", "semrush"];

export const AUDIT_SUITE_STORAGE_KEY = "seo_pro_active_suite";
export const SELECTED_SUITES_STORAGE_KEY = "seo_pro_selected_suites";

export function getStoredAuditSuite(): AuditSuite {
  if (typeof window === "undefined") return "semrush";
  try {
    const val = localStorage.getItem(AUDIT_SUITE_STORAGE_KEY);
    if (val === "screaming-frog" || val === "ahrefs" || val === "semrush") {
      return val;
    }
  } catch {
    /* ignore */
  }
  return "semrush";
}

export function setStoredAuditSuite(suite: AuditSuite): void {
  try {
    localStorage.setItem(AUDIT_SUITE_STORAGE_KEY, suite);
  } catch {
    /* ignore */
  }
}

export function getStoredSelectedSuites(): AuditSuite[] {
  if (typeof window === "undefined") return [...ALL_AUDIT_SUITES];
  try {
    const raw = localStorage.getItem(SELECTED_SUITES_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        const valid = parsed.filter(
          (v): v is AuditSuite =>
            v === "screaming-frog" || v === "ahrefs" || v === "semrush"
        );
        if (valid.length > 0) return Array.from(new Set(valid));
      }
    }
  } catch {
    /* ignore */
  }
  return [...ALL_AUDIT_SUITES];
}

export function setStoredSelectedSuites(suites: AuditSuite[]): void {
  try {
    const valid = suites.length > 0 ? Array.from(new Set(suites)) : [...ALL_AUDIT_SUITES];
    localStorage.setItem(SELECTED_SUITES_STORAGE_KEY, JSON.stringify(valid));
  } catch {
    /* ignore */
  }
}

interface SuiteSwitcherProps {
  activeSuite: AuditSuite;
  onChange: (suite: AuditSuite) => void;
  selectedSuites?: AuditSuite[];
  onToggleShowAll?: () => void;
  urlCount?: number;
  issueCount?: number;
}

export const SUITE_META: {
  id: AuditSuite;
  label: string;
  subtitle: string;
  icon: typeof Bug;
  activeClass: string;
  iconActiveClass: string;
  accentBarClass: string;
  checkboxClass: string;
}[] = [
  {
    id: "screaming-frog",
    label: "Screaming Frog",
    subtitle: "Spider grid & crawl tabs",
    icon: Bug,
    activeClass: "bg-emerald-50/80 border-emerald-600 text-emerald-950",
    iconActiveClass: "bg-emerald-700 text-white",
    accentBarClass: "bg-emerald-700",
    checkboxClass: "border-emerald-700 bg-emerald-700 text-white",
  },
  {
    id: "ahrefs",
    label: "Ahrefs",
    subtitle: "Health score & explorer",
    icon: BarChart3,
    activeClass: "bg-blue-50/80 border-blue-600 text-blue-950",
    iconActiveClass: "bg-blue-700 text-white",
    accentBarClass: "bg-blue-700",
    checkboxClass: "border-blue-700 bg-blue-700 text-white",
  },
  {
    id: "semrush",
    label: "Semrush",
    subtitle: "Site audit & thematic",
    icon: Flame,
    activeClass: "bg-orange-50/80 border-orange-500 text-orange-950",
    iconActiveClass: "bg-orange-600 text-white",
    accentBarClass: "bg-orange-600",
    checkboxClass: "border-orange-600 bg-orange-600 text-white",
  },
];

export function SuiteSwitcher({
  activeSuite,
  onChange,
  selectedSuites,
  urlCount,
  issueCount,
}: SuiteSwitcherProps) {
  const allowedSet =
    selectedSuites && selectedSuites.length > 0 ? new Set(selectedSuites) : null;
  const visibleSuites = allowedSet
    ? SUITE_META.filter((s) => allowedSet.has(s.id))
    : SUITE_META;
  const isSubset = allowedSet !== null && allowedSet.size < ALL_AUDIT_SUITES.length;

  return (
    <div className="bg-white border border-slate-200 rounded-xl p-2 print:hidden space-y-1.5">
      <div
        className={`grid grid-cols-1 gap-2 ${
          visibleSuites.length === 1
            ? "sm:grid-cols-1"
            : visibleSuites.length === 2
            ? "sm:grid-cols-2"
            : "sm:grid-cols-3"
        }`}
      >
        {visibleSuites.map((suite) => {
          const Icon = suite.icon;
          const isActive = activeSuite === suite.id;
          const metaText =
            suite.id === "screaming-frog" && typeof urlCount === "number"
              ? `${urlCount} URL${urlCount === 1 ? "" : "s"}`
              : typeof issueCount === "number"
              ? `${issueCount} issue${issueCount === 1 ? "" : "s"}`
              : null;

          return (
            <button
              key={suite.id}
              type="button"
              onClick={() => onChange(suite.id)}
              aria-pressed={isActive}
              className={`relative flex items-center justify-between gap-3 px-4 py-3 rounded-lg border text-left transition-colors duration-150 cursor-pointer overflow-hidden ${
                isActive
                  ? suite.activeClass
                  : "bg-white border-transparent text-slate-600 hover:bg-slate-50 hover:border-slate-200"
              }`}
            >
              {isActive && (
                <span
                  aria-hidden="true"
                  className={`absolute bottom-0 left-0 right-0 h-0.5 ${suite.accentBarClass}`}
                />
              )}
              <div className="flex items-center gap-3 min-w-0">
                <div
                  className={`w-9 h-9 rounded-lg flex items-center justify-center shrink-0 transition-colors ${
                    isActive
                      ? suite.iconActiveClass
                      : "bg-slate-100 text-slate-500"
                  }`}
                >
                  <Icon className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <div className="text-sm font-bold leading-tight whitespace-nowrap truncate flex items-center gap-1.5">
                    <span>{suite.label}</span>
                    {isSubset && (
                      <Check className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
                    )}
                  </div>
                  <div
                    className={`text-xs leading-tight mt-0.5 whitespace-nowrap truncate ${
                      isActive ? "opacity-80" : "text-slate-400"
                    }`}
                  >
                    {suite.subtitle}
                  </div>
                </div>
              </div>
              {metaText && (
                <span
                  className={`text-xs font-mono tabular-nums whitespace-nowrap shrink-0 ${
                    isActive ? "font-semibold opacity-90" : "text-slate-400"
                  }`}
                >
                  {metaText}
                </span>
              )}
            </button>
          );
        })}
      </div>
      {isSubset && (
        <div className="px-2 pb-0.5 flex items-center justify-between gap-2 text-[11px] text-slate-500">
          <span>
            Showing selected audit suite{visibleSuites.length === 1 ? "" : "s"} ({visibleSuites.map((s) => s.label).join(", ")}).
          </span>
        </div>
      )}
    </div>
  );
}
