import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export type PlatformRole = "user" | "admin" | "super_admin";
export type PlanId = "free" | "user" | "admin";
export type CurrencyCode = "INR" | "USD";
export type SubscriptionStatus = "free" | "active" | "expired" | "cancelled";
export type AccountStatus = "active" | "inactive" | "suspended";
export type PaymentProvider = "none" | "stripe" | "razorpay" | "upi_manual" | "admin_grant";
export type PaymentStatus = "pending" | "pending_verification" | "succeeded" | "failed" | "refunded";

export interface PricingConfig {
  IN: {
    currency: "INR";
    symbol: "₹";
    userMonthly: number;
    adminMonthly: number;
  };
  US: {
    currency: "USD";
    symbol: "$";
    userMonthly: number;
    adminMonthly: number;
  };
  limits: {
    guestCredits: number;
    freeDailyCredits: number;
    userDailyCredits: number;
    adminDailyCredits: number;
    superAdminDailyCredits: number;
    maxAdminTeamUsers: number;
  };
  updatedAt: string;
  updatedBy: string;
}

export interface UsageEntry {
  id: string;
  action: string;
  credits: number;
  ip: string;
  createdAt: string;
}

export interface SubscriptionRecord {
  planId: PlanId;
  currency: CurrencyCode;
  amountMonthly: number;
  status: SubscriptionStatus;
  startedAt: string | null;
  renewalDate: string | null;
  expiresAt: string | null;
  provider: PaymentProvider;
  externalSubId?: string | null;
  lastPaymentId?: string | null;
}

export interface PlatformAccount {
  id: string; // USR-XXXXXX
  supabaseUserId: string | null;
  email: string;
  fullName: string;
  role: PlatformRole;
  loginKeyHash: string;
  loginKeyPrefix: string;
  loginKeyUpdatedAt: string;
  systemIp: string;
  networkIp: string;
  country: string;
  adminId: string | null;
  status: AccountStatus;
  subscription: SubscriptionRecord;
  creditsUsedToday: number;
  creditsDayKey: string;
  bonusCredits: number;
  usageHistory: UsageEntry[];
  lastLoginAt: string | null;
  lastLoginIp: string | null;
  ipHistory: { ip: string; seenAt: string }[];
  createdAt: string;
}

