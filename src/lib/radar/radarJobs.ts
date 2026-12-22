// Job Radar: the snapshot's shape and its selection rules, as pure functions (no I/O, no Next).
// The loader (radarJobsSnapshot.ts) feeds radar_jobs rows in; the /api/radar/jobs route slices the
// result; the client (src/app/radar) imports the TYPES only. Tested offline by
// scripts/radar-jobs.test.mts.
//
// Rules:
//  - minimal payload: a job is { id, role, company, cityId, cityName, metro, lat, lng, workMode,
//    postedAt, applyUrl }. No description, salary or anything else;
//  - an employer only: recruiters, staffing firms and job boards are dropped (company.ts isAgency);
//  - https apply links only;
//  - the location goes through indiaCities.ts resolveJobLocation. Remote, foreign and unplaced
//    rows are COUNTED (offMapCount) and never stored;
//  - departments: every job gets a department from its title (jobDept: engineering, product &
//    design, sales & BD, finance, HR & operations, marketing & content, support & general). Each
//    city keeps its own newest-first list PER DEPARTMENT, and the city's share is filled round robin
//    over its departments, so engineering (most of the crawl) cannot crowd out the rest;
//  - caps: at most MAX_PER_CITY per city and MAX_TOTAL overall;
//  - order: round robin over the cities (largest first), and each city starts its department turn
//    at a different department, so the first slice already spreads over the map AND over
//    departments instead of being all Bengaluru engineering.
import { indiaCityById, resolveJobLocation } from "./indiaCities";
import { companyKey, httpsUrl, isAgency } from "./company";
import { jobLogoDomain } from "./radarLogo";

export const MAX_TOTAL = 1500;
export const MAX_PER_CITY = 90;
/** The most items one API slice returns: a full 1,500-item walk is 6 requests. */
export const SLICE_MAX = 250;
/** Items per stored Redis page (radarSnapshotStore.ts): one API slice (SLICE_MAX) is one page, so a
 *  slice costs one GET. */
export const STORE_PAGE_ITEMS = 250;

/** Department buckets, in the order a city takes its turns. */
export const RADAR_DEPTS = ["engineering", "product", "sales", "finance", "people", "marketing", "general"] as const;
export type RadarDept = (typeof RADAR_DEPTS)[number];
export const DEPT_LABEL: Record<RadarDept, string> = {
  engineering: "Engineering & Tech",
  product: "Product & Design",
  sales: "Sales & BD",
  finance: "Finance & Accounts",
  people: "HR & Operations",
  marketing: "Marketing & Content",
  general: "Support & General",
};

// First match wins, so the order settles mixed titles: "Sales Engineer" is sales, "HR Executive -
// Payroll" is people, "Product Marketing Manager" is marketing, "Technical Support Engineer" is
// support, "UI Developer" is engineering and "UI/UX Designer" is product.
const DEPT_RULES: [RadarDept, RegExp][] = [
  ["people", /\b(hr|hrbp|hrbps|human resources?|recruit\w*|talent acquisition|people (ops|operations|partner|team)|payroll|staffing)\b/],
  ["sales", /\b(sales|business development|bde|bdm|bdr|sdr|account executive|account manager|key accounts?|relationship manager|pre-?sales|channel (sales|partner)|territory manager|area sales)\b/],
  ["marketing", /\b(marketing|marketer|content|seo|sem|social media|brand|copy ?writer|copywriting|growth|communications?|public relations|campaigns?|editor|writer)\b/],
  ["finance", /\b(financ\w*|accounts?|accountant|accounting|audit\w*|tax(ation)?|treasury|chartered accountant|controller|billing|credit|fp&a|invest\w*|banking|actuar\w*|underwrit\w*)\b/],
  ["product", /\b(product (manager|owner|lead|head|analyst|management|director|specialist)|head of product|scrum master|program manager)\b/],
  ["general", /\b(customer (support|success|service|care|experience)|technical support|tech support|help ?desk|service desk|support (executive|associate|specialist|analyst|engineer|agent)|call cent(er|re)|bpo|voice process)\b/],
  ["engineering", /\b(engineer\w*|developer|development|software|sde|devops|sre|data|machine learning|ml|ai|qa|test(er|ing)|architect|programmer|full ?stack|front ?end|back ?end|cloud|security|cyber|network|sysadmin|system administrator|tech lead|android|ios|java|python|react|node(js)?|salesforce|sap|scientist|analytics|it)\b/],
  ["product", /\b(design\w*|ux|ui|user experience|graphic|visual|creative|illustrat\w*|animator|motion|video editor)\b/],
  ["people", /\b(operations?|ops|admin\w*|office manager|supply chain|logistics|procurement|purchase|warehouse|facilit(y|ies)|executive assistant|back office|legal|compliance)\b/],
];

