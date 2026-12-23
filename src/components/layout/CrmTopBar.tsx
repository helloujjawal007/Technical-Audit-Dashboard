import { Menu, Plus, Radio, Zap } from "lucide-react";
import { getNavItem, type NavPage } from "@/config/navigation";

interface CrmTopBarProps {
  activeNav: NavPage;
  onOpenMobileMenu: () => void;
  onNewAudit: () => void;
  isAdmin: boolean;
  odActiveCount: number;
  stealthActiveCount: number;
  onOpenOdJobs: () => void;
  onOpenStealthQueue: () => void;
}

export function CrmTopBar({
  activeNav,
  onOpenMobileMenu,
  onNewAudit,
  isAdmin,
  odActiveCount,
  stealthActiveCount,
  onOpenOdJobs,
  onOpenStealthQueue,
}: CrmTopBarProps) {
  const current = getNavItem(activeNav);
  const Icon = current.icon;

  return (
    <header className="sticky top-0 z-20 h-16 bg-white/90 backdrop-blur-md border-b border-slate-200/80 px-4 sm:px-6 flex items-center justify-between gap-4">
      <div className="flex items-center gap-3 min-w-0">
        <button
          type="button"
          onClick={onOpenMobileMenu}
          className="lg:hidden p-2 rounded-xl text-slate-600 hover:text-slate-900 hover:bg-slate-100 border border-slate-200/80 transition cursor-pointer"
          aria-label="Open menu"
        >
          <Menu className="w-4 h-4" />
        </button>

        <div className="hidden sm:flex w-9 h-9 rounded-xl bg-slate-100 border border-slate-200/80 items-center justify-center text-teal-600 flex-shrink-0">
          <Icon className="w-4 h-4" />
        </div>

        <div className="min-w-0">
          <h1 className="text-sm sm:text-base font-extrabold text-slate-900 tracking-tight truncate">
            {current.label}
          </h1>
          <p className="text-[11px] text-slate-500 truncate hidden sm:block">
            {current.subtitle}
          </p>
        </div>
      </div>

      <div className="flex items-center gap-2 flex-shrink-0">
        {isAdmin && odActiveCount > 0 && (
          <button
            type="button"
            onClick={onOpenOdJobs}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-amber-50 border border-amber-200 text-amber-800 text-xs font-bold hover:bg-amber-100 transition cursor-pointer"
          >
            <Radio className="w-3.5 h-3.5 text-amber-600 animate-pulse" />
            <span className="hidden md:inline">OD Queue:</span>
            <span className="tabular-nums">{odActiveCount}</span>
          </button>
        )}

        {isAdmin && stealthActiveCount > 0 && (
          <button
            type="button"
            onClick={onOpenStealthQueue}
            className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-indigo-50 border border-indigo-200 text-indigo-800 text-xs font-bold hover:bg-indigo-100 transition cursor-pointer"
          >
            <Zap className="w-3.5 h-3.5 text-indigo-600 animate-pulse" />
            <span className="hidden md:inline">Stealth:</span>
            <span className="tabular-nums">{stealthActiveCount}</span>
          </button>
        )}

        <span className="hidden xl:inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-[11px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200/70">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
          Engine Ready
        </span>

        {activeNav !== "audit" && (
          <button
            type="button"
            onClick={onNewAudit}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-teal-600 hover:bg-teal-700 text-white text-xs font-bold shadow-xs transition cursor-pointer active:scale-95"
          >
            <Plus className="w-3.5 h-3.5" />
            <span>New Audit</span>
          </button>
        )}
      </div>
    </header>
  );
}
