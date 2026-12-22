import "server-only";
// The Job Radar API routes' shared front door: per-IP rate limit (before anything else), the signed
// demo session cookie (session.ts; set by /api/auth/callback), then a per-user rate limit. No
// database is read here. Every /api/radar/* route starts with radarGate.
import { NextResponse, type NextRequest } from "next/server";
import { clientIp, radarHash, rateLimit } from "./redis";
import { SESSION_COOKIE, verifySession } from "./session";

export const radarJson = (body: unknown, status = 200, extra: Record<string, string> = {}) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store", ...extra } });

const limited = (retryAfter: number) => radarJson({ error: "rate_limited" }, 429, { "Retry-After": String(retryAfter) });

/** The session subject, or the response to send instead. */
export async function radarGate(
  req: NextRequest,
  limits: { perIp: number; perUser: number; bucket: string },
): Promise<{ sub: string } | { res: NextResponse }> {
  const ipLimit = await rateLimit(`radar-${limits.bucket}-ip|${clientIp(req.headers)}`, limits.perIp);
  if (!ipLimit.ok) return { res: limited(ipLimit.retryAfter) };
  const sub = verifySession(req.cookies.get(SESSION_COOKIE)?.value);
  if (!sub) return { res: radarJson({ error: "unauthorized" }, 401) };
  const userLimit = await rateLimit(`radar-${limits.bucket}-user|${radarHash(sub)}`, limits.perUser);
  if (!userLimit.ok) return { res: limited(userLimit.retryAfter) };
  return { sub };
}

/**
 * A state-changing request must come from our own pages. Sec-Fetch-Site when the browser sends it
 * (only "same-origin" passes), else the Origin header against this request's host. Neither = refused.
 */
export function sameOrigin(req: NextRequest): boolean {
  const site = req.headers.get("sec-fetch-site");
  if (site) return site === "same-origin";
  const origin = req.headers.get("origin");
  if (!origin) return false;
  let o: URL;
  try {
    o = new URL(origin);
  } catch {
    return false;
  }
  const host = (req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? req.nextUrl.host).split(",")[0].trim().toLowerCase();
  return o.host.toLowerCase() === host;
}
