import type { IncomingMessage, ServerResponse } from "node:http";
import crypto from "node:crypto";
import { checkRateLimit, getClientIp } from "./rateLimiter.js";
import { syncAllSupabaseUsersToStore, syncTierToSupabaseSubscription } from "./supabaseAdminSync.js";
import { notifyAdminOfPayment } from "./paymentNotifier.js";
import {
  loadDb,
  saveDb,
  createAccount,
  findOrCreateGuest,
  consumeGuestCredit,
  getCreditsRemaining,
  isFreeTierAccount,
  migrateGuestToAccount,
  sanitizeAccount,
  generateUniqueLoginKey,
  hashLoginKey,
  createSessionToken,
  verifySessionToken,
  recordIpVisit,
  recordAccountUsage,
  activateSubscription,
  isSuperAdminEmail,
  isValidSemver,
  evaluateSubscriptionExpiry,
  hasActivePaidAccess,
  getUtcTodayKey,
  readVersionFile,
  writeVersionFile,
  type PlatformAccount,
  type PlatformRole,
  type CurrencyCode,
  type PaymentTransaction,
} from "./platformStore.js";

export interface ResolvedCaller {
  authenticated: boolean;
  account: PlatformAccount | null;
  role: "guest" | PlatformRole;
  email: string | null;
}

export function requirePaidExportAccess(
  req: IncomingMessage,
  verifyJwtSignature: VerifyJwtFn
): {
  allowed: boolean;
  statusCode: number;
  error?: string;
  role: "guest" | PlatformRole;
} {
  const caller = resolveCaller(req, verifyJwtSignature);
  if (!caller.authenticated || !caller.account) {
    return {
      allowed: false,
      statusCode: 403,
      role: "guest",
      error: "Downloads and exports require a Paid User, Admin, or Super Admin subscription. Upgrade to unlock CSV, Excel, ZIP, and PDF exports.",
    };
  }
  const db = loadDb();
  if (hasActivePaidAccess(caller.account, db)) {
    return { allowed: true, statusCode: 200, role: caller.role };
  }
  return {
    allowed: false,
    statusCode: 403,
    role: caller.role,
    error:
      caller.account.subscription.status === "expired"
        ? "Your subscription has expired. Renew your plan to unlock downloads and exports."
        : "Downloads and exports are disabled on the Free plan. Upgrade to a Paid User or Admin plan to export reports.",
  };
}

export type VerifyJwtFn = (token: string, secret: string) => { valid: boolean; payload?: Record<string, unknown>; error?: string };

export function detectCountryFromRequest(req: IncomingMessage, overrideCountry?: string | null): "IN" | "US" {
  const cleanOverride = (overrideCountry || "").trim().toUpperCase();
  if (cleanOverride === "IN" || cleanOverride === "US") return cleanOverride;

  const headerCountry = String(
    req.headers["x-vercel-ip-country"] ||
      req.headers["cf-ipcountry"] ||
      req.headers["x-appengine-country"] ||
      req.headers["x-country-code"] ||
      req.headers["x-geo-country"] ||
      ""
  )
    .trim()
    .toUpperCase();

  if (headerCountry === "IN") return "IN";
  if (headerCountry === "US") return "US";

  // Infer from Accept-Language if proxy does not inject country header
  const lang = String(req.headers["accept-language"] || "").toLowerCase();
  if (lang.includes("en-in") || lang.includes("hi-in") || lang.includes("hi,")) return "IN";
  return "US";
}

function extractBearer(req: IncomingMessage): string {
  const auth = String(req.headers["authorization"] || "").trim();
  if (auth.toLowerCase().startsWith("bearer ")) return auth.slice(7).trim();
  return "";
}

export function resolveCaller(req: IncomingMessage, verifyJwtSignature: VerifyJwtFn): ResolvedCaller {
  const db = loadDb();
  const bearer = extractBearer(req);
  if (!bearer) {
    return { authenticated: false, account: null, role: "guest", email: null };
  }

  // 1. Platform Login-Key session token (sap.*)
  if (bearer.startsWith("sap.")) {
    const verified = verifySessionToken(bearer);
    if (!verified.valid || !verified.accountId) {
      return { authenticated: false, account: null, role: "guest", email: null };
    }
    const account = db.accounts.find((a) => a.id === verified.accountId);
    if (!account || account.status !== "active") {
      return { authenticated: false, account: null, role: "guest", email: null };
    }
    evaluateSubscriptionExpiry(account, db);
    return { authenticated: true, account, role: account.role, email: account.email };
  }

  // 2. Supabase JWT token
  if (bearer.split(".").length === 3) {
    const jwtSecret = (process.env.SUPABASE_JWT_SECRET || "").trim();
    const res = verifyJwtSignature(bearer, jwtSecret);
    if (!res.valid || !res.payload) {
      return { authenticated: false, account: null, role: "guest", email: null };
    }
    const rawEmail = String(res.payload.email || "").trim().toLowerCase();
    const rawPhone = String(res.payload.phone || "").trim();
    const email = rawEmail || (rawPhone ? `${rawPhone}@phone.local` : "");
    const sub = String(res.payload.sub || "").trim();
    if (!email) {
      return { authenticated: false, account: null, role: "guest", email: null };
    }

    let account = db.accounts.find(
      (a) => a.email === email || (sub && a.supabaseUserId === sub)
    );
    if (!account) {
      const country = detectCountryFromRequest(req);
      const clientIp = getClientIp(req);
      const created = createAccount({
        email,
        supabaseUserId: sub || null,
        role: isSuperAdminEmail(email) ? "super_admin" : undefined,
        networkIp: clientIp,
        systemIp: clientIp,
        country,
      });
      account = created.account;
    } else if (isSuperAdminEmail(email) && account.role !== "super_admin") {
      account.role = "super_admin";
      saveDb(db);
    }
    if (account.status !== "active") {
      return { authenticated: false, account: null, role: "guest", email };
    }
    evaluateSubscriptionExpiry(account, db);
    return { authenticated: true, account, role: account.role, email: account.email };
  }

  return { authenticated: false, account: null, role: "guest", email: null };
}

