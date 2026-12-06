/**
 * API Route: /api/extract-redirects
 *
 * Crawls a site or page(s), extracts internal links, and identifies which internal links
 * are returning 3xx redirects along with the source page where each link appears.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { extractRedirectingLinks } from "../server/redirectExtractor.js";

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

  if (req.method !== "POST" && req.method !== "GET") {
    res.statusCode = 405;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ success: false, error: "Method Not Allowed. Use POST." }));
    return;
  }

  try {
    let url: string | undefined;
    let pageUrls: string[] | undefined;
    let mode: "crawl" | "single" | "batch" | undefined;
    let maxPages: number | undefined;

    if (req.method === "POST") {
      const body = await parseJsonBody(req);
      url = (body.url || body.websiteUrl || body.targetUrl) as string | undefined;
      if (Array.isArray(body.pageUrls)) {
        pageUrls = body.pageUrls.map((u) => String(u));
      }
      if (body.mode === "crawl" || body.mode === "single" || body.mode === "batch") {
        mode = body.mode;
      }
      if (typeof body.maxPages === "number") {
        maxPages = body.maxPages;
      }
    } else {
      const reqUrl = new URL(req.url || "/", "http://localhost");
      url = reqUrl.searchParams.get("url") || undefined;
      const m = reqUrl.searchParams.get("mode");
      if (m === "crawl" || m === "single" || m === "batch") mode = m;
      const mp = reqUrl.searchParams.get("maxPages");
      if (mp) {
        const parsed = parseInt(mp, 10);
        if (Number.isFinite(parsed) && parsed > 0) maxPages = parsed;
      }
    }

    if (!url && (!pageUrls || pageUrls.length === 0)) {
      res.statusCode = 400;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ success: false, error: "Missing required parameter: url or pageUrls is required." }));
      return;
    }

    const result = await extractRedirectingLinks({ url, pageUrls, mode, maxPages });

    res.statusCode = result.success ? 200 : 422;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(result));
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Internal server error occurred while extracting redirecting links.";
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ success: false, error: message }));
  }
}
