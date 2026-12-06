import dns from "node:dns/promises";
import net from "node:net";
import http from "node:http";
import https from "node:https";
import zlib from "node:zlib";

// Private IPv4 and IPv6 CIDR matchers
const PRIVATE_IPV4_REGEX = [
  /^127\./, // 127.0.0.0/8 Loopback
  /^10\./, // 10.0.0.0/8 Private
  /^172\.(1[6-9]|2[0-9]|3[0-1])\./, // 172.16.0.0/12 Private
  /^192\.168\./, // 192.168.0.0/16 Private
  /^169\.254\./, // 169.254.0.0/16 Link-local / AWS/GCP metadata
  /^0\./, // 0.0.0.0/8 Current network
  /^100\.(6[4-9]|[7-9][0-9]|1[0-1][0-9]|12[0-7])\./, // Carrier-grade NAT (100.64.0.0/10)
  /^(22[4-9]|23[0-9]|24[0-9]|25[0-5])\./, // Multicast & Reserved
];

const BLOCKED_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "instance-data",
  "ip6-localhost",
  "ip6-loopback",
]);

/**
 * Checks if an IP string is private, loopback, link-local, or special-use.
 */
export function isPrivateIp(ip: string): boolean {
  let cleanIp = ip.trim();

  // Strip IPv6 brackets if present
  if (cleanIp.startsWith("[") && cleanIp.endsWith("]")) {
    cleanIp = cleanIp.slice(1, -1);
  }

  // Strip IPv6 Zone IDs (e.g. fe80::1%eth0)
  if (cleanIp.includes("%")) {
    cleanIp = cleanIp.split("%")[0];
  }

  // IPv4 check
  if (net.isIPv4(cleanIp)) {
    if (cleanIp === "0.0.0.0" || cleanIp === "255.255.255.255") return true;
    return PRIVATE_IPV4_REGEX.some((re) => re.test(cleanIp));
  }

  // IPv6 check
  if (net.isIPv6(cleanIp)) {
    const norm = cleanIp.toLowerCase();
    // ::1 loopback and :: unspecified
    if (norm === "::1" || norm === "0:0:0:0:0:0:0:1" || norm === "::" || norm === "0:0:0:0:0:0:0:0") {
      return true;
    }
    // fe80::/10 link-local
    if (norm.startsWith("fe8") || norm.startsWith("fe9") || norm.startsWith("fea") || norm.startsWith("feb")) {
      return true;
    }
    // fc00::/7 unique local (fc00:: - fdff::)
    if (norm.startsWith("fc") || norm.startsWith("fd")) {
      return true;
    }
    // IPv4-mapped IPv6 (::ffff:127.0.0.1 or ::ffff:7f00:1)
    if (norm.includes("ffff:")) {
      const rest = norm.split("ffff:")[1];
      if (rest) {
        if (net.isIPv4(rest)) {
          return isPrivateIp(rest);
        }
        const hexParts = rest.split(":");
        if (hexParts.length === 2) {
          const seg1 = parseInt(hexParts[0], 16);
          const seg2 = parseInt(hexParts[1], 16);
          if (!isNaN(seg1) && !isNaN(seg2)) {
            const mappedIp = `${(seg1 >> 8) & 255}.${seg1 & 255}.${(seg2 >> 8) & 255}.${seg2 & 255}`;
            return isPrivateIp(mappedIp);
          }
        }
      }
    }
  }

  return false;
}

/**
 * Parses alternative representations of IPv4 (decimal, hex, octal, shorthand forms like 127.1 or 0).
 */
