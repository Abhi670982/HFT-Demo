import "server-only";
// Job Radar recruiters (HRs): ONE shared snapshot for every visitor (radar:hrs:snapshot:v1;
// 1,500 / 80 per city), like the jobs. SERVER ONLY.
//
// What it holds: at most 1,500 recruiters, at most 80 per city, round robin over the cities
// (radarHrs.ts rules), from radar_hrs (recruiters only, so no function filter): not a staffing
// agency, a usable email (found / verified / linkedin_about), and nothing on the global suppression
// list (contactSuppression.ts: email, domain or LinkedIn). Emails are MASKED in the snapshot.
//
// Cost: built by one instance at a time and cached in Redis with the jobs' rules
// (radarSnapshotStore.ts: NX lock, 07:30 IST / 12 h freshness, served stale while rebuilding).
// A build reads pages of 100 by keyset, in two phases:
//   1. recruiters with LinkedIn activity, newest first (last_activity_date desc, profile_id desc);
//   2. the rest, in primary-key order.
// Each page is followed by the suppression lookups for its rows. At most SCAN_MAX_PAGES pages in all.
//
// The suppression list is checked when the snapshot is built and AGAIN on every reveal. A contact
// suppressed after a build can sit in the snapshot (masked, unrevealable) until the next build.
//
// Reveal: one address at a time, only for a recruiter in the current snapshot, re-checked against
// radar_hrs and contact_suppression at that moment, recorded in radar_hr_reveal (fails closed: no
// audit row, no address). The per-visitor daily cap is enforced by the route (Redis counter).
import type { SupabaseClient } from "@supabase/supabase-js";
import { companyKey } from "./company";
import { suppressedSets } from "./contactSuppression";
import { pgQuote as q, radarDb } from "./db";
import { pageSummary } from "./radarJobs";
import {
  HR_POOL_COLUMNS, HrSelector, USABLE_EMAIL_STATUS, isSuppressed, normEmail, suppressionKeys,
  type HrPoolRow, type RadarHr, type RadarHrBatch,
} from "./radarHrs";
import { radarJobsAll } from "./radarJobsSnapshot";
import { createSnapshotStore, type Built } from "./radarSnapshotStore";
import { radarHash, redis } from "./redis";

const SCAN_PAGE = 100;
const SCAN_MAX_PAGES = 130;
// A cold request may first build the jobs snapshot (<= 20 s).
const BUILD_BUDGET_MS = 24_000;

export const REVEALS_PER_DAY = 20;

