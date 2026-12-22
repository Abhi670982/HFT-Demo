// Job Radar, client side: view helpers for the real jobs (lib/radar/radarJobs.ts types; the data
// comes from GET /api/radar/jobs, which reads the shared snapshot, never the database). Recruiters
// (lib/radar/radarHrs.ts) come from GET /api/radar/hrs: the shared recruiter snapshot, suppressed
// contacts removed, emails masked until revealed.
import type { RadarBatch, RadarCity, RadarJob, RadarWorkMode } from "@/lib/radar/radarJobs";
import type { RadarHr, RadarHrsResponse } from "@/lib/radar/radarHrs";

export type { RadarBatch, RadarCity, RadarJob, RadarWorkMode, RadarHr, RadarHrsResponse };

/** One thing on the radar. `key` is unique across both kinds (ids of a job and a recruiter may clash).
 *  `mine`: reserved for a per-visitor overlay (a later phase); unset today. */
export type JobItem = RadarJob & { kind: "job"; key: string; mine?: boolean };
export type HrItem = RadarHr & { kind: "hr"; key: string; mine?: boolean };
export type RadarItem = JobItem | HrItem;
export type EntityFilter = "all" | "job" | "hr";

export const jobItem = (j: RadarJob, mine = false): JobItem => ({ ...j, kind: "job", key: `job:${j.id}`, ...(mine ? { mine } : {}) });
export const hrItem = (h: RadarHr, mine = false): HrItem => ({ ...h, kind: "hr", key: `hr:${h.id}`, ...(mine ? { mine } : {}) });

/**
 * The feed order: the client's own overlay items first (in overlay order), then the shared items they
 * do not already hold. Duplicates by key are dropped, so a job in both lists shows once, as "For you".
 * Pure, and kept here (not in lib/radarMatch) so the page bundle never pulls in the city table.
 */
export function mergeMineFirst<T extends { key: string }>(mine: readonly T[], shared: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const x of [...mine, ...shared]) {
    if (seen.has(x.key)) continue;
    seen.add(x.key);
    out.push(x);
  }
  return out;
}

export const initialsOf = (name: string) =>
  name.split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0] ?? "").join("").toUpperCase() || "?";

export type ModeFilter = "ALL" | RadarWorkMode;
export const MODE_LABEL: Record<RadarWorkMode, string> = { hybrid: "Hybrid", remote: "Remote", onsite: "On-site" };
export const OFF_MAP_LABEL = "Remote / Off-Map";

/** Two-letter badge and a stable hue from the company name (never a brand colour). */
export function companyBadge(company: string): { short: string; hue: number } {
  const words = company.replace(/[^\p{L}\p{N} ]+/gu, " ").trim().split(/\s+/).filter(Boolean);
  const short = ((words[0]?.[0] ?? "?") + (words[1]?.[0] ?? words[0]?.[1] ?? "")).toUpperCase();
  let h = 0;
  for (let i = 0; i < company.length; i++) h = (h * 31 + company.charCodeAt(i)) >>> 0;
  return { short, hue: h % 360 };
}

/** "Today", "3d ago", "12 Dec". */
export function postedLabel(date: string | null, now = Date.now()): string | null {
  if (!date) return null;
  const t = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(t)) return null;
  const days = Math.floor((now - t) / 86_400_000);
  if (days <= 0) return "Today";
  if (days < 7) return `${days}d ago`;
  return new Date(t).toLocaleDateString("en-IN", { day: "numeric", month: "short", timeZone: "UTC" });
}

export const jobLabel = (j: RadarJob) => `${j.role} at ${j.company}`;
export const hrLabel = (h: RadarHr) => `${h.name}${h.title ? `, ${h.title}` : ""} at ${h.company}`;
export const itemLabel = (it: RadarItem) => (it.kind === "job" ? jobLabel(it) : hrLabel(it));

/** Revealed addresses (hrId -> email) and which reveals are in flight, owned by RadarShell. */
export type RevealState = {
  emails: Readonly<Record<string, string>>;
  pending: ReadonlySet<string>;
  reveal: (hrId: string) => void;
  copy: (email: string) => void;
};
