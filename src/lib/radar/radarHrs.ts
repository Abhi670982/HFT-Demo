// Job Radar recruiters (HRs): payload, masking, caps and the selection, as pure functions (no I/O).
// The loader (radarHrsSnapshot.ts) feeds radar_hrs recruiter rows in, in signal order (recent
// LinkedIn activity first), with the global suppression sets for each page; the result is ONE
// snapshot shared by every radar client, like the jobs. The client imports the TYPES only. Tested
// offline by scripts/radar-hrs.test.mts.
//
// Rules:
//  - never a suppressed contact: the row's email_status says bounced / invalid, or contact_suppression
//    lists the email, its domain or the LinkedIn profile (contactSuppression.ts);
//  - never a raw email in the snapshot: `maskedEmail` only. The address itself is returned one at a
//    time by the reveal endpoint, rate limited and audited;
//  - caps: MAX_HRS in all, MAX_HRS_PER_CITY per city, kept in arrival (signal) order;
//  - order: round robin over the cities (largest first), so the first 50-recruiter slice already
//    spreads over the map;
//  - location through indiaCities.ts with the same deterministic jitter as jobs; a recruiter with
//    no Indian city is counted (offMapCount), not pinned. Staffing agencies are left out.
import { indiaCityById, resolveJobLocation } from "./indiaCities";
import { emailLogoDomain } from "./radarLogo";
import type { RadarCity, RadarPageSummary } from "./radarJobs";

export const MAX_HRS = 1500;
export const MAX_HRS_PER_CITY = 80;

/** An allow-list check: unset/"" -> false; "*" -> true; else a comma list (trimmed) that contains id. */
export function listOn(id: string, list: string | undefined): boolean {
  const v = (list || "").trim();
  if (!v) return false;
  return v === "*" || v.split(",").map((s) => s.trim()).filter(Boolean).includes(id);
}

export type RadarHr = {
  id: string;
  name: string;
  title: string;
  company: string;
  cityId: string;
  cityName: string;
  lat: number;
  lng: number;
  maskedEmail: string | null;
  openRolesCount: number;
  /** Always a working LinkedIn URL: the profile when we hold a real vanity slug, else a people search. */
  linkedinUrl: string;
  linkedinKind: "profile" | "search";
  /** The company domain for its logo, from the work email (radarLogo.ts); absent for personal mailboxes. */
  logoDomain?: string;
};

/** One slice of the recruiter snapshot: the same summary as a jobs slice, with `hrs`. */
export type RadarHrBatch = RadarPageSummary & { hrs: RadarHr[] };

/** What GET /api/radar/hrs returns. `enabled:false` = the HR layer is off. */
export type RadarHrsResponse = { enabled: false } | ({ enabled: true } & RadarHrBatch);

/** The radar_hrs columns the loader reads (last_activity_date is the keyset cursor). */
export const HR_POOL_COLUMNS = "profile_id,full_name,title,company_name,company_name_norm,location,email,email_status,linkedin_url,is_staffing_agency,last_activity_date";

/** radar_hrs.email_status values a recruiter must have to be on the radar (an address to reveal). */
export const USABLE_EMAIL_STATUS = ["found", "verified", "linkedin_about"] as const;

export type HrPoolRow = {
  profile_id: string;
  full_name: string | null;
  title: string | null;
  company_name: string | null;
  company_name_norm: string | null;
  location: string | null;
  email: string | null;
  email_status: string | null;
  linkedin_url: string | null;
  is_staffing_agency: boolean | null;
  last_activity_date?: string | null;
};

/** radar_hrs.email_status values that mean "never use this address". */
export const BAD_EMAIL_STATUS = new Set(["bounced", "invalid-rejected"]);

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Trimmed lower-case address, or "" when it is not one. */
export function normEmail(raw: string | null | undefined): string {
  const e = String(raw ?? "").trim().toLowerCase();
  return EMAIL_RE.test(e) ? e : "";
}

export const emailDomain = (email: string): string => email.slice(email.lastIndexOf("@") + 1);

/** "a***@acme.com". The local part never shows more than its first character. */
export function maskEmail(raw: string | null | undefined): string | null {
  const e = normEmail(raw);
  if (!e) return null;
  return `${e[0]}***@${emailDomain(e)}`;
}