/** The department a job title belongs to ("general" when nothing matches). */
export function jobDept(title: string | null | undefined): RadarDept {
  const t = ` ${(title ?? "").toLowerCase().replace(/[^a-z0-9&+.#\s/-]+/g, " ").replace(/[/,|()]+/g, " ")} `;
  for (const [dept, re] of DEPT_RULES) if (re.test(t)) return dept;
  return "general";
}

/** The only radar_jobs columns the snapshot reads. */
export const RADAR_COLUMNS = "id,company,company_norm,title,location,primary_url,posted,last_seen,work_mode";

export type RadarRow = {
  id: string;
  company: string | null;
  company_norm: string | null;
  title: string | null;
  location: string | null;
  primary_url: string | null;
  posted: string | null;
  last_seen: string | null;
  work_mode: string | null;
};

export type RadarWorkMode = "remote" | "hybrid" | "onsite";

export type RadarJob = {
  id: string;
  role: string;
  company: string;
  cityId: string;
  cityName: string;
  metro: string | null;
  lat: number;
  lng: number;
  workMode: RadarWorkMode | null;
  postedAt: string | null; // YYYY-MM-DD
  applyUrl: string;
  /** The employer's domain for its logo (radarLogo.ts); absent for boards / ATS links. */
  logoDomain?: string;
  /** The job's department bucket (jobDept, from the title). */
  dept: RadarDept;
};

/** A city on the snapshot: its centre and how many jobs the snapshot holds there. */
export type RadarCity = { id: string; name: string; lat: number; lng: number; count: number };

export type RadarSnapshot = {
  version: string;
  builtAt: string; // ISO
  jobs: RadarJob[];
  cities: RadarCity[]; // count desc
  offMapCount: number;
  scanned: number; // rows read from radar_jobs to build it
};

/** What /api/radar/jobs returns for one slice. `cities` only on the first slice (offset 0). */
export type RadarBatch = {
  jobs: RadarJob[];
  offset: number;
  limit: number;
  nextOffset: number;
  hasMore: boolean;
  totalMapped: number;
  offMapCount: number;
  cityCounts: Record<string, number>;
  cities?: RadarCity[];
  snapshotVersion: string;
  builtAt: string;
};

const dateOnly = (s: string | null): string | null => {
  if (!s) return null;
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(s);
  return m ? m[1] : null;
};

