import {
  FileSearch,
  History,
  LayoutDashboard,
  FileCode2,
  ArrowRightLeft,
  FileText,
  Sparkles,
  Radio,
  Zap,
  type LucideIcon,
} from "lucide-react";

export type NavPage =
  | "audit"
  | "history"
  | "site-dashboard"
  | "sitemap"
  | "redirects"
  | "meta"
  | "super-custom"
  | "od-jobs";

export type NavSectionKey = "workspace" | "tools" | "operations";

export interface NavItemConfig {
  key: NavPage;
  label: string;
  subtitle: string;
  icon: LucideIcon;
  section: NavSectionKey;
  adminOnly?: boolean;
  hideForGuest?: boolean;
  badgeType?: "od" | "stealth";
}

export const NAV_SECTIONS: { key: NavSectionKey; label: string; adminOnly?: boolean }[] = [
  { key: "workspace", label: "Workspace" },
  { key: "tools", label: "SEO Tools" },
  { key: "operations", label: "Operations", adminOnly: true },
];

export const NAV_ITEMS: NavItemConfig[] = [
  {
    key: "audit",
    label: "Audit Studio",
    subtitle: "Run single-page, full-site crawl, batch, and staging audits",
    icon: FileSearch,
    section: "workspace",
  },
  {
    key: "history",
    label: "Audit History",
    subtitle: "Search, filter, compare, and manage all completed SEO audits",
    icon: History,
    section: "workspace",
    hideForGuest: true,
  },
  {
    key: "site-dashboard",
    label: "Site Accounts",
    subtitle: "Manage client domains, track SEO grades, and monitor site health",
    icon: LayoutDashboard,
    section: "workspace",
    adminOnly: true,
  },
  {
    key: "sitemap",
    label: "Sitemap Extractor",
    subtitle: "Discover and export URLs from XML sitemaps into batch or meta tools",
    icon: FileCode2,
    section: "tools",
  },
  {
    key: "redirects",
    label: "Redirect Checker",
    subtitle: "Trace HTTP redirect chains, status codes, and final destinations",
    icon: ArrowRightLeft,
    section: "tools",
  },
  {
    key: "meta",
    label: "Title / Meta / H1",
    subtitle: "Bulk-extract and inspect page titles, meta descriptions, and H1 tags",
    icon: FileText,
    section: "tools",
  },
  {
    key: "super-custom",
    label: "Super Custom Pages",
    subtitle: "Run deep custom checklist audits across prioritized page groups",
    icon: Sparkles,
    section: "tools",
  },
  {
    key: "od-jobs",
    label: "OD Queue",
    subtitle: "Monitor and manage on-demand background audit jobs",
    icon: Radio,
    section: "operations",
    adminOnly: true,
    badgeType: "od",
  },
];

export const STEALTH_NAV_META = {
  label: "Stealth Queue",
  icon: Zap,
};

export function getNavItem(key: NavPage): NavItemConfig {
  return NAV_ITEMS.find((item) => item.key === key) || NAV_ITEMS[0];
}
