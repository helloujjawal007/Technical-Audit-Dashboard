import type { IncomingMessage, ServerResponse } from "node:http";
import { runSuperCustomAudit } from "../server/superCustomAudit.js";
import { checkOptionalAuditApiKey, checkRateLimit, getClientIp } from "../server/rateLimiter.js";

export const maxDuration = 360;

const MAX_BODY_BYTES = 1024 * 1024; // 1 MB
const RATE_LIMIT_MAX = Math.max(1, Number(process.env.SUPER_CUSTOM_RATE_LIMIT_MAX) || 10);
const RATE_LIMIT_WINDOW_MS = 60 * 1000; // 1 minute

function parseJsonBody(req: IncomingMessage): Promise<{ data: Record<string, unknown>; statusCode?: number; error?: string }> {
  return new Promise((resolve) => {
    let data = "";
    let size = 0;
    let aborted = false;
    req.on("data", (chunk: Buffer | string) => {
      if (aborted) return;
      size += typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.length;
      if (size > MAX_BODY_BYTES) {
        aborted = true;
        resolve({ data: {}, statusCode: 413, error: "Payload too large (max 1 MB)." });
        return;
      }
      data += chunk;
    });
    req.on("end", () => {
      if (aborted) return;
      try {
        const parsed = data ? JSON.parse(data) : {};
        if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
          return resolve({ data: {}, statusCode: 400, error: "JSON payload must be an object." });
        }
        resolve({ data: parsed as Record<string, unknown> });
      } catch {
        resolve({ data: {}, statusCode: 400, error: "Malformed JSON payload." });
      }
    });
    req.on("error", () => resolve({ data: {}, statusCode: 400, error: "Failed to read request body." }));
  });
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "authorization, x-client-info, apikey, x-api-key, content-type");

  if (req.method === "OPTIONS") {
    res.statusCode = 200;
    res.end();
    return;
  }

  if (req.method !== "POST") {
    res.statusCode = 405;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ success: false, error: "Method Not Allowed. Use POST." }));
    return;
  }

  const keyCheck = checkOptionalAuditApiKey(req);
  if (!keyCheck.allowed) {
    res.statusCode = 401;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ success: false, error: keyCheck.error }));
    return;
  }

  const rate = checkRateLimit(`super-custom:${getClientIp(req)}`, RATE_LIMIT_MAX, RATE_LIMIT_WINDOW_MS);
  res.setHeader("X-RateLimit-Remaining", String(rate.remaining));
  if (!rate.allowed) {
    res.statusCode = 429;
    res.setHeader("Retry-After", String(Math.ceil(rate.resetMs / 1000)));
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ success: false, error: "Rate limit exceeded. Please try again shortly." }));
    return;
  }

  try {
    const { data: body, statusCode, error: parseError } = await parseJsonBody(req);
    if (parseError) {
      res.statusCode = statusCode || 400;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ success: false, error: parseError }));
      return;
    }
    const url = typeof body.url === "string" && body.url.trim() ? body.url.trim() : "https://signeasy.com/home-page";
    const maxPages = typeof body.maxPages === "number" && Number.isFinite(body.maxPages) ? body.maxPages : 0;
    const result = await runSuperCustomAudit({ url, maxPages });
    res.statusCode = 200;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(result));
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Super Custom audit failed.";
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ success: false, error: message }));
  }
}
