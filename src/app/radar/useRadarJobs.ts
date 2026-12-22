"use client";

import { useEffect, useState } from "react";
import type { RadarBatch, RadarCity, RadarHr, RadarHrsResponse, RadarJob } from "./radarData";

// Walks one shared radar snapshot (jobs or recruiters): the first SLICE items at once, then the rest
// in SLICE-item slices every BATCH_GAP_MS in the background (a 1,500-item snapshot is 6 requests).
// Stops at the end of the snapshot, on an error, and on unmount; pauses while the tab is hidden and carries on when it is shown again. Every
// slice of one walk is pinned to one snapshot version (?v=), so a rebuild mid-walk cannot mix two
// snapshots: the server answers 409 and the walk starts again once. Filtering never calls the server.
// The recruiter route answers { enabled:false } when the HR layer is off: the walk stops there.
// Both routes are same-origin (/api/radar/*) and authenticated by the HttpOnly session cookie.

const SLICE = 250;
const BATCH_GAP_MS = 1_500;
const WARMING_RETRIES = 3;

export type RadarSync = {
  phase: "loading" | "indexing" | "paused" | "synced" | "error" | "off";
  loaded: number;
  total: number;
  error?: "invalid_link" | "not_found" | "rate_limited" | "unavailable";
};

type Page<T> = { items: T[]; summary: Omit<RadarBatch, "jobs"> } | "off";

type WalkState<T> = { items: T[]; cities: RadarCity[]; offMapCount: number; sync: RadarSync };

function useRadarWalk<T extends { id: string }>(path: "jobs" | "hrs", read: (body: unknown) => Page<T>): WalkState<T> {
  const [items, setItems] = useState<T[]>([]);
  const [cities, setCities] = useState<RadarCity[]>([]);
  const [offMapCount, setOffMapCount] = useState(0);
  const [sync, setSync] = useState<RadarSync>({ phase: "loading", loaded: 0, total: 0 });

  useEffect(() => {
    let alive = true;
    let done = false;
    let paused = false;
    let timer: number | undefined;
    let ctrl: AbortController | null = null;
    let next = 0;
    let total = 0;
    let version: string | undefined;
    let restarted = false;
    let warmingTries = 0;
    const seen = new Set<string>();

    const schedule = (ms: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => void step(), ms);
    };
    const fail = (error: RadarSync["error"]) => {
      done = true;
      setSync({ phase: "error", loaded: next, total, error });
    };

    async function step() {
      if (!alive || done) return;
      if (document.hidden) {
        paused = true;
        setSync({ phase: "paused", loaded: next, total });
        return;
      }
      ctrl = new AbortController();
      const url = `/api/radar/${path}?offset=${next}&limit=${SLICE}${version ? `&v=${encodeURIComponent(version)}` : ""}`;
      let res: Response;
      try {
        res = await fetch(url, { signal: ctrl.signal, cache: "no-store", credentials: "same-origin" });
      } catch {
        if (alive) fail("unavailable");
        return;
      }
      if (!alive) return;
      if (res.status === 409 && !restarted) {
        // The snapshot was rebuilt while walking it: start again on the new one.
        restarted = true;
        version = undefined;
        next = 0;
        seen.clear();
        setItems([]);
        schedule(0);
        return;
      }
      if (res.status === 503 && warmingTries < WARMING_RETRIES) {
        warmingTries++;
        schedule(3_000);
        return;
      }
      if (res.status === 401) return fail("invalid_link");
      if (res.status === 404) return fail("not_found");
      if (res.status === 429) return fail("rate_limited");
      if (!res.ok) return fail("unavailable");
      let page: Page<T>;
      try {
        page = read(await res.json());
      } catch {
        return fail("unavailable");
      }
      if (!alive) return;
      if (page === "off") {
        done = true;
        setSync({ phase: "off", loaded: 0, total: 0 });
        return;
      }
      const b = page.summary;
      version = b.snapshotVersion;
      total = b.totalMapped;
      if (b.cities) setCities(b.cities);
      setOffMapCount(b.offMapCount);
      const fresh = page.items.filter((i) => !seen.has(i.id));
      for (const i of fresh) seen.add(i.id);
      if (fresh.length) setItems((prev) => prev.concat(fresh));
      next = b.nextOffset;
      if (b.hasMore) {
        setSync({ phase: "indexing", loaded: next, total });
        schedule(BATCH_GAP_MS);
      } else {
        done = true;
        setSync({ phase: "synced", loaded: next, total });
      }
    }

    const onVisibility = () => {
      if (document.hidden) {
        window.clearTimeout(timer);
        if (!done) {
          paused = true;
          setSync({ phase: "paused", loaded: next, total });
        }
      } else if (paused && !done) {
        paused = false;
        setSync({ phase: next ? "indexing" : "loading", loaded: next, total });
        schedule(0);
      }
    };

    document.addEventListener("visibilitychange", onVisibility);
    void step();
    return () => {
      alive = false;
      window.clearTimeout(timer);
      ctrl?.abort();
      document.removeEventListener("visibilitychange", onVisibility);
    };
    // `read` is a module-level function per kind; the path decides the walk.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [path]);

  return { items, cities, offMapCount, sync };
}

const readJobs = (body: unknown): Page<RadarJob> => {
  const { jobs, ...summary } = body as RadarBatch;
  return { items: jobs ?? [], summary };
};

const readHrs = (body: unknown): Page<RadarHr> => {
  const b = body as RadarHrsResponse;
  if (!b.enabled) return "off";
  // `enabled` rides along in the summary; nothing reads it there.
  const { hrs, ...summary } = b;
  return { items: hrs ?? [], summary };
};

export type RadarJobsState = { jobs: RadarJob[]; cities: RadarCity[]; offMapCount: number; sync: RadarSync };

export function useRadarJobs(): RadarJobsState {
  const w = useRadarWalk("jobs", readJobs);
  return { jobs: w.items, cities: w.cities, offMapCount: w.offMapCount, sync: w.sync };
}

export type RadarHrsState = {
  /** null while the first answer is pending; false when the HR layer is off for this client */
  enabled: boolean | null;
  hrs: RadarHr[];
  /** cities with recruiters (centres, snapshot counts) */
  cities: RadarCity[];
  offMapCount: number;
  sync: RadarSync;
};

export function useRadarHrs(): RadarHrsState {
  const w = useRadarWalk("hrs", readHrs);
  const enabled = w.sync.phase === "off" || (w.sync.phase === "error" && !w.items.length) ? false : w.sync.phase === "loading" ? null : true;
  return { enabled, hrs: w.items, cities: w.cities, offMapCount: w.offMapCount, sync: w.sync };
}

/** The HUD/feed status line. Never a number: no totals or running counts anywhere in the UI. */
export function syncText(s: RadarSync, noun = "jobs"): string {
  switch (s.phase) {
    case "loading":
    case "indexing":
      return `Indexing live ${noun}…`;
    case "paused":
      return "Paused";
    case "synced":
      return "Live radar";
    case "off":
      return "";
    default:
      return s.error === "rate_limited" ? "Too many requests, try again in a minute" : s.error === "invalid_link" ? "Your session has expired" : `Couldn't load ${noun}`;
  }
}

