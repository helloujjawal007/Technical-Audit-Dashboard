import { supabase } from "@/lib/supabase";

export type PlatformRole = "user" | "admin" | "super_admin";
export type PlanId = "free" | "user" | "admin";
export type CountryCode = "IN" | "US";

export interface PlatformPlan {
  id: PlanId;
  name: string;
  monthlyPrice: number;
  currency: "INR" | "USD";
  symbol: "₹" | "$";
  maxUsers: number;
  dailyCredits: number;
  features: string[];
}

export interface PricingPayload {
  detectedCountry: CountryCode;
  currency: "INR" | "USD";
  symbol: "₹" | "$";
  regions: {
    IN: { currency: "INR"; symbol: "₹"; userMonthly: number; adminMonthly: number };
    US: { currency: "USD"; symbol: "$"; userMonthly: number; adminMonthly: number };
  };
  limits: {
    guestCredits: number;
    freeDailyCredits: number;
    userDailyCredits: number;
    adminDailyCredits: number;
    superAdminDailyCredits: number;
    maxAdminTeamUsers: number;
  };
  plans: PlatformPlan[];
  gateways: {
    stripeConfigured: boolean;
    razorpayConfigured: boolean;
    upiConfigured: boolean;
    upiMerchantName: string;
  };
  updatedAt: string;
}

export interface VersionRecord {
  version: string;
  releaseDate: string;
  releaseNotes: string;
  updatedBy: string;
}

export interface PlatformAccountView {
  id: string;
  email: string;
  fullName: string;
  role: PlatformRole;
  loginKeyPrefix: string;
  loginKeyUpdatedAt: string;
  systemIp: string;
  networkIp: string;
  country: string;
  adminId: string | null;
  status: "active" | "inactive" | "suspended";
  subscription: {
    planId: PlanId;
    currency: "INR" | "USD";
    amountMonthly: number;
    status: "free" | "active" | "expired" | "cancelled";
    startedAt: string | null;
    renewalDate: string | null;
    expiresAt: string | null;
    provider: string;
  };
  hasActivePaidAccess: boolean;
  canExport?: boolean;
  credits: {
    usedToday: number;
    dailyLimit: number;
    bonusCredits: number;
    remaining: number;
  };
  usageHistory: { id: string; action: string; credits: number; ip: string; createdAt: string }[];
  teamSummary?: {
    maxUsers: number;
    activeUsers: number;
    totalUsers: number;
    availableSlots: number;
  };
  lastLoginAt: string | null;
  lastLoginIp: string | null;
  createdAt: string;
}

export interface PaymentRecord {
  id: string;
  accountId: string;
  accountEmail: string;
  planId: "user" | "admin";
  currency: "INR" | "USD";
  amount: number;
  provider: string;
  status: string;
  upiReference: string | null;
  verified: boolean;
  createdAt: string;
  verifiedAt: string | null;
}

// Keep custom login-key session token in JS memory (never localStorage)
let inMemoryPlatformToken: string | null = null;

const DEVICE_ID_KEY = "seo_pro_device_id";

export function getOrCreateDeviceId(): string {
  if (typeof window === "undefined") return "server";
  try {
    let existing = window.localStorage.getItem(DEVICE_ID_KEY);
    if (!existing) {
      const rand = Math.random().toString(36).slice(2, 10) + Date.now().toString(36);
      existing = `dev-${rand}`;
      window.localStorage.setItem(DEVICE_ID_KEY, existing);
    }
    return existing;
  } catch {
    return "dev-ephemeral";
  }
}

export function setPlatformSessionToken(token: string | null): void {
  inMemoryPlatformToken = token;
}

export function getPlatformSessionToken(): string | null {
  return inMemoryPlatformToken;
}

export async function getAuthHeaders(): Promise<Record<string, string>> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "X-Device-Id": getOrCreateDeviceId(),
  };

  if (inMemoryPlatformToken) {
    headers["Authorization"] = `Bearer ${inMemoryPlatformToken}`;
    return headers;
  }

  try {
    const { data } = await supabase.auth.getSession();
    const accessToken = data?.session?.access_token;
    if (accessToken) {
      headers["Authorization"] = `Bearer ${accessToken}`;
    }
  } catch {
    // No Supabase session available
  }
  return headers;
}

