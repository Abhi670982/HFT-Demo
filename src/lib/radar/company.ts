// Job Radar: company-name helpers, vendored from the HFT console's lib/publicTopJobs/aggregate.ts
// (commit d1c1a91). Pure functions, no I/O. Kept byte-for-byte in behaviour so a snapshot built
// here groups and filters employers exactly as the console did.

// --- company names --------------------------------------------------------------------------

// Suffixes that never tell two employers apart ("Amazon.com" -> amazon com -> amazon).
const SUFFIX = /\s+(com|in|india|private|pvt|limited|ltd|llp|llc|inc|corp|corporation|plc|co|gmbh|sa|ag|bv|group)$/;

// Same employer, different spellings seen on the board. Key -> canonical key.
const ALIASES: Record<string, string> = {
  jpmc: "jpmorgan chase",
  jpmorganchase: "jpmorgan chase",
  "jp morgan chase": "jpmorgan chase",
  "jpmorgan chase and": "jpmorgan chase",
  "jp morgan": "jpmorgan chase",
  jpmorgan: "jpmorgan chase",
  "pricewaterhousecoopers": "pwc",
  "amazon development centre": "amazon",
  "amazon web services": "amazon",
  aws: "amazon",
  "hcl technologies": "hcltech",
  "hcl tech": "hcltech",
  "ernst young": "ey",
  "ernst and young": "ey",
  "tata consultancy services": "tcs",
  "international business machines": "ibm",
  "hewlett packard enterprise": "hpe",
  "epam": "epam systems",
  "ntt": "ntt data",
  "kotak mahindra bank": "kotak",
  "deloitte consulting": "deloitte",
  "deloitte usi": "deloitte",
  "pwc acceleration centers": "pwc",
  "jpmorgan chase bank": "jpmorgan chase",
  "j p morgan": "jpmorgan chase",
  "j p morgan chase": "jpmorgan chase",
  "amazon development center": "amazon",
  "persistent systems": "persistent",
  "standard chartered bank": "standard chartered",
};

/** A stable key for "the same employer": lower-case words, legal/geo suffixes dropped, aliases folded. */
export function companyKey(company: string | null, companyNorm?: string | null): string {
  let k = (companyNorm || company || "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
  for (let prev = ""; prev !== k; ) {
    prev = k;
    k = k.replace(SUFFIX, "").trim();
  }
  k = k.replace(/\s+and$/, "").trim();
  return ALIASES[k] ?? k;
}

// Recruiters, staffing firms, job aggregators and AI-gig platforms seen on the board: their
// listings are someone else's job, so they are not ranked as "companies".
// Pawan, 2026-11-10: names containing placement / consult(ing|ants|ancy) / staffing / hiring /
// recruit are agencies, except the real employers in REAL_EMPLOYERS below.
const AGENCY_WORDS = /\b(staffing|recruit\w*|hiring|hire\w*|manpower|placements?|consult\w*|headhunt\w*|talent\w*|hr services|hr solutions|hr search|hr lobby|jobs?|jobconnect|outsourcing|careers?|career solutions)\b/;
// "<x> HR services / consultants / solutions" (Pawan, 2026-11-10).
const HR_FIRM = /\bhr\b.*\b(services|consultants?|consultancy|solutions)\b/;
// Employers whose name trips AGENCY_WORDS but who hire for themselves.
const REAL_EMPLOYERS = new Set([
  "tcs", "boston consulting group", "bcg", "infosys consulting", "wipro consulting", "capgemini invent",
  "kpmg global services", "ibm consulting", "oliver wyman", "zs associates", "accenture", "talentica software",
]);
const AGENCY_KEYS = new Set([
  "weekday", "hiringblaze", "hyrme", "soul ai", "meeden labs", "square root consulting", "scrabble jigsaw",
  "crescendo global", "crescendo global leadership hiring", "livec staffing services", "confidential",
  "careernet", "careernet technologies", "taggd", "randstad", "teamlease", "teamlease services", "adecco",
  "michael page", "abc consultants", "quess", "quess corp", "ciel hr", "xpheno", "antal international",
  "hirist", "instahyre", "naukri", "foundit", "iimjobs", "uplers", "turing", "outlier", "mercor",
  "skillventory", "harjai computers", "corenza", "zecruiters", "zecruiters jobconnect", "tgp growth partners",
  "cloud counselage", "converse placement", "deja vu talent squad", "iquest management consultants",
  "intellics global services", "sampoorna computer people", "black and white business solutions",
  // Checked 2026-11-10: Platinus Technologies is a US IT staffing firm (Hyderabad office);
  // Crescendo Global is an executive search firm.
  "platinus technologies", "platinus", "antrors hr solutions", "antrors",
]);
export function isAgency(key: string): boolean {
  if (!key) return true;
  if (REAL_EMPLOYERS.has(key)) return false;
  if (AGENCY_KEYS.has(key)) return true;
  for (const a of AGENCY_KEYS) if (key.startsWith(`${a} `)) return true;
  return AGENCY_WORDS.test(key) || HR_FIRM.test(key);
}



export const httpsUrl = (u: unknown): string | null => {
  if (typeof u !== "string") return null;
  const t = u.trim();
  return /^https:\/\/[^\s"'<>]+$/i.test(t) && t.length <= 2048 ? t : null;
};
