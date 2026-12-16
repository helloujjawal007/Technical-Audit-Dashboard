/**
 * API Route: /api/extract-meta
 *
 * Extracts Title, Meta Description, and H1(s) for a list of selected URLs.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { extractMetaForUrls } from "../server/metaExtractor.js";

export const maxDuration = 360;

const MAX_BODY_BYTES = 2 * 1024 * 1024; // 2 MB cap

function parseJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve) => {
    let data = "";
    let size = 0;
    let aborted = false;
    req.on("data", (chunk: Buffer | string) => {
      if (aborted) return;
      size += typeof chunk === "string" ? Buffer.byteLength(chunk) : chunk.length;
      if (size > MAX_BODY_BYTES) {
        aborted = true;
        resolve({});
        return;
      }
      data += chunk;
    });
    req.on("end", () => {
      if (aborted) return;
      try {
        resolve(data ? JSON.parse(data) : {});
      } catch {
        resolve({});
      }
    });
    req.on("error", () => resolve({}));
  });
}

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "authorization, x-client-info, apikey, content-type");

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

  try {
    const body = await parseJsonBody(req);
    const urls: string[] = Array.isArray(body.urls)
      ? body.urls.map((u) => String(u).trim()).filter(Boolean)
      : typeof body.url === "string" && body.url.trim()
        ? [body.url.trim()]
        : [];
    const maxUrls = typeof body.maxUrls === "number" && Number.isFinite(body.maxUrls) ? body.maxUrls : undefined;

    if (urls.length === 0) {
      res.statusCode = 400;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ success: false, error: "Missing required parameter: urls array is required." }));
      return;
    }

    const result = await extractMetaForUrls({ urls, maxUrls });
    res.statusCode = result.success ? 200 : 422;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(result));
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Internal server error occurred while extracting meta tags.";
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ success: false, error: message }));
  }
}