function send(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  res.end(JSON.stringify(body));
}

function enforceRouteRateLimit(
  res: ServerResponse,
  key: string,
  maxRequests: number,
  windowMs: number
): boolean {
  const rl = checkRateLimit(key, maxRequests, windowMs);
  res.setHeader("X-RateLimit-Remaining", String(rl.remaining));
  if (!rl.allowed) {
    res.setHeader("Retry-After", String(Math.ceil(rl.resetMs / 1000)));
    send(res, 429, { error: "Too many requests. Please try again later." });
    return false;
  }
  return true;
}

function readRawBody(req: IncomingMessage, maxBytes = 64 * 1024): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (chunk: Buffer | string) => {
      const buf = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
      size += buf.length;
      if (size > maxBytes) {
        reject(new Error("Payload too large"));
        return;
      }
      chunks.push(buf);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

async function parseJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const raw = await readRawBody(req);
  if (!raw.trim()) return {};
  const parsed = JSON.parse(raw);
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error("Expected JSON object");
  }
  return parsed as Record<string, unknown>;
}

function formatPricingResponse(country: "IN" | "US") {
  const db = loadDb();
  const regional = db.pricing[country];
  return {
    detectedCountry: country,
    currency: regional.currency,
    symbol: regional.symbol,
    regions: {
      IN: db.pricing.IN,
      US: db.pricing.US,
    },
    limits: db.pricing.limits,
    plans: [
      {
        id: "free" as const,
        name: "Free Tier",
        monthlyPrice: 0,
        currency: regional.currency,
        symbol: regional.symbol,
        maxUsers: 1,
        dailyCredits: db.pricing.limits.freeDailyCredits,
        features: [
          "Single-page & sitemap audits",
          `${db.pricing.limits.freeDailyCredits} free credits per week (per user & network IP)`,
          "Screaming Frog, Ahrefs & Semrush views",
          "Unique login key & usage tracking",
        ],
      },
      {
        id: "user" as const,
        name: "User Plan",
        monthlyPrice: regional.userMonthly,
        currency: regional.currency,
        symbol: regional.symbol,
        maxUsers: 1,
        dailyCredits: db.pricing.limits.userDailyCredits,
        features: [
          "1 user seat included",
          `${db.pricing.limits.userDailyCredits} audit credits per day`,
          "Full-site crawl & batch audits",
          "ZIP CSV exports across all 3 suites",
          "Priority issue tracking & history",
        ],
      },
      {
        id: "admin" as const,
        name: "Admin Plan",
        monthlyPrice: regional.adminMonthly,
        currency: regional.currency,
        symbol: regional.symbol,
        maxUsers: db.pricing.limits.maxAdminTeamUsers,
        dailyCredits: db.pricing.limits.adminDailyCredits,
        features: [
          `Up to ${db.pricing.limits.maxAdminTeamUsers} active team users`,
          `${db.pricing.limits.adminDailyCredits} audit credits per day`,
          "Generate & manage team login keys",
          "Team activity & slot monitoring",
          "Activate, deactivate & remove members",
        ],
      },
    ],
    gateways: {
      stripeConfigured: Boolean((process.env.STRIPE_SECRET_KEY || "").trim()),
      razorpayConfigured: Boolean(
        (process.env.RAZORPAY_KEY_ID || "").trim() && (process.env.RAZORPAY_KEY_SECRET || "").trim()
      ),
      upiConfigured: Boolean((process.env.MERCHANT_UPI_ID || "").trim()),
      upiMerchantName: (process.env.MERCHANT_UPI_NAME || "SEO Audit Pro").trim(),
    },
    updatedAt: db.pricing.updatedAt,
  };
}