export function parseAlternativeIp(raw: string): string | null {
  let clean = raw.trim().toLowerCase();
  if (clean.startsWith("[") && clean.endsWith("]")) {
    clean = clean.slice(1, -1);
  }
  if (clean.includes("%")) {
    clean = clean.split("%")[0];
  }

  // 1. Single 32-bit integer or 0 (e.g. 0 -> 0.0.0.0, 2130706433 or 0x7f000001 -> 127.0.0.1)
  if (/^\d+$/.test(clean)) {
    const num = Number(clean);
    if (!isNaN(num) && num >= 0 && num <= 4294967295) {
      return `${(num >>> 24) & 255}.${(num >>> 16) & 255}.${(num >>> 8) & 255}.${num & 255}`;
    }
  }
  if (/^0x[0-9a-f]+$/i.test(clean)) {
    const num = parseInt(clean, 16);
    if (!isNaN(num) && num >= 0 && num <= 4294967295) {
      return `${(num >>> 24) & 255}.${(num >>> 16) & 255}.${(num >>> 8) & 255}.${num & 255}`;
    }
  }

  const parsePart = (p: string): number | null => {
    let val: number;
    if (/^0x[0-9a-f]+$/i.test(p)) val = parseInt(p, 16);
    else if (/^0[0-7]+$/.test(p)) val = parseInt(p, 8);
    else if (/^\d+$/.test(p)) val = parseInt(p, 10);
    else return null;
    return isNaN(val) ? null : val;
  };

  const segments = clean.split(".");

  // 2-segment shorthand (e.g. 127.1 -> 127.0.0.1)
  if (segments.length === 2) {
    const p0 = parsePart(segments[0]);
    const p1 = parsePart(segments[1]);
    if (p0 !== null && p1 !== null && p0 >= 0 && p0 <= 255 && p1 >= 0 && p1 <= 16777215) {
      return `${p0}.${(p1 >>> 16) & 255}.${(p1 >>> 8) & 255}.${p1 & 255}`;
    }
  }

  // 3-segment shorthand (e.g. 127.0.1 -> 127.0.0.1)
  if (segments.length === 3) {
    const p0 = parsePart(segments[0]);
    const p1 = parsePart(segments[1]);
    const p2 = parsePart(segments[2]);
    if (p0 !== null && p1 !== null && p2 !== null && p0 >= 0 && p0 <= 255 && p1 >= 0 && p1 <= 255 && p2 >= 0 && p2 <= 65535) {
      return `${p0}.${p1}.${(p2 >>> 8) & 255}.${p2 & 255}`;
    }
  }

  // 4-segment standard or octal/hex dotted (e.g. 0177.0.0.1 or 0x7f.0.0.1)
  if (segments.length === 4) {
    const parsedSegments: number[] = [];
    for (const seg of segments) {
      const val = parsePart(seg);
      if (val === null || val < 0 || val > 255) return null;
      parsedSegments.push(val);
    }
    return parsedSegments.join(".");
  }

  return null;
}

/**
 * Checks if a hostname directly matches a blocked/private target.
 */
export function isBlockedHostname(hostname: string): boolean {
  let lower = hostname.toLowerCase().trim();
  if (lower.startsWith("[") && lower.endsWith("]")) {
    lower = lower.slice(1, -1);
  }
  if (lower.includes("%")) {
    lower = lower.split("%")[0];
  }

  if (BLOCKED_HOSTNAMES.has(lower)) return true;
  if (lower.endsWith(".local") || lower.endsWith(".internal") || lower.endsWith(".lan") || lower.endsWith(".corp")) {
    return true;
  }

  // Check if hostname is an IP directly
  if (net.isIP(lower)) {
    return isPrivateIp(lower);
  }

  // Check alternative IP forms (decimal, hex, octal, shorthand)
  const altIp = parseAlternativeIp(lower);
  if (altIp) {
    return isPrivateIp(altIp);
  }

  return false;
}

/**
 * Resolves DNS for hostname and checks if ANY resolved IP is private.
 * Returns all validated public IPs for DNS pinning and dual-stack fallback.
 */
export async function resolvesToPrivateIp(hostname: string): Promise<{ isPrivate: boolean; validatedIp?: string; validatedIps?: string[] }> {
  if (isBlockedHostname(hostname)) return { isPrivate: true };

  try {
    const results = await dns.lookup(hostname, { all: true });
    if (!results || results.length === 0) {
      return { isPrivate: false };
    }

    // Item 7: Validate every resolved IPv4 and IPv6 address
    for (const record of results) {
      if (isPrivateIp(record.address)) {
        return { isPrivate: true };
      }
    }

    const ips = results.map((r) => r.address);
    return { isPrivate: false, validatedIp: ips[0], validatedIps: ips };
  } catch {
    // If DNS resolution fails, it is not a reachable private host; let crawler handle DNS failure
    return { isPrivate: false };
  }
}

/**
 * Redacts secrets, tokens, and credentials from a URL for safe logging, persistence, and UI display.
 */
export function redactUrl(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  try {
    const u = new URL(rawUrl);
    if (u.username || u.password) {
      u.username = u.username ? "REDACTED" : "";
      u.password = u.password ? "REDACTED" : "";
    }
    for (const param of Array.from(u.searchParams.keys())) {
      if (/secret|token|key|auth|api_key|password|signature|pass|pwd|credential/i.test(param)) {
        u.searchParams.set(param, "REDACTED");
      }
    }
    return u.toString();
  } catch {
    return rawUrl.replace(/([?&](secret|token|key|auth|api_key|password|signature|pass|pwd|credential)=)[^&]*/gi, "$1REDACTED");
  }
}

