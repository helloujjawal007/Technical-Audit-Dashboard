import type { IncomingMessage } from "node:http";
import crypto from "node:crypto";

interface RateBucket {
  timestamps: number[];
}

const MAX_TRACKED_KEYS = 5000;
const buckets = new Map<string, RateBucket>();

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetMs: number;
}

export function getClientIp(req: IncomingMessage): string {
  const xff = req.headers["x-forwarded-for"];
  if (typeof xff === "string" && xff.trim()) {
    return xff.split(",")[0].trim();
  }
  const realIp = req.headers["x-real-ip"];
  if (typeof realIp === "string" && realIp.trim()) {
    return realIp.trim();
  }
  return req.socket?.remoteAddress || "unknown";
}

function pruneBuckets(now: number, windowMs: number): void {
  if (buckets.size < MAX_TRACKED_KEYS) return;
  for (const [k, bucket] of buckets.entries()) {
    const fresh = bucket.timestamps.filter((t) => now - t < windowMs);
    if (fresh.length === 0) {
      buckets.delete(k);
    } else {
      bucket.timestamps = fresh;
    }
  }
  while (buckets.size >= MAX_TRACKED_KEYS) {
    const oldestKey = buckets.keys().next().value;
    if (!oldestKey) break;
    buckets.delete(oldestKey);
  }
}

export function checkRateLimit(
  key: string,
  maxRequests: number,
  windowMs: number
): RateLimitResult {
  const now = Date.now();
  pruneBuckets(now, windowMs);

  const existing = buckets.get(key);
  const timestamps = existing ? existing.timestamps.filter((t) => now - t < windowMs) : [];

  if (timestamps.length >= maxRequests) {
    const oldest = timestamps[0] ?? now;
    return {
      allowed: false,
      remaining: 0,
      resetMs: Math.max(0, windowMs - (now - oldest)),
    };
  }

  timestamps.push(now);
  buckets.delete(key);
  buckets.set(key, { timestamps });

  return {
    allowed: true,
    remaining: Math.max(0, maxRequests - timestamps.length),
    resetMs: windowMs,
  };
}

/**
 * Optional API key guard for public audit endpoints.
 * When AUDIT_API_KEY is unset, requests are allowed (preserving zero-config local dev & guest audits).
 * When AUDIT_API_KEY is set, clients must supply X-Api-Key or Authorization: Bearer <key>.
 */
export function checkOptionalAuditApiKey(req: IncomingMessage): { allowed: boolean; error?: string } {
  const expected = (process.env.AUDIT_API_KEY || "").trim();
  if (!expected) return { allowed: true };

  const xApiKey = (req.headers["x-api-key"] as string | undefined)?.trim() || "";
  const authHeader = (req.headers["authorization"] as string | undefined)?.trim() || "";
  const bearer = authHeader.replace(/^Bearer\s+/i, "").trim();
  const provided = xApiKey || bearer;

  if (!provided) {
    return { allowed: false, error: "Unauthorized: Missing X-Api-Key or Authorization Bearer token." };
  }

  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { allowed: false, error: "Unauthorized: Invalid API key." };
  }
  return { allowed: true };
}