export interface GuestRecord {
  id: string;
  deviceId: string;
  networkIp: string;
  country: string;
  creditsRemaining: number;
  creditsUsed: number;
  usageHistory: UsageEntry[];
  migratedToUserId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentTransaction {
  id: string;
  accountId: string;
  accountEmail: string;
  planId: "user" | "admin";
  currency: CurrencyCode;
  amount: number;
  provider: Exclude<PaymentProvider, "none">;
  status: PaymentStatus;
  externalOrderId: string | null;
  externalPaymentId: string | null;
  upiReference: string | null;
  verified: boolean;
  createdAt: string;
  verifiedAt: string | null;
}

export interface AppVersionRecord {
  version: string; // e.g., v1.0.12
  releaseDate: string;
  releaseNotes: string;
  updatedBy: string;
}

export interface IpWeeklyUsageRecord {
  weekKey: string;
  used: number;
}

export interface PlatformDatabase {
  pricing: PricingConfig;
  accounts: PlatformAccount[];
  guests: GuestRecord[];
  payments: PaymentTransaction[];
  ipWeeklyFreeUsage?: Record<string, IpWeeklyUsageRecord>;
  currentVersion: string;
  versions: AppVersionRecord[];
}

export const SUPER_ADMIN_EMAILS = new Set([
  "ujjawalkumar5651@gmail.com",
  "cloudconsultancy.ad@gmail.com",
  "team.onlinedigitalsolution@gmail.com",
  "hello.ujjawal007@gmail.com",
]);

export const DEFAULT_ADMIN_EMAILS = new Set([
  "ransh5035@gmail.com",
]);

const IS_SERVERLESS = Boolean(process.env.VERCEL || process.env.AWS_LAMBDA_FUNCTION_NAME);
const DATA_DIR = IS_SERVERLESS ? "/tmp/.data" : path.resolve(process.cwd(), ".data");
const DB_FILE = path.join(DATA_DIR, "platform-db.json");
const SESSION_SECRET =
  (process.env.PLATFORM_SESSION_SECRET || "").trim() ||
  (process.env.SUPABASE_JWT_SECRET || "").trim() ||
  crypto.randomBytes(32).toString("hex");

const SEMVER_REGEX = /^v\d+\.\d+\.\d+$/;
const MAX_USAGE_HISTORY = 200;

export function getUtcTodayKey(): string {
  return new Date().toISOString().split("T")[0];
}

export function getUtcWeekKey(date = new Date()): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

function normalizeIpKey(ip?: string | null): string {
  const clean = (ip || "").trim();
  return clean && clean !== "unknown" ? clean : "unknown";
}

export function getIpWeeklyFreeUsed(db: PlatformDatabase, networkIp?: string | null): number {
  const ipKey = normalizeIpKey(networkIp);
  const weekKey = getUtcWeekKey();
  const map = db.ipWeeklyFreeUsage || {};
  const entry = map[ipKey];
  if (!entry || entry.weekKey !== weekKey) return 0;
  return Math.max(0, entry.used);
}

export function incrementIpWeeklyFreeUsed(db: PlatformDatabase, networkIp: string | null | undefined, credits: number): void {
  const ipKey = normalizeIpKey(networkIp);
  const weekKey = getUtcWeekKey();
  if (!db.ipWeeklyFreeUsage) db.ipWeeklyFreeUsage = {};
  const existing = db.ipWeeklyFreeUsage[ipKey];
  if (!existing || existing.weekKey !== weekKey) {
    db.ipWeeklyFreeUsage[ipKey] = { weekKey, used: Math.max(0, credits) };
  } else {
    existing.used = Math.max(0, existing.used + credits);
  }
}

export function hashLoginKey(rawKey: string): string {
  return crypto.createHash("sha256").update(rawKey.trim().toUpperCase()).digest("hex");
}

function generateUniqueId(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(4).toString("hex").toUpperCase()}`;
}

export function generateLoginKeyRaw(): string {
  const part1 = crypto.randomBytes(3).toString("hex").toUpperCase();
  const part2 = crypto.randomBytes(3).toString("hex").toUpperCase();
  const part3 = crypto.randomBytes(2).toString("hex").toUpperCase();
  return `SAP-${part1}-${part2}-${part3}`;
}

export function maskLoginKey(rawKey: string): string {
  const clean = rawKey.trim().toUpperCase();
  if (clean.length <= 8) return `${clean.slice(0, 4)}••••`;
  return `${clean.slice(0, 8)}••••${clean.slice(-4)}`;
}

export function createSessionToken(account: PlatformAccount): string {
  const payload = {
    sub: account.id,
    email: account.email,
    role: account.role,
    iat: Math.floor(Date.now() / 1000),
    exp: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 7, // 7 days
  };
  const payloadB64 = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  const sig = crypto.createHmac("sha256", SESSION_SECRET).update(payloadB64).digest("base64url");
  return `sap.${payloadB64}.${sig}`;
}

export function verifySessionToken(
  token: string
): { valid: boolean; accountId?: string; email?: string; role?: PlatformRole } {
  if (!token || !token.startsWith("sap.")) return { valid: false };
  const parts = token.split(".");
  if (parts.length !== 3) return { valid: false };
  const [, payloadB64, sigB64] = parts;
  const expectedSig = crypto.createHmac("sha256", SESSION_SECRET).update(payloadB64).digest("base64url");
  const sigBuf = Buffer.from(sigB64);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { valid: false };
  }
  try {
    const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8")) as {
      sub?: string;
      email?: string;
      role?: PlatformRole;
      exp?: number;
    };
    if (!payload.sub || !payload.exp || payload.exp < Math.floor(Date.now() / 1000)) {
      return { valid: false };
    }
    return { valid: true, accountId: payload.sub, email: payload.email, role: payload.role };
  } catch {
    return { valid: false };
  }
}

const VERSION_FILE = path.resolve(process.cwd(), "version.json");

export function readVersionFile(): string {
  try {
    if (fs.existsSync(VERSION_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(VERSION_FILE, "utf8")) as { version?: string };
      if (typeof parsed.version === "string" && SEMVER_REGEX.test(parsed.version.trim())) {
        return parsed.version.trim();
      }
    }
  } catch {
    // ignore invalid version file
  }
  return "v1.1.0";
}

export function writeVersionFile(version: string): void {
  try {
    fs.writeFileSync(
      VERSION_FILE,
      JSON.stringify({ version, updatedAt: new Date().toISOString() }, null, 2) + "\n",
      "utf8"
    );
  } catch (err) {
    console.warn("[PlatformStore] Could not write version.json:", err);
  }
}

function defaultPricing(): PricingConfig {
  return {
    IN: {
      currency: "INR",
      symbol: "₹",
      userMonthly: 1,
      adminMonthly: 1,
    },
    US: {
      currency: "USD",
      symbol: "$",
      userMonthly: 5,
      adminMonthly: 19,
    },
    limits: {
      guestCredits: 5,
      freeDailyCredits: 5,
      userDailyCredits: 50,
      adminDailyCredits: 200,
      superAdminDailyCredits: 450,
      maxAdminTeamUsers: 5,
    },
    updatedAt: new Date().toISOString(),
    updatedBy: "system",
  };
}

function defaultDb(): PlatformDatabase {
  const now = new Date().toISOString();
  return {
    pricing: defaultPricing(),
    accounts: [],
    guests: [],
    payments: [],
    ipWeeklyFreeUsage: {},
    currentVersion: readVersionFile(),
    versions: [
      {
        version: "v1.1.0",
        releaseDate: now,
        releaseNotes:
          "Added India/USA subscription plans, Stripe & UPI billing integration, unique login keys, 5-seat Admin team management, guest credit migration, and strict Super Admin access controls.",
        updatedBy: "Super Admin",
      },
      {
        version: "v1.0.1",
        releaseDate: "2026-12-20T00:00:00.000Z",
        releaseNotes:
          "Split Missing/Empty vs Multiple H1 checks, added affected URL previews under every issue, and bundled CSV exports into ZIP archives for Screaming Frog, Ahrefs, and Semrush.",
        updatedBy: "Super Admin",
      },
      {
        version: "v1.0.0",
        releaseDate: "2026-12-01T00:00:00.000Z",
        releaseNotes: "Initial release of SEO Audit Pro Technical Intelligence Dashboard.",
        updatedBy: "Super Admin",
      },
    ],
  };
}

let cachedDb: PlatformDatabase | null = null;

export function loadDb(): PlatformDatabase {
  if (cachedDb) return cachedDb;
  try {
    if (fs.existsSync(DB_FILE)) {
      const raw = fs.readFileSync(DB_FILE, "utf8");
      const parsed = JSON.parse(raw) as Partial<PlatformDatabase>;
      const pricing = parsed.pricing || defaultPricing();
      if (pricing.updatedBy === "system") {
        if (pricing.limits?.freeDailyCredits > 5) {
          pricing.limits.freeDailyCredits = 5;
        }
        if (pricing.IN) {
          pricing.IN.userMonthly = 1;
          pricing.IN.adminMonthly = 1;
        }
      }
      cachedDb = {
        pricing,
        accounts: Array.isArray(parsed.accounts) ? parsed.accounts : [],
        guests: Array.isArray(parsed.guests) ? parsed.guests : [],
        payments: Array.isArray(parsed.payments) ? parsed.payments : [],
        ipWeeklyFreeUsage:
          parsed.ipWeeklyFreeUsage && typeof parsed.ipWeeklyFreeUsage === "object"
            ? parsed.ipWeeklyFreeUsage
            : {},
        currentVersion: readVersionFile(),
        versions: Array.isArray(parsed.versions) && parsed.versions.length > 0
          ? parsed.versions
          : defaultDb().versions,
      };
      return cachedDb;
    }
  } catch (err) {
    console.warn("[PlatformStore] Could not read DB file, initializing fresh store:", err);
  }
  cachedDb = defaultDb();
  saveDb(cachedDb);
  return cachedDb;
}

export function saveDb(db: PlatformDatabase): void {
  cachedDb = db;
  try {
    if (!fs.existsSync(DATA_DIR)) {
      fs.mkdirSync(DATA_DIR, { recursive: true });
    }
    const tmpFile = `${DB_FILE}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpFile, JSON.stringify(db, null, 2), "utf8");
    fs.renameSync(tmpFile, DB_FILE);
  } catch (err) {
    console.warn("[PlatformStore] Could not persist DB file:", err);
  }
}