/**
 * Validates target website URL against SSRF rules.
 */
export async function validateWebsiteUrl(urlStr: string): Promise<{ valid: boolean; error?: string; normalizedUrl?: string; validatedIp?: string; validatedIps?: string[] }> {
  if (!urlStr || typeof urlStr !== "string") {
    return { valid: false, error: "Website URL is required." };
  }

  let clean = urlStr.trim();
  if (clean.includes("://")) {
    let testParsed: URL;
    try {
      testParsed = new URL(clean);
    } catch {
      return { valid: false, error: "Invalid website URL format." };
    }
    if (testParsed.protocol !== "http:" && testParsed.protocol !== "https:") {
      return { valid: false, error: "Unsupported URL protocol. Only http: and https: are allowed." };
    }
  } else {
    clean = "https://" + clean;
  }

  let parsed: URL;
  try {
    parsed = new URL(clean);
  } catch {
    return { valid: false, error: "Invalid website URL format." };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { valid: false, error: "Unsupported URL protocol. Only http: and https: are allowed." };
  }

  // Reject credentials in URLs
  if (parsed.username || parsed.password) {
    return { valid: false, error: "SSRF Protection: User credentials in URLs are not permitted." };
  }

  const hostname = parsed.hostname;
  if (isBlockedHostname(hostname)) {
    return { valid: false, error: "SSRF Protection: Requests to localhost, private networks, or metadata endpoints are strictly forbidden." };
  }

  const { isPrivate, validatedIp, validatedIps } = await resolvesToPrivateIp(hostname);
  if (isPrivate) {
    return { valid: false, error: "SSRF Protection: Target domain resolves to a private or loopback IP address." };
  }

  return { valid: true, normalizedUrl: parsed.href, validatedIp, validatedIps };
}

/**
 * Validates callback URL against allowed OD endpoints.
 */
export function validateCallbackUrl(urlStr: string): { valid: boolean; error?: string; normalizedUrl?: string } {
  if (!urlStr || typeof urlStr !== "string") {
    return { valid: false, error: "Callback URL is required." };
  }

  let parsed: URL;
  try {
    parsed = new URL(urlStr.trim());
  } catch {
    return { valid: false, error: "Invalid callback URL format." };
  }

  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { valid: false, error: "Callback URL must use http: or https: protocol." };
  }

  // Internet callbacks allow ONLY https:// callback URLs (Item 6)
  const isLoopback = parsed.hostname === "localhost" || parsed.hostname === "127.0.0.1" || parsed.hostname === "::1";
  if (!isLoopback && parsed.protocol !== "https:") {
    return {
      valid: false,
      error: "Security Violation: Internet callback URLs must use encrypted HTTPS protocol. Unencrypted HTTP is prohibited for external callbacks.",
    };
  }

  // Reject credentials in callback URLs
  if (parsed.username || parsed.password) {
    return { valid: false, error: "SSRF Protection: User credentials in callback URL are not permitted." };
  }

  // Pin exact allowed callback URLs from server configuration (exact protocol, host, port, and path)
  const defaultAllowedEndpoints = [
    "http://localhost:5001/api/audit-callback",
    "http://127.0.0.1:5001/api/audit-callback",
    "http://localhost:5174/api/od/test-callback",
    "http://127.0.0.1:5174/api/od/test-callback",
    "https://outreach-dashboard-22t5.onrender.com/api/audit-callback",
  ];

  const envAllowed = (process.env.OD_CALLBACK_ALLOWLIST || "")
    .split(",")
    .map((s) => s.trim().toLowerCase().replace(/\/+$/, ""))
    .filter(Boolean);

  const fullAllowlist = new Set([...defaultAllowedEndpoints.map((u) => u.toLowerCase().replace(/\/+$/, "")), ...envAllowed]);

  // Strip query parameters and trailing slash to evaluate canonical destination path
  const canonicalUrl = `${parsed.protocol}//${parsed.host}${parsed.pathname.replace(/\/+$/, "")}`.toLowerCase();

  if (!fullAllowlist.has(canonicalUrl)) {
    return {
      valid: false,
      error: `SSRF Security Violation: Callback URL path '${parsed.pathname}' on host '${parsed.host}' is not permitted by server configuration allowlist. Only exact pre-approved endpoints are allowed.`,
    };
  }

  // Return redacted URL without any confidential query params
  return { valid: true, normalizedUrl: redactUrl(parsed.href) };
}

