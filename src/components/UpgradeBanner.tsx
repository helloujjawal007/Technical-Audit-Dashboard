import { ArrowUpRight, AlertTriangle, Sparkles } from "lucide-react";

interface UpgradeBannerProps {
  visible: boolean;
  isGuest: boolean;
  remainingCredits: number | null;
  limitCredits: number;
  isExpired?: boolean;
  onUpgrade: () => void;
}

export function UpgradeBanner({
  visible,
  isGuest,
  remainingCredits,
  limitCredits,
  isExpired = false,
  onUpgrade,
}: UpgradeBannerProps) {
  if (!visible) return null;

  const exhausted = remainingCredits !== null && remainingCredits <= 0;

  return (
    <div
      className={`rounded-xl border px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
        exhausted || isExpired
          ? "bg-rose-50 border-rose-200 text-rose-900"
          : "bg-blue-50/80 border-blue-200 text-slate-800"
      }`}
    >
      <div className="flex items-start sm:items-center gap-3 min-w-0">
        <div
          className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${
            exhausted || isExpired ? "bg-rose-100 text-rose-600" : "bg-blue-100 text-blue-700"
          }`}
        >
          {exhausted || isExpired ? (
            <AlertTriangle className="w-4 h-4" />
          ) : (
            <Sparkles className="w-4 h-4" />
          )}
        </div>
        <div className="min-w-0">
          <p className="text-xs sm:text-sm font-bold leading-snug">
            {isExpired
              ? "Your subscription has expired. Renew now to restore paid features and daily credits."
              : exhausted
              ? isGuest
                ? "Your free guest credits are exhausted. Register or upgrade to continue running audits."
                : "Your free weekly credits are exhausted (5/week per user & network IP). Upgrade to a paid plan for higher daily limits."
              : isGuest
              ? "You're currently using the Free Guest Plan. Upgrade now to unlock more credits and access premium features."
              : "You're currently using the Free Plan. Upgrade now to unlock more credits and access premium features."}
          </p>
          {remainingCredits !== null && !isExpired && (
            <p className="text-[11px] text-slate-600 mt-0.5 tabular-nums">
              Remaining credits: <strong className={exhausted ? "text-rose-700" : "text-slate-900"}>{remainingCredits}</strong> / {limitCredits}
              {isGuest ? " (fixed weekly allowance, no carry-forward)" : " this week (no carry-forward)"}
            </p>
          )}
        </div>
      </div>

      <button
        type="button"
        onClick={onUpgrade}
        className={`w-full sm:w-auto inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-lg text-xs font-bold whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
          exhausted || isExpired
            ? "bg-rose-600 hover:bg-rose-700 text-white"
            : "bg-blue-700 hover:bg-blue-800 text-white"
        }`}
      >
        <span>{isExpired ? "Renew Subscription" : "Upgrade to Paid Plan"}</span>
        <ArrowUpRight className="w-3.5 h-3.5" />
      </button>
    </div>
  );
}
