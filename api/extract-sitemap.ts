/**
 * API Route: /api/extract-sitemap
 *
 * Extracts and parses all page URLs from an entered sitemap URL, domain, or raw XML.
 * Supports sitemap indexes (recursive child sitemaps), SSRF protection,
 * and extracts metadata (<loc>, <lastmod>, <changefreq>, <priority>).
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { extractSitemapUrls } from "../server/sitemapExtractor.js";

export const maxDuration = 360;

const MAX_BODY_BYTES = 10 * 1024 * 1024; // 10 MB cap for raw XML payloads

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
    let sitemapUrl: string | undefined;
    let xml: string | undefined;
    let maxUrls: number | undefined;
    let maxSitemapLinks: number | undefined;
    let maxDepth: number | undefined;

    if (req.method === "POST") {
      const body = await parseJsonBody(req);
      sitemapUrl = (body.sitemapUrl || body.url) as string | undefined;
      xml = (body.xml || body.sitemapXml) as string | undefined;
      if (typeof body.maxUrls === "number") maxUrls = body.maxUrls;
      if (typeof body.maxSitemapLinks === "number") maxSitemapLinks = body.maxSitemapLinks;
      if (typeof body.maxDepth === "number") maxDepth = body.maxDepth;
    } else {
      const reqUrl = new URL(req.url || "/", "http://localhost");
      sitemapUrl = reqUrl.searchParams.get("sitemapUrl") || reqUrl.searchParams.get("url") || undefined;
      const m = reqUrl.searchParams.get("maxUrls");
      if (m) {
        const parsed = parseInt(m, 10);
        if (Number.isFinite(parsed) && parsed > 0) maxUrls = parsed;
      }
      const l = reqUrl.searchParams.get("maxSitemapLinks");
      if (l) {
        const parsed = parseInt(l, 10);
        if (Number.isFinite(parsed) && parsed > 0) maxSitemapLinks = parsed;
      }
      const d = reqUrl.searchParams.get("maxDepth");
      if (d) {
        const parsed = parseInt(d, 10);
        if (Number.isFinite(parsed) && parsed > 0) maxDepth = parsed;
      }
    }

    if (!sitemapUrl && !xml) {
      res.statusCode = 400;
      res.setHeader("Content-Type", "application/json");
      res.end(JSON.stringify({ success: false, error: "Missing required parameter: sitemapUrl or xml is required." }));
      return;
    }

    const result = await extractSitemapUrls({ sitemapUrl, xml, maxUrls, maxSitemapLinks, maxDepth });

    res.statusCode = result.success ? 200 : 422;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify(result));
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : "Internal server error occurred while extracting sitemap.";
    res.statusCode = 500;
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ success: false, error: message }));
  }
}