/**
 * Performs a safe fetch with DNS rebinding protection, response-size cap (5MB), and redirect hop inspection.
 * Resolves DNS once, checks against private CIDRs, and connects directly to the validated IP.
 */
/**
 * ARCHITECTURAL PARITY NOTE: Supabase Edge Functions vs Node.js Transport
 *
 * 1. Node.js Transport (Local devBackend.ts & VPS environment):
 *    Uses low-level 'node:https' and 'node:http' agents. Binds the HTTP socket directly
 *    to the pre-validated public IP address (targetIp) returned by DNS lookup, preventing
 *    Time-of-Check to Time-of-Use (TOCTOU) DNS rebinding. Sets the TLS 'servername' (SNI)
 *    and HTTP 'Host' header to the domain, enforces 'rejectUnauthorized: true', and streams
 *    responses up to MAX_SAFE_RESPONSE_BYTES (5MB) before terminating the socket.
 *
 * 2. Supabase Edge Functions (Deno / V8 isolates):
 *    Supabase Edge runtime restricts raw low-level TCP socket manipulation and custom
 *    TLS client SNI bindings in sandboxed isolates. The Edge Function performs pre-fetch
 *    DNS validation against private CIDRs before invoking the native Fetch API with
 *    redirect: 'manual'.
 */
export const MAX_SAFE_RESPONSE_BYTES = 5 * 1024 * 1024; // 5 MB cap (C12, Item 9)

