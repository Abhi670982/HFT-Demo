import "server-only";
// Job Radar: one shared, versioned, paged snapshot in Upstash Redis. SERVER ONLY. Used for the jobs
// (radarJobsSnapshot.ts, radar:jobs:snapshot:v1) and the recruiters (radarHrsSnapshot.ts,
// radar:hrs:snapshot:v1): every visitor and every serverless instance reads the same copy, and the
// database is read only when a snapshot is rebuilt, by ONE instance at a time (an NX lock).
//
// When it is rebuilt: a snapshot built before the latest 07:30 IST boundary (the daily crawl lands
// before it) is stale; so is one older than 12 h. A stale snapshot is still served
// (stale-while-revalidate) while one instance rebuilds it in the background (Next's after()). Only
// when there is no snapshot at all does a request wait for a build; the others wait on the lock
// holder's result instead of starting their own.
//
// Redis layout per store (all expire after KEEP_S, so an old version disappears by itself):
//   <key>                  -> the current snapshot's meta (JSON), written LAST
//   <key>:<version>:meta   -> that version's meta
//   <key>:<version>:p<n>   -> its items n*250 .. n*250+249 (JSON array; STORE_PAGE_ITEMS = the API
//                             slice, so an aligned slice is one GET)
//   <key>:lock             -> the rebuild lock (NX, EX LOCK_S)
// A client walking the slices passes ?v=<version>, so a rebuild mid-walk never mixes two snapshots.
//
// Without Redis (not configured, or down) the snapshot lives in this instance's memory, built once
// per instance with one build in flight at a time. Same rules.
import { createHash, randomUUID } from "node:crypto";
import { after } from "next/server";
import { redis, redisConfig } from "./redis";
import { STORE_PAGE_ITEMS, type RadarCity } from "./radarJobs";

const KEEP_S = 2 * 86_400;
const LOCK_S = 45;
/** 02:00 UTC = 07:30 IST, an hour after the 06:30 IST crawl lands. */
const CRAWL_READY_UTC_HOUR = 2;
const MAX_AGE_MS = 12 * 3_600_000;
/** Older than this is not served even as stale: the request waits for a rebuild. */
const HARD_MAX_AGE_MS = 48 * 3_600_000;
const META_MEMO_MS = 15_000;
const WAIT_FOR_LOCK_MS = 9_000;
const WRITE_TIMEOUT_MS = 5_000;

export type SnapshotMeta = {
  version: string;
  builtAt: string;
  total: number;
  pages: number;
  offMapCount: number;
  cities: RadarCity[];
  scanned: number;
};

/** What a builder returns: the ordered, capped items and their summary. */
export type Built<T> = { items: T[]; offMapCount: number; cities: RadarCity[]; scanned: number };

export class RadarWarming extends Error {
  constructor() {
    super("radar snapshot is being built");
  }
}

// ---------- freshness (pure, exported for the tests) ----------

/** The latest crawl-ready boundary (02:00 UTC) at or before `now`. */
export function latestCrawlBoundary(now: number): number {
  const d = new Date(now);
  const b = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), CRAWL_READY_UTC_HOUR);
  return b <= now ? b : b - 86_400_000;
}

export function freshness(builtAt: string, now: number): "fresh" | "stale" | "expired" {
  const t = Date.parse(builtAt);
  if (!Number.isFinite(t)) return "expired";
  const age = now - t;
  if (age > HARD_MAX_AGE_MS) return "expired";
  if (age > MAX_AGE_MS || t < latestCrawlBoundary(now)) return "stale";
  return "fresh";
}

const parse = <T>(v: unknown): T | null => {
  if (typeof v !== "string") return null;
  try {
    return JSON.parse(v) as T;
  } catch {
    return null;
  }
};

