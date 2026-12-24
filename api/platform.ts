import type { IncomingMessage, ServerResponse } from "node:http";
import { handlePlatformRoute } from "../server/platformRoutes.js";
import { verifyJwtSignature } from "../server/jwtVerify.js";

/**
 * Vercel serverless catch-all handler for /api/platform/* and /api/billing/*.
 */
export default async function handler(req: IncomingMessage, res: ServerResponse) {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Client-Info, Apikey, X-Device-Id, X-Api-Key");

  if (req.method === "OPTIONS") {
    res.statusCode = 200;
    return res.end();
  }

  const parsedUrl = new URL(req.url || "/api/platform/bootstrap", "http://localhost");
  const urlPath = parsedUrl.pathname;

  try {
    const handled = await handlePlatformRoute(req, res, urlPath, verifyJwtSignature);
    if (!handled && !res.writableEnded) {
      res.statusCode = 404;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: `Route not found: ${urlPath}` }));
    }
  } catch (err: unknown) {
    if (!res.writableEnded) {
      const message = err instanceof Error ? err.message : "Internal Server Error";
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ error: message }));
    }
  }
}
