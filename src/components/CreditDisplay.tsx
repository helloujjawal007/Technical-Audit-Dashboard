import { useEffect, useState } from "react";
import { Coins, ShieldCheck, Shield, ChevronDown, ChevronUp, Sparkles } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { ROLE_LABELS } from "@/lib/admin";
import { getAllCreditUsage, CREDITS_UPDATED_EVENT, type CreditUsage } from "@/lib/credits";

export function CreditDisplay() {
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

  if (!usage || !usage.daily) return null;

  const daily = usage.daily;
  const isSuperAdmin = effectiveRole === "super_admin";
  const isAdminRole = effectiveRole === "admin";
  const isPrivileged = isSuperAdmin || isAdminRole;
  const roleLabel = ROLE_LABELS[effectiveRole];
  const pct = daily.limit > 0 ? Math.min(100, Math.round((daily.used / daily.limit) * 100)) : 0;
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
              <p className="text-xs font-bold text-slate-800">{roleLabel} Tier</p>
              {isPrivileged && (
                <span
                  className={`flex items-center gap-0.5 px-1.5 py-0.2 rounded-full text-[10px] font-extrabold border ${
                    isSuperAdmin
                      ? "bg-amber-100 text-amber-800 border-amber-300"
                      : "bg-indigo-100 text-indigo-800 border-indigo-300"
                  }`}
                >
                  <Sparkles className={`w-2.5 h-2.5 ${isSuperAdmin ? "text-amber-600" : "text-indigo-600"}`} />
                  Active
                </span>
              )}
            </div>
            <p className="text-[11px] text-slate-400">
              {daily.limit} credits/day • 1 credit per click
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
                <span className="text-xs font-bold text-slate-700">Daily Credits</span>
              </div>
              <span className="text-xs font-medium text-slate-500">
                <span className="font-extrabold text-slate-800">{daily.used}</span>
                <span className="text-slate-400"> / {daily.limit} {daily.windowLabel}</span>
              </span>
            </div>

            <div className="h-2 bg-slate-100 rounded-full overflow-hidden p-0.5">
              <div
                className={`h-full bg-gradient-to-r ${barGradient} rounded-full transition-all duration-700 ease-out`}
                style={{ width: `${pct}%` }}
              />
            </div>

            <div className="flex items-center justify-between mt-1 text-[11px]">
              <span className={`font-semibold ${daily.remaining === 0 ? "text-rose-600" : "text-emerald-600"}`}>
                {daily.remaining} remaining
              </span>
              <span className="text-slate-400">{pct}% used</span>
            </div>
          </div>
          <p className="text-[10.5px] text-slate-400 leading-snug">
            Each run click across Audit Studio, Sitemap Extractor, Redirect Checker, Title / Meta / H1, and Super Custom Pages costs 1 credit.
          </p>
        </div>
      )}
    </div>
  );
}
