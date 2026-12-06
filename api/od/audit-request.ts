/**
 * Outreach Dashboard (OD) Direct Audit API Route: /api/od/audit-request
 *
 * Executes real-time technical SEO audits on Vercel Serverless runtime
 * with 7-day caching, Supabase DB persistence, and returns structured JSON
 * directly to Outreach Dashboard.
 */

import type { IncomingMessage, ServerResponse } from "node:http";
import { handleDirectOdAuditRequest } from "../../server/directOdAudit.js";

// Vercel Serverless Function Configuration
export const maxDuration = 360;

export default async function handler(req: IncomingMessage, res: ServerResponse): Promise<void> {
  return handleDirectOdAuditRequest(req, res);
}
