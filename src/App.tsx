import { useCallback, useEffect, useRef, useState, lazy, Suspense } from "react";
import { AlertCircle, Loader2, History, Ghost, BarChart3, ArrowLeft, CheckCircle2, ArrowRight, ShieldAlert, KeyRound, Copy, Check } from "lucide-react";
import { supabase, HISTORY_SUMMARY_COLUMNS } from "@/lib/supabase";
import { useAuth } from "@/lib/auth";
import { ROLE_LABELS } from "@/lib/admin";
import { invokeEdgeFunction } from "@/lib/api";
import { AuditForm } from "@/components/AuditForm";
import { SitemapExtractor } from "@/components/SitemapExtractor";
import { RedirectExtractor } from "@/components/RedirectExtractor";
import { MetaExtractor } from "@/components/MetaExtractor";
import { AuditHistoryView } from "@/components/AuditHistoryView";
import { ResultsView } from "@/components/ResultsView";
import { CrawlResultsView } from "@/components/CrawlResultsView";
import { CreditDisplay } from "@/components/CreditDisplay";
import { UpgradeBanner } from "@/components/UpgradeBanner";
import { ExportUpgradeModal } from "@/components/ExportUpgradeModal";
import { CrmSidebar } from "@/components/layout/CrmSidebar";
import { CrmTopBar } from "@/components/layout/CrmTopBar";
import { type NavPage, getNavItem } from "@/config/navigation";
import { ModernScanningState } from "@/components/ModernScanningState";
import { ReadyHeroState } from "@/components/ReadyHeroState";
import {
  initStealthBackgroundWorker,
  setForegroundAuditActive,
  getStealthJobs,
  type StealthJob,
} from "@/lib/stealthQueue";
import { getCreditUsage, getAllCreditUsage, recordCreditUsage, canStartAudit, getGuestCreditUsage, recordGuestCreditUsage, canStartGuestAudit, CREDITS_UPDATED_EVENT } from "@/lib/credits";
import { scoreColor, type AuditResult, type AuditRow, type AuditMode, type AuditDepth, type CrawlPageResult, type CustomExtractionFields } from "@/types";
import { getStoredSelectedSuites, setStoredSelectedSuites, setStoredAuditSuite, type AuditSuite } from "@/components/SuiteSwitcher";
import {
  platformApi,
  getAuthHeaders,
  setPlatformSessionToken,
  type CountryCode,
  type PlatformAccountView,
} from "@/lib/platformApi";
import { setExportAccessState } from "@/lib/exportAccess";

// Code-split heavy modals and secondary views for optimal initial bundle & load time
const AuthPage = lazy(() => import("@/components/AuthPage").then((m) => ({ default: m.AuthPage })));
const SiteDashboardView = lazy(() => import("@/components/SiteDashboardView").then((m) => ({ default: m.SiteDashboardView })));
const StealthQueueModal = lazy(() => import("@/components/StealthQueueModal").then((m) => ({ default: m.StealthQueueModal })));
const AccountModal = lazy(() => import("@/components/AccountModal").then((m) => ({ default: m.AccountModal })));
const OdJobsView = lazy(() => import("@/components/OdJobsView").then((m) => ({ default: m.OdJobsView })));
const SuperCustomPages = lazy(() => import("@/components/SuperCustomPages").then((m) => ({ default: m.SuperCustomPages })));
const PricingBillingView = lazy(() => import("@/components/PricingBillingView").then((m) => ({ default: m.PricingBillingView })));
const AccountSubscriptionPanel = lazy(() => import("@/components/AccountSubscriptionPanel").then((m) => ({ default: m.AccountSubscriptionPanel })));
const AdminTeamView = lazy(() => import("@/components/AdminTeamView").then((m) => ({ default: m.AdminTeamView })));
const SuperAdminDashboardView = lazy(() => import("@/components/SuperAdminDashboardView").then((m) => ({ default: m.SuperAdminDashboardView })));

const VALID_NAV_PAGES: NavPage[] = [
  "audit",
  "history",
  "site-dashboard",
  "sitemap",
  "redirects",
  "meta",
  "super-custom",
  "od-jobs",
  "pricing",
  "account",
  "team",
  "super-admin",
];

function parseInitialNavFromUrl(): NavPage {
  if (typeof window === "undefined") return "audit";
  const params = new URLSearchParams(window.location.search);
  const qp = (params.get("page") || params.get("view") || "").trim().toLowerCase() as NavPage;
  if (VALID_NAV_PAGES.includes(qp)) return qp;
  const pathSeg = window.location.pathname.replace(/^\/+|\/+$/g, "").toLowerCase() as NavPage;
  if (VALID_NAV_PAGES.includes(pathSeg)) return pathSeg;
  return "audit";
}

