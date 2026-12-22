// Run: npm run test:radar-session — the Job Radar demo sign-in (src/lib/radar/session.ts): the
// hand-off JWT (HS256 only, signature, exp, sub) and the session cookie (sign / verify / tamper /
// expiry). Offline, with a throwaway secret set here.
import { createHmac } from "node:crypto";

process.env.RADAR_DEMO_AUTH_SECRET = "test-secret-0123456789-abcdefghijklmnop";
const { signSession, verifyHandoffJwt, verifySession, SESSION_TTL_S } = await import("../src/lib/radar/session.ts");

let fails = 0;
function eq(name: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  -> got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
  if (!ok) fails++;
}

const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
function jwt(claims: Record<string, unknown>, opts: { alg?: string; secret?: string } = {}): string {
  const h = b64({ alg: opts.alg ?? "HS256", typ: "JWT" });
  const p = b64(claims);
  const sig = createHmac("sha256", opts.secret ?? process.env.RADAR_DEMO_AUTH_SECRET!).update(`${h}.${p}`).digest("base64url");
  return `${h}.${p}.${sig}`;
}
const now = Date.UTC(2026, 11, 22, 10, 0, 0);
const nowS = Math.floor(now / 1000);

console.log("hand-off JWT");
eq("valid", verifyHandoffJwt(jwt({ sub: "client_123", exp: nowS + 120 }), now), { ok: true, sub: "client_123" });
eq("expired", verifyHandoffJwt(jwt({ sub: "c", exp: nowS - 60 }), now), { ok: false, reason: "expired" });
eq("no exp", verifyHandoffJwt(jwt({ sub: "c" }), now), { ok: false, reason: "invalid_claims" });
eq("exp too far ahead (not short-lived)", verifyHandoffJwt(jwt({ sub: "c", exp: nowS + 86_400 }), now), { ok: false, reason: "invalid_claims" });
eq("wrong secret", verifyHandoffJwt(jwt({ sub: "c", exp: nowS + 60 }, { secret: "another-secret-0123456789-abcdefghijk" }), now), { ok: false, reason: "bad_signature" });
eq("alg none refused", verifyHandoffJwt(`${b64({ alg: "none" })}.${b64({ sub: "c", exp: nowS + 60 })}.`, now).ok, false);
eq("alg HS512 refused", verifyHandoffJwt(jwt({ sub: "c", exp: nowS + 60 }, { alg: "HS512" }), now), { ok: false, reason: "malformed" });
eq("missing sub", verifyHandoffJwt(jwt({ exp: nowS + 60 }), now), { ok: false, reason: "invalid_claims" });
eq("odd sub", verifyHandoffJwt(jwt({ sub: "<script>", exp: nowS + 60 }), now), { ok: false, reason: "invalid_claims" });
eq("garbage", verifyHandoffJwt("not.a.jwt!", now), { ok: false, reason: "malformed" });
eq("empty", verifyHandoffJwt(null, now), { ok: false, reason: "malformed" });
{
  const t = jwt({ sub: "c", exp: nowS + 60 }).split(".");
  t[1] = b64({ sub: "admin", exp: nowS + 60 });
  eq("tampered payload", verifyHandoffJwt(t.join("."), now), { ok: false, reason: "bad_signature" });
}

console.log("session cookie");
{
  const v = signSession("client_123", now)!;
  eq("round trip", verifySession(v, now), "client_123");
  eq("still valid just before expiry", verifySession(v, now + (SESSION_TTL_S - 5) * 1000), "client_123");
  eq("expired after TTL", verifySession(v, now + (SESSION_TTL_S + 5) * 1000), null);
  const [p, s] = v.split(".");
  eq("tampered payload", verifySession(`${b64({ sub: "admin", exp: nowS + 999, v: 1 })}.${s}`, now), null);
  eq("tampered signature", verifySession(`${p}.${s.slice(0, -2)}AA`, now), null);
  eq("extra segment", verifySession(`${v}.x`, now), null);
  // A hand-off JWT's signature must not double as a session cookie (domain-separated MACs).
  const j = jwt({ sub: "client_123", exp: nowS + 120, v: 1 }).split(".");
  eq("JWT parts are not a session", verifySession(`${j[1]}.${j[2]}`, now), null);
}
{
  const saved = process.env.RADAR_DEMO_AUTH_SECRET;
  process.env.RADAR_DEMO_AUTH_SECRET = "short";
  eq("short secret = misconfigured", verifyHandoffJwt(jwt({ sub: "c", exp: nowS + 60 }), now), { ok: false, reason: "misconfigured" });
  eq("short secret signs nothing", signSession("c", now), null);
  process.env.RADAR_DEMO_AUTH_SECRET = saved;
}

console.log(fails ? `\n${fails} FAILED` : "\nall passed");
process.exit(fails ? 1 : 0);