function verifyStripeSignature(rawBody: string, sigHeader: string, secret: string): boolean {
  if (!secret || !sigHeader) return false;
  const parts = Object.fromEntries(
    sigHeader.split(",").map((pair) => {
      const [k, v] = pair.split("=");
      return [k?.trim(), v?.trim()];
    })
  );
  const ts = parts.t;
  const v1 = parts.v1;
  if (!ts || !v1) return false;
  const expected = crypto
    .createHmac("sha256", secret)
    .update(`${ts}.${rawBody}`)
    .digest("hex");
  const a = Buffer.from(v1);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function verifyRazorpaySignature(rawBody: string, sigHeader: string, secret: string): boolean {
  if (!secret || !sigHeader) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(sigHeader.trim());
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function handlePlatformRoute(
  req: IncomingMessage,
  res: ServerResponse,
  urlPath: string,
  verifyJwtSignature: VerifyJwtFn
): Promise<boolean> {
  if (!urlPath.startsWith("/api/platform/") && !urlPath.startsWith("/api/billing/")) {
    return false;
  }

  const method = (req.method || "GET").toUpperCase();
  const fullUrl = new URL(req.url || urlPath, "http://localhost");
  const clientIp = getClientIp(req);
  const deviceIdHeader = String(req.headers["x-device-id"] || "").trim();

  try {
    // ---------------------------------------------------------
    // 1. Public Bootstrap, Pricing & Version
    // ---------------------------------------------------------
    if (urlPath === "/api/platform/bootstrap" && method === "GET") {
      const db = loadDb();
      const country = detectCountryFromRequest(req, fullUrl.searchParams.get("country"));
      const guest = deviceIdHeader ? findOrCreateGuest(deviceIdHeader, clientIp, country) : null;
      return send(res, 200, {
        country,
        networkIp: clientIp,
        pricing: formatPricingResponse(country),
        version: {
          current: readVersionFile(),
          history: db.versions,
        },
        guest: guest
          ? {
              id: guest.id,
              deviceId: guest.deviceId,
              creditsRemaining: guest.creditsRemaining,
              creditsUsed: guest.creditsUsed,
              migrated: Boolean(guest.migratedToUserId),
            }
          : null,
      }), true;
    }

    if (urlPath === "/api/platform/pricing" && method === "GET") {
      const country = detectCountryFromRequest(req, fullUrl.searchParams.get("country"));
      return send(res, 200, formatPricingResponse(country)), true;
    }

    if (urlPath === "/api/platform/version" && method === "GET") {
      const db = loadDb();
      return send(res, 200, {
        currentVersion: readVersionFile(),
        versions: db.versions,
      }), true;
    }

    // Centralized export/download permission check (returns 403 for Guest / Free / Expired)
    if (urlPath === "/api/platform/exports/authorize" && (method === "GET" || method === "POST")) {
      const check = requirePaidExportAccess(req, verifyJwtSignature);
      if (!check.allowed) {
        return send(res, check.statusCode, {
          allowed: false,
          code: "EXPORT_REQUIRES_PAID_PLAN",
          role: check.role,
          error: check.error,
        }), true;
      }
      return send(res, 200, { allowed: true, role: check.role }), true;
    }

    // ---------------------------------------------------------
    // 2. Guest Tracking & Credit Deduction
    // ---------------------------------------------------------
    if (urlPath === "/api/platform/guest/init" && method === "POST") {
      const body = await parseJson(req);
      const deviceId = typeof body.deviceId === "string" ? body.deviceId.trim() : deviceIdHeader;
      const country = detectCountryFromRequest(req, typeof body.country === "string" ? body.country : null);
      const guest = findOrCreateGuest(deviceId, clientIp, country);
      return send(res, 200, { guest }), true;
    }

    if (urlPath === "/api/platform/guest/consume" && method === "POST") {
      if (!enforceRouteRateLimit(res, `guest-consume:${clientIp}`, 20, 60 * 1000)) return true;
      const body = await parseJson(req);
      const deviceId = typeof body.deviceId === "string" ? body.deviceId.trim().slice(0, 128) : deviceIdHeader.slice(0, 128);
      const action = typeof body.action === "string" ? body.action.slice(0, 80) : "audit";
      const country = detectCountryFromRequest(req);
      const guest = findOrCreateGuest(deviceId, clientIp, country);
      const result = consumeGuestCredit(guest, action, clientIp);
      if (!result.allowed) {
        return send(res, 403, {
          error: result.error,
          creditsRemaining: 0,
        }), true;
      }
      return send(res, 200, {
        creditsRemaining: result.creditsRemaining,
        creditsUsed: result.creditsUsed,
      }), true;
    }

    // ---------------------------------------------------------
    // 3. Registration, Login Key Auth & Supabase Account Sync
    // ---------------------------------------------------------
    if (urlPath === "/api/platform/auth/register" && method === "POST") {
      if (!enforceRouteRateLimit(res, `register:${clientIp}`, 5, 60 * 60 * 1000)) return true;
      const body = await parseJson(req);
      const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
      const fullName = typeof body.fullName === "string" ? body.fullName.trim().slice(0, 100) : "";
      const systemIp = typeof body.systemIp === "string" && body.systemIp.trim() ? body.systemIp.trim().slice(0, 64) : clientIp;
      const deviceId = typeof body.deviceId === "string" ? body.deviceId.trim().slice(0, 128) : deviceIdHeader.slice(0, 128);
      const country = detectCountryFromRequest(req, typeof body.country === "string" ? body.country : null);

      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        return send(res, 400, { error: "Please provide a valid email address." }), true;
      }

      const { account, loginKey } = createAccount({
        email,
        fullName,
        systemIp,
        networkIp: clientIp,
        country,
      });

      const migration = migrateGuestToAccount(deviceId, account);
      const token = createSessionToken(account);
      const db = loadDb();

      return send(res, 201, {
        token,
        loginKey,
        migratedCredits: migration.migratedCredits,
        migratedHistoryEntries: migration.migratedEntries,
        account: sanitizeAccount(account, db),
        message: "Registration successful. Save your unique login key securely.",
      }), true;
    }

    if (urlPath === "/api/platform/auth/login-key" && method === "POST") {
      if (!enforceRouteRateLimit(res, `login-key:${clientIp}`, 10, 15 * 60 * 1000)) return true;
      const body = await parseJson(req);
      const rawKey = typeof body.loginKey === "string" ? body.loginKey.trim().toUpperCase() : "";
      if (!rawKey) {
        return send(res, 400, { error: "Unique login key is required." }), true;
      }

      const keyHash = hashLoginKey(rawKey);
      const db = loadDb();
      const account = db.accounts.find((a) => {
        const aBuf = Buffer.from(a.loginKeyHash);
        const bBuf = Buffer.from(keyHash);
        return aBuf.length === bBuf.length && crypto.timingSafeEqual(aBuf, bBuf);
      });

      if (!account) {
        return send(res, 401, { error: "Invalid login key. Please check your key or register." }), true;
      }
      if (account.status !== "active") {
        return send(res, 403, { error: "This account is deactivated or suspended. Contact your administrator." }), true;
      }

      recordIpVisit(account, clientIp);
      evaluateSubscriptionExpiry(account, db);
      saveDb(db);
      const token = createSessionToken(account);

      return send(res, 200, {
        token,
        account: sanitizeAccount(account, db),
      }), true;
    }

    if (urlPath === "/api/platform/auth/sync-supabase" && method === "POST") {
      const caller = resolveCaller(req, verifyJwtSignature);
      if (!caller.authenticated || !caller.account) {
        return send(res, 401, { error: "Valid Supabase session token required." }), true;
      }
      const body = await parseJson(req);
      const deviceId = typeof body.deviceId === "string" ? body.deviceId.trim() : deviceIdHeader;
      const systemIp = typeof body.systemIp === "string" && body.systemIp.trim() ? body.systemIp.trim() : clientIp;
      const country = detectCountryFromRequest(req, typeof body.country === "string" ? body.country : null);

      const db = loadDb();
      const account = caller.account;
      account.systemIp = account.systemIp === "unknown" ? systemIp : account.systemIp;
      if (!account.country) account.country = country;
      recordIpVisit(account, clientIp);

      const migration = migrateGuestToAccount(deviceId, account);
      saveDb(db);

      return send(res, 200, {
        account: sanitizeAccount(account, db),
        migratedCredits: migration.migratedCredits,
        migratedHistoryEntries: migration.migratedEntries,
      }), true;
    }

    // ---------------------------------------------------------
    // 4. Authenticated User Account & Key Regeneration
    // ---------------------------------------------------------
    if (urlPath === "/api/platform/account" && method === "GET") {
      const caller = resolveCaller(req, verifyJwtSignature);
      if (!caller.authenticated || !caller.account) {
        return send(res, 401, { error: "Authentication required." }), true;
      }
      const db = loadDb();
      return send(res, 200, {
        account: sanitizeAccount(caller.account, db),
        pricing: formatPricingResponse(caller.account.country === "IN" ? "IN" : "US"),
      }), true;
    }

    if (urlPath === "/api/platform/account" && method === "PATCH") {
      const caller = resolveCaller(req, verifyJwtSignature);
      if (!caller.authenticated || !caller.account) {
        return send(res, 401, { error: "Authentication required." }), true;
      }
      const body = await parseJson(req);
      const db = loadDb();
      if (typeof body.fullName === "string" && body.fullName.trim()) {
        caller.account.fullName = body.fullName.trim().slice(0, 80);
      }
      if (body.country === "IN" || body.country === "US") {
        caller.account.country = body.country;
      }
      saveDb(db);
      return send(res, 200, { account: sanitizeAccount(caller.account, db) }), true;
    }

    if (urlPath === "/api/platform/account/regenerate-key" && method === "POST") {
      if (!enforceRouteRateLimit(res, `regen-key:${clientIp}`, 5, 15 * 60 * 1000)) return true;
      const caller = resolveCaller(req, verifyJwtSignature);
      if (!caller.authenticated || !caller.account) {
        return send(res, 401, { error: "Authentication required." }), true;
      }
      const db = loadDb();
      const keyPair = generateUniqueLoginKey(db);
      caller.account.loginKeyHash = keyPair.hash;
      caller.account.loginKeyPrefix = keyPair.prefix;
      caller.account.loginKeyUpdatedAt = new Date().toISOString();
      saveDb(db);
      return send(res, 200, {
        loginKey: keyPair.raw,
        loginKeyPrefix: keyPair.prefix,
        loginKeyUpdatedAt: caller.account.loginKeyUpdatedAt,
        message: "New unique login key generated. Previous key is now invalid.",
      }), true;
    }

    if (urlPath === "/api/platform/account/consume" && method === "POST") {
      const caller = resolveCaller(req, verifyJwtSignature);
      if (!caller.authenticated || !caller.account) {
        return send(res, 401, { error: "Authentication required." }), true;
      }
      const body = await parseJson(req);
      const action = typeof body.action === "string" ? body.action.slice(0, 80) : "audit";
      const db = loadDb();
      const info = getCreditsRemaining(caller.account, db, clientIp);
      if (info.remaining <= 0) {
        const isFree = isFreeTierAccount(caller.account, db);
        return send(res, 403, {
          error: isFree
            ? "Free weekly credits exhausted (5/week per user & network IP). Upgrade your plan to continue."
            : "Daily credits exhausted. Upgrade your plan to continue.",
          credits: info,
        }), true;
      }
      recordAccountUsage(caller.account, action, 1, clientIp);
      return send(res, 200, { account: sanitizeAccount(caller.account, db) }), true;
    }

    // ---------------------------------------------------------
    // 5. Billing: Stripe Checkout, Razorpay UPI AutoPay, UPI QR & Webhooks
    // ---------------------------------------------------------
    if (urlPath === "/api/billing/create-checkout" && method === "POST") {
      const caller = resolveCaller(req, verifyJwtSignature);
      if (!caller.authenticated || !caller.account) {
        return send(res, 401, { error: "Please sign in or register before subscribing." }), true;
      }
      const body = await parseJson(req);
      const planId = body.planId === "admin" ? "admin" : body.planId === "user" ? "user" : null;
      const paymentMethod = body.paymentMethod === "upi" ? "upi" : "stripe";
      const requestedCountry = body.country === "IN" || body.country === "US"
        ? body.country
        : detectCountryFromRequest(req, caller.account.country);

      if (!planId) {
        return send(res, 400, { error: "Invalid plan selected. Choose 'user' or 'admin'." }), true;
      }

      const db = loadDb();
      const regional = db.pricing[requestedCountry];
      const amount = planId === "admin" ? regional.adminMonthly : regional.userMonthly;
      const currency: CurrencyCode = regional.currency;

      if (paymentMethod === "stripe") {
        const stripeSecret = (process.env.STRIPE_SECRET_KEY || "").trim();
        if (!stripeSecret) {
          return send(res, 503, {
            configured: false,
            provider: "stripe",
            error: "Stripe is not configured yet. Add STRIPE_SECRET_KEY and STRIPE_WEBHOOK_SECRET in server Secrets to accept card subscriptions.",
            plan: { planId, amount, currency, country: requestedCountry },
          }), true;
        }

        const priceEnvKey =
          requestedCountry === "IN"
            ? planId === "admin" ? "STRIPE_PRICE_IN_ADMIN" : "STRIPE_PRICE_IN_USER"
            : planId === "admin" ? "STRIPE_PRICE_US_ADMIN" : "STRIPE_PRICE_US_USER";
        const priceId = (process.env[priceEnvKey] || "").trim();
        const origin = String(req.headers.origin || process.env.APP_URL || "http://localhost:3000").replace(/\/$/, "");

        const form = new URLSearchParams();
        form.set("mode", "subscription");
        form.set("success_url", `${origin}/?billing=success&session_id={CHECKOUT_SESSION_ID}`);
        form.set("cancel_url", `${origin}/?billing=cancelled`);
        form.set("customer_email", caller.account.email);
        form.set("metadata[accountId]", caller.account.id);
        form.set("metadata[planId]", planId);
        form.set("metadata[currency]", currency);
        form.set("metadata[amount]", String(amount));

        if (priceId) {
          form.set("line_items[0][price]", priceId);
          form.set("line_items[0][quantity]", "1");
        } else {
          form.set("line_items[0][price_data][currency]", currency.toLowerCase());
          form.set("line_items[0][price_data][unit_amount]", String(Math.round(amount * 100)));
          form.set("line_items[0][price_data][recurring][interval]", "month");
          form.set(
            "line_items[0][price_data][product_data][name]",
            `SEO Audit Pro — ${planId === "admin" ? "Admin Plan (5 users)" : "User Plan"}`
          );
          form.set("line_items[0][quantity]", "1");
        }

        const stripeRes = await fetch("https://api.stripe.com/v1/checkout/sessions", {
          method: "POST",
          headers: {
            Authorization: `Bearer ${stripeSecret}`,
            "Content-Type": "application/x-www-form-urlencoded",
          },
          body: form.toString(),
        });
        const stripeData = (await stripeRes.json()) as { id?: string; url?: string; error?: { message?: string } };
        if (!stripeRes.ok || !stripeData.url) {
          return send(res, 502, {
            error: stripeData.error?.message || "Stripe checkout session failed.",
          }), true;
        }
        return send(res, 200, {
          provider: "stripe",
          configured: true,
          checkoutUrl: stripeData.url,
          sessionId: stripeData.id,
        }), true;
      }

      // UPI path: Razorpay Order/AutoPay if configured, or real UPI QR intent URI if MERCHANT_UPI_ID set
      const rzpKey = (process.env.RAZORPAY_KEY_ID || "").trim();
      const rzpSecret = (process.env.RAZORPAY_KEY_SECRET || "").trim();
      const merchantUpi = (process.env.MERCHANT_UPI_ID || "").trim();
      const merchantName = (process.env.MERCHANT_UPI_NAME || "SEO Audit Pro").trim();

      if (rzpKey && rzpSecret) {
        const auth = Buffer.from(`${rzpKey}:${rzpSecret}`).toString("base64");
        const orderRes = await fetch("https://api.razorpay.com/v1/orders", {
          method: "POST",
          headers: {
            Authorization: `Basic ${auth}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            amount: Math.round(amount * 100),
            currency: "INR",
            receipt: `${caller.account.id}-${Date.now()}`,
            notes: {
              accountId: caller.account.id,
              planId,
              currency: "INR",
              amount: String(amount),
            },
          }),
        });
        const orderData = (await orderRes.json()) as { id?: string; error?: { description?: string } };
        if (!orderRes.ok || !orderData.id) {
          return send(res, 502, { error: orderData.error?.description || "Razorpay order creation failed." }), true;
        }
        return send(res, 200, {
          provider: "razorpay",
          configured: true,
          keyId: rzpKey,
          orderId: orderData.id,
          amount,
          currency: "INR",
          planId,
        }), true;
      }

      if (merchantUpi) {
        const db = loadDb();
        const existingPending = db.payments.find(
          (p) =>
            p.accountId === caller.account!.id &&
            p.planId === planId &&
            p.provider === "upi_manual" &&
            p.status === "pending" &&
            !p.upiReference
        );
        if (existingPending) {
          existingPending.createdAt = new Date().toISOString();
          existingPending.amount = amount;
        } else {
          db.payments.unshift({
            id: `PAY-${crypto.randomBytes(4).toString("hex").toUpperCase()}`,
            accountId: caller.account.id,
            accountEmail: caller.account.email,
            planId,
            currency: "INR",
            amount,
            provider: "upi_manual",
            status: "pending",
            externalOrderId: null,
            externalPaymentId: null,
            upiReference: null,
            verified: false,
            createdAt: new Date().toISOString(),
            verifiedAt: null,
          });
        }
        saveDb(db);

        const note = `SEO Audit Pro ${planId.toUpperCase()} (${caller.account.id})`;
        const upiUri = `upi://pay?pa=${encodeURIComponent(merchantUpi)}&pn=${encodeURIComponent(merchantName)}&am=${encodeURIComponent(String(amount))}&cu=INR&tn=${encodeURIComponent(note)}`;
        return send(res, 200, {
          provider: "upi_manual",
          configured: true,
          upiUri,
          merchantUpi,
          merchantName,
          amount,
          currency: "INR",
          planId,
          note,
        }), true;
      }

      return send(res, 503, {
        configured: false,
        provider: "upi",
        error: "UPI billing is not configured yet. Add RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET (for UPI AutoPay) or MERCHANT_UPI_ID (for UPI QR) in server Secrets.",
        plan: { planId, amount, currency: "INR", country: "IN" },
      }), true;
    }

    if (urlPath === "/api/billing/upi/submit-reference" && method === "POST") {
      const caller = resolveCaller(req, verifyJwtSignature);
      if (!caller.authenticated || !caller.account) {
        return send(res, 401, { error: "Authentication required." }), true;
      }
      const body = await parseJson(req);
      const planId = body.planId === "admin" ? "admin" : body.planId === "user" ? "user" : null;
      const utr = typeof body.utr === "string" ? body.utr.trim().toUpperCase() : "";
      if (!planId || utr.length < 6 || utr.length > 40) {
        return send(res, 400, { error: "Please provide a valid plan and UPI transaction reference (UTR, 6–40 chars)." }), true;
      }

      const db = loadDb();
      const amount = planId === "admin" ? db.pricing.IN.adminMonthly : db.pricing.IN.userMonthly;
      const existingQr = db.payments.find(
        (p) =>
          p.accountId === caller.account!.id &&
          p.planId === planId &&
          p.provider === "upi_manual" &&
          p.status === "pending" &&
          !p.upiReference
      );
      let payment: PaymentTransaction;
      if (existingQr) {
        existingQr.status = "pending_verification";
        existingQr.upiReference = utr;
        existingQr.amount = amount;
        existingQr.createdAt = new Date().toISOString();
        payment = existingQr;
      } else {
        payment = {
          id: `PAY-${crypto.randomBytes(4).toString("hex").toUpperCase()}`,
          accountId: caller.account.id,
          accountEmail: caller.account.email,
          planId,
          currency: "INR",
          amount,
          provider: "upi_manual",
          status: "pending_verification",
          externalOrderId: null,
          externalPaymentId: null,
          upiReference: utr,
          verified: false,
          createdAt: new Date().toISOString(),
          verifiedAt: null,
        };
        db.payments.unshift(payment);
      }
      saveDb(db);
      await notifyAdminOfPayment({
        event: "upi_reference_submitted",
        payment,
        account: caller.account,
      });
      return send(res, 201, {
        payment,
        message: "UPI reference submitted for verification. Your subscription activates once verified.",
      }), true;
    }

    if (urlPath === "/api/billing/cancel" && method === "POST") {
      const caller = resolveCaller(req, verifyJwtSignature);
      if (!caller.authenticated || !caller.account) {
        return send(res, 401, { error: "Authentication required." }), true;
      }
      const db = loadDb();
      if (caller.account.subscription.status !== "active") {
        return send(res, 400, { error: "No active subscription to cancel." }), true;
      }
      caller.account.subscription.status = "cancelled";
      saveDb(db);
      return send(res, 200, {
        account: sanitizeAccount(caller.account, db),
        message: "Subscription cancelled. Paid access remains active until your current expiry date.",
      }), true;
    }

    if (urlPath === "/api/billing/webhook/stripe" && method === "POST") {
      const rawBody = await readRawBody(req);
      const webhookSecret = (process.env.STRIPE_WEBHOOK_SECRET || "").trim();
      const sig = String(req.headers["stripe-signature"] || "");
      if (!webhookSecret || !verifyStripeSignature(rawBody, sig, webhookSecret)) {
        return send(res, 400, { error: "Invalid Stripe webhook signature." }), true;
      }
      const event = JSON.parse(rawBody) as {
        type?: string;
        data?: { object?: { id?: string; subscription?: string; metadata?: Record<string, string> } };
      };
      const obj = event.data?.object;
      const meta = obj?.metadata || {};
      if (
        (event.type === "checkout.session.completed" || event.type === "invoice.paid") &&
        meta.accountId &&
        (meta.planId === "user" || meta.planId === "admin")
      ) {
        const { account, payment } = activateSubscription({
          accountId: meta.accountId,
          planId: meta.planId,
          currency: meta.currency === "INR" ? "INR" : "USD",
          amount: Number(meta.amount) || (meta.planId === "admin" ? 19 : 5),
          provider: "stripe",
          externalSubId: obj?.subscription || obj?.id || null,
          externalPaymentId: obj?.id || null,
        });
        await notifyAdminOfPayment({
          event: "payment_succeeded",
          payment,
          account,
        });
      }
      return send(res, 200, { received: true }), true;
    }

    if (urlPath === "/api/billing/webhook/razorpay" && method === "POST") {
      const rawBody = await readRawBody(req);
      const webhookSecret = (process.env.RAZORPAY_WEBHOOK_SECRET || "").trim();
      const sig = String(req.headers["x-razorpay-signature"] || "");
      if (!webhookSecret || !verifyRazorpaySignature(rawBody, sig, webhookSecret)) {
        return send(res, 400, { error: "Invalid Razorpay webhook signature." }), true;
      }
      const event = JSON.parse(rawBody) as {
        event?: string;
        payload?: { payment?: { entity?: { id?: string; order_id?: string; notes?: Record<string, string> } } };
      };
      const entity = event.payload?.payment?.entity;
      const notes = entity?.notes || {};
      if (
        (event.event === "payment.captured" || event.event === "subscription.charged") &&
        notes.accountId &&
        (notes.planId === "user" || notes.planId === "admin")
      ) {
        const { account, payment } = activateSubscription({
          accountId: notes.accountId,
          planId: notes.planId,
          currency: "INR",
          amount: Number(notes.amount) || (notes.planId === "admin" ? 199 : 49),
          provider: "razorpay",
          externalSubId: entity?.order_id || null,
          externalPaymentId: entity?.id || null,
        });
        await notifyAdminOfPayment({
          event: "payment_succeeded",
          payment,
          account,
        });
      }
      return send(res, 200, { received: true }), true;
    }

    // ---------------------------------------------------------
    // 6. Admin Team Management (Max 5 active users enforced!)
    // ---------------------------------------------------------
    if (urlPath.startsWith("/api/platform/admin/team")) {
      const caller = resolveCaller(req, verifyJwtSignature);
      if (!caller.authenticated || !caller.account) {
        return send(res, 401, { error: "Authentication required." }), true;
      }
      if (caller.role !== "admin" && caller.role !== "super_admin") {
        return send(res, 403, { error: "Forbidden: Admin subscription required to manage team members." }), true;
      }
      const db = loadDb();
      if (caller.role === "admin" && !hasActivePaidAccess(caller.account, db)) {
        return send(res, 403, {
          error: "Your Admin subscription is inactive or expired. Renew to manage team access.",
          subscriptionExpired: true,
        }), true;
      }

      const maxUsers = db.pricing.limits.maxAdminTeamUsers || 5;

      if (urlPath === "/api/platform/admin/team" && method === "GET") {
        const members = db.accounts
          .filter((a) => a.adminId === caller.account!.id)
          .map((m) => sanitizeAccount(m, db));
        const activeCount = members.filter((m) => m.status === "active").length;
        return send(res, 200, {
          subscription: caller.account.subscription,
          maxUsers,
          activeUsers: activeCount,
          availableSlots: Math.max(0, maxUsers - activeCount),
          members,
        }), true;
      }

      if (urlPath === "/api/platform/admin/team" && method === "POST") {
        const body = await parseJson(req);
        const email = typeof body.email === "string" ? body.email.trim().toLowerCase() : "";
        const fullName = typeof body.fullName === "string" ? body.fullName.trim() : "";
        if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
          return send(res, 400, { error: "Valid team member email is required." }), true;
        }
        const activeCount = db.accounts.filter(
          (a) => a.adminId === caller.account!.id && a.status === "active"
        ).length;
        if (activeCount >= maxUsers) {
          return send(res, 409, {
            error: `Maximum ${maxUsers} active users allowed under one Admin subscription. Deactivate or remove a member first.`,
          }), true;
        }
        const { account: member, loginKey } = createAccount({
          email,
          fullName,
          role: "user",
          adminId: caller.account.id,
          country: caller.account.country,
          networkIp: clientIp,
          systemIp: clientIp,
        });
        return send(res, 201, {
          member: sanitizeAccount(member, db),
          loginKey,
          message: "Team member created. Share their unique login key securely.",
        }), true;
      }

      const memberMatch = urlPath.match(/^\/api\/platform\/admin\/team\/([^/]+)$/);
      if (memberMatch) {
        const memberId = memberMatch[1];
        const member = db.accounts.find((a) => a.id === memberId && a.adminId === caller.account!.id);
        if (!member) {
          return send(res, 404, { error: "Team member not found under your Admin account." }), true;
        }

        if (method === "PATCH") {
          const body = await parseJson(req);
          if (body.status === "active" || body.status === "inactive") {
            if (body.status === "active" && member.status !== "active") {
              const activeCount = db.accounts.filter(
                (a) => a.adminId === caller.account!.id && a.status === "active"
              ).length;
              if (activeCount >= maxUsers) {
                return send(res, 409, {
                  error: `Cannot activate member: maximum ${maxUsers} active users reached.`,
                }), true;
              }
            }
            member.status = body.status;
          }
          let newLoginKey: string | undefined;
          if (body.regenerateKey === true) {
            const keyPair = generateUniqueLoginKey(db);
            member.loginKeyHash = keyPair.hash;
            member.loginKeyPrefix = keyPair.prefix;
            member.loginKeyUpdatedAt = new Date().toISOString();
            newLoginKey = keyPair.raw;
          }
          saveDb(db);
          return send(res, 200, {
            member: sanitizeAccount(member, db),
            loginKey: newLoginKey,
          }), true;
        }

        if (method === "DELETE") {
          db.accounts = db.accounts.filter((a) => a.id !== member.id);
          saveDb(db);
          return send(res, 200, { removed: true, memberId: member.id }), true;
        }
      }
    }

    // ---------------------------------------------------------
    // 7. Super Admin ONLY Endpoints (Strict 403 for User & Admin!)
    // ---------------------------------------------------------
    if (urlPath.startsWith("/api/platform/super/")) {
      const caller = resolveCaller(req, verifyJwtSignature);
      if (!caller.authenticated) {
        return send(res, 401, { error: "Unauthorized: Sign in as Super Admin required." }), true;
      }
      if (caller.role !== "super_admin") {
        return send(res, 403, { error: "Forbidden: Super Admin access only." }), true;
      }

      const db = loadDb();

      if (urlPath === "/api/platform/super/overview" && method === "GET") {
        await syncAllSupabaseUsersToStore();
        const refreshedDb = loadDb();
        const activeSubscribers = refreshedDb.accounts.filter((a) => hasActivePaidAccess(a, refreshedDb) && a.role !== "super_admin").length;
        const adminAccounts = refreshedDb.accounts.filter((a) => a.role === "admin").length;
        const revenueInr = refreshedDb.payments
          .filter((p) => p.verified && p.status === "succeeded" && p.currency === "INR")
          .reduce((sum, p) => sum + p.amount, 0);
        const revenueUsd = refreshedDb.payments
          .filter((p) => p.verified && p.status === "succeeded" && p.currency === "USD")
          .reduce((sum, p) => sum + p.amount, 0);
        const guestCreditsUsed = refreshedDb.guests.reduce((sum, g) => sum + g.creditsUsed, 0);

        return send(res, 200, {
          metrics: {
            totalUsers: refreshedDb.accounts.length,
            activeSubscribers,
            adminAccounts,
            guestUsers: refreshedDb.guests.length,
            guestCreditsUsed,
            revenueInr,
            revenueUsd,
            pendingPayments: refreshedDb.payments.filter((p) => p.status === "pending_verification").length,
          },
          accounts: refreshedDb.accounts.map((a) => sanitizeAccount(a, refreshedDb)),
          payments: refreshedDb.payments.slice(0, 100),
          pricing: refreshedDb.pricing,
          version: {
            current: readVersionFile(),
            history: refreshedDb.versions,
          },
        }), true;
      }

      if (urlPath === "/api/platform/super/pricing" && method === "PATCH") {
        const body = await parseJson(req);
        const inUser = Number(body.inUserMonthly);
        const inAdmin = Number(body.inAdminMonthly);
        const usUser = Number(body.usUserMonthly);
        const usAdmin = Number(body.usAdminMonthly);
        const guestCredits = Number(body.guestCredits);
        const freeDaily = Number(body.freeDailyCredits);
        const userDaily = Number(body.userDailyCredits);
        const adminDaily = Number(body.adminDailyCredits);

        if (Number.isFinite(inUser) && inUser > 0) db.pricing.IN.userMonthly = Math.round(inUser);
        if (Number.isFinite(inAdmin) && inAdmin > 0) db.pricing.IN.adminMonthly = Math.round(inAdmin);
        if (Number.isFinite(usUser) && usUser > 0) db.pricing.US.userMonthly = Math.round(usUser);
        if (Number.isFinite(usAdmin) && usAdmin > 0) db.pricing.US.adminMonthly = Math.round(usAdmin);
        if (Number.isFinite(guestCredits) && guestCredits >= 0) db.pricing.limits.guestCredits = Math.round(guestCredits);
        if (Number.isFinite(freeDaily) && freeDaily >= 0) db.pricing.limits.freeDailyCredits = Math.round(freeDaily);
        if (Number.isFinite(userDaily) && userDaily > 0) db.pricing.limits.userDailyCredits = Math.round(userDaily);
        if (Number.isFinite(adminDaily) && adminDaily > 0) db.pricing.limits.adminDailyCredits = Math.round(adminDaily);

        db.pricing.updatedAt = new Date().toISOString();
        db.pricing.updatedBy = caller.email || "Super Admin";
        saveDb(db);
        return send(res, 200, { pricing: db.pricing }), true;
      }

      if (urlPath === "/api/platform/super/version" && method === "POST") {
        const body = await parseJson(req);
        const version = typeof body.version === "string" ? body.version.trim() : "";
        const releaseNotes = typeof body.releaseNotes === "string" ? body.releaseNotes.trim() : "";
        if (!isValidSemver(version)) {
          return send(res, 400, { error: "Version must use semantic format vX.Y.Z (for example, v1.0.12)." }), true;
        }
        const entry = {
          version,
          releaseDate: new Date().toISOString(),
          releaseNotes,
          updatedBy: "",
        };
        db.versions = [entry, ...db.versions.filter((v) => v.version !== version)];
        db.currentVersion = version;
        writeVersionFile(version);
        saveDb(db);
        return send(res, 201, { currentVersion: version, versions: db.versions }), true;
      }

      const approvePayMatch = urlPath.match(/^\/api\/platform\/super\/payments\/([^/]+)\/verify$/);
      if (approvePayMatch && method === "POST") {
        const paymentId = approvePayMatch[1];
        const payment = db.payments.find((p) => p.id === paymentId);
        if (!payment) {
          return send(res, 404, { error: "Payment record not found." }), true;
        }
        const body = await parseJson(req);
        if (body.approve === false) {
          payment.status = "failed";
          payment.verified = false;
          payment.verifiedAt = new Date().toISOString();
          saveDb(db);
          return send(res, 200, { payment }), true;
        }
        const { account } = activateSubscription({
          accountId: payment.accountId,
          planId: payment.planId,
          currency: payment.currency,
          amount: payment.amount,
          provider: payment.provider,
          upiReference: payment.upiReference,
        });
        payment.status = "succeeded";
        payment.verified = true;
        payment.verifiedAt = new Date().toISOString();
        saveDb(db);
        await syncTierToSupabaseSubscription(account.supabaseUserId, payment.planId);
        return send(res, 200, { payment, account: sanitizeAccount(account, db) }), true;
      }

      const acctMatch = urlPath.match(/^\/api\/platform\/super\/accounts\/([^/]+)$/);
      if (acctMatch && method === "PATCH") {
        const accountId = acctMatch[1];
        const target = db.accounts.find((a) => a.id === accountId);
        if (!target) return send(res, 404, { error: "Account not found." }), true;
        const body = await parseJson(req);
        if (body.status === "active" || body.status === "inactive" || body.status === "suspended") {
          target.status = body.status;
        }
        if (body.role === "user" || body.role === "admin" || body.role === "super_admin") {
          target.role = body.role;
        }
        if (body.bonusCredits !== undefined && Number.isFinite(Number(body.bonusCredits))) {
          target.bonusCredits = Math.max(0, Math.round(Number(body.bonusCredits)));
        }
        if (body.grantPlan === "free") {
          target.subscription = {
            planId: "free",
            currency: target.country === "IN" ? "INR" : "USD",
            amountMonthly: 0,
            status: "free",
            startedAt: null,
            renewalDate: null,
            expiresAt: null,
            provider: "none",
            externalSubId: null,
            lastPaymentId: target.subscription.lastPaymentId || null,
          };
          if (target.role !== "super_admin") {
            target.role = "user";
          }
        } else if (body.grantPlan === "user" || body.grantPlan === "admin") {
          const cur: CurrencyCode = target.country === "IN" ? "INR" : "USD";
          const amt = body.grantPlan === "admin" ? db.pricing[cur === "INR" ? "IN" : "US"].adminMonthly : db.pricing[cur === "INR" ? "IN" : "US"].userMonthly;
          activateSubscription({
            accountId: target.id,
            planId: body.grantPlan,
            currency: cur,
            amount: amt,
            provider: "admin_grant",
            months: Number(body.months) || 1,
          });
        }
        if (body.expireNow === true) {
          target.subscription.status = "expired";
          target.subscription.expiresAt = new Date(Date.now() - 1000).toISOString();
          target.creditsDayKey = getUtcTodayKey();
        }
        saveDb(db);
        if (body.grantPlan === "free" || body.grantPlan === "user" || body.grantPlan === "admin") {
          await syncTierToSupabaseSubscription(target.supabaseUserId, body.grantPlan);
        } else if (body.role === "user" || body.role === "admin" || body.role === "super_admin") {
          await syncTierToSupabaseSubscription(target.supabaseUserId, body.role);
        }
        return send(res, 200, { account: sanitizeAccount(target, db) }), true;
      }

      if (urlPath === "/api/platform/super/site-accounts" && method === "GET") {
        return send(res, 200, {
          ok: true,
          authorizedRole: caller.role,
          accountsCount: db.accounts.length,
        }), true;
      }
    }

    return send(res, 404, { error: `Platform endpoint ${urlPath} not found.` }), true;
  } catch (err) {
    const msg = err instanceof Error ? err.message : "Internal server error";
    const status = msg.includes("Maximum") ? 409 : msg.includes("already exists") ? 409 : 500;
    return send(res, status, { error: msg }), true;
  }
}
