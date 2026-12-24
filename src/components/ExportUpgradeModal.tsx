import { Lock, ArrowUpRight, X, CheckCircle2 } from "lucide-react";
import { useExportAccess } from "@/lib/exportAccess";

export function ExportUpgradeModal() {
  const { promptOpen, promptMessage, isExpired, dismissPrompt, triggerUpgrade } = useExportAccess();

  if (!promptOpen) return null;

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-slate-900/50 backdrop-blur-xs p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="export-upgrade-title"
      onClick={dismissPrompt}
    >
      <div
        className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-md w-full p-6 space-y-4 animate-fade-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-amber-50 border border-amber-200 flex items-center justify-center text-amber-600 shrink-0">
              <Lock className="w-5 h-5" />
            </div>
            <div>
              <h3 id="export-upgrade-title" className="text-base font-extrabold text-slate-900">
                {isExpired ? "Subscription Expired" : "Upgrade to Download & Export"}
              </h3>
              <p className="text-xs text-slate-500">
                {isExpired ? "Renew your plan to restore exports" : "Paid feature — Free audits remain unlocked"}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={dismissPrompt}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100 cursor-pointer"
            aria-label="Close upgrade prompt"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <p className="text-xs text-slate-600 leading-relaxed">{promptMessage}</p>

        <div className="rounded-xl bg-slate-50 border border-slate-200/80 p-3.5 space-y-1.5 text-xs text-slate-700">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span>CSV, Excel / multi-tab XLSX, and ZIP bundle exports</span>
          </div>
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span>Client-ready PDF audit report generation & downloads</span>
          </div>
          <div className="flex items-center gap-2">
            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span>Higher daily credit limits & full team access on Admin plans</span>
          </div>
        </div>

        <div className="flex items-center justify-end gap-2.5 pt-1">
          <button
            type="button"
            onClick={dismissPrompt}
            className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 hover:bg-slate-50 cursor-pointer"
          >
            Continue Viewing
          </button>
          <button
            type="button"
            onClick={triggerUpgrade}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-blue-700 hover:bg-blue-800 text-white text-xs font-bold shadow-xs cursor-pointer"
          >
            <span>{isExpired ? "Renew Plan" : "Upgrade to Paid Plan"}</span>
            <ArrowUpRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
}
