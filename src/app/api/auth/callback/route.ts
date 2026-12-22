import { NextResponse, type NextRequest } from "next/server";
import { clientIp, rateLimit } from "@/lib/radar/redis";
import { SESSION_COOKIE, SESSION_TTL_S, signSession, verifyHandoffJwt } from "@/lib/radar/session";

// Cross-domain sign-in for Job Radar: GET /api/auth/callback?token=<jwt>.
// The token is a short-lived HS256 JWT signed with RADAR_DEMO_AUTH_SECRET (signature, alg and `exp`
// checked; lib/radar/session.ts). On success: our own signed session cookie (HttpOnly, SameSite=Lax,
// Secure in production) and a redirect to /radar. On failure: a redirect to /radar?auth=<reason>,
// with no cookie. Nothing is read from any database.
export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const to = (path: string) => {
    const res = NextResponse.redirect(new URL(path, req.nextUrl.origin), 303);
    res.headers.set("Cache-Control", "no-store");
    res.headers.set("Referrer-Policy", "no-referrer"); // the token never leaks onward
    return res;
  };

  const limit = await rateLimit(`radar-callback-ip|${clientIp(req.headers)}`, 20);
  if (!limit.ok) return to("/radar?auth=rate_limited");

  const v = verifyHandoffJwt(req.nextUrl.searchParams.get("token"));
  if (!v.ok) {
    if (v.reason === "misconfigured") console.error("[job-radar] RADAR_DEMO_AUTH_SECRET missing or shorter than 32 chars");
    return to(`/radar?auth=${v.reason === "expired" ? "expired" : "invalid"}`);
  }
  const value = signSession(v.sub);
  if (!value) return to("/radar?auth=invalid");

  const res = to("/radar");
  res.cookies.set(SESSION_COOKIE, value, {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/",
    maxAge: SESSION_TTL_S,
  });
  return res;
}
