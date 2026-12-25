import { useCallback, useEffect, useState } from "react";
import {
  ShieldCheck,
  Users,
  CreditCard,
  Tag,
  CheckCircle2,
  XCircle,
  RefreshCw,
  Loader2,
  AlertCircle,
  Settings2,
} from "lucide-react";
import {
  platformApi,
  type PaymentRecord,
  type PlatformAccountView,
  type PricingPayload,
  type VersionRecord,
} from "@/lib/platformApi";

interface SuperAdminDashboardViewProps {
  onVersionUpdated?: (current: string, history: VersionRecord[]) => void;
  onPricingUpdated?: () => void;
}

export function SuperAdminDashboardView({
  onVersionUpdated,
  onPricingUpdated,
}: SuperAdminDashboardViewProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tab, setTab] = useState<"overview" | "users" | "payments" | "pricing" | "version">("overview");

  const [metrics, setMetrics] = useState({
    totalUsers: 0,
    activeSubscribers: 0,
    adminAccounts: 0,
    guestUsers: 0,
    guestCreditsUsed: 0,
    revenueInr: 0,
    revenueUsd: 0,
    pendingPayments: 0,
  });
  const [accounts, setAccounts] = useState<PlatformAccountView[]>([]);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [versionHistory, setVersionHistory] = useState<VersionRecord[]>([]);
  const [currentVersion, setCurrentVersion] = useState("v1.1.0");

  // Pricing form
  const [inUser, setInUser] = useState(1);
  const [inAdmin, setInAdmin] = useState(1);
  const [usUser, setUsUser] = useState(5);
  const [usAdmin, setUsAdmin] = useState(19);
  const [guestCredits, setGuestCredits] = useState(5);
  const [freeDaily, setFreeDaily] = useState(5);
  const [userDaily, setUserDaily] = useState(50);
  const [adminDaily, setAdminDaily] = useState(200);
  const [savingPricing, setSavingPricing] = useState(false);

  // Version form
  const [newVersion, setNewVersion] = useState("");
  const [publishingVersion, setPublishingVersion] = useState(false);

  // Payment matching / filter
  const [paymentSearch, setPaymentSearch] = useState("");
  const [paymentStatusFilter, setPaymentStatusFilter] = useState<"all" | "pending" | "pending_verification" | "succeeded" | "failed">("all");

  // User & Admin directory filter
  const [userSearch, setUserSearch] = useState("");
  const [userFilter, setUserFilter] = useState<"all" | "paid" | "admins" | "free">("all");

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await platformApi.getSuperOverview();
      setMetrics(data.metrics);
      setAccounts(data.accounts);
      setPayments(data.payments);
      setCurrentVersion(data.version.current);
      setVersionHistory(data.version.history);

      const p = data.pricing as PricingPayload["regions"] & { limits: PricingPayload["limits"] };
      setInUser(p.IN.userMonthly);
      setInAdmin(p.IN.adminMonthly);
      setUsUser(p.US.userMonthly);
      setUsAdmin(p.US.adminMonthly);
      setGuestCredits(p.limits.guestCredits);
      setFreeDaily(p.limits.freeDailyCredits);
      setUserDaily(p.limits.userDailyCredits);
      setAdminDaily(p.limits.adminDailyCredits);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load Super Admin console.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  const handleSavePricing = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPricing(true);
    setError(null);
    setNotice(null);
    try {
      await platformApi.updatePricing({
        inUserMonthly: inUser,
        inAdminMonthly: inAdmin,
        usUserMonthly: usUser,
        usAdminMonthly: usAdmin,
        guestCredits,
        freeDailyCredits: freeDaily,
        userDailyCredits: userDaily,
        adminDailyCredits: adminDaily,
      });
      setNotice("Backend pricing & credit limits updated immediately.");
      onPricingUpdated?.();
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save pricing.");
    } finally {
      setSavingPricing(false);
    }
  };

  const handlePublishVersion = async (e: React.FormEvent) => {
    e.preventDefault();
    setPublishingVersion(true);
    setError(null);
    setNotice(null);
    try {
      const res = await platformApi.publishVersion(newVersion.trim());
      setCurrentVersion(res.currentVersion);
      setVersionHistory(res.versions);
      setNewVersion("");
      setNotice(`Updated version to ${res.currentVersion}.`);
      onVersionUpdated?.(res.currentVersion, res.versions);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not publish version.");
    } finally {
      setPublishingVersion(false);
    }
  };

  const handleVerifyPayment = async (id: string, approve: boolean) => {
    setError(null);
    setNotice(null);
    try {
      await platformApi.verifyPayment(id, approve);
      setNotice(approve ? "Payment verified and subscription activated." : "Payment marked as rejected.");
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update payment status.");
    }
  };

  const handleAccountAction = async (
    accountId: string,
    patch: Parameters<typeof platformApi.updateAccountAdmin>[1]
  ) => {
    setError(null);
    try {
      await platformApi.updateAccountAdmin(accountId, patch);
      setNotice("Account updated.");
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not update account.");
    }
  };

  if (loading) {
    return (
      <div className="flex items-center justify-center py-20 text-slate-400">
        <Loader2 className="w-6 h-6 animate-spin" />
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2.5">
          <div className="w-9 h-9 rounded-xl bg-slate-900 text-amber-400 flex items-center justify-center">
            <ShieldCheck className="w-5 h-5" />
          </div>
          <div>
            <h2 className="text-base font-extrabold text-slate-900">Super Admin Platform Console</h2>
            <p className="text-xs text-slate-500">
              Global users, subscriptions, revenue, pricing rules, and version management · Current:{" "}
              <span className="font-mono font-bold text-slate-700">{currentVersion}</span>
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={loadOverview}
          className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          <span>Refresh</span>
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-xs font-semibold text-rose-700 flex items-center gap-2">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {notice && (
        <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-xs font-semibold text-emerald-800 flex items-center gap-2">
          <CheckCircle2 className="w-4 h-4 shrink-0" />
          <span>{notice}</span>
        </div>
      )}

      {/* Tabs */}
      <div className="flex overflow-x-auto gap-1.5 border-b border-slate-200 pb-3">
        {(
          [
            { key: "overview", label: "Overview", icon: ShieldCheck },
            { key: "users", label: `Users & Admins (${accounts.length})`, icon: Users },
            { key: "payments", label: `Payments (${metrics.pendingPayments} pending)`, icon: CreditCard },
            { key: "pricing", label: "Pricing & Credits", icon: Settings2 },
            { key: "version", label: `Versions (${currentVersion})`, icon: Tag },
          ] as const
        ).map((t) => {
          const Icon = t.icon;
          const active = tab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              onClick={() => setTab(t.key)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 transition cursor-pointer ${
                active
                  ? "bg-slate-900 text-white"
                  : "bg-white border border-slate-200 text-slate-600 hover:bg-slate-50"
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {tab === "overview" && (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Registered Users</p>
            <p className="text-2xl font-extrabold text-slate-900 mt-1 tabular-nums">{metrics.totalUsers}</p>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Active Subscribers</p>
            <p className="text-2xl font-extrabold text-emerald-700 mt-1 tabular-nums">{metrics.activeSubscribers}</p>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Admin Accounts</p>
            <p className="text-2xl font-extrabold text-blue-700 mt-1 tabular-nums">{metrics.adminAccounts}</p>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Guest Visitors</p>
            <p className="text-2xl font-extrabold text-slate-900 mt-1 tabular-nums">{metrics.guestUsers}</p>
            <p className="text-[11px] text-slate-400 mt-0.5">{metrics.guestCreditsUsed} guest credits used</p>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4 sm:col-span-2">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Verified Revenue (India · INR)</p>
            <p className="text-2xl font-extrabold text-slate-900 mt-1 tabular-nums">₹{metrics.revenueInr.toLocaleString()}</p>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-4 sm:col-span-2">
            <p className="text-[11px] font-bold uppercase tracking-wider text-slate-400">Verified Revenue (USA · USD)</p>
            <p className="text-2xl font-extrabold text-slate-900 mt-1 tabular-nums">${metrics.revenueUsd.toLocaleString()}</p>
          </div>
        </div>
      )}

      {tab === "users" && (
        <div className="space-y-3">
          <div className="bg-white rounded-xl border border-slate-200 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <input
              type="text"
              value={userSearch}
              onChange={(e) => setUserSearch(e.target.value)}
              placeholder="Search users/admins by email, user ID, or UTR reference..."
              className="flex-1 px-3.5 py-2 rounded-lg border border-slate-200 text-xs text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
            />
            <div className="flex items-center gap-1.5 flex-wrap">
              {(
                [
                  { id: "all", label: `All (${accounts.length})` },
                  { id: "paid", label: "Paid Only" },
                  { id: "admins", label: "Admins" },
                  { id: "free", label: "Free / Expired" },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setUserFilter(f.id)}
                  className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                    userFilter === f.id
                      ? "bg-slate-900 text-white"
                      : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 overflow-x-auto">
          <table className="w-full min-w-[780px] text-left text-xs">
            <thead className="bg-slate-50 border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-500">
              <tr>
                <th className="py-2.5 px-4 font-bold">Account</th>
                <th className="py-2.5 px-3 font-bold">Role & Tier</th>
                <th className="py-2.5 px-3 font-bold">Payment Reference & Time</th>
                <th className="py-2.5 px-3 font-bold">Country / IP</th>
                <th className="py-2.5 px-3 font-bold">Status</th>
                <th className="py-2.5 px-4 font-bold text-right">Assign Tier & Controls</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {accounts
                .filter((a) => {
                  if (userFilter === "paid" && !a.hasActivePaidAccess) return false;
                  if (userFilter === "admins" && a.role !== "admin" && a.role !== "super_admin") return false;
                  if (userFilter === "free" && a.hasActivePaidAccess) return false;
                  const q = userSearch.trim().toLowerCase();
                  if (!q) return true;
                  const acctPayments = payments.filter((p) => p.accountId === a.id);
                  const matchesRef = acctPayments.some((p) => (p.upiReference || "").toLowerCase().includes(q));
                  return (
                    a.email.toLowerCase().includes(q) ||
                    a.id.toLowerCase().includes(q) ||
                    a.fullName.toLowerCase().includes(q) ||
                    matchesRef
                  );
                })
                .map((a) => {
                  const userPayments = payments.filter((p) => p.accountId === a.id);
                  const latestPayment = userPayments[0] || null;
                  const paidAt = latestPayment
                    ? new Date(latestPayment.verifiedAt || latestPayment.createdAt).toLocaleString()
                    : null;

                  return (
                <tr key={a.id} className="hover:bg-slate-50/70">
                  <td className="py-3 px-4">
                    <p className="font-bold text-slate-900">{a.email}</p>
                    <p className="text-[11px] font-mono text-slate-400">{a.id} · {a.loginKeyPrefix}</p>
                  </td>
                  <td className="py-3 px-3">
                    <div className="uppercase text-[10px] font-bold text-slate-700">{a.role}</div>
                    <div>
                      <span className="font-bold capitalize text-slate-800">{a.subscription.planId}</span>{" "}
                      <span className="text-[10px] text-slate-400">({a.subscription.status})</span>
                    </div>
                  </td>
                  <td className="py-3 px-3 text-[11px]">
                    {latestPayment ? (
                      <div className="space-y-0.5">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-bold text-slate-800">
                            {latestPayment.currency === "INR" ? `₹${latestPayment.amount}` : `$${latestPayment.amount}`}
                          </span>
                          <span className="text-[10px] uppercase text-slate-500">{latestPayment.provider}</span>
                          {latestPayment.upiReference ? (
                            <span className="px-1.5 py-0.5 rounded bg-blue-50 border border-blue-200 font-mono text-[10px] font-bold text-blue-800 select-all">
                              UTR: {latestPayment.upiReference}
                            </span>
                          ) : latestPayment.status === "pending" ? (
                            <span className="px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-[10px] font-bold text-amber-700">
                              QR Opened
                            </span>
                          ) : null}
                        </div>
                        <div className="text-[10px] text-slate-400">
                          {paidAt} · <span className="uppercase font-semibold">{latestPayment.status}</span>
                        </div>
                      </div>
                    ) : (
                      <span className="text-slate-400">No payment recorded</span>
                    )}
                  </td>
                  <td className="py-3 px-3 text-[11px] text-slate-600">
                    {a.country} · <span className="font-mono">{a.networkIp}</span>
                  </td>
                  <td className="py-3 px-3">
                    <span
                      className={`inline-flex px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                        a.status === "active"
                          ? "bg-emerald-100 text-emerald-800"
                          : "bg-rose-100 text-rose-700"
                      }`}
                    >
                      {a.status}
                    </span>
                  </td>
                  <td className="py-3 px-4 text-right whitespace-nowrap space-x-1.5">
                    {a.role !== "super_admin" && (
                      <div className="inline-flex items-center gap-1.5 flex-wrap justify-end">
                        <select
                          aria-label={`Assign tier for ${a.email}`}
                          value={a.hasActivePaidAccess ? a.subscription.planId : "free"}
                          onChange={(e) => {
                            const val = e.target.value as "free" | "user" | "admin";
                            handleAccountAction(a.id, { grantPlan: val, months: 1 });
                          }}
                          className="px-2 py-1 rounded border border-slate-200 bg-white text-[10px] font-bold text-slate-700 cursor-pointer"
                        >
                          <option value="free">Free Tier</option>
                          <option value="user">User Tier (1m)</option>
                          <option value="admin">Admin Tier (1m)</option>
                        </select>
                        <button
                          type="button"
                          onClick={() => handleAccountAction(a.id, { grantPlan: "user", months: 1 })}
                          className="px-2 py-1 rounded border border-blue-200 text-blue-700 hover:bg-blue-50 text-[10px] font-bold cursor-pointer"
                        >
                          +1m User
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAccountAction(a.id, { grantPlan: "admin", months: 1 })}
                          className="px-2 py-1 rounded border border-emerald-200 text-emerald-700 hover:bg-emerald-50 text-[10px] font-bold cursor-pointer"
                        >
                          +1m Admin
                        </button>
                        <button
                          type="button"
                          onClick={() => handleAccountAction(a.id, { expireNow: true })}
                          className="px-2 py-1 rounded border border-amber-200 text-amber-700 hover:bg-amber-50 text-[10px] font-bold cursor-pointer"
                        >
                          Expire
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            handleAccountAction(a.id, {
                              status: a.status === "active" ? "suspended" : "active",
                            })
                          }
                          className="px-2 py-1 rounded border border-slate-200 text-slate-600 hover:bg-slate-100 text-[10px] font-bold cursor-pointer"
                        >
                          {a.status === "active" ? "Suspend" : "Activate"}
                        </button>
                      </div>
                    )}
                  </td>
                </tr>
                  );
                })}
            </tbody>
          </table>
          </div>
        </div>
      )}

      {tab === "payments" && (
        <div className="space-y-3">
          <div className="bg-white rounded-xl border border-slate-200 p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
            <input
              type="text"
              value={paymentSearch}
              onChange={(e) => setPaymentSearch(e.target.value)}
              placeholder="Match by UTR reference number, user email, or transaction ID..."
              className="flex-1 px-3.5 py-2 rounded-lg border border-slate-200 text-xs font-mono text-slate-800 focus:outline-none focus:ring-2 focus:ring-blue-500/20"
            />
            <div className="flex items-center gap-1.5 flex-wrap">
              {(
                [
                  { id: "all", label: "All" },
                  { id: "pending", label: `QR Opened (${payments.filter((p) => p.status === "pending").length})` },
                  { id: "pending_verification", label: `UTR Pending (${metrics.pendingPayments})` },
                  { id: "succeeded", label: "Approved" },
                  { id: "failed", label: "Rejected" },
                ] as const
              ).map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => setPaymentStatusFilter(f.id)}
                  className={`px-2.5 py-1.5 rounded-lg text-[11px] font-bold transition cursor-pointer ${
                    paymentStatusFilter === f.id
                      ? "bg-slate-900 text-white"
                      : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
          </div>

          <div className="bg-white rounded-xl border border-slate-200 overflow-x-auto">
          {(() => {
            const q = paymentSearch.trim().toLowerCase();
            const filteredPayments = payments.filter((p) => {
              if (paymentStatusFilter !== "all" && p.status !== paymentStatusFilter) return false;
              if (!q) return true;
              return (
                (p.upiReference || "").toLowerCase().includes(q) ||
                p.accountEmail.toLowerCase().includes(q) ||
                p.id.toLowerCase().includes(q)
              );
            });
            if (filteredPayments.length === 0) {
              return (
                <div className="py-12 text-center text-xs text-slate-400">
                  {payments.length === 0
                    ? "No payment transactions recorded yet."
                    : "No payments match your search or filter."}
                </div>
              );
            }
            return (
            <table className="w-full min-w-[760px] text-left text-xs">
              <thead className="bg-slate-50 border-b border-slate-200 text-[11px] uppercase tracking-wider text-slate-500">
                <tr>
                  <th className="py-2.5 px-4 font-bold">Transaction</th>
                  <th className="py-2.5 px-3 font-bold">User</th>
                  <th className="py-2.5 px-3 font-bold">Plan & Amount</th>
                  <th className="py-2.5 px-3 font-bold">UTR / Reference</th>
                  <th className="py-2.5 px-3 font-bold">Status</th>
                  <th className="py-2.5 px-4 font-bold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredPayments.map((p) => (
                  <tr key={p.id}>
                    <td className="py-3 px-4 font-mono text-[11px] text-slate-700">
                      <div>{p.id}</div>
                      <div className="text-[10px] text-slate-400 font-sans">
                        {new Date(p.createdAt).toLocaleString()}
                      </div>
                    </td>
                    <td className="py-3 px-3 font-medium text-slate-800">{p.accountEmail}</td>
                    <td className="py-3 px-3 font-bold capitalize">
                      {p.planId} · {p.currency === "INR" ? `₹${p.amount}` : `$${p.amount}`}
                    </td>
                    <td className="py-3 px-3 text-[11px] text-slate-600">
                      <span className="uppercase font-semibold text-slate-500">{p.provider}</span>
                      {p.upiReference ? (
                        <span className="ml-1.5 inline-flex px-2 py-0.5 rounded bg-blue-50 border border-blue-200 font-mono font-bold text-blue-800 select-all">
                          {p.upiReference}
                        </span>
                      ) : p.status === "pending" ? (
                        <span className="ml-1.5 inline-flex px-2 py-0.5 rounded bg-amber-50 border border-amber-200 font-semibold text-amber-700">
                          QR Opened (awaiting UTR)
                        </span>
                      ) : null}
                    </td>
                    <td className="py-3 px-3">
                      <span
                        className={`inline-flex px-2 py-0.5 rounded text-[10px] font-bold uppercase ${
                          p.status === "succeeded"
                            ? "bg-emerald-100 text-emerald-800"
                            : p.status === "pending_verification" || p.status === "pending"
                            ? "bg-amber-100 text-amber-800"
                            : "bg-rose-100 text-rose-700"
                        }`}
                      >
                        {p.status === "pending" ? "QR Opened" : p.status}
                      </span>
                    </td>
                    <td className="py-3 px-4 text-right whitespace-nowrap">
                      {(p.status === "pending_verification" || p.status === "pending") && (
                        <div className="inline-flex gap-1.5">
                          <button
                            type="button"
                            onClick={() => handleVerifyPayment(p.id, true)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-emerald-700 hover:bg-emerald-800 text-white text-[10px] font-bold cursor-pointer"
                          >
                            <CheckCircle2 className="w-3 h-3" />
                            Activate 1m
                          </button>
                          <button
                            type="button"
                            onClick={() => handleVerifyPayment(p.id, false)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded bg-rose-600 hover:bg-rose-700 text-white text-[10px] font-bold cursor-pointer"
                          >
                            <XCircle className="w-3 h-3" />
                            Reject
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            );
          })()}
          </div>
        </div>
      )}

      {tab === "pricing" && (
        <form onSubmit={handleSavePricing} className="bg-white rounded-xl border border-slate-200 p-5 space-y-5">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-5">
            <div className="space-y-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">India Monthly Pricing (INR)</h3>
              <label className="block text-xs font-semibold text-slate-700">
                User Plan (₹)
                <input
                  type="number"
                  min={1}
                  value={inUser}
                  onChange={(e) => setInUser(Number(e.target.value))}
                  className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-200 text-xs"
                />
              </label>
              <label className="block text-xs font-semibold text-slate-700">
                Admin Plan — Max 5 Users (₹)
                <input
                  type="number"
                  min={1}
                  value={inAdmin}
                  onChange={(e) => setInAdmin(Number(e.target.value))}
                  className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-200 text-xs"
                />
              </label>
            </div>

            <div className="space-y-3">
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-500">USA Monthly Pricing (USD)</h3>
              <label className="block text-xs font-semibold text-slate-700">
                User Plan ($)
                <input
                  type="number"
                  min={1}
                  value={usUser}
                  onChange={(e) => setUsUser(Number(e.target.value))}
                  className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-200 text-xs"
                />
              </label>
              <label className="block text-xs font-semibold text-slate-700">
                Admin Plan — Max 5 Users ($)
                <input
                  type="number"
                  min={1}
                  value={usAdmin}
                  onChange={(e) => setUsAdmin(Number(e.target.value))}
                  className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-200 text-xs"
                />
              </label>
            </div>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-3 pt-2 border-t border-slate-100">
            <label className="block text-xs font-semibold text-slate-700">
              Guest Credits
              <input
                type="number"
                min={0}
                value={guestCredits}
                onChange={(e) => setGuestCredits(Number(e.target.value))}
                className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-200 text-xs"
              />
            </label>
            <label className="block text-xs font-semibold text-slate-700">
              Free Daily
              <input
                type="number"
                min={0}
                value={freeDaily}
                onChange={(e) => setFreeDaily(Number(e.target.value))}
                className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-200 text-xs"
              />
            </label>
            <label className="block text-xs font-semibold text-slate-700">
              User Daily
              <input
                type="number"
                min={1}
                value={userDaily}
                onChange={(e) => setUserDaily(Number(e.target.value))}
                className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-200 text-xs"
              />
            </label>
            <label className="block text-xs font-semibold text-slate-700">
              Admin Daily
              <input
                type="number"
                min={1}
                value={adminDaily}
                onChange={(e) => setAdminDaily(Number(e.target.value))}
                className="mt-1 w-full px-3 py-2 rounded-lg border border-slate-200 text-xs"
              />
            </label>
          </div>

          <button
            type="submit"
            disabled={savingPricing}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
          >
            {savingPricing && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>Save Backend Pricing & Limits</span>
          </button>
        </form>
      )}

      {tab === "version" && (
        <div className="space-y-5">
          <form onSubmit={handlePublishVersion} className="bg-white rounded-xl border border-slate-200 p-5 space-y-3">
            <h3 className="text-sm font-bold text-slate-900">Update Application Version</h3>
            <p className="text-xs text-slate-500">
              Format: <code className="font-mono font-bold">vX.Y.Z</code>. Version also auto-increments on every push to GitHub.
            </p>
            <div className="flex flex-wrap items-center gap-3">
              <input
                type="text"
                value={newVersion}
                onChange={(e) => setNewVersion(e.target.value)}
                placeholder="v1.1.1"
                required
                className="w-full sm:w-56 px-3.5 py-2 rounded-lg border border-slate-200 font-mono text-xs"
              />
              <button
                type="submit"
                disabled={publishingVersion}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold disabled:opacity-50 cursor-pointer"
              >
                {publishingVersion && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>Update Version</span>
              </button>
            </div>
          </form>

          <div className="space-y-2">
            {versionHistory.map((v, idx) => (
              <div key={v.version} className="bg-white rounded-xl border border-slate-200 px-4 py-3 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="font-mono text-xs font-extrabold text-slate-900">{v.version}</span>
                  {idx === 0 && (
                    <span className="text-[10px] font-bold uppercase px-2 py-0.5 rounded bg-blue-700 text-white">
                      Current
                    </span>
                  )}
                </div>
                <span className="text-[11px] text-slate-400">
                  {new Date(v.releaseDate).toLocaleDateString()}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
