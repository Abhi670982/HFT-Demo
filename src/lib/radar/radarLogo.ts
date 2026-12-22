// Job Radar company logos: the domain a logo is fetched for, worked out ONCE when a snapshot is
// built (lib/radarJobsSnapshot.ts, lib/radarHrsSnapshot.ts), so the portal does no extra work per
// request. Pure functions, no I/O; tested by scripts/radar-jobs.test.mts and radar-hrs.test.mts.
//
// The UI turns logoDomain into a small favicon image and falls back to the coloured monogram when
// there is none, so a wrong guess is worse than no guess: every rule here leans towards "none".
//  - jobs: the apply link's registrable domain (careers.ey.com -> ey.com), unless the link is on a
//    job board, an aggregator or an applicant-tracking system, whose logo is not the employer's;
//  - recruiters: the domain of their work email, unless it is a personal mailbox.

/** Hosts whose logo is not the employer's: boards, aggregators, ATS. Matched on the domain or any subdomain. */
const NOT_EMPLOYER = [
  // job boards and aggregators
  "linkedin.com", "naukri.com", "indeed.com", "foundit.in", "monsterindia.com", "internshala.com", "wellfound.com",
  "glassdoor.com", "glassdoor.co.in", "adzuna.com", "adzuna.co.uk", "adzuna.in", "shine.com", "timesjobs.com",
  "instahyre.com", "cutshort.io", "hirist.tech", "hirist.com", "iimjobs.com", "apna.co", "workindia.in",
  "mycareersfuture.gov.sg", "jooble.org", "simplyhired.com", "ziprecruiter.com", "appcast.io",
  // applicant-tracking systems
  "greenhouse.io", "grnh.se", "lever.co", "myworkdayjobs.com", "myworkdaysite.com", "ashbyhq.com", "smartrecruiters.com",
  "icims.com", "workable.com", "bamboohr.com", "successfactors.com", "successfactors.eu", "sapsf.com", "sapsf.eu",
  "oraclecloud.com", "taleo.net", "darwinbox.in", "darwinbox.com", "keka.com", "zohorecruit.com", "zohorecruit.in",
  "freshteam.com", "jobvite.com", "recruitee.com", "breezy.hr", "teamtailor.com", "personio.de", "personio.com",
  "dayforcehcm.com", "peoplestrong.com", "ripplehire.com", "hirequotient.com", "superset.com", "turbohire.co",
  "eightfold.ai", "phenompeople.com", "jobs2web.com", "avature.net", "csod.com", "ultipro.com", "paylocity.com",
  "rippling.com", "pinpointhq.com", "recruiterbox.com", "applytojob.com", "jazzhr.com", "manatal.com",
];

/** Personal mailbox hosts: their domain says nothing about the recruiter's company. */
const PERSONAL_MAIL = [
  "gmail.com", "googlemail.com", "yahoo.com", "yahoo.co.in", "yahoo.in", "ymail.com", "rocketmail.com", "outlook.com",
  "outlook.in", "hotmail.com", "hotmail.co.in", "live.com", "live.in", "msn.com", "icloud.com", "me.com", "mac.com",
  "proton.me", "protonmail.com", "pm.me", "aol.com", "rediffmail.com", "rediff.com", "zoho.com", "zohomail.com",
  "zohomail.in", "gmx.com", "gmx.net", "mail.com", "yandex.com", "tutanota.com", "hey.com", "fastmail.com",
];

/** Second-level labels under which a registrable domain has three labels (tcs.co.in, abc.com.au). */
const SECOND_LEVEL = new Set(["co", "com", "net", "org", "gov", "ac", "edu", "res", "gen", "firm", "ind", "nic", "ltd", "plc"]);

const onList = (host: string, list: readonly string[]) => list.some((d) => host === d || host.endsWith(`.${d}`));

/** example.com from www.careers.example.com; example.co.in from jobs.example.co.in. "" when not a host name. */
export function registrableDomain(host: string): string {
  const h = host.trim().toLowerCase().replace(/\.$/, "");
  if (!/^[a-z0-9.-]+$/.test(h) || !h.includes(".") || /^\d+(\.\d+){3}$/.test(h)) return "";
  const parts = h.split(".").filter(Boolean);
  if (parts.length < 2 || parts.some((p) => p.length > 63 || p.startsWith("-") || p.endsWith("-"))) return "";
  const tld = parts[parts.length - 1];
  if (!/^[a-z]{2,24}$/.test(tld)) return "";
  const take = parts.length >= 3 && tld.length === 2 && SECOND_LEVEL.has(parts[parts.length - 2]) ? 3 : 2;
  return parts.slice(-take).join(".");
}

/** The employer's domain from an apply link, or undefined (boards, ATS, junk). */
export function jobLogoDomain(applyUrl: string | null | undefined): string | undefined {
  let u: URL;
  try {
    u = new URL(String(applyUrl ?? ""));
  } catch {
    return undefined;
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") return undefined;
  const host = u.hostname.toLowerCase();
  if (onList(host, NOT_EMPLOYER)) return undefined;
  const d = registrableDomain(host);
  return d && !onList(d, NOT_EMPLOYER) ? d : undefined;
}

/** The company domain from a work email, or undefined (personal mailboxes, junk). Read before masking. */
export function emailLogoDomain(email: string | null | undefined): string | undefined {
  const e = String(email ?? "").trim().toLowerCase();
  const at = e.lastIndexOf("@");
  if (at < 1) return undefined;
  const host = e.slice(at + 1);
  if (onList(host, PERSONAL_MAIL)) return undefined;
  const d = registrableDomain(host);
  return d && !onList(d, PERSONAL_MAIL) ? d : undefined;
}
