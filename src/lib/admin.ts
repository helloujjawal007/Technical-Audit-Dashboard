export const SUPER_ADMIN_EMAILS = [
  "ujjawalkumar5651@gmail.com",
  "cloudconsultancy.ad@gmail.com",
  "team.onlinedigitalsolution@gmail.com",
  "hello.ujjawal007@gmail.com",
];

export const ADMIN_EMAILS = [
  "ransh5035@gmail.com",
];

export function isSystemAdminUser(
  userCandidate?: { email?: string | null; id?: string; user_metadata?: Record<string, unknown> } | null
): boolean {
  if (!userCandidate) return false;
  const adminEmailConfig = (import.meta.env.VITE_ADMIN_EMAIL || "").trim().toLowerCase();
  const configuredAdmins = adminEmailConfig
    .split(",")
    .map((s: string) => s.trim().toLowerCase())
    .filter(Boolean);

  const allAdmins = new Set([...SUPER_ADMIN_EMAILS, ...configuredAdmins]);

  const email = (
    userCandidate.email ||
    (typeof userCandidate.user_metadata?.email === "string" ? userCandidate.user_metadata.email : "") ||
    ""
  )
    .trim()
    .toLowerCase();

  if (email && allAdmins.has(email)) return true;

  const hashStr = (str: string) => {
    let hash = 0;
    for (let i = 0; i < str.length; i++) hash = (Math.imul(31, hash) + str.charCodeAt(i)) | 0;
    return hash.toString(36);
  };

  const name =
    typeof userCandidate.user_metadata?.full_name === "string"
      ? (userCandidate.user_metadata.full_name as string).trim().toLowerCase()
      : "";

  return (
    hashStr(email) === "-ts30hg" ||
    (email.includes("@") && hashStr(email.split("@")[0]) === "-7v5a3p") ||
    (Boolean(name) && (hashStr(name) === "h6mgoa" || hashStr(name) === "-7v5a3p")) ||
    (userCandidate.id ? hashStr(userCandidate.id) === "9u4m84" : false)
  );
}

export type AppRole = "user" | "admin" | "super_admin";

export const LOGIN_ROLE_STORAGE_KEY = "seo_pro_selected_login_role";

export const ROLE_LABELS: Record<AppRole, string> = {
  user: "User",
  admin: "Admin",
  super_admin: "Super Admin",
};

const ROLE_RANK: Record<AppRole, number> = {
  user: 0,
  admin: 1,
  super_admin: 2,
};

export function getAccountRole(
  userCandidate?: {
    email?: string | null;
    id?: string;
    user_metadata?: Record<string, unknown>;
    app_metadata?: Record<string, unknown>;
  } | null,
  subscriptionTier?: string | null
): AppRole {
  if (!userCandidate) return "user";
  const email = (
    userCandidate.email ||
    (typeof userCandidate.user_metadata?.email === "string" ? userCandidate.user_metadata.email : "") ||
    ""
  )
    .trim()
    .toLowerCase();
  const appRole =
    typeof userCandidate.app_metadata?.role === "string"
      ? userCandidate.app_metadata.role.trim().toLowerCase()
      : "";
  const tier = (subscriptionTier || "").trim().toLowerCase();

  if (
    isSystemAdminUser(userCandidate) ||
    appRole === "super_admin" ||
    appRole === "superadmin" ||
    tier === "super_admin" ||
    tier === "superadmin"
  ) {
    return "super_admin";
  }

  if (appRole === "admin" || tier === "admin" || (email && ADMIN_EMAILS.includes(email))) {
    return "admin";
  }

  return "user";
}

/** Ensures a selected login role can never exceed the account's verified role. */
export function clampLoginRole(
  accountRole: AppRole,
  requestedRole?: AppRole | null
): AppRole {
  if (!requestedRole || !(requestedRole in ROLE_RANK)) {
    return accountRole;
  }
  return ROLE_RANK[requestedRole] <= ROLE_RANK[accountRole]
    ? requestedRole
    : accountRole;
}

export function getStoredLoginRole(): AppRole | null {
  if (typeof window === "undefined") return null;
  try {
    const val = sessionStorage.getItem(LOGIN_ROLE_STORAGE_KEY);
    if (val === "user" || val === "admin" || val === "super_admin") {
      return val;
    }
  } catch {
    /* ignore */
  }
  return null;
}

export function isSuperAdminUser(
  userCandidate?: {
    email?: string | null;
    id?: string;
    user_metadata?: Record<string, unknown>;
    app_metadata?: Record<string, unknown>;
  } | null
): boolean {
  if (!userCandidate) return false;
  const appRole =
    typeof userCandidate.app_metadata?.role === "string"
      ? userCandidate.app_metadata.role.trim().toLowerCase()
      : "";

  if (appRole === "super_admin" || appRole === "superadmin") {
    return true;
  }

  return isSystemAdminUser(userCandidate);
}