export type SnapshotStore<T> = {
  /** Items offset .. offset+limit of the current snapshot (or of `wantVersion`), or "stale_version". */
  slice(offset: number, limit: number, wantVersion?: string): Promise<{ meta: SnapshotMeta; items: T[] } | "stale_version">;
  /** Every item of the current snapshot ([] when its pages cannot be read). */
  all(): Promise<T[]>;
};

export function createSnapshotStore<T extends { id: string }>(opts: { key: string; label: string; build: () => Promise<Built<T>> }): SnapshotStore<T> {
  const KEY = opts.key;
  const LOCK_KEY = `${KEY}:lock`;
  const metaKey = (v: string) => `${KEY}:${v}:meta`;
  const pageKey = (v: string, n: number) => `${KEY}:${v}:p${n}`;

  let local: { meta: SnapshotMeta; items: T[] } | null = null;
  let localBuild: Promise<{ meta: SnapshotMeta; items: T[] }> | null = null;
  let memo: { meta: SnapshotMeta; at: number } | null = null;
  let refreshing = false;

  async function buildNow(): Promise<{ meta: SnapshotMeta; items: T[] }> {
    const t0 = Date.now();
    const b = await opts.build();
    const builtAt = new Date().toISOString();
    const digest = createHash("sha256").update(b.items.map((i) => i.id).join(",")).digest("hex").slice(0, 8);
    const version = `${builtAt.slice(0, 16).replace(/[-:]/g, "")}-${digest}`;
    const meta: SnapshotMeta = {
      version,
      builtAt,
      total: b.items.length,
      pages: Math.ceil(b.items.length / STORE_PAGE_ITEMS),
      offMapCount: b.offMapCount,
      cities: b.cities,
      scanned: b.scanned,
    };
    console.info(JSON.stringify({ m: "job_radar", ev: `${opts.label}_snapshot_built`, version, total: meta.total, offMap: meta.offMapCount, scanned: meta.scanned, ms: Date.now() - t0 }));
    return { meta, items: b.items };
  }

  function buildLocal() {
    if (!localBuild) {
      localBuild = buildNow()
        .then((s) => {
          local = s;
          return s;
        })
        .finally(() => {
          localBuild = null;
        });
    }
    return localBuild;
  }

  async function readPointer(): Promise<SnapshotMeta | null | "unavailable"> {
    const r = await redis([["GET", KEY]]);
    return r ? parse<SnapshotMeta>(r[0]) : "unavailable";
  }

  async function store(s: { meta: SnapshotMeta; items: T[] }): Promise<boolean> {
    const v = s.meta.version;
    const cmds: (string | number)[][] = [];
    for (let n = 0; n < s.meta.pages; n++) cmds.push(["SET", pageKey(v, n), JSON.stringify(s.items.slice(n * STORE_PAGE_ITEMS, (n + 1) * STORE_PAGE_ITEMS)), "EX", KEEP_S]);
    const m = JSON.stringify(s.meta);
    cmds.push(["SET", metaKey(v), m, "EX", KEEP_S]);
    cmds.push(["SET", KEY, m, "EX", KEEP_S]); // the pointer, last: readers never see a version without its pages
    return (await redis(cmds, WRITE_TIMEOUT_MS)) !== null;
  }

  /** Build under the lock and publish. null = another instance holds the lock. */
  async function rebuildShared(): Promise<SnapshotMeta | null | "unavailable"> {
    const owner = randomUUID();
    const l = await redis([["SET", LOCK_KEY, owner, "NX", "EX", LOCK_S]]);
    if (!l) return "unavailable";
    if (l[0] !== "OK") return null;
    try {
      const s = await buildLocal();
      if (!(await store(s))) console.error(`[job-radar] ${opts.label} snapshot built but not stored in Redis; serving it from this instance`);
      memo = { meta: s.meta, at: Date.now() };
      return s.meta;
    } finally {
      await redis([["EVAL", "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end", 1, LOCK_KEY, owner]]);
    }
  }

  function refreshInBackground(): void {
    if (refreshing) return;
    refreshing = true;
    const p = (redisConfig() ? rebuildShared().then(() => undefined) : buildLocal().then(() => undefined))
      .catch((e) => console.error(`[job-radar] ${opts.label} background rebuild failed:`, e instanceof Error ? e.message : e))
      .finally(() => {
        refreshing = false;
      });
    try {
      after(() => p);
    } catch {
      /* outside a request scope (tests, scripts): the promise still runs */
    }
  }

  async function currentLocal(now: number): Promise<SnapshotMeta> {
    const f = local ? freshness(local.meta.builtAt, now) : "expired";
    if (local && f === "fresh") return local.meta;
    if (local && f === "stale") {
      refreshInBackground();
      return local.meta;
    }
    return (await buildLocal()).meta;
  }

  async function currentMeta(): Promise<SnapshotMeta> {
    const now = Date.now();
    if (!redisConfig()) return currentLocal(now);
    if (memo && now - memo.at < META_MEMO_MS && freshness(memo.meta.builtAt, now) === "fresh") return memo.meta;

    const ptr = await readPointer();
    if (ptr === "unavailable") return currentLocal(now);
    if (ptr) {
      const f = freshness(ptr.builtAt, now);
      if (f !== "expired") {
        memo = { meta: ptr, at: now };
        if (f === "stale") refreshInBackground();
        return ptr;
      }
    }
    // Nothing servable: build now, or wait for whoever holds the lock.
    const built = await rebuildShared();
    if (built === "unavailable") return currentLocal(now);
    if (built) return built;
    const until = Date.now() + WAIT_FOR_LOCK_MS;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 500));
      const p = await readPointer();
      if (p === "unavailable") return currentLocal(Date.now());
      if (p && freshness(p.builtAt, Date.now()) !== "expired") {
        memo = { meta: p, at: Date.now() };
        return p;
      }
    }
    throw new RadarWarming();
  }

  async function pagesOf(meta: SnapshotMeta, first: number, last: number): Promise<T[] | null> {
    const keys: string[] = [];
    for (let n = first; n <= last; n++) keys.push(pageKey(meta.version, n));
    // An aligned API slice is exactly one stored page: one GET. A walk of the whole snapshot is an MGET.
    const r = keys.length === 1 ? await redis([["GET", keys[0]]]) : await redis([["MGET", ...keys]], keys.length > 4 ? WRITE_TIMEOUT_MS : undefined);
    const raw = keys.length === 1 ? (r ? [r[0]] : undefined) : (r?.[0] as unknown[] | undefined);
    const pages = raw?.map((p) => parse<T[]>(p));
    if (!pages || pages.some((p) => !p)) return null;
    return (pages as T[][]).flat();
  }

  return {
    async slice(offset, limit, wantVersion) {
      const current = await currentMeta();
      let meta: SnapshotMeta | null = current;
      if (wantVersion && wantVersion !== current.version) {
        meta = local?.meta.version === wantVersion ? local.meta : null;
        if (!meta && redisConfig()) {
          const r = await redis([["GET", metaKey(wantVersion)]]);
          meta = r ? parse<SnapshotMeta>(r[0]) : null;
        }
        if (!meta) return "stale_version";
      }
      if (offset >= meta.total) return { meta, items: [] };
      const end = Math.min(offset + limit, meta.total);
      if (local?.meta.version === meta.version) return { meta, items: local.items.slice(offset, end) };
      const first = Math.floor(offset / STORE_PAGE_ITEMS);
      const flat = await pagesOf(meta, first, Math.floor((end - 1) / STORE_PAGE_ITEMS));
      if (!flat) return "stale_version";
      return { meta, items: flat.slice(offset - first * STORE_PAGE_ITEMS, end - first * STORE_PAGE_ITEMS) };
    },
    async all() {
      const meta = await currentMeta();
      if (local?.meta.version === meta.version) return local.items;
      if (!meta.pages) return [];
      return (await pagesOf(meta, 0, meta.pages - 1)) ?? [];
    },
  };
}
