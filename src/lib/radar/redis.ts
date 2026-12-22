import "server-only";
// Job Radar: Upstash Redis over its REST protocol (plain fetch, no client library), the rate
// limiter, and the keyed hash every Redis key goes through. SERVER ONLY.
//
// Env: UPSTASH_REDIS_REST_URL + UPSTASH_REDIS_REST_TOKEN (nothing else is read), RADAR_HASH_SECRET.
// When Redis is not configured or not answering, callers fall back to per-instance memory: looser,
// never absent.
import { createHash } from "node:crypto";

/** A Redis call slower than this is treated as a failure (a request must not wait on the limiter). */
const REDIS_TIMEOUT_MS = 800;
/** After a failure, skip Redis for this long instead of paying the timeout on every request. */
const REDIS_COOLDOWN_MS = 30_000;

type RedisCfg = { url: string; token: string };
let redisDownUntil = 0;

export function redisConfig(): RedisCfg | null {
  const url = process.env.UPSTASH_REDIS_REST_URL || "";
  const token = process.env.UPSTASH_REDIS_REST_TOKEN || "";
  return url && token ? { url: url.replace(/\/+$/, ""), token } : null;
}

/**
 * Run commands as one pipeline. Returns each command's result, or null when Redis is unusable.
 * `timeoutMs` is for a rare larger write (a snapshot); request paths keep the default.
 */
export async function redis(cmds: (string | number)[][], timeoutMs = REDIS_TIMEOUT_MS): Promise<unknown[] | null> {
  const cfg = redisConfig();
  if (!cfg || Date.now() < redisDownUntil) return null;
  try {
    const res = await fetch(`${cfg.url}/pipeline`, {
      method: "POST",
      headers: { authorization: `Bearer ${cfg.token}`, "content-type": "application/json" },
      body: JSON.stringify(cmds.map((c) => c.map(String))),
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const out = (await res.json()) as { result?: unknown; error?: string }[];
    if (!Array.isArray(out)) throw new Error("bad pipeline reply");
    const failed = out.find((r) => r && r.error);
    if (failed) throw new Error(String(failed.error).slice(0, 120));
    return out.map((r) => r?.result ?? null);
  } catch (e) {
    redisDownUntil = Date.now() + REDIS_COOLDOWN_MS;
    console.error(JSON.stringify({ m: "job_radar", ev: "redis_error", error: String((e as Error)?.message ?? e).slice(0, 120) }));
    return null;
  }
}

/** A keyed hash: Redis keys never carry an IP or a user id. */
export function radarHash(s: string, len = 32): string {
  return createHash("sha256").update(`${process.env.RADAR_HASH_SECRET ?? "radar"}|${s}`).digest("hex").slice(0, len);
}

// ---------- rate limit ----------

const localHits = new Map<string, { window: number; n: number }>();

export type RateResult = { ok: boolean; remaining: number; retryAfter: number; used: number };

/** Fixed one-minute window per hashed id. Redis when available, else a per-instance counter. */
export async function rateLimit(clientId: string, limit: number, windowS = 60): Promise<RateResult> {
  const now = Date.now();
  const window = Math.floor(now / (windowS * 1000));
  const retryAfter = windowS - Math.floor((now / 1000) % windowS);
  const id = radarHash(`rl|${clientId}`);
  const k = `radar:rl:${id}:${window}`;
  const r = await redis([["INCR", k], ["EXPIRE", k, windowS + 5]]);
  let n: number;
  if (r && r[0] != null) {
    n = Number(r[0]);
  } else {
    const e = localHits.get(id);
    n = e && e.window === window ? e.n + 1 : 1;
    localHits.set(id, { window, n });
    if (localHits.size > 5000) for (const [key, v] of localHits) if (v.window !== window) localHits.delete(key);
  }
  return { ok: n <= limit, remaining: Math.max(0, limit - n), retryAfter, used: n };
}

/** The caller's address as Vercel reports it (first hop of x-forwarded-for). */
export function clientIp(h: { get(name: string): string | null }): string {
  return (h.get("x-forwarded-for")?.split(",")[0] || h.get("x-real-ip") || "unknown").trim().slice(0, 64);
}