/** Lower-case decoded /in/<slug> of a LinkedIn profile URL, or "". */
export function linkedinSlug(raw: string | null | undefined): string {
  let u = String(raw ?? "").trim();
  if (!u) return "";
  if (!/^[a-z]+:\/\//i.test(u)) u = `https://${u}`;
  let p: URL;
  try {
    p = new URL(u);
  } catch {
    return "";
  }
  const host = p.hostname.toLowerCase();
  if (host !== "linkedin.com" && !host.endsWith(".linkedin.com")) return "";
  const seg = p.pathname.split("/").filter(Boolean);
  if (seg.length < 2 || seg[0].toLowerCase() !== "in") return "";
  let s = seg[1];
  try {
    s = decodeURIComponent(s);
  } catch {
    /* keep it encoded */
  }
  return s.trim().toLowerCase();
}

/**
 * The public vanity slug of a LinkedIn /in/ URL, case kept, or "" when there is none we can link to.
 * Not a vanity slug (and never linked): Sales Navigator member tokens (/in/ACwAAA..., which open only
 * for some signed-in viewers and 404 otherwise; most recruiter rows hold these),
 * /pub/, /sales/, /company/, placeholders, and anything that is not linkedin.com.
 */
export function linkedinVanity(raw: string | null | undefined): string {
  let u = String(raw ?? "").trim();
  if (!u) return "";
  if (!/^[a-z]+:\/\//i.test(u)) u = `https://${u}`;
  let p: URL;
  try {
    p = new URL(u);
  } catch {
    return "";
  }
  const host = p.hostname.toLowerCase();
  if (host !== "linkedin.com" && !host.endsWith(".linkedin.com")) return "";
  const seg = p.pathname.split("/").filter(Boolean);
  if (seg.length < 2 || seg[0].toLowerCase() !== "in") return "";
  let s = seg[1];
  try {
    s = decodeURIComponent(s);
  } catch {
    return "";
  }
  s = s.trim();
  if (/^AC[A-Za-z0-9_-]{20,}$/.test(s)) return ""; // a member token, not a public URL
  if (!/^[\p{L}\p{N}][\p{L}\p{N}-]{1,98}[\p{L}\p{N}]$/u.test(s)) return "";
  if (/^(null|none|undefined|unknown|unavailable|n-?a|private|profile|me)$/i.test(s)) return "";
  return s;
}

/** https://www.linkedin.com/in/<vanity>, or null: the only profile form a LinkedIn link leaves the server in. */
export function linkedinHref(raw: string | null | undefined): string | null {
  const s = linkedinVanity(raw);
  return s ? `https://www.linkedin.com/in/${encodeURIComponent(s)}` : null;
}

/** First-name token for matching a slug to its person (ASCII letters, lower case). */
const firstToken = (name: string) =>
  name.normalize("NFKD").toLowerCase().replace(/[^a-z\s.]/g, "").split(/[\s.]+/).find((t) => t.length >= 3 && !/^(mr|mrs|ms|dr|prof)$/.test(t)) ?? "";

/**
 * The link the "in" button opens, never a 404: the recruiter's profile when the row holds a real
 * vanity slug (linkedin_url, or an enrichment source when that slug carries their first name), else
 * a LinkedIn people search for "<name> <company>".
 */
export function linkedinLink(r: Pick<HrPoolRow, "linkedin_url"> & { enrichment_source_url?: string | null }, name: string, company: string): { url: string; kind: "profile" | "search" } {
  const own = linkedinHref(r.linkedin_url);
  if (own) return { url: own, kind: "profile" };
  const first = firstToken(name);
  const enriched = linkedinVanity(r.enrichment_source_url);
  if (enriched && first && enriched.toLowerCase().includes(first)) return { url: `https://www.linkedin.com/in/${encodeURIComponent(enriched)}`, kind: "profile" };
  return { url: `https://www.linkedin.com/search/results/people/?keywords=${encodeURIComponent(`${name} ${company}`)}`, kind: "search" };
}

/** The suppression keys of one row: what contact_suppression is asked about. */
export function suppressionKeys(r: Pick<HrPoolRow, "email" | "linkedin_url">): { email: string; domain: string; linkedin: string } {
  const email = normEmail(r.email);
  return { email, domain: email ? emailDomain(email) : "", linkedin: linkedinSlug(r.linkedin_url) };
}

export type SuppressedSets = { emails: ReadonlySet<string>; domains: ReadonlySet<string>; linkedin: ReadonlySet<string> };

export function isSuppressed(r: Pick<HrPoolRow, "email" | "email_status" | "linkedin_url">, s: SuppressedSets): boolean {
  if (r.email_status && BAD_EMAIL_STATUS.has(r.email_status)) return true;
  const k = suppressionKeys(r);
  return (!!k.email && s.emails.has(k.email)) || (!!k.domain && s.domains.has(k.domain)) || (!!k.linkedin && s.linkedin.has(k.linkedin));
}

const clean = (s: string | null, max: number): string => (s ?? "").replace(/\s+/g, " ").trim().slice(0, max);

/**
 * One radar_hrs row as a radar recruiter, by the rules above: null when it is never shown (a staffing
 * agency, no name or company), "suppressed" (bounced / invalid / on the global list), "off_map" (no
 * Indian city). The email is masked. The shared snapshot uses it.
 */
export function toRadarHr(
  r: HrPoolRow,
  suppressed: SuppressedSets,
  openRoles: (company: string, companyNorm: string | null) => number,
): RadarHr | "suppressed" | "off_map" | null {
  if (!r?.profile_id || r.is_staffing_agency) return null;
  if (isSuppressed(r, suppressed)) return "suppressed";
  const name = clean(r.full_name, 80);
  const company = clean(r.company_name, 80);
  if (!name || !company) return null;
  const loc = resolveJobLocation(r.location, r.profile_id);
  if (loc.kind === "off_map") return "off_map";
  return {
    id: r.profile_id,
    name,
    title: clean(r.title, 100),
    company,
    cityId: loc.cityId,
    cityName: loc.city.name,
    lat: loc.lat,
    lng: loc.lng,
    maskedEmail: maskEmail(r.email),
    openRolesCount: openRoles(company, r.company_name_norm),
    ...((l) => ({ linkedinUrl: l.url, linkedinKind: l.kind }))(linkedinLink(r, name, company)),
    ...((d) => (d ? { logoDomain: d } : {}))(emailLogoDomain(r.email)),
  };
}

/**
 * Accumulates recruiter rows (in signal order, any number of calls) into per-city lists of at most
 * MAX_HRS_PER_CITY, then builds the round-robin snapshot of at most MAX_HRS.
 */
export class HrSelector {
  private byCity = new Map<string, RadarHr[]>();
  private seen = new Set<string>();
  offMapCount = 0;
  suppressedCount = 0;
  scanned = 0;

  /** `openRoles(company, companyNorm)` from the jobs snapshot. */
  add(rows: HrPoolRow[], suppressed: SuppressedSets, openRoles: (company: string, companyNorm: string | null) => number): void {
    for (const r of rows) {
      this.scanned++;
      if (!r?.profile_id || this.seen.has(r.profile_id)) continue;
      this.seen.add(r.profile_id);
      const hr = toRadarHr(r, suppressed, openRoles);
      if (hr === "suppressed") this.suppressedCount++;
      else if (hr === "off_map") this.offMapCount++;
      if (!hr || typeof hr === "string") continue;
      const list = this.byCity.get(hr.cityId) ?? [];
      if (list.length >= MAX_HRS_PER_CITY) continue;
      list.push(hr);
      this.byCity.set(hr.cityId, list);
    }
  }

  /** Every city list is full or there are enough recruiters for the cap: more rows change nothing much. */
  get saturated(): boolean {
    let n = 0;
    for (const l of this.byCity.values()) n += l.length;
    return n >= MAX_HRS * 2;
  }

  build(): { items: RadarHr[]; cities: RadarCity[]; offMapCount: number; suppressedCount: number; scanned: number } {
    const lists = [...this.byCity.values()].sort((a, b) => b.length - a.length || a[0].cityId.localeCompare(b[0].cityId));
    const items: RadarHr[] = [];
    for (let round = 0; items.length < MAX_HRS; round++) {
      let any = false;
      for (const l of lists) {
        if (round < l.length) {
          any = true;
          items.push(l[round]);
          if (items.length >= MAX_HRS) break;
        }
      }
      if (!any) break;
    }
    const counts = new Map<string, RadarCity>();
    for (const h of items) {
      const c = counts.get(h.cityId);
      if (c) c.count++;
      else {
        const city = indiaCityById(h.cityId);
        counts.set(h.cityId, { id: h.cityId, name: h.cityName, lat: city?.lat ?? h.lat, lng: city?.lng ?? h.lng, count: 1 });
      }
    }
    const cities = [...counts.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
    return { items, cities, offMapCount: this.offMapCount, suppressedCount: this.suppressedCount, scanned: this.scanned };
  }
}
