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
  CreditCard,
  KeyRound,
  Users,
  ShieldCheck,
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
  | "od-jobs"
  | "pricing"
  | "account"
  | "team"
  | "super-admin";

export type NavSectionKey = "workspace" | "tools" | "operations";

export interface NavItemConfig {
  key: NavPage;
  label: string;
  subtitle: string;
  icon: LucideIcon;
  section: NavSectionKey;
  adminOnly?: boolean;
  superAdminOnly?: boolean;
  hideForGuest?: boolean;
  badgeType?: "od" | "stealth";
}

export const NAV_SECTIONS: {
  key: NavSectionKey;
  label: string;
  adminOnly?: boolean;
  superAdminOnly?: boolean;
}[] = [
  { key: "workspace", label: "Workspace" },
  { key: "tools", label: "SEO Tools" },
  { key: "operations", label: "Super Admin", superAdminOnly: true },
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
    key: "team",
    label: "Team Management",
    subtitle: "Manage up to 5 active team members, login keys, and usage",
    icon: Users,
    section: "workspace",
    adminOnly: true,
    hideForGuest: true,
  },
  {
    key: "account",
    label: "Account & Keys",
    subtitle: "View your Unique User ID, subscription status, usage, and login key",
    icon: KeyRound,
    section: "workspace",
    hideForGuest: true,
  },
  {
    key: "pricing",
    label: "Pricing & Plans",
    subtitle: "Compare Free, User, and Admin plans with regional INR/USD billing",
    icon: CreditCard,
    section: "workspace",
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
    key: "site-dashboard",
    label: "Site Accounts",
    subtitle: "Super Admin client domains, SEO grades, and site health monitoring",
    icon: LayoutDashboard,
    section: "operations",
    superAdminOnly: true,
  },
  {
    key: "super-custom",
    label: "Super Custom Audit",
    subtitle: "Super Admin deep custom checklist audits across prioritized page groups",
    icon: Sparkles,
    section: "operations",
    superAdminOnly: true,
  },
  {
    key: "od-jobs",
    label: "OD Queue",
    subtitle: "Super Admin on-demand background audit queue monitoring",
    icon: Radio,
    section: "operations",
    superAdminOnly: true,
    badgeType: "od",
  },
  {
    key: "super-admin",
    label: "Platform Admin",
    subtitle: "Manage users, subscriptions, pricing, payment approvals, and app versions",
    icon: ShieldCheck,
    section: "operations",
    superAdminOnly: true,
  },
];

export const STEALTH_NAV_META = {
  label: "Stealth Queue",
  icon: Zap,
};

export function getNavItem(key: NavPage): NavItemConfig {
  return NAV_ITEMS.find((item) => item.key === key) || NAV_ITEMS[0];
}