export async function safeFetchWithSsrfCheck(
  targetUrl: string,
  options: RequestInit & {
    maxRedirects?: number;
    maxSizeBytes?: number;
    allowLocalhostForTesting?: boolean;
    followRedirects?: boolean;
  } = {}
): Promise<{ response: Response; finalUrl: string; redirectChain: string[] }> {
  // Item 8: Prove allowLocalhostForTesting is forbidden in production
  if (options.allowLocalhostForTesting) {
    if (process.env.NODE_ENV === "production") {
      throw new Error("Security Violation: allowLocalhostForTesting is strictly forbidden when NODE_ENV is production.");
    }
  }

  const maxRedirects = options.maxRedirects ?? 5;
  const maxSizeBytes = options.maxSizeBytes ?? MAX_SAFE_RESPONSE_BYTES;
  let currentUrl = targetUrl;
  const redirectChain: string[] = [currentUrl];
  const visited = new Set<string>([currentUrl]);

  for (let i = 0; i <= maxRedirects; i++) {
    // 1. Validate URL and get pre-validated IP (DNS rebinding defense)
    let check = await validateWebsiteUrl(currentUrl);
    if (!check.valid) {
      if (options.allowLocalhostForTesting && (currentUrl.includes("localhost") || currentUrl.includes("127.0.0.1"))) {
        check = { valid: true, normalizedUrl: currentUrl, validatedIp: "127.0.0.1" };
      } else {
        throw new Error(check.error || "SSRF Protection: Invalid URL in redirect chain.");
      }
    }

    const parsed = new URL(currentUrl);
    const targetIp = check.validatedIp || parsed.hostname;

    // 2. Fetch using validated IP with manual redirect inspection
    // Enforce single-resolution binding and strict response size cap (5MB)
    let res: Response;
    if (check.validatedIp && net.isIP(check.validatedIp)) {
      const connectToIp = (ipToConnect: string): Promise<Response> => {
        return new Promise<Response>((resolve, reject) => {
          const isHttps = parsed.protocol === "https:";
          const transport = isHttps ? https : http;
          const port = parsed.port ? Number(parsed.port) : (isHttps ? 443 : 80);

          const headers = { ...((options.headers as Record<string, string>) || {}) };
          if (!headers["Host"] && !headers["host"]) {
            headers["Host"] = parsed.host;
          }

          const req = transport.request(
            {
              hostname: ipToConnect,
              port,
              path: parsed.pathname + parsed.search,
              method: options.method || "GET",
              headers,
              servername: isHttps && !net.isIP(parsed.hostname) ? parsed.hostname : undefined, // SNI strictly original domain
              rejectUnauthorized: true, // TLS verification strictly ON
              signal: options.signal as AbortSignal | undefined,
            },
            (nodeRes) => {
              const chunks: Buffer[] = [];
              let totalBytes = 0;

              nodeRes.on("data", (chunk) => {
                totalBytes += chunk.length;
                if (totalBytes <= maxSizeBytes) {
                  chunks.push(Buffer.from(chunk));
                } else {
                  // Response exceeded size cap: truncate and stop reading
                  const remaining = maxSizeBytes - (totalBytes - chunk.length);
                  if (remaining > 0) {
                    chunks.push(Buffer.from(chunk).subarray(0, remaining));
                  }
                  nodeRes.destroy();
                }
              });

              let isResolved = false;
              const finish = () => {
                if (isResolved) return;
                isResolved = true;
                let bodyBuffer = Buffer.concat(chunks);

                // Priority 1: Decompress gzip, deflate, and brotli payloads from remote servers
                const encoding = (nodeRes.headers["content-encoding"] || "").toLowerCase().trim();
                if (bodyBuffer.length > 0 && encoding) {
                  try {
                    if (encoding === "gzip" || encoding === "x-gzip") {
                      bodyBuffer = zlib.gunzipSync(bodyBuffer, { maxOutputLength: maxSizeBytes });
                    } else if (encoding === "br") {
                      bodyBuffer = zlib.brotliDecompressSync(bodyBuffer, {
                        params: { [zlib.constants.BROTLI_DECODER_PARAM_LARGE_WINDOW]: 1 },
                        maxOutputLength: maxSizeBytes,
                      });
                    } else if (encoding === "deflate") {
                      try {
                        bodyBuffer = zlib.inflateSync(bodyBuffer, { maxOutputLength: maxSizeBytes });
                      } catch {
                        bodyBuffer = zlib.inflateRawSync(bodyBuffer, { maxOutputLength: maxSizeBytes });
                      }
                    }
                  } catch (e: unknown) {
                    const sample = bodyBuffer.slice(0, 50).toString("utf-8");
                    if (!sample.includes("<")) {
                      const msg = e instanceof Error ? e.message : String(e);
                      console.warn(`Decompression (${encoding}) failed for ${currentUrl}:`, msg);
                    }
                  }
                }

                const headerMap = new Headers();
                for (const [k, v] of Object.entries(nodeRes.headers)) {
                  const lower = k.toLowerCase();
                  if (lower === "content-encoding" || lower === "content-length") continue;
                  if (Array.isArray(v)) {
                    v.forEach((val) => headerMap.append(k, val));
                  } else if (v) {
                    headerMap.set(k, v);
                  }
                }
                headerMap.set("content-length", String(bodyBuffer.length));

                const webResponse = new Response(bodyBuffer, {
                  status: nodeRes.statusCode || 200,
                  statusText: nodeRes.statusMessage || "OK",
                  headers: headerMap,
                });
                resolve(webResponse);
              };

              nodeRes.on("end", finish);
              nodeRes.on("close", finish);
            }
          );

          req.on("error", (err) => reject(err));
          if (options.body) {
            req.write(typeof options.body === "string" ? options.body : JSON.stringify(options.body));
          }
          req.end();
        });
      };

      try {
        res = await connectToIp(targetIp);
      } catch (primaryErr: unknown) {
        // Fallback to secondary validated IP if primary fails with network error (Item 7)
        const fallbackIps = (check.validatedIps || []).filter((ip) => ip !== targetIp && net.isIP(ip));
        if (fallbackIps.length > 0) {
          res = await connectToIp(fallbackIps[0]);
        } else {
          throw primaryErr;
        }
      }
    } else {
      res = await fetch(currentUrl, {
        ...options,
        redirect: "manual",
      });
    }

    const isRedirect = res.status >= 300 && res.status < 400;
    const location = res.headers.get("location");

    if (options.followRedirects === false && isRedirect) {
      const nextUrl = location ? new URL(location, currentUrl).href : currentUrl;
      if (location) {
        redirectChain.push(nextUrl);
      }
      return { response: res, finalUrl: nextUrl, redirectChain };
    }

    if (isRedirect && location) {
      if (i >= maxRedirects) {
        throw new Error(`Redirect loop detected: Exceeded maximum of ${maxRedirects} redirects.`);
      }

      const nextUrl = new URL(location, currentUrl).href;
      if (visited.has(nextUrl)) {
        throw new Error(`Redirect loop detected: Circular redirect back to ${nextUrl}.`);
      }

      visited.add(nextUrl);
      redirectChain.push(nextUrl);
      currentUrl = nextUrl;
      continue;
    }

    return { response: res, finalUrl: currentUrl, redirectChain };
  }

  throw new Error(`Exceeded maximum of ${maxRedirects} redirects.`);
}