export function getConfiguredSuperAdmins(): Set<string> {
  const configured = (process.env.ADMIN_EMAIL || process.env.VITE_ADMIN_EMAIL || "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  return new Set([...SUPER_ADMIN_EMAILS, ...configured]);
}

export function isSuperAdminEmail(email?: string | null): boolean {
  if (!email) return false;
  return getConfiguredSuperAdmins().has(email.trim().toLowerCase());
}

export function normalizeRoleForEmail(email: string, currentRole?: PlatformRole): PlatformRole {
  const clean = email.trim().toLowerCase();
  if (isSuperAdminEmail(clean)) return "super_admin";
  if (currentRole === "super_admin") return "super_admin";
  if (DEFAULT_ADMIN_EMAILS.has(clean)) return "admin";
  return currentRole || "user";
}

export function evaluateSubscriptionExpiry(account: PlatformAccount, db?: PlatformDatabase): boolean {
  let changed = false;
  const sub = account.subscription;
  if (
    account.role !== "super_admin" &&
    sub.status === "active" &&
    sub.expiresAt &&
    new Date(sub.expiresAt).getTime() < Date.now()
  ) {
    sub.status = "expired";
    changed = true;
  }
  if (changed && db) saveDb(db);
  return changed;
}

export function getEffectiveDailyLimit(account: PlatformAccount, db: PlatformDatabase): number {
  const limits = db.pricing.limits;
  evaluateSubscriptionExpiry(account, db);
  if (account.role === "super_admin") return limits.superAdminDailyCredits;
  if (account.subscription.status === "active") {
    if (account.subscription.planId === "admin") return limits.adminDailyCredits;
    if (account.subscription.planId === "user") return limits.userDailyCredits;
  }
  // If linked to an Admin whose subscription is active, inherit User tier credits
  if (account.adminId && account.status === "active") {
    const owner = db.accounts.find((a) => a.id === account.adminId);
    if (owner) {
      evaluateSubscriptionExpiry(owner, db);
      if (owner.role === "super_admin" || (owner.subscription.planId === "admin" && owner.subscription.status === "active")) {
        return limits.userDailyCredits;
      }
    }
  }
  return limits.freeDailyCredits;
}

export function hasActivePaidAccess(account: PlatformAccount, db: PlatformDatabase): boolean {
  if (account.role === "super_admin") return true;
  if (account.status !== "active") return false;
  evaluateSubscriptionExpiry(account, db);
  if (account.subscription.status === "active" && (account.subscription.planId === "user" || account.subscription.planId === "admin")) {
    return true;
  }
  if (account.adminId && account.status === "active") {
    const owner = db.accounts.find((a) => a.id === account.adminId);
    if (owner) {
      evaluateSubscriptionExpiry(owner, db);
      return owner.role === "super_admin" || (owner.status === "active" && owner.subscription.planId === "admin" && owner.subscription.status === "active");
    }
  }
  return false;
}

export function isFreeTierAccount(account: PlatformAccount, db: PlatformDatabase): boolean {
  return !hasActivePaidAccess(account, db);
}

export function getCreditsRemaining(account: PlatformAccount, db: PlatformDatabase, networkIp?: string | null): {
  usedToday: number;
  dailyLimit: number;
  bonusCredits: number;
  remaining: number;
  windowLabel?: "week" | "day";
} {
  const isFree = isFreeTierAccount(account, db);
  const periodKey = isFree ? getUtcWeekKey() : getUtcTodayKey();
  if (account.creditsDayKey !== periodKey) {
    account.creditsDayKey = periodKey;
    account.creditsUsedToday = 0;
  }
  const limit = getEffectiveDailyLimit(account, db);
  const accountRemaining = Math.max(0, limit - account.creditsUsedToday);
  const totalUserRemaining = accountRemaining + (account.bonusCredits || 0);

  if (isFree) {
    const ipToCheck = networkIp || account.networkIp;
    const ipUsed = getIpWeeklyFreeUsed(db, ipToCheck);
    const ipRemaining = Math.max(0, limit - ipUsed);
    return {
      usedToday: account.creditsUsedToday,
      dailyLimit: limit,
      bonusCredits: account.bonusCredits || 0,
      remaining: Math.min(totalUserRemaining, ipRemaining),
      windowLabel: "week",
    };
  }

  return {
    usedToday: account.creditsUsedToday,
    dailyLimit: limit,
    bonusCredits: account.bonusCredits || 0,
    remaining: totalUserRemaining,
    windowLabel: "day",
  };
}

export function sanitizeAccount(account: PlatformAccount, db: PlatformDatabase) {
  evaluateSubscriptionExpiry(account, db);
  const creditInfo = getCreditsRemaining(account, db);
  const paidActive = hasActivePaidAccess(account, db);
  const teamMembers = account.role === "admin" || account.role === "super_admin"
    ? db.accounts.filter((a) => a.adminId === account.id)
    : [];
  const activeTeamCount = teamMembers.filter((m) => m.status === "active").length;
  const maxTeamUsers = db.pricing.limits.maxAdminTeamUsers || 5;

  return {
    id: account.id,
    email: account.email,
    fullName: account.fullName,
    role: account.role,
    loginKeyPrefix: account.loginKeyPrefix,
    loginKeyUpdatedAt: account.loginKeyUpdatedAt,
    systemIp: account.systemIp,
    networkIp: account.networkIp,
    country: account.country,
    adminId: account.adminId,
    status: account.status,
    subscription: account.subscription,
    hasActivePaidAccess: paidActive,
    canExport: paidActive,
    credits: creditInfo,
    usageHistory: account.usageHistory.slice(0, 50),
    teamSummary:
      account.role === "admin" || account.role === "super_admin"
        ? {
            maxUsers: maxTeamUsers,
            activeUsers: activeTeamCount,
            totalUsers: teamMembers.length,
            availableSlots: Math.max(0, maxTeamUsers - activeTeamCount),
          }
        : undefined,
    lastLoginAt: account.lastLoginAt,
    lastLoginIp: account.lastLoginIp,
    createdAt: account.createdAt,
  };
}

export function recordIpVisit(account: PlatformAccount, ip: string): void {
  const cleanIp = ip || "unknown";
  account.lastLoginAt = new Date().toISOString();
  account.lastLoginIp = cleanIp;
  if (cleanIp !== "unknown") {
    account.networkIp = cleanIp;
    const recent = account.ipHistory[0]?.ip;
    if (recent !== cleanIp) {
      account.ipHistory.unshift({ ip: cleanIp, seenAt: account.lastLoginAt });
      if (account.ipHistory.length > 20) account.ipHistory = account.ipHistory.slice(0, 20);
    }
  }
}

export function generateUniqueLoginKey(db: PlatformDatabase): { raw: string; hash: string; prefix: string } {
  for (let i = 0; i < 20; i++) {
    const raw = generateLoginKeyRaw();
    const hash = hashLoginKey(raw);
    if (!db.accounts.some((a) => a.loginKeyHash === hash)) {
      return { raw, hash, prefix: maskLoginKey(raw) };
    }
  }
  throw new Error("Could not generate a unique login key.");
}

export function createAccount(params: {
  email: string;
  fullName?: string;
  role?: PlatformRole;
  supabaseUserId?: string | null;
  systemIp?: string;
  networkIp?: string;
  country?: string;
  adminId?: string | null;
  planId?: PlanId;
}): { account: PlatformAccount; loginKey: string } {
  const db = loadDb();
  const cleanEmail = params.email.trim().toLowerCase();
  if (db.accounts.some((a) => a.email === cleanEmail)) {
    throw new Error("An account with this email already exists.");
  }

  // Enforce 5 active users max when creating under an Admin account
  if (params.adminId) {
    const owner = db.accounts.find((a) => a.id === params.adminId);
    if (!owner || (owner.role !== "admin" && owner.role !== "super_admin")) {
      throw new Error("Invalid parent Admin account.");
    }
    const activeCount = db.accounts.filter(
      (a) => a.adminId === params.adminId && a.status === "active"
    ).length;
    if (activeCount >= db.pricing.limits.maxAdminTeamUsers) {
      throw new Error(`Maximum ${db.pricing.limits.maxAdminTeamUsers} active team users allowed per Admin subscription.`);
    }
  }

  const country = (params.country || "US").toUpperCase() === "IN" ? "IN" : "US";
  const currency: CurrencyCode = country === "IN" ? "INR" : "USD";
  const role = normalizeRoleForEmail(cleanEmail, params.role);
  const keyPair = generateUniqueLoginKey(db);
  const now = new Date().toISOString();

  let id = generateUniqueId("USR");
  while (db.accounts.some((a) => a.id === id)) {
    id = generateUniqueId("USR");
  }

  const account: PlatformAccount = {
    id,
    supabaseUserId: params.supabaseUserId || null,
    email: cleanEmail,
    fullName: (params.fullName || cleanEmail.split("@")[0] || "User").trim(),
    role,
    loginKeyHash: keyPair.hash,
    loginKeyPrefix: keyPair.prefix,
    loginKeyUpdatedAt: now,
    systemIp: (params.systemIp || params.networkIp || "unknown").trim(),
    networkIp: (params.networkIp || "unknown").trim(),
    country,
    adminId: params.adminId || null,
    status: "active",
    subscription: {
      planId: role === "super_admin" ? "admin" : params.planId || "free",
      currency,
      amountMonthly: 0,
      status: role === "super_admin" ? "active" : "free",
      startedAt: role === "super_admin" ? now : null,
      renewalDate: null,
      expiresAt: null,
      provider: role === "super_admin" ? "admin_grant" : "none",
      externalSubId: null,
      lastPaymentId: null,
    },
    creditsUsedToday: 0,
    creditsDayKey: getUtcTodayKey(),
    bonusCredits: 0,
    usageHistory: [],
    lastLoginAt: now,
    lastLoginIp: params.networkIp || "unknown",
    ipHistory: params.networkIp ? [{ ip: params.networkIp, seenAt: now }] : [],
    createdAt: now,
  };

  db.accounts.push(account);
  saveDb(db);
  return { account, loginKey: keyPair.raw };
}

export function findOrCreateGuest(deviceId: string, networkIp: string, country: string): GuestRecord {
  const db = loadDb();
  const cleanDevice = deviceId.trim() || `ip-${crypto.createHash("sha256").update(networkIp).digest("hex").slice(0, 12)}`;
  let guest = db.guests.find((g) => g.deviceId === cleanDevice);
  const now = new Date().toISOString();
  const guestLimit = Math.max(0, db.pricing.limits.guestCredits || 5);
  const ipRemaining = Math.max(0, guestLimit - getIpWeeklyFreeUsed(db, networkIp));

  if (!guest) {
    guest = {
      id: generateUniqueId("GST"),
      deviceId: cleanDevice,
      networkIp: networkIp || "unknown",
      country: country === "IN" ? "IN" : "US",
      creditsRemaining: Math.min(guestLimit, ipRemaining),
      creditsUsed: 0,
      usageHistory: [],
      migratedToUserId: null,
      createdAt: now,
      updatedAt: now,
    };
    db.guests.push(guest);
    saveDb(db);
  } else {
    guest.networkIp = networkIp || guest.networkIp;
    // Enforce the 5-credit-per-week-per-IP cap even across device resets
    guest.creditsRemaining = Math.min(guest.creditsRemaining, ipRemaining);
    guest.updatedAt = now;
    saveDb(db);
  }
  return guest;
}

export function consumeGuestCredit(
  guest: GuestRecord,
  action: string,
  networkIp: string
): { allowed: boolean; creditsRemaining: number; creditsUsed: number; error?: string } {
  const db = loadDb();
  const guestLimit = Math.max(0, db.pricing.limits.guestCredits || 5);
  const ipRemaining = Math.max(0, guestLimit - getIpWeeklyFreeUsed(db, networkIp));
  const effectiveRemaining = Math.min(guest.creditsRemaining, ipRemaining);

  if (effectiveRemaining <= 0) {
    guest.creditsRemaining = 0;
    saveDb(db);
    return {
      allowed: false,
      creditsRemaining: 0,
      creditsUsed: guest.creditsUsed,
      error: "Free weekly limit reached (5 credits/week per user & network IP). Upgrade to continue.",
    };
  }

  guest.creditsRemaining = Math.max(0, effectiveRemaining - 1);
  guest.creditsUsed += 1;
  guest.usageHistory.unshift({
    id: `GUSE-${Date.now()}`,
    action,
    credits: 1,
    ip: networkIp,
    createdAt: new Date().toISOString(),
  });
  if (guest.usageHistory.length > MAX_USAGE_HISTORY) {
    guest.usageHistory = guest.usageHistory.slice(0, MAX_USAGE_HISTORY);
  }
  guest.updatedAt = new Date().toISOString();
  incrementIpWeeklyFreeUsed(db, networkIp, 1);
  saveDb(db);

  return {
    allowed: true,
    creditsRemaining: guest.creditsRemaining,
    creditsUsed: guest.creditsUsed,
  };
}

export function migrateGuestToAccount(deviceId: string, account: PlatformAccount): { migratedCredits: number; migratedEntries: number } {
  if (!deviceId) return { migratedCredits: 0, migratedEntries: 0 };
  const db = loadDb();
  const guest = db.guests.find((g) => g.deviceId === deviceId && !g.migratedToUserId);
  if (!guest) return { migratedCredits: 0, migratedEntries: 0 };

  const migratedCredits = Math.max(0, guest.creditsRemaining);
  const migratedEntries = guest.usageHistory.length;

  account.bonusCredits = (account.bonusCredits || 0) + migratedCredits;
  if (guest.usageHistory.length > 0) {
    account.usageHistory = [...guest.usageHistory, ...account.usageHistory].slice(0, MAX_USAGE_HISTORY);
  }
  guest.creditsRemaining = 0;
  guest.migratedToUserId = account.id;
  guest.updatedAt = new Date().toISOString();
  saveDb(db);

  return { migratedCredits, migratedEntries };
}

export function activateSubscription(params: {
  accountId: string;
  planId: "user" | "admin";
  currency: CurrencyCode;
  amount: number;
  provider: Exclude<PaymentProvider, "none">;
  externalSubId?: string | null;
  externalPaymentId?: string | null;
  upiReference?: string | null;
  months?: number;
}): { account: PlatformAccount; payment: PaymentTransaction } {
  const db = loadDb();
  const account = db.accounts.find((a) => a.id === params.accountId);
  if (!account) throw new Error("Account not found.");

  const now = new Date();
  const months = Math.max(1, params.months || 1);
  // If renewing an already active subscription, extend from existing expiry
  const baseDate =
    account.subscription.status === "active" &&
    account.subscription.expiresAt &&
    new Date(account.subscription.expiresAt).getTime() > now.getTime()
      ? new Date(account.subscription.expiresAt)
      : now;

  const expiresAt = new Date(baseDate);
  expiresAt.setMonth(expiresAt.getMonth() + months);

  const payment: PaymentTransaction = {
    id: generateUniqueId("PAY"),
    accountId: account.id,
    accountEmail: account.email,
    planId: params.planId,
    currency: params.currency,
    amount: params.amount,
    provider: params.provider,
    status: "succeeded",
    externalOrderId: params.externalSubId || null,
    externalPaymentId: params.externalPaymentId || null,
    upiReference: params.upiReference || null,
    verified: true,
    createdAt: now.toISOString(),
    verifiedAt: now.toISOString(),
  };

  db.payments.unshift(payment);

  if (account.role !== "super_admin") {
    account.role = params.planId === "admin" ? "admin" : "user";
  }
  account.subscription = {
    planId: params.planId,
    currency: params.currency,
    amountMonthly: params.amount,
    status: "active",
    startedAt: account.subscription.startedAt || now.toISOString(),
    renewalDate: expiresAt.toISOString(),
    expiresAt: expiresAt.toISOString(),
    provider: params.provider,
    externalSubId: params.externalSubId || account.subscription.externalSubId || null,
    lastPaymentId: payment.id,
  };

  saveDb(db);
  return { account, payment };
}

export function isValidSemver(version: string): boolean {
  return SEMVER_REGEX.test(version.trim());
}

export function recordAccountUsage(account: PlatformAccount, action: string, credits: number, ip: string): void {
  const db = loadDb();
  const isFree = isFreeTierAccount(account, db);
  const periodKey = isFree ? getUtcWeekKey() : getUtcTodayKey();
  if (account.creditsDayKey !== periodKey) {
    account.creditsDayKey = periodKey;
    account.creditsUsedToday = 0;
  }
  const dailyLimit = getEffectiveDailyLimit(account, db);
  if (account.creditsUsedToday < dailyLimit) {
    account.creditsUsedToday += credits;
  } else if (account.bonusCredits > 0) {
    account.bonusCredits = Math.max(0, account.bonusCredits - credits);
  } else {
    account.creditsUsedToday += credits;
  }
  if (isFree) {
    incrementIpWeeklyFreeUsed(db, ip || account.networkIp, credits);
  }
  account.usageHistory.unshift({
    id: generateUniqueId("USE"),
    action,
    credits,
    ip: ip || account.networkIp || "unknown",
    createdAt: new Date().toISOString(),
  });
  if (account.usageHistory.length > MAX_USAGE_HISTORY) {
    account.usageHistory = account.usageHistory.slice(0, MAX_USAGE_HISTORY);
  }
  saveDb(db);
}
