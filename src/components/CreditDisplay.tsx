import { useEffect, useState } from "react";
import { Coins, ShieldCheck, Shield, ChevronDown, ChevronUp, Sparkles, ArrowUpRight } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { ROLE_LABELS } from "@/lib/admin";
import { getAllCreditUsage, CREDITS_UPDATED_EVENT, type CreditUsage } from "@/lib/credits";
import type { PlatformAccountView } from "@/lib/platformApi";

interface CreditDisplayProps {
  platformAccount?: PlatformAccountView | null;
  onUpgrade?: () => void;
}

export function CreditDisplay({ platformAccount, onUpgrade }: CreditDisplayProps) {
  const { user, effectiveRole } = useAuth();
  const [usage, setUsage] = useState<Record<string, CreditUsage> | null>(null);
  const [expanded, setExpanded] = useState(true);

  useEffect(() => {
    if (!user) return;
    const load = () => {
      getAllCreditUsage(user.id, effectiveRole).then(setUsage);
    };
    load();
    window.addEventListener(CREDITS_UPDATED_EVENT, load);
    return () => {
      window.removeEventListener(CREDITS_UPDATED_EVENT, load);
    };
  }, [user, effectiveRole]);

  // Prefer authoritative platformAccount when available so Free (5/week) vs Paid (50 or 200/day) is exact
  const hasPlatform = Boolean(platformAccount);
  const isSuperAdmin = hasPlatform
    ? platformAccount!.role === "super_admin"
    : effectiveRole === "super_admin";
  const isPaidActive = hasPlatform ? platformAccount!.hasActivePaidAccess : false;
  const isAdminRole = hasPlatform
    ? isPaidActive && (platformAccount!.subscription.planId === "admin" || platformAccount!.role === "admin")
    : effectiveRole === "admin";
  const isFreeTier = hasPlatform ? !isSuperAdmin && !isPaidActive : false;
  const isPrivileged = isSuperAdmin || isAdminRole || isPaidActive;

  if (!hasPlatform && (!usage || !usage.daily)) return null;

  const limit = hasPlatform ? platformAccount!.credits.dailyLimit : usage!.daily.limit;
  const remaining = hasPlatform ? platformAccount!.credits.remaining : usage!.daily.remaining;
  const used = hasPlatform
    ? Math.max(0, limit - remaining)
    : usage!.daily.used;
  const windowUnit = isFreeTier ? "week" : "day";
  const windowLabel = `per ${windowUnit}`;

  const tierTitle = isSuperAdmin
    ? "Super Admin Tier"
    : isAdminRole
    ? "Admin Tier"
    : isFreeTier
    ? "Free Tier"
    : hasPlatform
    ? "User Tier"
    : `${ROLE_LABELS[effectiveRole]} Tier`;

  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  const barGradient =
    pct >= 100
      ? "from-rose-500 to-red-600"
      : pct >= 80
      ? "from-amber-400 to-orange-500"
      : "from-teal-500 to-emerald-500";

  return (
    <div className="bg-white rounded-2xl border border-slate-200/90 shadow-sm overflow-hidden transition-all hover:shadow-md">
      {/* Header */}
      <button
        onClick={() => setExpanded(!expanded)}
        className="w-full flex items-center justify-between p-4 hover:bg-slate-50/70 transition-colors cursor-pointer"
      >
        <div className="flex items-center gap-3">
          <div
            className={`w-9 h-9 rounded-xl flex items-center justify-center shadow-xs ${
              isSuperAdmin
                ? "bg-gradient-to-br from-amber-400 to-orange-500 text-white"
                : isAdminRole
                ? "bg-gradient-to-br from-indigo-500 to-violet-600 text-white"
                : isPaidActive
                ? "bg-gradient-to-br from-teal-500 to-emerald-600 text-white"
                : "bg-teal-50 text-teal-600 border border-teal-200/50"
            }`}
          >
            {isSuperAdmin ? (
              <ShieldCheck className="w-5 h-5" />
            ) : isAdminRole ? (
              <Shield className="w-5 h-5" />
            ) : (
              <Coins className="w-5 h-5" />
            )}
          </div>
          <div className="text-left">
            <div className="flex items-center gap-1.5">
              <p className="text-xs font-bold text-slate-800">{tierTitle}</p>
              {isPrivileged && (
                <span
                  className={`flex items-center gap-0.5 px-1.5 py-0.2 rounded-full text-[10px] font-extrabold border ${
                    isSuperAdmin
                      ? "bg-amber-100 text-amber-800 border-amber-300"
                      : isAdminRole
                      ? "bg-indigo-100 text-indigo-800 border-indigo-300"
                      : "bg-emerald-100 text-emerald-800 border-emerald-300"
                  }`}
                >
                  <Sparkles
                    className={`w-2.5 h-2.5 ${
                      isSuperAdmin ? "text-amber-600" : isAdminRole ? "text-indigo-600" : "text-emerald-600"
                    }`}
                  />
                  Active
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-400">
              {limit} credits/{windowUnit} • 1 credit per click
            </p>
          </div>
        </div>

        <div className="p-1 rounded-lg text-slate-400 hover:text-slate-600">
          {expanded ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
        </div>
      </button>

      {/* Expanded details */}
      {expanded && (
        <div className="px-4 pb-4 space-y-3 border-t border-slate-100/80 animate-fade-in">
          <div className="pt-2">
            <div className="flex items-center justify-between mb-1.5">
              <div className="flex items-center gap-2">
                <div className="w-6 h-6 rounded-lg bg-slate-100 flex items-center justify-center">
                  <Coins className="w-3.5 h-3.5 text-slate-600" />
                </div>
                <span className="text-xs font-bold text-slate-700">
                  {isFreeTier ? "Weekly Credits" : "Daily Credits"}
                </span>
              </div>
              <span className="text-xs font-medium text-slate-500">
                <span className="font-extrabold text-slate-800">{used}</span>
                <span className="text-slate-400"> / {limit} {windowLabel}</span>
              </span>
            </div>

            <div className="h-2 bg-slate-100 rounded-full overflow-hidden p-0.5">
              <div
                className={`h-full bg-gradient-to-r ${barGradient} rounded-full transition-all duration-700 ease-out`}
                style={{ width: `${pct}%` }}
              />
            </div>

            <div className="flex items-center justify-between mt-1 text-[11px]">
              <span className={`font-semibold ${remaining === 0 ? "text-rose-600" : "text-emerald-600"}`}>
                {remaining} remaining
              </span>
              <span className="text-slate-400">{pct}% used</span>
            </div>
          </div>

          <p className="text-[10.5px] text-slate-400 leading-snug">
            Each run click across Audit Studio, Sitemap Extractor, Redirect Checker, Title / Meta / H1, and Super Custom Pages costs 1 credit.
          </p>

          {isFreeTier && onUpgrade && (
            <button
              type="button"
              onClick={onUpgrade}
              className="w-full py-2 px-3 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-[11px] font-bold transition flex items-center justify-center gap-1.5 cursor-pointer"
            >
              <span>Upgrade to User Tier (50 credits/day)</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}
    </div>
  );
}