function normalizeUrl(raw: string): string {
  let u = raw.trim();
  if (!u) return u;
  if (!/^https?:\/\//i.test(u)) u = "https://" + u;
  try {
    return new URL(u).href;
  } catch {
    return u;
  }
}

function App() {
  const {
    user,
    loading: authLoading,
    signOut,
    guest,
    signInAsGuest,
    exitGuest,
    effectiveRole,
    setLoginRole,
    isRecovery,
    clearRecovery,
    authUrlError,
    clearAuthUrlError,
    emailVerifiedWelcome,
    clearEmailVerifiedWelcome,
    isMagicLinkRedirect,
    clearMagicLinkRedirect,
    passwordResetSuccess,
    clearPasswordResetSuccess,
    notifyPasswordResetSuccess,
  } = useAuth();

  // Platform subscription / unique login-key session state
  const [platformAccount, setPlatformAccount] = useState<PlatformAccountView | null>(null);
  const [detectedCountry, setDetectedCountry] = useState<CountryCode>("US");
  const [currentVersion, setCurrentVersion] = useState<string>("v1.1.0");
  const [guestFreeLimit, setGuestFreeLimit] = useState<number>(5);
  const [oneTimeKeyInfo, setOneTimeKeyInfo] = useState<{
    loginKey?: string;
    migratedCredits?: number;
    migratedHistoryEntries?: number;
  } | null>(null);
  const [copiedOneTimeKey, setCopiedOneTimeKey] = useState(false);

  const effectiveAppRole = platformAccount ? platformAccount.role : effectiveRole;
  const isSuperAdmin = effectiveAppRole === "super_admin";
  const isAdmin = effectiveAppRole === "admin" || isSuperAdmin;

  const [activeNav, setActiveNav] = useState<NavPage>(() => parseInitialNavFromUrl());
  const [accessDeniedNav, setAccessDeniedNav] = useState<NavPage | null>(null);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Strict RBAC guard: Super Admin-only pages show 403 block on direct URL access; Admin/Guest guards redirect cleanly.
  useEffect(() => {
    const navMeta = getNavItem(activeNav);
    if (navMeta.superAdminOnly && !isSuperAdmin) {
      setAccessDeniedNav(activeNav);
    } else if (navMeta.adminOnly && !isAdmin) {
      setAccessDeniedNav(activeNav);
    } else if (navMeta.hideForGuest && !user && !platformAccount && guest) {
      setAccessDeniedNav(null);
      setActiveNav("audit");
    } else {
      setAccessDeniedNav(null);
    }
  }, [isSuperAdmin, isAdmin, activeNav, user, platformAccount, guest]);
  const [audits, setAudits] = useState<AuditRow[]>([]);
  const [selected, setSelected] = useState<AuditRow | null>(null);
  const [result, setResult] = useState<AuditResult | null>(null);
  const [activeSuites, setActiveSuites] = useState<AuditSuite[]>(() => getStoredSelectedSuites());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [loadingHistory, setLoadingHistory] = useState(true);

  // Crawl/multi state
  const [crawlPages, setCrawlPages] = useState<CrawlPageResult[]>([]);
  const [crawlBaseUrl, setCrawlBaseUrl] = useState<string>("");
  const [crawlSitemapUrl, setCrawlSitemapUrl] = useState<string | null>(null);
  const [crawlProgress, setCrawlProgress] = useState({ completed: 0, total: 0 });
  const [isCrawling, setIsCrawling] = useState(false);
  const [paused, setPaused] = useState(false);
  const pauseRef = useRef(false);
  const cancelRef = useRef(false);
  const [view, setView] = useState<"single" | "crawl">("single");

  const [showAccountModal, setShowAccountModal] = useState(false);
  const [initialPromptSetPassword, setInitialPromptSetPassword] = useState(false);
  const [creditError, setCreditError] = useState<string | null>(null);
  const [guestCredits, setGuestCredits] = useState<number | null>(null);

  // Shared public audit state (?report= or ?auditId=)
  const [sharedReportId] = useState<string | null>(() => {
    if (typeof window === "undefined") return null;
    const params = new URLSearchParams(window.location.search);
    return params.get("report") || params.get("auditId");
  });
  const [sharedAudit, setSharedAudit] = useState<{ row: AuditRow; result: AuditResult } | null>(null);
  const [sharedLoading, setSharedLoading] = useState(false);
  const [sharedError, setSharedError] = useState<string | null>(null);

  // Stealth Mode Background Queue state
  const [stealthQueueOpen, setStealthQueueOpen] = useState(false);
  const [stealthActiveCount, setStealthActiveCount] = useState(0);
  const [odActiveCount, setOdActiveCount] = useState(0);
  const [crawlTotalDiscovered, setCrawlTotalDiscovered] = useState<number | null>(null);

  // Cross-tool pending URLs
  const [pendingBatchUrls, setPendingBatchUrls] = useState<string>("");
  const [pendingMetaUrls, setPendingMetaUrls] = useState<string>("");
  const resultsSectionRef = useRef<HTMLElement | null>(null);

  // When user signs in via Magic Link, automatically prompt them to set their account password
  useEffect(() => {
    if (isMagicLinkRedirect && user) {
      setShowAccountModal(true);
      setInitialPromptSetPassword(true);
      clearMagicLinkRedirect();
    }
  }, [isMagicLinkRedirect, user, clearMagicLinkRedirect]);

  // Bootstrap regional pricing, version info, and guest quota from backend
  useEffect(() => {
    let active = true;
    platformApi
      .bootstrap()
      .then((boot) => {
        if (!active) return;
        setDetectedCountry(boot.country);
        setCurrentVersion(boot.version.current);
        if (boot.pricing?.limits?.guestCredits) {
          setGuestFreeLimit(boot.pricing.limits.guestCredits);
        }
        if (boot.guest && !user && !platformAccount) {
          setGuestCredits(boot.guest.creditsRemaining);
        }
      })
      .catch(() => {
        // non-fatal offline fallback
      });
    return () => {
      active = false;
    };
  }, [user, platformAccount]);

  // Sync Supabase user into platform account DB & auto-migrate eligible guest credits
  useEffect(() => {
    if (!user) return;
    let active = true;
    platformApi
      .syncSupabaseAccount()
      .then((res) => {
        if (!active) return;
        setPlatformAccount(res.account);
        if (res.migratedCredits > 0) {
          setOneTimeKeyInfo({
            migratedCredits: res.migratedCredits,
            migratedHistoryEntries: res.migratedHistoryEntries,
          });
        }
      })
      .catch(() => {
        // ignore if backend unreachable
      });
    return () => {
      active = false;
    };
  }, [user]);

  // Refresh platformAccount when window regains focus (e.g., returning from Stripe Checkout or after UPI approval)
  useEffect(() => {
    if (!user && !platformAccount) return;
    let lastCheck = 0;
    const handleFocus = () => {
      const now = Date.now();
      if (now - lastCheck < 15000) return;
      lastCheck = now;
      platformApi
        .getAccount()
        .then((res) => {
          if (res?.account) setPlatformAccount(res.account);
        })
        .catch(() => {
          // ignore transient errors
        });
    };
    window.addEventListener("focus", handleFocus);
    return () => window.removeEventListener("focus", handleFocus);
  }, [user, platformAccount]);

  // Sync centralized export/download permission state across all tools & download utilities
  useEffect(() => {
    const canExport =
      isSuperAdmin ||
      Boolean(platformAccount && (platformAccount.canExport ?? platformAccount.hasActivePaidAccess));
    const isExpired = Boolean(platformAccount && platformAccount.subscription.status === "expired");
    const isGuestSession = Boolean(!user && !platformAccount && guest);
    setExportAccessState({
      allowed: canExport,
      isExpired,
      isGuest: isGuestSession,
      onUpgrade: () => {
        setAccessDeniedNav(null);
        setActiveNav("pricing");
      },
    });
  }, [isSuperAdmin, platformAccount, user, guest]);

  // Poll OD Queue count ONLY for Super Admin with verified Authorization header
  useEffect(() => {
    if (!isSuperAdmin) {
      setOdActiveCount(0);
      return;
    }
    const checkOd = async () => {
      try {
        const headers = await getAuthHeaders();
        const res = await fetch("/api/od/jobs", { headers });
        if (res.ok) {
          const data = await res.json();
          if (data.stats) {
            setOdActiveCount((data.stats.running || 0) + (data.stats.queued || 0));
          }
        }
      } catch {
        // ignore
      }
    };
    checkOd();
    const interval = setInterval(checkOd, 4000);
    return () => clearInterval(interval);
  }, [isSuperAdmin]);

  useEffect(() => {
    initStealthBackgroundWorker();
    const updateStealthCount = (e?: Event) => {
      const customEvt = e as CustomEvent<StealthJob[]> | undefined;
      const jobs = customEvt?.detail || getStealthJobs();
      const active = jobs.filter(
        (j) => j.status === "running" || j.status === "queued" || j.status === "waiting"
      ).length;
      setStealthActiveCount(active);
    };
    updateStealthCount();
    window.addEventListener("ods_stealth_jobs_updated", updateStealthCount);
    return () => {
      window.removeEventListener("ods_stealth_jobs_updated", updateStealthCount);
    };
  }, []);

  useEffect(() => {
    if (!sharedReportId) return;
    setSharedLoading(true);
    supabase
      .from("seo_audits")
      .select("*")
      .eq("id", sharedReportId)
      .single()
      .then(({ data, error }) => {
        setSharedLoading(false);
        if (error || !data) {
          setSharedError("Audit report not found or link has expired.");
          return;
        }
        const row = data as AuditRow;
        const resData = (row.result_data || {
          score: row.score || 0,
          title: row.title,
          description: row.description,
          checks: row.checks || [],
          categoryScores: [],
          robotsContent: null,
          sitemapContent: null,
          sitemapUrl: null,
          headers: {},
          socialPreview: { ogTitle: null, ogDescription: null, ogImage: null, twitterCard: null, twitterTitle: null, twitterDescription: null, twitterImage: null },
          links: [],
          headings: [],
          images: [],
          keywords: [],
          schema: [],
          pageSpeed: { responseTimeMs: 0, htmlSizeBytes: 0, estimatedTransferTimeSec: 0, resources: 0, scripts: 0, stylesheets: 0, images: 0, mobileOptimized: false, hasViewport: false, recommendations: [] },
          linkAnalysis: { internal: [], external: [], dofollow: [], nofollow: [], total: 0 },
          hasTOC: false,
          hasFAQ: false,
          hasInfographic: false,
          recommendations: [],
          noindex: { indexable: true, source: null, directive: null, detail: "" },
          googleProperties: [],
          internalLinkStatuses: [],
          schemaValidation: [],
          contentRecommendations: [],
          keywordMetrics: [],
        }) as AuditResult;
        setSharedAudit({ row, result: resData });
      });
  }, [sharedReportId]);

  // Fetch guest credit usage
  useEffect(() => {
    if (guest) {
      getGuestCreditUsage(guest.ipKey).then((u) => setGuestCredits(u.remaining));
    } else {
      setGuestCredits(null);
    }
  }, [guest]);

  const fetchAudits = useCallback(async () => {
    if (!user) return;
    const threeMonthsAgo = new Date();
    threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);
    const threeMonthsAgoIso = threeMonthsAgo.toISOString();

    const { data, error } = await supabase
      .from("seo_audits")
      .select(HISTORY_SUMMARY_COLUMNS)
      .eq("user_id", user.id)
      .gte("created_at", threeMonthsAgoIso)
      .order("created_at", { ascending: false })
      .limit(500);

    if (!error && data) {
      setAudits(data.map((r) => ({ ...r, checks: null, result_data: null })) as AuditRow[]);
    }
    setLoadingHistory(false);
  }, [user]);

  const refreshCreditUsage = useCallback(async () => {
    if (!user) return;
    await getAllCreditUsage(user.id, effectiveRole);
  }, [user, effectiveRole]);

  const checkToolCredit = useCallback(
    async (actionType: AuditMode = "single"): Promise<{ allowed: boolean; message?: string }> => {
      if (platformAccount) {
        if (platformAccount.credits.remaining <= 0) {
          const msg = platformAccount.hasActivePaidAccess
            ? "Your daily credits are exhausted. Upgrade or wait until tomorrow UTC to continue."
            : "Your free weekly credits are exhausted (5/week per user & network IP). Upgrade to User Tier (50 credits/day) to continue.";
          setCreditError(msg);
          return { allowed: false, message: msg };
        }
        setCreditError(null);
        return { allowed: true };
      }
      if (user) {
        const usage = await getCreditUsage(user.id, actionType, effectiveRole);
        const check = canStartAudit(usage);
        if (!check.allowed) {
          setCreditError(check.message || "Credit limit reached.");
          return { allowed: false, message: check.message || "Credit limit reached." };
        }
        setCreditError(null);
        return { allowed: true };
      }
      if (guest) {
        const check = await canStartGuestAudit(guest.ipKey);
        if (!check.allowed) {
          setCreditError(check.message || "Guest credit limit reached.");
          return { allowed: false, message: check.message || "Guest credit limit reached." };
        }
        setCreditError(null);
        return { allowed: true };
      }
      return { allowed: false, message: "Please sign in to run this tool." };
    },
    [user, platformAccount, guest, effectiveRole]
  );

  const consumePlatformCredit = useCallback(async (action: string) => {
    try {
      const headers = await getAuthHeaders();
      const res = await fetch("/api/platform/account/consume", {
        method: "POST",
        headers,
        body: JSON.stringify({ action, credits: 1 }),
      });
      if (res.ok) {
        const data = (await res.json()) as { account?: PlatformAccountView };
        if (data.account) {
          setPlatformAccount(data.account);
          window.dispatchEvent(new Event(CREDITS_UPDATED_EVENT));
        }
      }
    } catch {
      // non-fatal sync
    }
  }, []);

  const consumeToolCredit = useCallback(
    async (actionType: AuditMode = "single"): Promise<{ allowed: boolean; message?: string }> => {
      if (user) {
        await recordCreditUsage(user.id, actionType, 1);
        await refreshCreditUsage();
        if (platformAccount) await consumePlatformCredit(actionType);
        setCreditError(null);
        return { allowed: true };
      }
      if (platformAccount) {
        await consumePlatformCredit(actionType);
        setCreditError(null);
        return { allowed: true };
      }
      if (guest) {
        await recordGuestCreditUsage(guest.ipKey);
        const updated = await getGuestCreditUsage(guest.ipKey);
        let serverRemaining = updated.remaining;
        try {
          const headers = await getAuthHeaders();
          const res = await fetch("/api/platform/guest/consume", {
            method: "POST",
            headers,
            body: JSON.stringify({ action: actionType }),
          });
          if (res.ok) {
            const data = (await res.json()) as { creditsRemaining?: number };
            if (typeof data.creditsRemaining === "number") {
              serverRemaining = Math.min(serverRemaining, data.creditsRemaining);
            }
          }
        } catch {
          // non-fatal sync
        }
        setGuestCredits(serverRemaining);
        setCreditError(null);
        return { allowed: true };
      }
      return { allowed: false, message: "Please sign in to run this tool." };
    },
    [user, platformAccount, guest, refreshCreditUsage, consumePlatformCredit]
  );

  useEffect(() => {
    if (user) {
      fetchAudits();
      refreshCreditUsage();
    } else {
      setAudits([]);
      setLoadingHistory(false);
    }
  }, [user, fetchAudits, refreshCreditUsage]);

  const auditSinglePage = async (url: string, auditId?: string, depth?: AuditDepth, mode: string = "single", extractionFields?: CustomExtractionFields): Promise<AuditResult> => {
    return await invokeEdgeFunction<AuditResult>("seo-audit", {
      method: "POST",
      body: { url, auditId, mode, auditDepth: depth || "standard", extractionFields, userId: user?.id },
    });
  };

  const handleAudit = async (
    input: string,
    mode: AuditMode,
    depth: AuditDepth,
    extractionFields?: CustomExtractionFields,
    selectedSuites?: AuditSuite[]
  ) => {
    if (selectedSuites && selectedSuites.length > 0) {
      setActiveSuites(selectedSuites);
      setStoredSelectedSuites(selectedSuites);
      setStoredAuditSuite(selectedSuites[0]);
    }
    // Check credits — authoritative platform account first, then Supabase user, then guest
    if (platformAccount) {
      if (platformAccount.credits.remaining <= 0) {
        setCreditError(
          platformAccount.hasActivePaidAccess
            ? "Your daily credits are exhausted. Upgrade or wait until tomorrow UTC to continue."
            : "Your free weekly credits are exhausted (5/week per user & network IP). Upgrade to User Tier (50 credits/day) to continue."
        );
        return;
      }
    } else if (user) {
      const usage = await getCreditUsage(user.id, mode, effectiveRole);
      const check = canStartAudit(usage);
      if (!check.allowed) {
        setCreditError(check.message || "Credit limit reached.");
        return;
      }
    } else if (guest) {
      const check = await canStartGuestAudit(guest.ipKey);
      if (!check.allowed) {
        setCreditError(check.message || "Guest credit limit reached.");
        return;
      }
    } else {
      return;
    }

    setCreditError(null);
    setLoading(true);
    setError(null);
    setResult(null);
    setSelected(null);
    setPaused(false);
    pauseRef.current = false;
    cancelRef.current = false;
    setForegroundAuditActive(true);

    let auditSucceeded = false;

    try {
      if (mode === "multiple" || mode === "staging") {
        setView("crawl");
        auditSucceeded = await handleMultipleAudit(input, mode, depth);
        if (auditSucceeded && user) await fetchAudits();
      } else if (mode === "single") {
        setView("single");
        const normalized = normalizeUrl(input);

        let auditId: string | undefined;
        if (user) {
          try {
            const { data: auditRow } = await supabase
              .from("seo_audits")
              .insert({
                url: normalized,
                status: "running",
                audit_type: "single",
                audit_depth: depth,
                user_id: user.id,
              })
              .select()
              .single();
            auditId = (auditRow as AuditRow | null)?.id;
          } catch (insertErr) {
            console.warn("Could not create running single audit placeholder:", insertErr);
          }
        }

        const res = await auditSinglePage(normalized, auditId, depth, "single");
        setResult(res);
        const nowIso = new Date().toISOString();
        const finalAuditId = auditId || res.auditId || "local-" + Date.now();
        setSelected({
          id: finalAuditId,
          url: normalized,
          created_at: nowIso,
          updated_at: nowIso,
          status: "completed",
          score: res.score,
          title: res.title,
          description: res.description,
          checks: res.checks,
          result_data: res,
          error: null,
          user_id: user?.id || null,
          audit_type: "single",
          audit_depth: depth,
        });
        auditSucceeded = true;

        if (user) {
          await fetchAudits();
        }
      } else if (mode === "custom") {
        setView("single");
        const normalized = normalizeUrl(input);
        const res = await auditSinglePage(normalized, undefined, depth, "custom", extractionFields);
        setResult(res);
        const nowIso = new Date().toISOString();
        setSelected({
          id: res.auditId || "local-" + Date.now(),
          url: normalized,
          created_at: nowIso,
          updated_at: nowIso,
          status: "completed",
          score: res.score,
          title: res.title,
          description: res.description,
          checks: res.checks,
          result_data: res,
          error: null,
          user_id: user?.id || null,
          audit_type: "custom",
          audit_depth: depth,
        });
        auditSucceeded = true;
        if (user) {
          await fetchAudits();
        }
      } else {
        // Full crawl mode across all pages
        setView("crawl");
        auditSucceeded = await handleCrawlAudit(normalizeUrl(input), "crawl", depth);
        if (auditSucceeded && user) {
          await fetchAudits();
        }
      }
    } catch (err) {
      auditSucceeded = false;
      setError(err instanceof Error ? err.message : "Audit failed. Please check the URL and try again.");
    } finally {
      setLoading(false);
      setForegroundAuditActive(false);
    }

    // Record credit usage only when an audit actually ran successfully
    if (!auditSucceeded) return;
    if (user) {
      await recordCreditUsage(user.id, mode, 1);
      await refreshCreditUsage();
      if (platformAccount) await consumePlatformCredit(mode);
    } else if (platformAccount) {
      await consumePlatformCredit(mode);
    } else if (guest) {
      await recordGuestCreditUsage(guest.ipKey);
      const updated = await getGuestCreditUsage(guest.ipKey);
      setGuestCredits(updated.remaining);
    }
  };

  const auditMultiplePages = async (urls: string[], auditType: AuditMode, depth: AuditDepth) => {
    setIsCrawling(true);
    setForegroundAuditActive(true);
    setCrawlPages([]);
    setCrawlBaseUrl(urls.length > 0 ? urls[0] : "");
    setCrawlSitemapUrl(null);
    setCrawlProgress({ completed: 0, total: urls.length });

    const initialPages: CrawlPageResult[] = urls.map((u) => ({
      url: u,
      status: "pending",
      result: null,
      error: null,
    }));
    setCrawlPages(initialPages);

    let completedCount = 0;
    let nextIndex = 0;
    let hitTimeBudget = false;
    const auditStartTime = Date.now();
    // 24 parallel workers + 30-minute client budget so all sitemap pages can complete
    const CONCURRENCY = 24;
    const FULL_AUDIT_TIME_BUDGET_MS = 30 * 60 * 1000;

    const checkPaused = async () => {
      while (pauseRef.current && !cancelRef.current) {
        await new Promise((resolve) => setTimeout(resolve, 400));
      }
    };

    const worker = async () => {
      while (nextIndex < urls.length && !cancelRef.current) {
        await checkPaused();
        if (cancelRef.current) break;
        if (Date.now() - auditStartTime >= FULL_AUDIT_TIME_BUDGET_MS) {
          hitTimeBudget = true;
          break;
        }

        const i = nextIndex++;
        const pageUrl = urls[i];
        setCrawlPages((prev) => {
          const next = prev.slice();
          next[i] = { ...next[i], status: "running" };
          return next;
        });

        let auditId: string | undefined;
        if (user) {
          const { data: auditRow } = await supabase
            .from("seo_audits")
            .insert({
              url: pageUrl,
              status: "running",
              audit_type: auditType,
              audit_depth: depth,
              user_id: user.id,
            })
            .select()
            .single();
          auditId = (auditRow as AuditRow | null)?.id;
        }

        try {
          const pageResult = await auditSinglePage(pageUrl, auditId, depth);
          setCrawlPages((prev) => {
            const next = prev.slice();
            next[i] = { ...next[i], status: "completed", result: pageResult, error: null };
            return next;
          });
        } catch (e) {
          const msg = e instanceof Error ? e.message : "Audit failed";
          setCrawlPages((prev) => {
            const next = prev.slice();
            next[i] = { ...next[i], status: "failed", error: msg };
            return next;
          });
        }

        completedCount++;
        setCrawlProgress({ completed: completedCount, total: urls.length });
      }
    };

    try {
      const workers = Array.from({ length: Math.min(CONCURRENCY, urls.length) }, () => worker());
      await Promise.all(workers);

      if (hitTimeBudget) {
        setCrawlPages((currentPages) =>
          currentPages.map((p) =>
            p.status === "pending"
              ? { ...p, status: "failed", error: "Skipped: reached 6-minute full audit time budget" }
              : p
          )
        );
      }

      // Cross-page duplicate analysis pass across all completed crawl results
      setCrawlPages((currentPages) => {
        const titleMap = new Map<string, string[]>();
        const descMap = new Map<string, string[]>();
        const h1Map = new Map<string, string[]>();

        for (const p of currentPages) {
          if (!p.result) continue;
          if (p.result.title?.trim()) {
            const k = p.result.title.trim().toLowerCase();
            if (!titleMap.has(k)) titleMap.set(k, []);
            titleMap.get(k)!.push(p.url);
          }
          if (p.result.description?.trim()) {
            const k = p.result.description.trim().toLowerCase();
            if (!descMap.has(k)) descMap.set(k, []);
            descMap.get(k)!.push(p.url);
          }
          const h1 = p.result.headings?.find((h) => h.level === 1)?.text?.trim();
          if (h1) {
            const k = h1.toLowerCase();
            if (!h1Map.has(k)) h1Map.set(k, []);
            h1Map.get(k)!.push(p.url);
          }
        }

        return currentPages.map((p) => {
          if (!p.result) return p;
          const updatedChecks = [...p.result.checks];

          if (p.result.title?.trim()) {
            const matched = titleMap.get(p.result.title.trim().toLowerCase()) || [];
            if (matched.length > 1) {
              const checkIdx = updatedChecks.findIndex((c) => c.id === "duplicate-title");
              const dupCheck = {
                id: "duplicate-title",
                label: "Duplicate Title Tags",
                category: "on-page" as const,
                status: "fail" as const,
                detail: `Title "${p.result.title}" is duplicated on ${matched.length} pages (${matched.filter((u) => u !== p.url).slice(0, 3).join(", ")}).`,
                value: matched.join("\n"),
              };
              if (checkIdx >= 0) updatedChecks[checkIdx] = dupCheck;
              else updatedChecks.push(dupCheck);
            }
          }

          if (p.result.description?.trim()) {
            const matched = descMap.get(p.result.description.trim().toLowerCase()) || [];
            if (matched.length > 1) {
              const checkIdx = updatedChecks.findIndex((c) => c.id === "duplicate-meta-description");
              const dupCheck = {
                id: "duplicate-meta-description",
                label: "Duplicate Meta Descriptions",
                category: "on-page" as const,
                status: "warn" as const,
                detail: `Meta description is duplicated across ${matched.length} pages on this site.`,
                value: matched.join("\n"),
              };
              if (checkIdx >= 0) updatedChecks[checkIdx] = dupCheck;
              else updatedChecks.push(dupCheck);
            }
          }

          const firstH1 = p.result.headings?.find((h) => h.level === 1)?.text?.trim();
          if (firstH1) {
            const matched = h1Map.get(firstH1.toLowerCase()) || [];
            if (matched.length > 1) {
              const checkIdx = updatedChecks.findIndex((c) => c.id === "duplicate-h1");
              const dupCheck = {
                id: "duplicate-h1",
                label: "Duplicate H1 Headings",
                category: "on-page" as const,
                status: "warn" as const,
                detail: `H1 heading "${firstH1}" is duplicated across ${matched.length} pages on this site.`,
                value: matched.join("\n"),
              };
              if (checkIdx >= 0) updatedChecks[checkIdx] = dupCheck;
              else updatedChecks.push(dupCheck);
            }
          }

          return {
            ...p,
            result: {
              ...p.result,
              checks: updatedChecks,
            },
          };
        });
      });
    } finally {
      setIsCrawling(false);
      setForegroundAuditActive(false);
      if (user) await fetchAudits();
    }
  };

  const handleMultipleAudit = async (rawInput: string, auditType: AuditMode, depth: AuditDepth): Promise<boolean> => {
    const urls = rawInput
      .split(/[\n,]/)
      .map((u) => normalizeUrl(u))
      .filter((u) => u && /^https?:\/\//i.test(u));

    const uniqueUrls = [...new Set(urls)];

    if (uniqueUrls.length === 0) {
      setError("No valid URLs found. Please paste at least one URL.");
      return false;
    }

    setCrawlTotalDiscovered(uniqueUrls.length);

    // Audit all URLs in foreground (up to the 6-minute time budget in auditMultiplePages)
    await auditMultiplePages(uniqueUrls, auditType, depth);
    return true;
  };

  const handleCrawlAudit = async (normalizedUrl: string, auditType: AuditMode, depth: AuditDepth): Promise<boolean> => {
    setIsCrawling(true);
    setForegroundAuditActive(true);
    setError(null);
    setCrawlPages([]);
    setCrawlBaseUrl(normalizedUrl);
    setCrawlSitemapUrl(null);

    try {
      const crawlData = await invokeEdgeFunction<{ urls: string[]; sitemapUrl: string | null; sitemapsChecked?: string[] }>("seo-audit", {
        method: "POST",
        body: { url: normalizedUrl, mode: "crawl", auditDepth: depth },
      });
      const urls = crawlData.urls;

      if (!urls || urls.length === 0) {
        throw new Error("No page URLs found after traversing the sitemap. Cannot crawl.");
      }

      setCrawlSitemapUrl(crawlData.sitemapUrl);
      setCrawlTotalDiscovered(urls.length);

      // Audit all discovered pages in foreground (up to the 6-minute time budget in auditMultiplePages)
      await auditMultiplePages(urls, auditType, depth);
      return true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Crawl failed";
      setError(msg);
      setIsCrawling(false);
      setForegroundAuditActive(false);
      return false;
    }
  };

  const handleOpenStealthReport = (job: StealthJob) => {
    const mappedPages: CrawlPageResult[] = job.pages.map((p) => ({
      url: p.url,
      status:
        p.status === "completed"
          ? "completed"
          : p.status === "failed"
          ? "failed"
          : p.status === "running"
          ? "running"
          : "pending",
      result:
        p.score !== undefined
          ? ({
              score: p.score,
              title: p.title || null,
              description: null,
              checks: [],
              categoryScores: [],
              robotsContent: null,
              sitemapContent: null,
              metaTags: {},
              openGraph: {},
              structuredData: [],
              customData: null,
              loadTime: 0,
              pageSize: 0,
              auditType: job.auditDepth,
              auditDepth: job.auditDepth,
              completedAt: job.completedAt || new Date().toISOString(),
              recommendations: [],
            } as unknown as AuditResult)
          : null,
      error: p.error || null,
    }));

    setCrawlBaseUrl(job.url);
    setCrawlPages(mappedPages);
    setCrawlProgress({ completed: job.completedUrls, total: job.totalUrls });
    setCrawlTotalDiscovered(job.totalUrls);
    setView("crawl");
    setActiveNav("audit");
  };

  const handleSelect = async (audit: AuditRow, domainAudits?: AuditRow[]) => {
    setSelected(audit);
    setError(null);
    setResult(null);

    // If selecting a site crawl domain that has multiple crawled pages, open full CrawlResultsView!
    if (audit.audit_type === "crawl") {
      const related = domainAudits && domainAudits.length > 1
        ? domainAudits
        : audits.filter((a) => {
            if (a.audit_type !== "crawl") return false;
            try {
              return new URL(a.url).hostname === new URL(audit.url).hostname;
            } catch {
              return false;
            }
          });

      if (related.length > 1) {
        setView("crawl");
        setCrawlBaseUrl(audit.url);

        // Lazy-fetch full result_data/checks in one batch query for rows missing payload
        let hydratedRelated = related;
        const missingIds = related.filter((r) => r.status === "completed" && !r.result_data).map((r) => r.id);
        if (missingIds.length > 0) {
          const { data: fullRows } = await supabase
            .from("seo_audits")
            .select("id, checks, result_data")
            .in("id", missingIds.slice(0, 200));
          if (fullRows) {
            const fullMap = new Map(fullRows.map((fr) => [fr.id, fr]));
            hydratedRelated = related.map((r) => {
              const found = fullMap.get(r.id);
              return found ? { ...r, checks: found.checks, result_data: found.result_data } : r;
            });
          }
        }

        setCrawlPages(
          hydratedRelated.map((p) => ({
            url: p.url,
            status: p.status === "completed" ? "completed" : p.status === "failed" ? "failed" : "pending",
            result: p.result_data || (p.score !== null ? ({
              score: p.score || 0,
              title: p.title,
              description: p.description,
              checks: (p.checks as unknown as AuditResult["checks"]) || [],
            } as AuditResult) : null),
            error: p.error,
          }))
        );
        setCrawlProgress({
          completed: hydratedRelated.filter((p) => p.status === "completed").length,
          total: hydratedRelated.length,
        });
        setIsCrawling(false);
        return;
      }
    }

    setView("single");

    let fullAudit = audit;
    if (audit.status === "completed" && !audit.result_data && !audit.checks) {
      const { data: fullRow } = await supabase
        .from("seo_audits")
        .select("id, checks, result_data")
        .eq("id", audit.id)
        .maybeSingle();
      if (fullRow) {
        fullAudit = { ...audit, checks: fullRow.checks, result_data: fullRow.result_data };
      }
    }

    if (fullAudit.status === "completed" && fullAudit.result_data) {
      setResult(fullAudit.result_data);
    } else if (fullAudit.status === "completed" && fullAudit.checks) {
      const checks = fullAudit.checks as unknown as AuditResult["checks"];
      setResult({
        score: audit.score || 0,
        title: audit.title,
        description: audit.description,
        checks,
        categoryScores: [],
        robotsContent: null,
        sitemapContent: null,
        sitemapUrl: null,
        headers: {},
        socialPreview: { ogTitle: null, ogDescription: null, ogImage: null, twitterCard: null, twitterTitle: null, twitterDescription: null, twitterImage: null },
        links: [],
        headings: [],
        images: [],
        keywords: [],
        schema: [],
        pageSpeed: { responseTimeMs: 0, htmlSizeBytes: 0, estimatedTransferTimeSec: 0, resources: 0, scripts: 0, stylesheets: 0, images: 0, mobileOptimized: false, hasViewport: false, recommendations: [] },
        linkAnalysis: { internal: [], external: [], dofollow: [], nofollow: [], total: 0 },
        hasTOC: false,
        hasFAQ: false,
        hasInfographic: false,
        recommendations: [],
        noindex: { indexable: true, source: null, directive: null, detail: "" },
        googleProperties: [],
        internalLinkStatuses: [],
        schemaValidation: [],
        contentRecommendations: [],
        keywordMetrics: [],
      });
    } else if (audit.status === "failed") {
      setError(audit.error || "This audit failed to complete.");
    }
  };

  const handleDeleteMany = async (ids: string[]) => {
    const uniqueIds = Array.from(new Set(ids.filter(Boolean)));
    if (uniqueIds.length === 0) return;

    for (let i = 0; i < uniqueIds.length; i += 200) {
      const chunk = uniqueIds.slice(i, i + 200);
      let query = supabase.from("seo_audits").delete().in("id", chunk);
      if (user?.id) query = query.eq("user_id", user.id);
      const { error: delError } = await query;
      if (delError) {
        console.error("Failed to permanently delete audit history:", delError);
        setError(`Failed to delete selected history: ${delError.message}`);
        return;
      }
    }

    const idSet = new Set(uniqueIds);
    setAudits((prev) => prev.filter((a) => !idSet.has(a.id)));
    if (selected?.id && idSet.has(selected.id)) {
      setSelected(null);
      setResult(null);
    }
    await refreshCreditUsage();
  };

  const handleDelete = async (id: string) => {
    await handleDeleteMany([id]);
  };

  if (sharedLoading) {
    return (
      <div className="min-h-screen bg-slate-900 flex flex-col items-center justify-center p-6 text-white text-center">
        <Loader2 className="w-10 h-10 text-teal-400 animate-spin mb-4" />
        <h2 className="text-xl font-bold tracking-tight">Loading Audit Report...</h2>
        <p className="text-sm text-slate-400 mt-1">Retrieving technical SEO benchmarks</p>
      </div>
    );
  }

  if (sharedError) {
    return (
      <div className="min-h-screen bg-slate-900 flex flex-col items-center justify-center p-6 text-white text-center">
        <div className="w-14 h-14 rounded-2xl bg-rose-500/20 text-rose-400 border border-rose-500/30 flex items-center justify-center mb-4">
          <AlertCircle className="w-7 h-7" />
        </div>
        <h2 className="text-xl font-bold tracking-tight">Report Unavailable</h2>
        <p className="text-sm text-slate-400 mt-1 max-w-sm">{sharedError}</p>
        <button
          type="button"
          onClick={() => {
            window.location.href = window.location.pathname;
          }}
          className="mt-6 inline-flex items-center gap-2 px-4 py-2 bg-teal-500 hover:bg-teal-400 text-slate-950 text-xs font-bold rounded-xl transition-all shadow-md shadow-teal-500/20"
        >
          <ArrowLeft className="w-4 h-4" /> Go to Audit Studio
        </button>
      </div>
    );
  }

  if (sharedAudit) {
    return (
      <div className="min-h-screen bg-slate-50 flex flex-col font-sans">
        {/* Modern Public Header */}
        <header className="sticky top-0 z-30 bg-slate-900/95 backdrop-blur-md text-white border-b border-slate-800 px-4 sm:px-8 py-3.5 flex items-center justify-between">
          <div className="flex items-center gap-3 min-w-0">
            <div className="w-9 h-9 rounded-xl bg-gradient-to-tr from-teal-500 to-emerald-400 flex items-center justify-center shadow-lg shadow-teal-500/20 flex-shrink-0">
              <BarChart3 className="w-5 h-5 text-white" />
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="text-[11px] uppercase font-extrabold tracking-wider bg-teal-500/20 text-teal-300 border border-teal-500/30 px-2 py-0.5 rounded-md">
                  Shared Audit Report
                </span>
                <span className="text-xs text-slate-300 truncate max-w-xs sm:max-w-md font-mono">
                  {sharedAudit.row.url}
                </span>
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2.5 flex-shrink-0">
            <button
              type="button"
              onClick={() => {
                window.location.href = window.location.pathname;
              }}
              className="text-xs font-bold px-3 py-1.5 rounded-lg bg-teal-500 hover:bg-teal-400 text-slate-950 transition-all shadow-sm"
            >
              Run Your Own Audit
            </button>
          </div>
        </header>

        <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 w-full flex-1">
          <ResultsView
            result={sharedAudit.result}
            url={sharedAudit.row.url}
            auditId={sharedAudit.row.id}
          />
        </main>

        <footer className="py-6 text-center text-xs text-slate-400 border-t border-slate-200/60 bg-white">
          Technical SEO Audit Report generated automatically
        </footer>
      </div>
    );
  }

  if (authLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center">
        <Loader2 className="w-10 h-10 text-teal-500 animate-spin" />
      </div>
    );
  }

  if (isRecovery || (!user && !platformAccount && !guest)) {
    return (
      <Suspense
        fallback={
          <div className="min-h-screen bg-slate-50 flex items-center justify-center">
            <Loader2 className="w-8 h-8 text-teal-500 animate-spin" />
          </div>
        }
      >
        <AuthPage
          onGuestLogin={signInAsGuest}
          onSelectLoginRole={setLoginRole}
          detectedCountry={detectedCountry}
          onPlatformSession={(token, account, meta) => {
            setPlatformSessionToken(token);
            setPlatformAccount(account);
            if (meta?.loginKey || (meta?.migratedCredits && meta.migratedCredits > 0)) {
              setOneTimeKeyInfo(meta);
            }
          }}
          isRecoveryMode={isRecovery}
          onRecoveryComplete={clearRecovery}
          onPasswordResetSuccess={notifyPasswordResetSuccess}
          initialError={authUrlError}
          onClearInitialError={clearAuthUrlError}
        />
      </Suspense>
    );
  }

  const userName =
    user?.user_metadata?.full_name ||
    platformAccount?.fullName ||
    user?.email?.split("@")[0] ||
    platformAccount?.email?.split("@")[0] ||
    "Guest";
  const displayEmail = user?.email || platformAccount?.email || null;
  const isGuest = Boolean(!user && !platformAccount && guest);
  const handleSignOutAll = async () => {
    setPlatformSessionToken(null);
    setPlatformAccount(null);
    setOneTimeKeyInfo(null);
    if (user) {
      await signOut();
    }
  };
  const showUpgradeBanner =
    !isSuperAdmin &&
    (isGuest ||
      !platformAccount ||
      !platformAccount.hasActivePaidAccess ||
      platformAccount.credits.remaining <= 0);
  const bannerRemaining = isGuest
    ? guestCredits
    : platformAccount
    ? platformAccount.credits.remaining
    : null;
  const bannerLimit = isGuest
    ? guestFreeLimit
    : platformAccount
    ? platformAccount.credits.dailyLimit
    : 10;
  const bannerExpired = Boolean(platformAccount && platformAccount.subscription.status === "expired");

  return (
    <div className="min-h-screen bg-slate-50 flex font-sans">
      <CrmSidebar
        activeNav={activeNav}
        onNavChange={setActiveNav}
        collapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((c) => !c)}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        userName={userName}
        userEmail={displayEmail}
        isGuest={isGuest}
        isAdmin={isAdmin}
        isSuperAdmin={isSuperAdmin}
        roleLabel={ROLE_LABELS[effectiveAppRole]}
        guestCredits={guestCredits}
        auditCount={audits.length}
        odActiveCount={odActiveCount}
        stealthActiveCount={stealthActiveCount}
        onOpenAccount={() => {
          setActiveNav("account");
        }}
        onOpenStealthQueue={() => setStealthQueueOpen(true)}
        onSignOut={handleSignOutAll}
        onExitGuest={exitGuest}
        appVersion={currentVersion}
      />

      <div className="flex-1 min-w-0 flex flex-col">
        <CrmTopBar
          activeNav={activeNav}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onNewAudit={() => setActiveNav("audit")}
          isSuperAdmin={isSuperAdmin}
          odActiveCount={odActiveCount}
          stealthActiveCount={stealthActiveCount}
          onOpenOdJobs={() => setActiveNav("od-jobs")}
          onOpenStealthQueue={() => setStealthQueueOpen(true)}
        />

        <main className="flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
          {emailVerifiedWelcome && (
            <div className="flex items-center justify-between p-4 rounded-2xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs sm:text-sm font-semibold shadow-xs animate-fade-in">
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="w-5 h-5 text-emerald-600 flex-shrink-0" />
                <span>Your email address has been verified successfully! Welcome to SEO Audit Pro.</span>
              </div>
              <button
                type="button"
                onClick={clearEmailVerifiedWelcome}
                className="text-xs font-bold text-emerald-700 hover:text-emerald-900 ml-4 px-2.5 py-1 rounded-lg hover:bg-emerald-100/60 transition cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          {passwordResetSuccess && (
            <div className="flex items-center justify-between p-4 rounded-2xl bg-teal-50 border border-teal-200 text-teal-900 text-xs sm:text-sm font-semibold shadow-xs animate-fade-in">
              <div className="flex items-center gap-2.5">
                <CheckCircle2 className="w-5 h-5 text-teal-600 flex-shrink-0" />
                <span>Your password has been updated successfully! Welcome back to SEO Audit Pro.</span>
              </div>
              <button
                type="button"
                onClick={clearPasswordResetSuccess}
                className="text-xs font-bold text-teal-700 hover:text-teal-900 ml-4 px-2.5 py-1 rounded-lg hover:bg-teal-100/60 transition cursor-pointer"
              >
                Dismiss
              </button>
            </div>
          )}

          <UpgradeBanner
            visible={showUpgradeBanner && activeNav !== "pricing"}
            isGuest={isGuest}
            remainingCredits={bannerRemaining}
            limitCredits={bannerLimit}
            isExpired={bannerExpired}
            onUpgrade={() => setActiveNav("pricing")}
          />

          {oneTimeKeyInfo && (
            <div className="p-4 rounded-xl bg-amber-50 border border-amber-200 text-amber-900 space-y-2 text-xs">
              <div className="flex items-start justify-between gap-3">
                <div className="flex items-center gap-2 font-bold">
                  <KeyRound className="w-4 h-4 text-amber-700 shrink-0" />
                  <span>
                    {oneTimeKeyInfo.loginKey
                      ? "Save Your Unique Login Key (shown once)"
                      : "Guest Credits Migrated Successfully"}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => setOneTimeKeyInfo(null)}
                  className="text-xs font-semibold text-amber-800 hover:underline cursor-pointer"
                >
                  Dismiss
                </button>
              </div>
              {oneTimeKeyInfo.migratedCredits && oneTimeKeyInfo.migratedCredits > 0 ? (
                <p>
                  {oneTimeKeyInfo.migratedCredits} remaining guest credits
                  {oneTimeKeyInfo.migratedHistoryEntries
                    ? ` and ${oneTimeKeyInfo.migratedHistoryEntries} usage records`
                    : ""}{" "}
                  have been migrated to your account.
                </p>
              ) : null}
              {oneTimeKeyInfo.loginKey && (
                <div className="flex items-center gap-2 bg-white border border-amber-300 rounded-lg px-3 py-2 font-mono">
                  <span className="truncate flex-1 select-all">{oneTimeKeyInfo.loginKey}</span>
                  <button
                    type="button"
                    onClick={() => {
                      navigator.clipboard?.writeText(oneTimeKeyInfo.loginKey || "");
                      setCopiedOneTimeKey(true);
                      setTimeout(() => setCopiedOneTimeKey(false), 1800);
                    }}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-slate-900 text-white text-[11px] font-sans font-semibold cursor-pointer"
                  >
                    {copiedOneTimeKey ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    {copiedOneTimeKey ? "Copied" : "Copy"}
                  </button>
                </div>
              )}
            </div>
          )}

          {/* 403 Unauthorized screen for direct URL access to restricted routes */}
          {accessDeniedNav && (
            <div className="bg-white rounded-2xl border border-rose-200 p-10 text-center space-y-3 shadow-2xs">
              <div className="w-12 h-12 rounded-xl bg-rose-50 border border-rose-200 text-rose-600 mx-auto flex items-center justify-center">
                <ShieldAlert className="w-6 h-6" />
              </div>
              <h2 className="text-lg font-extrabold text-slate-900">403 — Access Restricted</h2>
              <p className="text-xs text-slate-500 max-w-md mx-auto">
                The section <strong>{getNavItem(accessDeniedNav).label}</strong> is restricted to authorized{" "}
                {getNavItem(accessDeniedNav).superAdminOnly ? "Super Admin" : "Admin"} accounts and protected by server-side permissions.
              </p>
              <button
                type="button"
                onClick={() => {
                  setAccessDeniedNav(null);
                  setActiveNav("audit");
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                Return to Audit Studio
              </button>
            </div>
          )}

          {/* CRM Audit History Table */}
          {!accessDeniedNav && activeNav === "history" && !isGuest && (
            <AuditHistoryView
              audits={audits}
              loading={loadingHistory}
              selectedId={selected?.id || null}
              onSelect={(audit, domainAudits) => {
                handleSelect(audit, domainAudits);
                setActiveNav("audit");
              }}
              onDelete={handleDelete}
              onDeleteMany={handleDeleteMany}
              onRefresh={fetchAudits}
            />
          )}

          {/* Sitemap Extractor Tool */}
          {activeNav === "sitemap" && (
            <div className="bg-white rounded-2xl border border-slate-200/90 p-6 shadow-2xs">
              <SitemapExtractor
                isInline={true}
                onCheckCredit={() => checkToolCredit("single")}
                onConsumeCredit={() => consumeToolCredit("single")}
                onSendToBatchAudit={(urls) => {
                  setPendingBatchUrls(urls.join("\n"));
                  setActiveNav("audit");
                }}
                onExtractMetaForUrls={(urls) => {
                  setPendingMetaUrls(urls.join("\n"));
                  setActiveNav("meta");
                }}
                onAuditSinglePage={(url) => {
                  setActiveNav("audit");
                  handleAudit(url, "single", "deep");
                  setTimeout(() => resultsSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
                }}
              />
            </div>
          )}

          {/* Redirect Checker Tool */}
          {activeNav === "redirects" && (
            <div className="bg-white rounded-2xl border border-slate-200/90 p-6 shadow-2xs">
              <RedirectExtractor
                onCheckCredit={() => checkToolCredit("single")}
                onConsumeCredit={() => consumeToolCredit("single")}
                onAuditSinglePage={(url) => {
                  setActiveNav("audit");
                  handleAudit(url, "single", "deep");
                  setTimeout(() => resultsSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
                }}
              />
            </div>
          )}

          {/* Title / Meta / H1 Extractor Tool */}
          {activeNav === "meta" && (
            <div className="bg-white rounded-2xl border border-slate-200/90 p-6 shadow-2xs">
              <MetaExtractor
                initialUrls={pendingMetaUrls}
                onCheckCredit={() => checkToolCredit("single")}
                onConsumeCredit={() => consumeToolCredit("single")}
                onAuditSinglePage={(url) => {
                  setActiveNav("audit");
                  handleAudit(url, "single", "deep");
                  setTimeout(() => resultsSectionRef.current?.scrollIntoView({ behavior: "smooth", block: "start" }), 50);
                }}
              />
            </div>
          )}

          {/* Super Custom Pages Mode (Super Admin Only) */}
          {!accessDeniedNav && activeNav === "super-custom" && isSuperAdmin && (
            <Suspense
              fallback={
                <div className="flex items-center justify-center py-24">
                  <Loader2 className="w-8 h-8 text-indigo-500 animate-spin" />
                </div>
              }
            >
              <SuperCustomPages
                onCheckCredit={() => checkToolCredit("single")}
                onConsumeCredit={() => consumeToolCredit("single")}
              />
            </Suspense>
          )}

          {/* OD Queue Mode (Super Admin Only) */}
          {!accessDeniedNav && activeNav === "od-jobs" && isSuperAdmin && (
            <Suspense
              fallback={
                <div className="flex items-center justify-center py-24">
                  <Loader2 className="w-8 h-8 text-teal-500 animate-spin" />
                </div>
              }
            >
              <OdJobsView />
            </Suspense>
          )}

          {/* Site Accounts / Dashboard Mode (Super Admin Only) */}
          {!accessDeniedNav && activeNav === "site-dashboard" && isSuperAdmin && (
            <Suspense
              fallback={
                <div className="flex items-center justify-center py-24">
                  <Loader2 className="w-8 h-8 text-teal-500 animate-spin" />
                </div>
              }
            >
              <SiteDashboardView
                audits={audits}
                userId={user?.id || null}
                onRunAudit={(targetUrl, mode, depth) => {
                  setActiveNav("audit");
                  handleAudit(targetUrl, mode, depth);
                }}
                onSelectAudit={(a) => {
                  handleSelect(a);
                  setActiveNav("audit");
                }}
                onOpenAuditStudio={() => setActiveNav("audit")}
                initialSiteUrl={selected?.url || null}
              />
            </Suspense>
          )}

          {/* Subscription Pricing & Billing (INR / USD + Stripe & UPI QR) */}
          {!accessDeniedNav && activeNav === "pricing" && (
            <Suspense
              fallback={
                <div className="flex items-center justify-center py-24">
                  <Loader2 className="w-8 h-8 text-blue-600 animate-spin" />
                </div>
              }
            >
              <PricingBillingView
                account={platformAccount}
                isGuest={isGuest}
                detectedCountry={detectedCountry}
                onCountryChange={(c) => setDetectedCountry(c)}
                onAccountUpdated={(acct) => setPlatformAccount(acct)}
                onRequestSignIn={() => {
                  exitGuest();
                }}
              />
            </Suspense>
          )}

          {/* Account, Credits, Usage History & Unique Login Key */}
          {!accessDeniedNav && activeNav === "account" && !isGuest && (
            <Suspense
              fallback={
                <div className="flex items-center justify-center py-24">
                  <Loader2 className="w-8 h-8 text-blue-600 animate-spin" />
                </div>
              }
            >
              <AccountSubscriptionPanel
                onGoToPricing={() => setActiveNav("pricing")}
                onAccountLoaded={(acct) => setPlatformAccount(acct)}
              />
            </Suspense>
          )}

          {/* Admin Team Management (Max 5 Active Users) */}
          {!accessDeniedNav && activeNav === "team" && isAdmin && !isGuest && (
            <Suspense
              fallback={
                <div className="flex items-center justify-center py-24">
                  <Loader2 className="w-8 h-8 text-blue-600 animate-spin" />
                </div>
              }
            >
              <AdminTeamView onGoToPricing={() => setActiveNav("pricing")} />
            </Suspense>
          )}

          {/* Super Admin Platform Console */}
          {!accessDeniedNav && activeNav === "super-admin" && isSuperAdmin && (
            <Suspense
              fallback={
                <div className="flex items-center justify-center py-24">
                  <Loader2 className="w-8 h-8 text-blue-600 animate-spin" />
                </div>
              }
            >
              <SuperAdminDashboardView
                onVersionUpdated={(cur) => {
                  setCurrentVersion(cur);
                }}
              />
            </Suspense>
          )}

          {/* Primary Audit Studio */}
          {!accessDeniedNav && activeNav === "audit" && (
            <div className="space-y-6">
              <section className="grid grid-cols-1 xl:grid-cols-[1fr_320px] gap-6">
                {/* Audit Launch Card */}
                <div className="bg-white rounded-2xl border border-slate-200/90 p-6 shadow-2xs">
                  <div className="flex items-center justify-between mb-5 gap-3">
                    <div>
                      <h2 className="text-base font-extrabold text-slate-900 tracking-tight">
                        Launch Website Audit
                      </h2>
                      <p className="text-xs text-slate-400 mt-0.5">
                        Choose Single Page, Full Site Crawl, Batch URLs, or Staging inspection
                      </p>
                    </div>
                  </div>

                  <AuditForm
                    onAudit={handleAudit}
                    loading={loading}
                    paused={paused}
                    onPauseToggle={() => {
                      if (paused) {
                        setPaused(false);
                        pauseRef.current = false;
                      } else {
                        setPaused(true);
                        pauseRef.current = true;
                      }
                    }}
                    initialBatchUrls={pendingBatchUrls}
                    onOpenSitemapExtractor={() => setActiveNav("sitemap")}
                  />

                  {creditError && (
                    <div className="mt-4 flex items-start gap-2.5 p-3.5 rounded-xl bg-amber-50 text-amber-800 border border-amber-200 text-xs font-medium animate-fade-in">
                      <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5 text-amber-600" />
                      <span>{creditError}</span>
                    </div>
                  )}

                  {error && view === "single" && (
                    <div className="mt-4 flex items-start gap-2.5 p-3.5 rounded-xl bg-rose-50 text-rose-800 border border-rose-200 text-xs font-medium animate-fade-in">
                      <AlertCircle className="w-4 h-4 flex-shrink-0 mt-0.5 text-rose-600" />
                      <span>{error}</span>
                    </div>
                  )}
                </div>

                {/* Right Sidebar: Quota + Compact Quick-Jump Recent Audits */}
                <aside className="space-y-4">
                  {!isGuest && (
                    <CreditDisplay
                      platformAccount={platformAccount}
                      onUpgrade={() => setActiveNav("pricing")}
                    />
                  )}

                  {isGuest && (
                    <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs p-4 space-y-2.5">
                      <div className="flex items-center gap-2.5">
                        <div className="w-8 h-8 rounded-xl bg-teal-50 flex items-center justify-center text-teal-600">
                          <Ghost className="w-4 h-4" />
                        </div>
                        <div>
                          <p className="text-xs font-bold text-slate-800">Guest Pass Active</p>
                          <p className="text-[11px] text-slate-400">Daily IP allowance</p>
                        </div>
                      </div>

                      {guestCredits !== null && (
                        <div className="p-2.5 rounded-xl bg-teal-50/50 border border-teal-100 flex items-center justify-between">
                          <span className="text-xs text-slate-600 font-medium">Credits Left:</span>
                          <span className="text-xs font-extrabold text-teal-700 tabular-nums">{guestCredits} / 5</span>
                        </div>
                      )}

                      <p className="text-[11px] text-slate-400 leading-snug">
                        Sign in to save full audit history and unlock deep parallel scanning.
                      </p>
                    </div>
                  )}

                  {!isGuest && (
                    <div className="bg-white rounded-2xl border border-slate-200/90 shadow-2xs overflow-hidden">
                      <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100">
                        <div className="flex items-center gap-2">
                          <History className="w-3.5 h-3.5 text-teal-600" />
                          <p className="text-xs font-bold text-slate-800">Recent Audits</p>
                        </div>
                        <button
                          type="button"
                          onClick={() => setActiveNav("history")}
                          className="inline-flex items-center gap-1 text-[11px] font-bold text-teal-600 hover:text-teal-700 cursor-pointer"
                        >
                          <span>All ({audits.length})</span>
                          <ArrowRight className="w-3 h-3" />
                        </button>
                      </div>

                      <div className="divide-y divide-slate-100">
                        {loadingHistory ? (
                          <div className="flex items-center justify-center py-6">
                            <Loader2 className="w-4 h-4 text-slate-300 animate-spin" />
                          </div>
                        ) : audits.length === 0 ? (
                          <p className="text-xs text-slate-400 text-center py-6">No recent audits yet.</p>
                        ) : (
                          audits.slice(0, 5).map((item) => {
                            let host = item.url;
                            try {
                              host = new URL(item.url).hostname.replace(/^www\./, "");
                            } catch {
                              // keep raw
                            }
                            const isItemSelected = selected?.id === item.id;
                            return (
                              <button
                                key={item.id}
                                type="button"
                                onClick={() => handleSelect(item)}
                                className={`w-full flex items-center justify-between gap-2 px-4 py-2.5 text-left transition cursor-pointer ${
                                  isItemSelected ? "bg-teal-50/70" : "hover:bg-slate-50"
                                }`}
                              >
                                <div className="min-w-0">
                                  <p className="text-xs font-semibold text-slate-800 truncate">
                                    {host}
                                  </p>
                                  <p className="text-[10px] text-slate-400 uppercase tracking-wider font-medium">
                                    {item.audit_type || "single"}
                                  </p>
                                </div>
                                {item.score !== null ? (
                                  <span className={`text-xs font-extrabold tabular-nums ${scoreColor(item.score)}`}>
                                    {item.score}
                                  </span>
                                ) : (
                                  <span className="text-[11px] text-slate-400">—</span>
                                )}
                              </button>
                            );
                          })
                        )}
                      </div>
                    </div>
                  )}
                </aside>
              </section>

              {/* Section 2: Results / Scanner / Ready Hero */}
              <section ref={resultsSectionRef} className="bg-white rounded-2xl border border-slate-200/90 p-6 sm:p-8 shadow-2xs min-h-[420px]">
                {loading ? (
                  <ModernScanningState
                    url={selected?.url || (view === "crawl" ? crawlBaseUrl : "")}
                    isCrawl={view === "crawl"}
                  />
                ) : view === "crawl" && (crawlPages.length > 0 || isCrawling || error) ? (
                  <CrawlResultsView
                    pages={crawlPages}
                    baseUrl={crawlBaseUrl}
                    sitemapUrl={crawlSitemapUrl}
                    crawlProgress={crawlProgress}
                    isCrawling={isCrawling}
                    paused={paused}
                    totalDiscoveredUrls={crawlTotalDiscovered || undefined}
                    selectedSuites={activeSuites}
                    onOpenStealthQueue={isSuperAdmin ? () => setStealthQueueOpen(true) : undefined}
                  />
                ) : result && selected ? (
                  <ResultsView
                    result={result}
                    url={selected.url}
                    auditId={selected.id}
                    selectedSuites={activeSuites}
                    onDelete={() => handleDelete(selected.id)}
                    onCreateSiteDashboard={isSuperAdmin ? () => setActiveNav("site-dashboard") : undefined}
                  />
                ) : error ? (
                  <div className="flex flex-col items-center justify-center py-20 text-center animate-fade-in">
                    <div className="w-14 h-14 rounded-2xl bg-rose-50 border border-rose-200/80 flex items-center justify-center text-rose-500 mb-3.5">
                      <AlertCircle className="w-7 h-7" />
                    </div>
                    <p className="text-base font-bold text-slate-800">{error}</p>
                    <p className="text-xs text-slate-400 mt-1 max-w-sm">
                      {view === "crawl"
                        ? "Make sure your domain has an accessible sitemap.xml file."
                        : "Please verify the URL is live and try again."}
                    </p>
                  </div>
                ) : (
                  <ReadyHeroState
                    onSelectSample={(sampleUrl) => handleAudit(sampleUrl, "crawl", "standard")}
                  />
                )}
              </section>
            </div>
          )}
        </main>
      </div>

      {/* Account & Password Settings Modal */}
      {showAccountModal && (
        <Suspense fallback={null}>
          <AccountModal
            isOpen={showAccountModal}
            onClose={() => setShowAccountModal(false)}
            user={user}
            userName={userName}
            userEmail={user?.email || null}
            isAdmin={isAdmin}
            tier={effectiveRole}
            initialPromptSetPassword={initialPromptSetPassword}
          />
        </Suspense>
      )}

      {/* Stealth Mode Queue Modal */}
      {stealthQueueOpen && (
        <Suspense fallback={null}>
          <StealthQueueModal
            isOpen={stealthQueueOpen}
            onClose={() => setStealthQueueOpen(false)}
            onOpenReport={handleOpenStealthReport}
          />
        </Suspense>
      )}

      {/* Upgrade prompt modal for locked downloads/exports */}
      <ExportUpgradeModal />
    </div>
  );
}

export default App;