/** Open roles per company on the jobs snapshot (0 when the snapshot cannot be read). */
async function openRolesCounter(): Promise<(company: string, norm: string | null) => number> {
  const counts = new Map<string, number>();
  try {
    for (const j of await radarJobsAll()) {
      const k = companyKey(j.company);
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
  } catch (e) {
    console.error("[job-radar] open-roles count skipped:", e instanceof Error ? e.message : e);
  }
  return (company, norm) => counts.get(companyKey(company, norm)) ?? 0;
}

/** The recruiter filter both phases share. */
function recruiters(sb: SupabaseClient) {
  return sb
    .from("radar_hrs")
    .select(HR_POOL_COLUMNS)
    .not("is_staffing_agency", "is", true)
    .in("email_status", [...USABLE_EMAIL_STATUS]);
}

async function buildHrs(): Promise<Built<RadarHr>> {
  const sb = radarDb();
  const t0 = Date.now();
  const openRoles = await openRolesCounter();
  const sel = new HrSelector();
  const take = async (rows: HrPoolRow[]) => {
    const keys = rows.map(suppressionKeys);
    const sets = await suppressedSets(sb, { emails: keys.map((k) => k.email), domains: keys.map((k) => k.domain), linkedin: keys.map((k) => k.linkedin) });
    sel.add(rows, sets, openRoles);
  };
  const outOfBudget = (pages: number) => pages >= SCAN_MAX_PAGES || Date.now() - t0 > BUILD_BUDGET_MS || sel.saturated;
  let pages = 0;

  // Phase 1: recent LinkedIn activity, newest first (keyset on last_activity_date, profile_id).
  let cur: { d: string; id: string } | null = null;
  while (!outOfBudget(pages)) {
    pages++;
    let query = recruiters(sb).not("last_activity_date", "is", null);
    if (cur) query = query.lte("last_activity_date", cur.d).or(`last_activity_date.lt.${q(cur.d)},and(last_activity_date.eq.${q(cur.d)},profile_id.lt.${q(cur.id)})`);
    const { data, error } = await query.order("last_activity_date", { ascending: false }).order("profile_id", { ascending: false }).limit(SCAN_PAGE);
    if (error) throw new Error(`radar_hrs read failed: ${error.message}`);
    const rows = (data ?? []) as unknown as HrPoolRow[];
    await take(rows);
    const last = rows[rows.length - 1];
    if (rows.length < SCAN_PAGE || !last?.last_activity_date) break;
    cur = { d: last.last_activity_date, id: last.profile_id };
  }

  // Phase 2: everyone else, by primary key.
  let after: string | null = null;
  while (!outOfBudget(pages)) {
    pages++;
    let query = recruiters(sb).is("last_activity_date", null);
    if (after) query = query.gt("profile_id", after);
    const { data, error } = await query.order("profile_id", { ascending: true }).limit(SCAN_PAGE);
    if (error) throw new Error(`radar_hrs read failed: ${error.message}`);
    const rows = (data ?? []) as unknown as HrPoolRow[];
    await take(rows);
    if (rows.length < SCAN_PAGE) break;
    after = rows[rows.length - 1].profile_id;
  }

  const b = sel.build();
  console.info(JSON.stringify({ m: "job_radar", ev: "hrs_scan", pages, suppressed: b.suppressedCount, kept: b.items.length, ms: Date.now() - t0 }));
  return { items: b.items, offMapCount: b.offMapCount, cities: b.cities, scanned: b.scanned };
}

const hrsStore = createSnapshotStore<RadarHr>({ key: "radar:hrs:snapshot:v1", label: "hrs", build: buildHrs });

/** One slice of the shared snapshot (masked emails). */
export async function getRadarHrSlice(offset: number, limit: number, wantVersion?: string): Promise<RadarHrBatch | "stale_version"> {
  const r = await hrsStore.slice(offset, limit, wantVersion);
  return r === "stale_version" ? r : { hrs: r.items, ...pageSummary(r.meta, r.items.length, offset, limit) };
}

// ---------- reveal ----------

/** A keyed hash of the visitor's session subject: Redis keys and audit rows never carry it raw. */
export const radarScope = (sub: string): string => radarHash(`hrs|${sub}`, 24);

/** The India date (YYYY-MM-DD) the daily reveal cap counts in. */
export const istDay = (now = Date.now()) => new Date(now + 5.5 * 3_600_000).toISOString().slice(0, 10);

/**
 * Count one reveal attempt for today and say whether it is within the cap. Redis when available;
 * otherwise today's audit rows (radar_hr_reveal, indexed by user and time).
 */
export async function takeRevealQuota(sub: string): Promise<{ ok: boolean; used: number }> {
  const scope = radarScope(sub);
  const k = `radar:reveal:v1:${scope}:${istDay()}`;
  const r = await redis([["INCR", k], ["EXPIRE", k, 2 * 86_400]]);
  if (r && r[0] != null) {
    const used = Number(r[0]);
    return { ok: used <= REVEALS_PER_DAY, used };
  }
  const since = new Date(Date.parse(`${istDay()}T00:00:00+05:30`)).toISOString();
  const { count, error } = await radarDb().from("radar_hr_reveal").select("id", { count: "exact", head: true }).eq("user_id", scope).gte("revealed_at", since);
  if (error) throw new Error(`reveal count failed: ${error.message}`);
  const used = (count ?? 0) + 1;
  return { ok: used <= REVEALS_PER_DAY, used };
}

export type RevealResult = { email: string } | "not_found" | "suppressed" | "no_email";

/** One recruiter's address, for a recruiter in the current shared snapshot. Re-checked and audited. */
export async function revealHrEmail(sub: string, hrId: string): Promise<RevealResult> {
  const all = await hrsStore.all();
  if (!all.some((h) => h.id === hrId)) return "not_found";
  const sb = radarDb();
  const { data, error } = await sb.from("radar_hrs").select("email,email_status,linkedin_url").eq("profile_id", hrId).maybeSingle();
  if (error) throw new Error(`radar_hrs read failed: ${error.message}`);
  const row = data as Pick<HrPoolRow, "email" | "email_status" | "linkedin_url"> | null;
  if (!row) return "not_found";
  const email = normEmail(row.email);
  if (!email) return "no_email";
  const k = suppressionKeys(row);
  const sets = await suppressedSets(sb, { emails: [k.email], domains: [k.domain], linkedin: [k.linkedin] });
  if (isSuppressed(row, sets)) return "suppressed";
  const { error: auditErr } = await sb.from("radar_hr_reveal").insert({ user_id: radarScope(sub), profile_id: hrId });
  if (auditErr) throw new Error(`reveal audit failed: ${auditErr.message}`);
  return { email };
}
