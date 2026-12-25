import {
  loadDb,
  createAccount,
  normalizeRoleForEmail,
  type PlatformRole,
} from "./platformStore.js";

function getSupabaseAdminConfig(): { url: string; serviceKey: string } | null {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || "").trim().replace(/\/+$/, "");
  const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!url || !serviceKey) return null;
  return { url, serviceKey };
}

/**
 * Pulls all registered users from Supabase Auth Admin API + user_subscriptions
 * into the platform store so Super Admin can see and manage every registered user.
 */
export async function syncAllSupabaseUsersToStore(): Promise<{ synced: number; configured: boolean }> {
  const cfg = getSupabaseAdminConfig();
  if (!cfg) return { synced: 0, configured: false };

  try {
    const headers = {
      apikey: cfg.serviceKey,
      Authorization: `Bearer ${cfg.serviceKey}`,
      "Content-Type": "application/json",
    };

    const [usersRes, subsRes] = await Promise.all([
      fetch(`${cfg.url}/auth/v1/admin/users?page=1&per_page=500`, { headers }),
      fetch(`${cfg.url}/rest/v1/user_subscriptions?select=user_id,tier`, { headers }).catch(() => null),
    ]);

    if (!usersRes.ok) {
      return { synced: 0, configured: true };
    }

    const usersPayload = (await usersRes.json().catch(() => ({}))) as {
      users?: Array<{
        id: string;
        email?: string;
        phone?: string;
        user_metadata?: { full_name?: string; name?: string };
        created_at?: string;
      }>;
    };
    const supaUsers = Array.isArray(usersPayload.users) ? usersPayload.users : [];

    const tierByUserId = new Map<string, string>();
    if (subsRes && subsRes.ok) {
      const subsRows = (await subsRes.json().catch(() => [])) as Array<{ user_id?: string; tier?: string }>;
      for (const row of subsRows) {
        if (row.user_id && row.tier) {
          tierByUserId.set(row.user_id, row.tier.toLowerCase());
        }
      }
    }

    const db = loadDb();
    let synced = 0;

    for (const su of supaUsers) {
      const email = (su.email || "").trim().toLowerCase() || (su.phone ? `${su.phone.trim()}@phone.local` : "");
      if (!email) continue;

      const existing = db.accounts.find(
        (a) => a.supabaseUserId === su.id || a.email.toLowerCase() === email
      );
      const fullName =
        (su.user_metadata?.full_name || su.user_metadata?.name || "").trim() ||
        email.split("@")[0];
      const subTier = tierByUserId.get(su.id);
      const desiredRole: PlatformRole = normalizeRoleForEmail(
        email,
        subTier === "admin" ? "admin" : subTier === "super_admin" ? "super_admin" : undefined
      );

      if (!existing) {
        createAccount({
          email,
          fullName,
          supabaseUserId: su.id,
          role: desiredRole,
          country: "US",
        });
        synced += 1;
      } else if (!existing.supabaseUserId) {
        existing.supabaseUserId = su.id;
      }
    }

    return { synced, configured: true };
  } catch (err) {
    console.warn("[SupabaseAdminSync] Failed to sync Supabase users:", err);
    return { synced: 0, configured: true };
  }
}

/**
 * Mirrors Super Admin tier changes back to Supabase public.user_subscriptions
 * when SUPABASE_SERVICE_ROLE_KEY is configured.
 */
export async function syncTierToSupabaseSubscription(
  supabaseUserId: string | null | undefined,
  tier: "free" | "user" | "admin" | "super_admin"
): Promise<void> {
  if (!supabaseUserId) return;
  const cfg = getSupabaseAdminConfig();
  if (!cfg) return;

  try {
    const dbTier = tier === "free" ? "user" : tier;
    await fetch(`${cfg.url}/rest/v1/user_subscriptions`, {
      method: "POST",
      headers: {
        apikey: cfg.serviceKey,
        Authorization: `Bearer ${cfg.serviceKey}`,
        "Content-Type": "application/json",
        Prefer: "resolution=merge-duplicates",
      },
      body: JSON.stringify({
        user_id: supabaseUserId,
        tier: dbTier,
      }),
    });
  } catch (err) {
    console.warn("[SupabaseAdminSync] Failed to mirror tier to Supabase:", err);
  }
}
