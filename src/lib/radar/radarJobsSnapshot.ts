import "server-only";
// Job Radar: the shared jobs snapshot (radar:jobs:snapshot:v1). SERVER ONLY.
//
// Cost model: a visitor NEVER reads radar_jobs. Every request is served from one compact snapshot
// (radarJobs.ts rules: <= 1,500 jobs, <= 90 per city, round robin over departments, ~400 kB) kept in
// Upstash Redis and shared by every visitor (radarSnapshotStore.ts: versioned pages, NX rebuild
// lock, 07:30 IST / 12 h freshness, stale-while-revalidate, memory fallback). The database is read
// only on a rebuild: keyset pages of 100 rows over (last_seen, id), at most SCAN_MAX_PAGES pages,
// never past BUILD_BUDGET_MS. Never a count, never an unbounded scan, never `*`.
//
// radar_jobs is filled by the radar's own crawler (Phase 2). Until then it is empty and so is the
// jobs layer; the recruiters still show.
import { pgQuote as q, radarDb } from "./db";
import { RADAR_COLUMNS, RadarSelector, sliceOf, type RadarBatch, type RadarJob, type RadarRow } from "./radarJobs";
import { createSnapshotStore, type Built } from "./radarSnapshotStore";

export { RadarWarming, freshness, latestCrawlBoundary } from "./radarSnapshotStore";

const SCAN_PAGE = 100;
const SCAN_MAX_PAGES = 120;
const BUILD_BUDGET_MS = 20_000;
const WINDOW_DAYS = 14;

async function buildJobs(): Promise<Built<RadarJob>> {
  const sb = radarDb();
  const since = new Date(Date.now() - WINDOW_DAYS * 86_400_000).toISOString();
  const sel = new RadarSelector();
  const t0 = Date.now();
  let cursor: { ls: string; id: string } | null = null;
  for (let page = 0; page < SCAN_MAX_PAGES; page++) {
    let query = sb
      .from("radar_jobs")
      .select(RADAR_COLUMNS)
      .eq("closed", false)
      .gte("last_seen", since)
      .like("primary_url", "https://%")
      .not("company", "is", null)
      .not("title", "is", null);
    // The plain `<=` bound lets Postgres SEEK the (last_seen, id) index to the cursor; the OR breaks
    // last_seen ties by id.
    if (cursor) {
      query = query
        .lte("last_seen", cursor.ls)
        .or(`last_seen.lt.${q(cursor.ls)},and(last_seen.eq.${q(cursor.ls)},id.lt.${q(cursor.id)})`);
    }
    const { data, error } = await query.order("last_seen", { ascending: false }).order("id", { ascending: false }).limit(SCAN_PAGE);
    if (error) throw new Error(`radar_jobs read failed: ${error.message}`);
    const rows = (data ?? []) as unknown as RadarRow[];
    sel.add(rows);
    const last = rows[rows.length - 1];
    if (rows.length < SCAN_PAGE || !last?.last_seen || Date.now() - t0 > BUILD_BUDGET_MS) break;
    cursor = { ls: last.last_seen, id: String(last.id) };
  }
  const snap = sel.build("", "");
  return { items: snap.jobs, offMapCount: snap.offMapCount, cities: snap.cities, scanned: snap.scanned };
}

const jobsStore = createSnapshotStore<RadarJob>({ key: "radar:jobs:snapshot:v1", label: "jobs", build: buildJobs });

/** Every job of the current snapshot (the recruiters count open roles per company from it). */
export const radarJobsAll = (): Promise<RadarJob[]> => jobsStore.all();

/**
 * One slice of the snapshot. `wantVersion` pins a walk to one snapshot; when that version is gone
 * the answer is "stale_version" and the client starts again from offset 0.
 */
export async function getRadarSlice(offset: number, limit: number, wantVersion?: string): Promise<RadarBatch | "stale_version"> {
  const r = await jobsStore.slice(offset, limit, wantVersion);
  return r === "stale_version" ? r : sliceOf(r.meta, r.items, offset, limit);
}
