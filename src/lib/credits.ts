import { supabase } from "@/lib/supabase";
import {
  isSystemAdminUser,
  getAccountRole,
  clampLoginRole,
  getStoredLoginRole,
  type AppRole,
} from "@/lib/admin";

export interface CreditLimit {
  label: string;
  limit: number;
  windowDays: number;
  windowLabel: string;
}

export const USER_DAILY_LIMIT = 50;
export const ADMIN_DAILY_LIMIT = 200;
export const SUPER_ADMIN_DAILY_LIMIT = 450;
export const GUEST_DAILY_LIMIT = 5;

export const ROLE_DAILY_LIMITS: Record<AppRole, CreditLimit> = {
  user: { label: "User", limit: USER_DAILY_LIMIT, windowDays: 1, windowLabel: "per day" },
  admin: { label: "Admin", limit: ADMIN_DAILY_LIMIT, windowDays: 1, windowLabel: "per day" },
  super_admin: { label: "Super Admin", limit: SUPER_ADMIN_DAILY_LIMIT, windowDays: 1, windowLabel: "per day" },
};

export interface CreditUsage {
  used: number;
  limit: number;
  remaining: number;
  windowDays: number;
  windowLabel: string;
  label: string;
  role?: AppRole;
}

function getUtcTodayKey(): string {
  return new Date().toISOString().split("T")[0];
}

function getUtcWeekKey(date = new Date()): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

function getUtcDayStartIso(): string {
  return `${getUtcTodayKey()}T00:00:00.000Z`;
}

function getGuestFallbackKey(ipKey: string, dateKey: string): string {
  return `seo_guest_credits_${ipKey}_${dateKey}`;
}

function readGuestFallbackCount(ipKey: string, dateKey: string): number {
  if (typeof window === "undefined") return 0;
  try {
    const raw = window.localStorage.getItem(getGuestFallbackKey(ipKey, dateKey));
    const parsed = raw ? parseInt(raw, 10) : 0;
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  } catch {
    return 0;
  }
}

function writeGuestFallbackCount(ipKey: string, dateKey: string, count: number): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(getGuestFallbackKey(ipKey, dateKey), String(Math.max(0, count)));
  } catch {
    // Ignore storage quota/privacy errors
  }
}

// Serializes concurrent guest credit writes within the same browser session
let guestCreditQueue: Promise<void> = Promise.resolve();

export async function getCreditUsage(
  userId: string,
  _auditType?: string,
  roleOverride?: AppRole | null
): Promise<CreditUsage> {
  const { data: sessionData } = await supabase.auth.getSession();
  const sessionUser = sessionData?.session?.user;
  const candidate = sessionUser || { id: userId };
  const isTargetSuperAdmin = isSystemAdminUser(candidate);

  const { data: subscription } = await supabase
    .from("user_subscriptions")
    .select("tier")
    .eq("user_id", userId)
    .maybeSingle();

  if (isTargetSuperAdmin && subscription?.tier !== "admin") {
    try {
      await supabase.from("user_subscriptions").upsert({
        user_id: userId,
        tier: "admin",
      });
    } catch { /* ignore */ }
  }

  const accountRole = getAccountRole(candidate, subscription?.tier);
  const requestedRole = roleOverride !== undefined ? roleOverride : getStoredLoginRole();
  const effectiveRole = clampLoginRole(accountRole, requestedRole);
  const limit = ROLE_DAILY_LIMITS[effectiveRole];

  const sinceIso = getUtcDayStartIso();

  // Unified daily pool: every successful audit/tool run inserts 1 row (1 credit), resetting at midnight UTC
  const { count } = await supabase
    .from("credit_usage")
    .select("*", { count: "exact", head: true })
    .eq("user_id", userId)
    .gte("created_at", sinceIso);

  const used = count || 0;
  return {
    used,
    limit: limit.limit,
    remaining: Math.max(0, limit.limit - used),
    windowDays: limit.windowDays,
    windowLabel: limit.windowLabel,
    label: limit.label,
    role: effectiveRole,
  };
}

export async function getAllCreditUsage(
  userId: string,
  roleOverride?: AppRole | null
): Promise<Record<string, CreditUsage>> {
  const daily = await getCreditUsage(userId, "daily", roleOverride);
  return { daily };
}

export const CREDITS_UPDATED_EVENT = "seo_credits_updated";

