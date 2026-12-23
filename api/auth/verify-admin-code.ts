import crypto from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { checkRateLimit, getClientIp } from "../../server/rateLimiter.js";

function timingSafeEqualsHash(a: string, b: string): boolean {
  const hashA = crypto.createHash("sha256").update(a).digest();
  const hashB = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

function sendJson(res: ServerResponse, status: number, body: unknown) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json");
  res.end(JSON.stringify(body));
}

function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let raw = "";
    let size = 0;
    req.on("data", (chunk: Buffer | string) => {
      size += typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.length;
      if (size > 8192) {
        req.destroy();
        resolve({});
        return;
      }
      raw += chunk;
    });
    req.on("end", () => {
      try {
        const parsed = JSON.parse(raw || "{}");
        resolve(typeof parsed === "object" && parsed !== null ? parsed : {});
      } catch {
        resolve({});
      }
    });
    req.on("error", () => resolve({}));
  });
}

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  if (req.method !== "POST") {
    return sendJson(res, 405, { ok: false, error: "Method not allowed." });
  }

  const clientIp = getClientIp(req);
  const rl = checkRateLimit(`admin-code:${clientIp}`, 10, 15 * 60 * 1000);
  if (!rl.allowed) {
    res.setHeader("Retry-After", String(rl.retryAfterSec));
    return sendJson(res, 429, {
      ok: false,
      error: `Too many attempts. Please wait ${rl.retryAfterSec} seconds and try again.`,
    });
  }

  const expectedCode = (process.env.ADMIN_REGISTRATION_CODE || "").trim();
  if (!expectedCode) {
    return sendJson(res, 403, {
      ok: false,
      configured: false,
      error:
        "Admin tier registration requires ADMIN_REGISTRATION_CODE to be set on the server. Register as User tier to start right away.",
    });
  }

  const body = await readJson(req);
  const suppliedCode = typeof body.code === "string" ? body.code.trim() : "";
  if (!suppliedCode) {
    return sendJson(res, 400, {
      ok: false,
      configured: true,
      error: "Admin invite code is required.",
    });
  }

  if (!timingSafeEqualsHash(suppliedCode, expectedCode)) {
    return sendJson(res, 403, {
      ok: false,
      configured: true,
      error: "Invalid Admin invite code. Please check the code or register as User tier.",
    });
  }

  return sendJson(res, 200, { ok: true, configured: true });
}