async function apiRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const authHeaders = await getAuthHeaders();
  const res = await fetch(url, {
    ...init,
    headers: {
      ...authHeaders,
      ...(init?.headers || {}),
    },
  });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`) as Error & {
      status?: number;
      payload?: unknown;
    };
    err.status = res.status;
    err.payload = data;
    throw err;
  }
  return data;
}

export const platformApi = {
  bootstrap(country?: CountryCode) {
    const qs = country ? `?country=${country}` : "";
    return apiRequest<{
      country: CountryCode;
      networkIp: string;
      pricing: PricingPayload;
      version: { current: string; history: VersionRecord[] };
      guest: { id: string; deviceId: string; creditsRemaining: number; creditsUsed: number; migrated: boolean } | null;
    }>(`/api/platform/bootstrap${qs}`);
  },
  getPricing(country?: CountryCode) {
    const qs = country ? `?country=${country}` : "";
    return apiRequest<PricingPayload>(`/api/platform/pricing${qs}`);
  },
  getVersion() {
    return apiRequest<{ currentVersion: string; versions: VersionRecord[] }>("/api/platform/version");
  },
  register(input: { email: string; fullName?: string; country?: CountryCode }) {
    return apiRequest<{
      token: string;
      loginKey: string;
      migratedCredits: number;
      migratedHistoryEntries: number;
      account: PlatformAccountView;
      message: string;
    }>("/api/platform/auth/register", {
      method: "POST",
      body: JSON.stringify({ ...input, deviceId: getOrCreateDeviceId() }),
    });
  },
  loginWithKey(loginKey: string) {
    return apiRequest<{ token: string; account: PlatformAccountView }>("/api/platform/auth/login-key", {
      method: "POST",
      body: JSON.stringify({ loginKey }),
    });
  },
  syncSupabaseAccount(country?: CountryCode) {
    return apiRequest<{
      account: PlatformAccountView;
      migratedCredits: number;
      migratedHistoryEntries: number;
    }>("/api/platform/auth/sync-supabase", {
      method: "POST",
      body: JSON.stringify({ deviceId: getOrCreateDeviceId(), country }),
    });
  },
  getAccount() {
    return apiRequest<{ account: PlatformAccountView; pricing: PricingPayload }>("/api/platform/account");
  },
  updateAccount(patch: { fullName?: string; country?: CountryCode }) {
    return apiRequest<{ account: PlatformAccountView }>("/api/platform/account", {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
  },
  regenerateLoginKey() {
    return apiRequest<{ loginKey: string; loginKeyPrefix: string; loginKeyUpdatedAt: string; message: string }>(
      "/api/platform/account/regenerate-key",
      { method: "POST" }
    );
  },
  createCheckout(input: { planId: "user" | "admin"; paymentMethod: "stripe" | "upi"; country?: CountryCode }) {
    return apiRequest<{
      provider: "stripe" | "razorpay" | "upi_manual";
      configured: boolean;
      checkoutUrl?: string;
      sessionId?: string;
      upiUri?: string;
      merchantUpi?: string;
      merchantName?: string;
      amount?: number;
      currency?: "INR" | "USD";
      keyId?: string;
      orderId?: string;
      note?: string;
    }>("/api/billing/create-checkout", {
      method: "POST",
      body: JSON.stringify(input),
    });
  },
  submitUpiReference(planId: "user" | "admin", utr: string) {
    return apiRequest<{ payment: PaymentRecord; message: string }>("/api/billing/upi/submit-reference", {
      method: "POST",
      body: JSON.stringify({ planId, utr }),
    });
  },
  cancelSubscription() {
    return apiRequest<{ account: PlatformAccountView; message: string }>("/api/billing/cancel", {
      method: "POST",
    });
  },
  getAdminTeam() {
    return apiRequest<{
      subscription: PlatformAccountView["subscription"];
      maxUsers: number;
      activeUsers: number;
      availableSlots: number;
      members: PlatformAccountView[];
    }>("/api/platform/admin/team");
  },
  createTeamMember(input: { email: string; fullName?: string }) {
    return apiRequest<{ member: PlatformAccountView; loginKey: string; message: string }>(
      "/api/platform/admin/team",
      { method: "POST", body: JSON.stringify(input) }
    );
  },
  updateTeamMember(memberId: string, patch: { status?: "active" | "inactive"; regenerateKey?: boolean }) {
    return apiRequest<{ member: PlatformAccountView; loginKey?: string }>(
      `/api/platform/admin/team/${encodeURIComponent(memberId)}`,
      { method: "PATCH", body: JSON.stringify(patch) }
    );
  },
  removeTeamMember(memberId: string) {
    return apiRequest<{ removed: boolean }>(`/api/platform/admin/team/${encodeURIComponent(memberId)}`, {
      method: "DELETE",
    });
  },
  getSuperOverview() {
    return apiRequest<{
      metrics: {
        totalUsers: number;
        activeSubscribers: number;
        adminAccounts: number;
        guestUsers: number;
        guestCreditsUsed: number;
        revenueInr: number;
        revenueUsd: number;
        pendingPayments: number;
      };
      accounts: PlatformAccountView[];
      payments: PaymentRecord[];
      pricing: PricingPayload["regions"] & { limits: PricingPayload["limits"]; updatedAt: string; updatedBy: string };
      version: { current: string; history: VersionRecord[] };
    }>("/api/platform/super/overview");
  },
  updatePricing(patch: {
    inUserMonthly?: number;
    inAdminMonthly?: number;
    usUserMonthly?: number;
    usAdminMonthly?: number;
    guestCredits?: number;
    freeDailyCredits?: number;
    userDailyCredits?: number;
    adminDailyCredits?: number;
  }) {
    return apiRequest<{ pricing: unknown }>("/api/platform/super/pricing", {
      method: "PATCH",
      body: JSON.stringify(patch),
    });
  },
  publishVersion(version: string, releaseNotes = "") {
    return apiRequest<{ currentVersion: string; versions: VersionRecord[] }>("/api/platform/super/version", {
      method: "POST",
      body: JSON.stringify({ version, releaseNotes }),
    });
  },
  verifyPayment(paymentId: string, approve: boolean) {
    return apiRequest<{ payment: PaymentRecord; account?: PlatformAccountView }>(
      `/api/platform/super/payments/${encodeURIComponent(paymentId)}/verify`,
      { method: "POST", body: JSON.stringify({ approve }) }
    );
  },
  updateAccountAdmin(
    accountId: string,
    patch: { status?: "active" | "inactive" | "suspended"; role?: PlatformRole; bonusCredits?: number; grantPlan?: "free" | "user" | "admin"; months?: number; expireNow?: boolean }
  ) {
    return apiRequest<{ account: PlatformAccountView }>(
      `/api/platform/super/accounts/${encodeURIComponent(accountId)}`,
      { method: "PATCH", body: JSON.stringify(patch) }
    );
  },
};