export async function recordCreditUsage(
  userId: string,
  auditType: string,
  urlCount: number = 1
): Promise<void> {
  try {
    await supabase
      .from("credit_usage")
      .insert({ user_id: userId, audit_type: auditType, url_count: urlCount });
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(CREDITS_UPDATED_EVENT));
    }
  } catch (err) {
    console.warn("Could not record credit usage:", err);
  }
}

export function canStartAudit(
  usage: CreditUsage
): { allowed: boolean; message?: string } {
  if (usage.remaining <= 0) {
    return {
      allowed: false,
      message:
        usage.role === "super_admin"
          ? `You've used all ${usage.limit} Super Admin credits for today (resets at midnight UTC).`
          : usage.role === "admin"
          ? `You've used all ${usage.limit} Admin credits for today (resets at midnight UTC).`
          : `You've used all ${usage.limit} daily credits. Credits reset at midnight UTC (1 credit per run).`,
    };
  }
  return { allowed: true };
}

// ===== Guest credit tracking (IP-based, 5/week) =====

export async function getGuestCreditUsage(ipKey: string): Promise<CreditUsage> {
  const weekKey = getUtcWeekKey();
  const localUsed = readGuestFallbackCount(ipKey, weekKey);
  try {
    const { data, error } = await supabase
      .from("guest_credits")
      .select("count")
      .eq("ip_address", ipKey)
      .eq("used_date", weekKey)
      .maybeSingle();

    if (error) throw error;

    const remoteUsed = data?.count || 0;
    const used = Math.max(remoteUsed, localUsed);
    if (used !== localUsed) writeGuestFallbackCount(ipKey, weekKey, used);

    return {
      used,
      limit: GUEST_DAILY_LIMIT,
      remaining: Math.max(0, GUEST_DAILY_LIMIT - used),
      windowDays: 7,
      windowLabel: "per week",
      label: "Guest",
    };
  } catch {
    return {
      used: localUsed,
      limit: GUEST_DAILY_LIMIT,
      remaining: Math.max(0, GUEST_DAILY_LIMIT - localUsed),
      windowDays: 7,
      windowLabel: "per week",
      label: "Guest",
    };
  }
}

export async function recordGuestCreditUsage(ipKey: string): Promise<void> {
  const task = guestCreditQueue.then(async () => {
    const weekKey = getUtcWeekKey();
    const nextLocal = readGuestFallbackCount(ipKey, weekKey) + 1;
    writeGuestFallbackCount(ipKey, weekKey, nextLocal);

    try {
      const { data, error } = await supabase
        .from("guest_credits")
        .select("id, count")
        .eq("ip_address", ipKey)
        .eq("used_date", weekKey)
        .maybeSingle();

      if (error) throw error;

      if (data) {
        const nextCount = Math.max((data.count || 0) + 1, nextLocal);
        const { error: updateErr } = await supabase
          .from("guest_credits")
          .update({ count: nextCount })
          .eq("id", data.id);
        if (!updateErr) writeGuestFallbackCount(ipKey, weekKey, nextCount);
      } else {
        const { error: insertErr } = await supabase
          .from("guest_credits")
          .insert({ ip_address: ipKey, used_date: weekKey, count: nextLocal });

        // Handle concurrent first-insert race by re-reading and updating
        if (insertErr) {
          const { data: existing } = await supabase
            .from("guest_credits")
            .select("id, count")
            .eq("ip_address", ipKey)
            .eq("used_date", weekKey)
            .maybeSingle();
          if (existing) {
            const nextCount = Math.max((existing.count || 0) + 1, nextLocal);
            await supabase
              .from("guest_credits")
              .update({ count: nextCount })
              .eq("id", existing.id);
            writeGuestFallbackCount(ipKey, weekKey, nextCount);
          }
        }
      }
    } catch (err) {
      console.warn("Could not sync guest credit usage to server; kept local count:", err);
    }
  });

  guestCreditQueue = task.catch(() => undefined);
  await task;
}

export async function canStartGuestAudit(ipKey: string): Promise<{ allowed: boolean; message?: string }> {
  const usage = await getGuestCreditUsage(ipKey);
  if (usage.remaining <= 0) {
    return {
      allowed: false,
      message: `You've used all ${GUEST_DAILY_LIMIT} free credits for this week (per user & network IP). Upgrade to a paid plan for higher daily limits.`,
    };
  }
  return { allowed: true };
}
