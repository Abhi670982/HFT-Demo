import "server-only";
// Job Radar demo sign-in. SERVER ONLY.
//
// 1. The HFT side sends the visitor to /api/auth/callback?token=<jwt>: a short-lived HS256 JWT
//    signed with RADAR_DEMO_AUTH_SECRET, carrying `sub` (an opaque id) and `exp`.
// 2. The callback verifies it (verifyHandoffJwt) and sets our own session cookie (signSession):
//    `<base64url payload>.<base64url HMAC>`, HttpOnly, SameSite=Lax, Secure in production.
// 3. Every /api/radar/* call verifies that cookie (verifySession). No database is read for either.
import { createHmac, timingSafeEqual } from "node:crypto";

export const SESSION_COOKIE = "radar_session";
/** How long a demo session lasts. */
export const SESSION_TTL_S = 12 * 3_600;
/** A hand-off token may not claim to live longer than this (it is meant to be used at once). */
const HANDOFF_MAX_TTL_S = 10 * 60;
/** Clock skew tolerated on iat / exp. */
const SKEW_S = 30;

function secret(): Buffer | null {
  const s = process.env.RADAR_DEMO_AUTH_SECRET;
  return s && s.length >= 32 ? Buffer.from(s, "utf8") : null;
}

const b64url = (b: Buffer | string) => Buffer.from(b).toString("base64url");
const hmac = (key: Buffer, data: string) => createHmac("sha256", key).update(data).digest();

function sameBytes(a: Buffer, b: Buffer): boolean {
  return a.length === b.length && timingSafeEqual(a, b);
}

function parseJson(seg: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(Buffer.from(seg, "base64url").toString("utf8"));
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const SUB_RE = /^[A-Za-z0-9_.:@-]{1,128}$/;

export type HandoffResult = { ok: true; sub: string } | { ok: false; reason: "misconfigured" | "malformed" | "bad_signature" | "expired" | "invalid_claims" };

/** Verify the hand-off JWT: HS256 only, valid signature, `exp` in the future (and not far off), `sub` present. */
export function verifyHandoffJwt(token: string | null | undefined, now = Date.now()): HandoffResult {
  const key = secret();
  if (!key) return { ok: false, reason: "misconfigured" };
  const parts = String(token ?? "").split(".");
  if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]+$/.test(p))) return { ok: false, reason: "malformed" };
  const [h, p, s] = parts;
  const header = parseJson(h);
  if (!header || header.alg !== "HS256" || (header.typ !== undefined && header.typ !== "JWT")) return { ok: false, reason: "malformed" };
  if (!sameBytes(Buffer.from(s, "base64url"), hmac(key, `${h}.${p}`))) return { ok: false, reason: "bad_signature" };
  const claims = parseJson(p);
  if (!claims) return { ok: false, reason: "malformed" };
  const nowS = Math.floor(now / 1000);
  const exp = claims.exp;
  if (typeof exp !== "number" || !Number.isFinite(exp)) return { ok: false, reason: "invalid_claims" };
  if (exp <= nowS - SKEW_S) return { ok: false, reason: "expired" };
  if (exp > nowS + HANDOFF_MAX_TTL_S + SKEW_S) return { ok: false, reason: "invalid_claims" };
  if (claims.nbf !== undefined && (typeof claims.nbf !== "number" || claims.nbf > nowS + SKEW_S)) return { ok: false, reason: "invalid_claims" };
  if (claims.iat !== undefined && (typeof claims.iat !== "number" || claims.iat > nowS + SKEW_S)) return { ok: false, reason: "invalid_claims" };
  const sub = claims.sub;
  if (typeof sub !== "string" || !SUB_RE.test(sub)) return { ok: false, reason: "invalid_claims" };
  return { ok: true, sub };
}

/** Our session cookie value for `sub`, or null when the secret is not configured. */
export function signSession(sub: string, now = Date.now()): string | null {
  const key = secret();
  if (!key) return null;
  const payload = b64url(JSON.stringify({ sub, exp: Math.floor(now / 1000) + SESSION_TTL_S, v: 1 }));
  return `${payload}.${b64url(hmac(key, `session.${payload}`))}`;
}

/** The session's subject, or null (missing, tampered, expired, or no secret). */
export function verifySession(value: string | null | undefined, now = Date.now()): string | null {
  const key = secret();
  if (!key || !value) return null;
  const [payload, sig, extra] = value.split(".");
  if (!payload || !sig || extra !== undefined) return null;
  if (!sameBytes(Buffer.from(sig, "base64url"), hmac(key, `session.${payload}`))) return null;
  const claims = parseJson(payload);
  if (!claims || claims.v !== 1 || typeof claims.exp !== "number" || claims.exp <= Math.floor(now / 1000)) return null;
  return typeof claims.sub === "string" && SUB_RE.test(claims.sub) ? claims.sub : null;
}
