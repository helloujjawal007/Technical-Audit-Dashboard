import {
  FileSearch,
  ChevronLeft,
  ChevronRight,
  LogOut,
  ShieldCheck,
  Ghost,
  Zap,
  X,
  Coins,
} from "lucide-react";
import {
  NAV_ITEMS,
  NAV_SECTIONS,
  type NavPage,
} from "@/config/navigation";

interface CrmSidebarProps {
  activeNav: NavPage;
  onNavChange: (page: NavPage) => void;
  collapsed: boolean;
  onToggleCollapse: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  userName: string;
  userEmail?: string | null;
  isGuest: boolean;
  isAdmin: boolean;
  isSuperAdmin: boolean;
  roleLabel?: string;
  guestCredits: number | null;
  auditCount: number;
  odActiveCount: number;
  stealthActiveCount: number;
  onOpenAccount: () => void;
  onOpenStealthQueue: () => void;
  onSignOut: () => void;
  onExitGuest: () => void;
  appVersion?: string;
}

export function CrmSidebar({
  activeNav,
  onNavChange,
  collapsed,
  onToggleCollapse,
  mobileOpen,
  onCloseMobile,
  userName,
  userEmail,
  isGuest,
  isAdmin,
  isSuperAdmin,
  roleLabel,
  guestCredits,
  auditCount,
  odActiveCount,
  stealthActiveCount,
  onOpenAccount,
  onOpenStealthQueue,
  onSignOut,
  onExitGuest,
  appVersion = "v1.1.0",
}: CrmSidebarProps) {
  const handleSelect = (page: NavPage) => {
    onNavChange(page);
    onCloseMobile();
  };

  const sidebarContent = (isMobile: boolean) => {
    const isCompact = collapsed && !isMobile;

    return (
      <div className="flex flex-col h-full bg-slate-900 text-slate-300 select-none">
        {/* Brand Header */}
        <div
          className={`flex items-center h-16 px-4 border-b border-slate-800/80 ${
            isCompact ? "justify-center" : "justify-between"
          }`}
        >
          <button
            type="button"
            onClick={() => handleSelect("audit")}
            className="flex items-center gap-3 group cursor-pointer text-left min-w-0"
            title="SEO Audit Pro"
          >
            <div className="relative flex-shrink-0">
              <div className="w-9 h-9 rounded-lg bg-blue-700 flex items-center justify-center">
                <FileSearch className="w-4.5 h-4.5 text-white" />
              </div>
            </div>
            {!isCompact && (
              <div className="min-w-0">
                <div className="flex items-center gap-1.5">
                  <span className="text-sm font-bold tracking-tight text-white truncate">
                    SEO Audit Pro
                  </span>
                </div>
                <p className="text-[11px] text-slate-400 truncate">
                  Technical Intelligence
                </p>
              </div>
            )}
          </button>

          {isMobile ? (
            <button
              type="button"
              onClick={onCloseMobile}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer"
              aria-label="Close navigation"
            >
              <X className="w-4 h-4" />
            </button>
          ) : (
            !isCompact && (
              <button
                type="button"
                onClick={onToggleCollapse}
                className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer"
                title="Collapse sidebar"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
            )
          )}
        </div>

        {/* Expand button when collapsed */}
        {isCompact && !isMobile && (
          <div className="flex justify-center pt-3 pb-1">
            <button
              type="button"
              onClick={onToggleCollapse}
              className="p-1.5 rounded-lg text-slate-400 hover:text-white hover:bg-slate-800 transition cursor-pointer"
              title="Expand sidebar"
            >
              <ChevronRight className="w-4 h-4" />
            </button>
          </div>
        )}

        {/* Navigation Sections */}
        <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-6">
          {NAV_SECTIONS.filter(
            (sec) => (!sec.adminOnly || isAdmin) && (!sec.superAdminOnly || isSuperAdmin)
          ).map((section) => {
            const items = NAV_ITEMS.filter(
              (item) =>
                item.section === section.key &&
                (!item.adminOnly || isAdmin) &&
                (!item.superAdminOnly || isSuperAdmin) &&
                (!item.hideForGuest || !isGuest)
            );
            if (items.length === 0 && !(section.key === "operations" && isSuperAdmin)) return null;

            return (
              <div key={section.key} className="space-y-1">
                {!isCompact && (
                  <p className="px-3 pb-1.5 text-[10px] font-bold uppercase tracking-widest text-slate-500">
                    {section.label}
                  </p>
                )}

                {items.map((item) => {
                  const Icon = item.icon;
                  const isActive = activeNav === item.key;
                  const badgeCount =
                    item.key === "history"
                      ? auditCount
                      : item.badgeType === "od"
                      ? odActiveCount
                      : 0;

                  return (
                    <button
                      key={item.key}
                      type="button"
                      onClick={() => handleSelect(item.key)}
                      title={isCompact ? item.label : undefined}
                      className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-lg text-xs font-semibold transition-colors cursor-pointer group ${
                        isCompact ? "justify-center" : "justify-between"
                      } ${
                        isActive
                          ? "bg-blue-600/20 text-white border border-blue-500/40"
                          : "text-slate-400 hover:text-white hover:bg-slate-800/80 border border-transparent"
                      }`}
                    >
                      <div className="flex items-center gap-3 min-w-0">
                        <Icon
                          className={`w-4 h-4 flex-shrink-0 transition-colors ${
                            isActive
                              ? "text-blue-400"
                              : "text-slate-400 group-hover:text-slate-200"
                          }`}
                        />
                        {!isCompact && <span className="truncate">{item.label}</span>}
                      </div>

                      {!isCompact && badgeCount > 0 && (
                        <span
                          className={`px-1.5 py-0.5 rounded-md text-[10px] font-bold tabular-nums ${
                            item.badgeType === "od"
                              ? "bg-amber-500 text-slate-950 animate-pulse"
                              : isActive
                              ? "bg-teal-500/25 text-teal-200"
                              : "bg-slate-800 text-slate-400"
                          }`}
                        >
                          {badgeCount}
                        </span>
                      )}
                    </button>
                  );
                })}

                {/* Stealth Queue Modal Trigger inside Operations (Super Admin only) */}
                {section.key === "operations" && isSuperAdmin && (
                  <button
                    type="button"
                    onClick={() => {
                      onOpenStealthQueue();
                      onCloseMobile();
                    }}
                    title={isCompact ? "Stealth Queue" : undefined}
                    className={`w-full flex items-center gap-3 px-3 py-2.5 rounded-xl text-xs font-semibold transition-all cursor-pointer group border border-transparent ${
                      isCompact ? "justify-center" : "justify-between"
                    } ${
                      stealthActiveCount > 0
                        ? "text-indigo-300 bg-indigo-500/10 hover:bg-indigo-500/20 border-indigo-500/20"
                        : "text-slate-400 hover:text-white hover:bg-slate-800/70"
                    }`}
                  >
                    <div className="flex items-center gap-3 min-w-0">
                      <Zap
                        className={`w-4 h-4 flex-shrink-0 ${
                          stealthActiveCount > 0
                            ? "text-indigo-400 animate-pulse"
                            : "text-slate-400 group-hover:text-slate-200"
                        }`}
                      />
                      {!isCompact && <span className="truncate">Stealth Queue</span>}
                    </div>
                    {!isCompact && stealthActiveCount > 0 && (
                      <span className="px-1.5 py-0.5 rounded-md text-[10px] font-bold bg-indigo-500 text-white tabular-nums">
                        {stealthActiveCount}
                      </span>
                    )}
                  </button>
                )}
              </div>
            );
          })}
        </nav>

        {/* Footer: Guest Credits / User Account */}
        <div className="p-3 border-t border-slate-800/80 space-y-2">
          {isGuest && guestCredits !== null && !isCompact && (
            <div className="flex items-center justify-between px-3 py-2 rounded-xl bg-teal-500/10 border border-teal-500/20 text-teal-300">
              <div className="flex items-center gap-2 text-xs font-semibold">
                <Ghost className="w-3.5 h-3.5 text-teal-400" />
                <span>Guest Credits</span>
              </div>
              <span className="text-xs font-extrabold tabular-nums">{guestCredits} / 5</span>
            </div>
          )}

          {!isGuest && !isCompact && (
            <button
              type="button"
              onClick={() => {
                onOpenAccount();
                onCloseMobile();
              }}
              className="w-full flex items-center gap-2.5 p-2 rounded-xl hover:bg-slate-800/80 transition text-left cursor-pointer group"
              title={`Account Settings (${userEmail || userName})`}
            >
              <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-teal-500 to-emerald-500 text-white flex items-center justify-center text-xs font-bold flex-shrink-0 shadow-xs">
                {userName.charAt(0).toUpperCase()}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                  <span className="text-xs font-bold text-white truncate">{userName}</span>
                  {isAdmin && (
                    <ShieldCheck className="w-3.5 h-3.5 text-amber-400 flex-shrink-0" />
                  )}
                </div>
                <p className="text-[11px] text-slate-400 truncate">
                  {userEmail || roleLabel || (isAdmin ? "Admin" : "User")}
                </p>
              </div>
              <Coins className="w-3.5 h-3.5 text-slate-500 group-hover:text-teal-400 transition flex-shrink-0" />
            </button>
          )}

          <button
            type="button"
            onClick={isGuest ? onExitGuest : onSignOut}
            title={isGuest ? "Exit Guest" : "Sign Out"}
            className={`w-full flex items-center gap-2.5 px-3 py-2 rounded-xl text-xs font-semibold text-slate-400 hover:text-rose-300 hover:bg-rose-500/10 transition cursor-pointer ${
              isCompact ? "justify-center" : ""
            }`}
          >
            <LogOut className="w-4 h-4 flex-shrink-0" />
            {!isCompact && <span>{isGuest ? "Exit Guest" : "Sign Out"}</span>}
          </button>

          <div
            className={`pt-1 text-[10px] font-mono text-slate-500 select-text ${
              isCompact ? "text-center" : "px-3 flex items-center justify-between"
            }`}
          >
            {isCompact ? (
              <span>{appVersion}</span>
            ) : (
              <>
                <span>Version</span>
                <span className="text-slate-400 font-semibold">{appVersion}</span>
              </>
            )}
          </div>
        </div>
      </div>
    );
  };

  return (
    <>
      {/* Desktop Persistent Sidebar */}
      <aside
        className={`hidden lg:block flex-shrink-0 border-r border-slate-800/80 transition-all duration-200 sticky top-0 h-screen z-30 ${
          collapsed ? "w-[72px]" : "w-64"
        }`}
      >
        {sidebarContent(false)}
      </aside>

      {/* Mobile Drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div
            className="fixed inset-0 bg-slate-950/60 backdrop-blur-xs"
            onClick={onCloseMobile}
          />
          <aside className="relative w-64 max-w-[80vw] h-full z-10 shadow-2xl">
            {sidebarContent(true)}
          </aside>
        </div>
      )}
    </>
  );
}