const clean = (s: string | null, max: number): string => (s ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/**
 * One radar_jobs row as a radar job, by the rules above: null when it is never shown (no title or
 * company, not an https link, a recruiter / staffing firm / job board), "off_map" when it has no Indian
 * city (counted, never pinned). The shared snapshot uses it.
 */
export function toRadarJob(r: RadarRow): RadarJob | "off_map" | null {
  if (!r?.id) return null;
  const role = clean(r.title, 140);
  const company = clean(r.company, 80);
  const applyUrl = httpsUrl(r.primary_url);
  if (!role || !company || !applyUrl || isAgency(companyKey(r.company, r.company_norm))) return null;
  const loc = resolveJobLocation(r.location, r.id);
  if (loc.kind === "off_map") return "off_map";
  const stated = r.work_mode === "remote" || r.work_mode === "hybrid" || r.work_mode === "onsite" ? r.work_mode : null;
  const job: RadarJob = {
    id: r.id,
    role,
    company,
    cityId: loc.cityId,
    cityName: loc.city.name,
    metro: loc.city.metro ?? null,
    lat: loc.lat,
    lng: loc.lng,
    workMode: stated ?? loc.workMode,
    postedAt: dateOnly(r.posted) ?? dateOnly(r.last_seen),
    applyUrl,
    dept: jobDept(role),
  };
  const logo = jobLogoDomain(applyUrl);
  if (logo) job.logoDomain = logo;
  return job;
}

/**
 * Accumulates rows (in any order, any number of calls) and produces the capped snapshot. Keeps at
 * most MAX_PER_CITY per (city, department) at any time, so memory stays bounded (cities x 7 x 90)
 * however many rows are scanned.
 */
export class RadarSelector {
  private byCity = new Map<string, Map<RadarDept, RadarJob[]>>();
  private seen = new Set<string>();
  private offMap = 0;
  scanned = 0;

  add(rows: RadarRow[]): void {
    for (const r of rows) {
      this.scanned++;
      if (!r?.id || this.seen.has(r.id)) continue;
      this.seen.add(r.id);
      const job = toRadarJob(r);
      if (!job) continue;
      if (job === "off_map") {
        this.offMap++;
        continue;
      }
      const depts = this.byCity.get(job.cityId) ?? new Map<RadarDept, RadarJob[]>();
      const list = depts.get(job.dept) ?? [];
      list.push(job);
      if (list.length > MAX_PER_CITY) {
        list.sort(newestFirst);
        list.length = MAX_PER_CITY;
      }
      depts.set(job.dept, list);
      this.byCity.set(job.cityId, depts);
    }
  }

  /** The capped, round-robin-ordered snapshot. */
  build(version: string, builtAt: string): RadarSnapshot {
    // Largest city first; its departments' order is rotated by the city's rank so the first round
    // over the cities is not one department everywhere.
    const cityLists = [...this.byCity.entries()]
      .map(([cityId, depts]) => ({ cityId, depts, n: [...depts.values()].reduce((s, l) => s + l.length, 0) }))
      .sort((a, b) => b.n - a.n || a.cityId.localeCompare(b.cityId));
    const lists = cityLists.map(({ depts }, rank) => cityShare(depts, rank));
    const jobs: RadarJob[] = [];
    for (let round = 0; jobs.length < MAX_TOTAL; round++) {
      let any = false;
      for (const l of lists) {
        if (round < l.length) {
          any = true;
          jobs.push(l[round]);
          if (jobs.length >= MAX_TOTAL) break;
        }
      }
      if (!any) break;
    }
    return { version, builtAt, jobs, cities: citiesOf(jobs), offMapCount: this.offMap, scanned: this.scanned };
  }
}

/** One city's share (<= MAX_PER_CITY): round robin over its departments, newest first in each. */
function cityShare(depts: Map<RadarDept, RadarJob[]>, rank: number): RadarJob[] {
  const order = RADAR_DEPTS.map((_, i) => RADAR_DEPTS[(i + rank) % RADAR_DEPTS.length]);
  const lists = order.map((d) => [...(depts.get(d) ?? [])].sort(newestFirst)).filter((l) => l.length);
  const out: RadarJob[] = [];
  for (let round = 0; out.length < MAX_PER_CITY; round++) {
    let any = false;
    for (const l of lists) {
      if (round < l.length) {
        any = true;
        out.push(l[round]);
        if (out.length >= MAX_PER_CITY) break;
      }
    }
    if (!any) break;
  }
  return out;
}

export function newestFirst(a: RadarJob, b: RadarJob): number {
  const pa = a.postedAt ?? "", pb = b.postedAt ?? "";
  return pa < pb ? 1 : pa > pb ? -1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function citiesOf(jobs: RadarJob[]): RadarCity[] {
  const m = new Map<string, RadarCity>();
  for (const j of jobs) {
    const c = m.get(j.cityId);
    if (c) c.count++;
    else {
      // The city centre, not a jittered pin.
      const city = indiaCityById(j.cityId);
      m.set(j.cityId, { id: j.cityId, name: j.cityName, lat: city?.lat ?? j.lat, lng: city?.lng ?? j.lng, count: 1 });
    }
  }
  return [...m.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
}

/** cityId -> count, from the snapshot's city list. */
export const cityCountsOf = (cities: RadarCity[]): Record<string, number> =>
  Object.fromEntries(cities.map((c) => [c.id, c.count]));

/** Clamp the client's ?offset=&limit= to the snapshot. */
export function parseSlice(offsetRaw: string | null, limitRaw: string | null): { offset: number; limit: number } {
  const o = Number.parseInt(offsetRaw ?? "0", 10);
  const l = Number.parseInt(limitRaw ?? String(SLICE_MAX), 10);
  return {
    offset: Number.isFinite(o) && o > 0 ? Math.min(o, MAX_TOTAL) : 0,
    limit: Number.isFinite(l) && l > 0 ? Math.min(l, SLICE_MAX) : SLICE_MAX,
  };
}

/** The summary every slice carries (jobs and recruiters alike). `cities` only on the first slice. */
export type RadarPageSummary = Omit<RadarBatch, "jobs">;

export function pageSummary(
  meta: { version: string; builtAt: string; total: number; offMapCount: number; cities: RadarCity[] },
  count: number,
  offset: number,
  limit: number,
): RadarPageSummary {
  const nextOffset = Math.min(offset + count, meta.total);
  return {
    offset,
    limit,
    nextOffset,
    hasMore: count > 0 && nextOffset < meta.total,
    totalMapped: meta.total,
    offMapCount: meta.offMapCount,
    cityCounts: cityCountsOf(meta.cities),
    ...(offset === 0 ? { cities: meta.cities } : {}),
    snapshotVersion: meta.version,
    builtAt: meta.builtAt,
  };
}

/** One slice of the jobs snapshot. */
export function sliceOf(
  meta: { version: string; builtAt: string; total: number; offMapCount: number; cities: RadarCity[] },
  jobs: RadarJob[],
  offset: number,
  limit: number,
): RadarBatch {
  return { jobs, ...pageSummary(meta, jobs.length, offset, limit) };
}
