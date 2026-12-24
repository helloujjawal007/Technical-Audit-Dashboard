import crypto from "node:crypto";

// Cached Supabase JWKS Public Key for asymmetric ES256 ECDSA validation
const PROJECT_JWKS_KEY = {
  alg: "ES256",
  crv: "P-256",
  ext: true,
  key_ops: ["verify"],
  kid: "48dc97c1-e5b1-492c-8740-2603da8f9166",
  kty: "EC",
  use: "sig",
  x: "R_4qF8NAIKPjCUGKVqHwMZa-_ip_8xn6G5wCvBEcSuk",
  y: "m_tXcJU9r6eO5lfKihLBxDBBOTI4h7lUAxQkbT4tbAE",
};

/**
 * Verifies Supabase JWT tokens using either ES256 JWKS or HS256 shared secret.
 */
export function verifyJwtSignature(
  token: string,
  secret: string
): { valid: boolean; payload?: Record<string, unknown>; error?: string } {
  try {
    const parts = token.split(".");
    if (parts.length !== 3) return { valid: false, error: "Malformed JWT: expected 3 segments." };
    const [headerB64, payloadB64, signatureB64] = parts;

    let header: { alg?: string; typ?: string; kid?: string };
    try {
      header = JSON.parse(Buffer.from(headerB64, "base64url").toString("utf8"));
    } catch {
      return { valid: false, error: "Malformed JWT header." };
    }

    if (!header.alg || header.alg === "none" || header.alg.toLowerCase() === "none") {
      return { valid: false, error: "Algorithm 'none' is rejected." };
    }

    const dataBuffer = Buffer.from(`${headerB64}.${payloadB64}`);
    const sigBuffer = Buffer.from(signatureB64, "base64url");

    if (header.alg === "ES256") {
      try {
        const pubKey = crypto.createPublicKey({ key: PROJECT_JWKS_KEY, format: "jwk" });
        const isValid = crypto.verify("SHA256", dataBuffer, { key: pubKey, dsaEncoding: "ieee-p1363" }, sigBuffer);
        if (!isValid) {
          return { valid: false, error: "Invalid ES256 signature against project JWKS." };
        }
      } catch (err: unknown) {
        return { valid: false, error: `ES256 verification failed: ${err instanceof Error ? err.message : "Key verification error"}` };
      }
    } else if (header.alg === "HS256") {
      if (!secret) {
        return { valid: false, error: "SUPABASE_JWT_SECRET not configured on server (Fail-Closed)." };
      }
      const expectedSig = crypto
        .createHmac("sha256", secret)
        .update(`${headerB64}.${payloadB64}`)
        .digest("base64url");

      const sigBuf = Buffer.from(signatureB64);
      const expectedBuf = Buffer.from(expectedSig);
      if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
        return { valid: false, error: "Invalid signature." };
      }
    } else {
      return { valid: false, error: `Algorithm mismatch: expected ES256 (JWKS) or HS256, got ${header.alg}.` };
    }

    const payload = JSON.parse(Buffer.from(payloadB64, "base64url").toString("utf8"));
    if (payload.exp && payload.exp < Math.floor(Date.now() / 1000)) {
      return { valid: false, error: "JWT token expired." };
    }

    if (payload.aud && payload.aud !== "authenticated") {
      return { valid: false, error: `Invalid token audience '${payload.aud}': expected 'authenticated'.` };
    }

    return { valid: true, payload };
  } catch (e: unknown) {
    return { valid: false, error: e instanceof Error ? e.message : "JWT decode error." };
  }
}
