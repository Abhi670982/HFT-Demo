// Run: npm run test:radar-jobs — Job Radar's snapshot rules (src/lib/radar/radarJobs.ts: minimal payload,
// caps, off-map counting, employer and https filters, round-robin order, slicing) and the rebuild
// clock (lib/radarJobsSnapshot.ts latestCrawlBoundary / freshness). Offline (no DB, no Redis).
import { MAX_PER_CITY, MAX_TOTAL, RADAR_DEPTS, RadarSelector, SLICE_MAX, STORE_PAGE_ITEMS, jobDept, parseSlice, sliceOf, type RadarRow } from "../src/lib/radar/radarJobs.ts";
import { emailLogoDomain, jobLogoDomain, registrableDomain } from "../src/lib/radar/radarLogo.ts";
import { freshness, latestCrawlBoundary } from "../src/lib/radar/radarJobsSnapshot.ts";

let fails = 0;
function eq(name: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  -> got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
  if (!ok) fails++;
}

const row = (id: string, location: string | null, o: Partial<RadarRow> = {}): RadarRow => ({
  id,
  company: `Acme ${id.slice(0, 3)} Labs`,
  company_norm: null,
  title: "Senior Engineer",
  location,
  primary_url: `https://example.com/jobs/${id}`,
  posted: "2026-12-10T00:00:00Z",
  last_seen: "2026-12-15T01:00:00Z",
  work_mode: null,
  ...o,
});

console.log("store paging");
eq("STORE_PAGE_ITEMS is 250 (one GET per slice)", STORE_PAGE_ITEMS, 250);
eq("a full API slice is exactly one stored page", SLICE_MAX, STORE_PAGE_ITEMS);

console.log("filters and payload");
{
  const s = new RadarSelector();
  s.add([
    row("a1", "Noida, UP", { work_mode: "hybrid", description: "long JD" } as Partial<RadarRow>),
    row("a2", "Remote"),
    row("a3", "London, UK"),
    row("a4", "Karnataka, IN"),
    row("a5", "Pune", { primary_url: "http://insecure.example.com/x" }),
    row("a6", "Pune", { company: "Randstad India" }),
    row("a7", "Pune", { title: "  " }),
    row("a1", "Noida, UP"),
    row("a8", "Bangalore / Remote"),
  ]);
  const snap = s.build("v1", "2026-12-15T03:00:00.000Z");
  eq("mapped jobs", snap.jobs.map((j) => j.id).sort(), ["a1", "a8"]);
  eq("off-map counted (remote, foreign, unplaced)", snap.offMapCount, 3);
  eq("scanned counts every row", snap.scanned, 9);
  const a1 = snap.jobs.find((j) => j.id === "a1")!;
  eq("payload keys only", Object.keys(a1).sort(), ["applyUrl", "cityId", "cityName", "company", "dept", "id", "lat", "lng", "logoDomain", "metro", "postedAt", "role", "workMode"]);
  eq("noida fields", [a1.cityId, a1.cityName, a1.metro, a1.workMode, a1.postedAt], ["noida", "Noida", "delhi-ncr", "hybrid", "2026-12-10"]);
  eq("stated work_mode wins, else the location's hint", snap.jobs.find((j) => j.id === "a8")!.workMode, "remote");
  eq("city list carries centres", snap.cities.find((c) => c.id === "noida"), { id: "noida", name: "Noida", lat: 28.5355, lng: 77.391, count: 1 });
}

console.log("caps and order");
{
  const s = new RadarSelector();
  const cities = ["Bengaluru", "Hyderabad", "Pune", "Chennai", "Mumbai", "Noida", "Gurgaon", "Kolkata", "Jaipur", "Kochi",
    "Indore", "Lucknow", "Ahmedabad", "Coimbatore", "Nagpur", "Bhopal", "Mysore", "Vizag", "Patna", "Goa"];
  const rows: RadarRow[] = [];
  for (const c of cities) for (let i = 0; i < 100; i++) {
    const day = String(1 + (i % 28)).padStart(2, "0");
    rows.push(row(`${c}-${String(i).padStart(3, "0")}`, `${c}, India`, { posted: `2026-11-${day}` }));
  }
  for (let i = 0; i < rows.length; i += 100) s.add(rows.slice(i, i + 100));
  const snap = s.build("v2", "2026-12-15T03:00:00.000Z");
  eq("caps are 1,500 / 90", [MAX_TOTAL, MAX_PER_CITY], [1500, 90]);
  eq("total capped at 1,500", snap.jobs.length, MAX_TOTAL);
  const per = new Map<string, number>();
  for (const j of snap.jobs) per.set(j.cityId, (per.get(j.cityId) ?? 0) + 1);
  eq("no city above 90", Math.max(...per.values()) <= MAX_PER_CITY, true);
  eq("all 20 cities present", per.size, 20);
  eq("first slice spreads over 20 cities", new Set(snap.jobs.slice(0, 50).map((j) => j.cityId)).size, 20);
  const blr = snap.jobs.filter((j) => j.cityId === "bengaluru").map((j) => j.postedAt!);
  eq("newest first within a city", blr.every((d, i) => i === 0 || blr[i - 1] >= d), true);
  eq("kept the newest (posted 28th first)", blr[0], "2026-11-28");
  eq("ids unique", new Set(snap.jobs.map((j) => j.id)).size, snap.jobs.length);
  eq("city counts sum to total", snap.cities.reduce((n, c) => n + c.count, 0), snap.jobs.length);
}

console.log("slices");
console.log("logo domains");
eq("registrable domain", ["careers.ey.com", "www.amazon.jobs", "southasiacareers.deloitte.com", "jobs.tcs.co.in", "www.example.com.", "10.0.0.1", "localhost", "bad_host.com"].map(registrableDomain),
  ["ey.com", "amazon.jobs", "deloitte.com", "tcs.co.in", "example.com", "", "", ""]);
eq("employer links", ["https://careers.ey.com/job/1", "https://www.accenture.com/in-en/careers/x", "https://careers.google.com/jobs/1", "http://jobs.citi.com/x"].map(jobLogoDomain),
  ["ey.com", "accenture.com", "google.com", "citi.com"]);
eq("boards and ATS give no logo", [
  "https://www.naukri.com/job/1", "https://jobs.smartrecruiters.com/acme/1", "https://grnh.se/abc", "https://job-boards.greenhouse.io/acme/jobs/1",
  "https://genpact.wd108.myworkdayjobs.com/x", "https://career55.sapsf.eu/x", "https://hcahr.darwinbox.in/x", "https://jobs.lever.co/acme/1",
  "https://www.linkedin.com/jobs/view/1", "https://in.indeed.com/viewjob?jk=1", "https://www.glassdoor.co.in/job", "https://egug.fa.us2.oraclecloud.com/x",
  "https://www.mycareersfuture.gov.sg/job/1", "https://click.appcast.io/t/1", "not a url", "ftp://acme.com/x",
].map(jobLogoDomain).filter(Boolean), []);
eq("work email domains", ["priya@infosys.com", "A.B@Mail.Wipro.COM", "x@tcs.co.in"].map(emailLogoDomain), ["infosys.com", "wipro.com", "tcs.co.in"]);
eq("personal mail gives no logo", ["a@gmail.com", "b@yahoo.co.in", "c@outlook.com", "d@hotmail.com", "e@icloud.com", "f@proton.me", "g@rediffmail.com", "nope", "", null].map(emailLogoDomain).filter(Boolean), []);
{
  const s = new RadarSelector();
  s.add([row("L1", "Pune", { primary_url: "https://careers.acme-corp.com/j/1" }), row("L2", "Pune", { primary_url: "https://www.naukri.com/j/2" })]);
  const jobs = s.build("v", "2026-12-15T03:00:00.000Z").jobs;
  eq("job carries logoDomain only when known", jobs.map((j) => [j.id, j.logoDomain ?? null]).sort(), [["L1", "acme-corp.com"], ["L2", null]]);
  eq("no logoDomain key when unknown", "logoDomain" in jobs.find((j) => j.id === "L2")!, false);
}

eq("parse defaults", parseSlice(null, null), { offset: 0, limit: 250 });
eq("parse clamps limit to 250", parseSlice("100", "500"), { offset: 100, limit: 250 });
eq("parse keeps a smaller limit", parseSlice("100", "50"), { offset: 100, limit: 50 });
eq("parse rejects junk", parseSlice("-5", "abc"), { offset: 0, limit: 250 });
{
  const meta = { version: "v", builtAt: "b", total: 120, offMapCount: 7, cities: [{ id: "pune", name: "Pune", lat: 1, lng: 2, count: 120 }] };
  const fake = (n: number) => Array.from({ length: n }, (_, i) => ({ id: String(i) })) as never[];
  const first = sliceOf(meta, fake(50), 0, 50);
  eq("first slice", [first.nextOffset, first.hasMore, first.totalMapped, first.offMapCount, !!first.cities, first.cityCounts], [50, true, 120, 7, true, { pune: 120 }]);
  const last = sliceOf(meta, fake(20), 100, 50);
  eq("last slice", [last.nextOffset, last.hasMore, "cities" in last], [120, false, false]);
  eq("past the end", [sliceOf(meta, [], 400, 50).hasMore], [false]);
}

console.log("departments");
{
  const cases: [string, string][] = [
    ["Senior Software Engineer", "engineering"], ["Data Scientist", "engineering"], ["UI Developer", "engineering"], ["QA Lead", "engineering"],
    ["IT Support Engineer", "general"], ["IT Manager", "engineering"], ["Product Manager", "product"], ["UI/UX Designer", "product"], ["Graphic Designer", "product"],
    ["Sales Engineer", "sales"], ["Business Development Executive", "sales"], ["Key Account Manager", "sales"], ["Relationship Manager - Retail", "sales"],
    ["Financial Analyst", "finance"], ["Accounts Executive", "finance"], ["Chartered Accountant", "finance"], ["Internal Auditor", "finance"],
    ["HR Business Partner", "people"], ["Talent Acquisition Specialist", "people"], ["Operations Manager", "people"], ["Supply Chain Analyst", "people"],
    ["Digital Marketing Executive", "marketing"], ["Content Writer", "marketing"], ["SEO Specialist", "marketing"], ["Product Marketing Manager", "marketing"],
    ["Customer Support Executive", "general"], ["Technical Support Engineer", "general"], ["Staff Nurse", "general"], ["", "general"], ["Teacher", "general"],
  ];
  for (const [title, want] of cases) eq(`dept: ${JSON.stringify(title)}`, jobDept(title), want);

  // One city, 300 engineering rows (newest) and 10 of each other department (older): the city's 90
  // must not be all engineering, and every department keeps its own newest-first order.
  const s = new RadarSelector();
  const titles: Record<string, string> = {
    product: "Product Manager", sales: "Sales Manager", finance: "Accountant", people: "HR Executive", marketing: "Marketing Lead", general: "Customer Support Executive",
  };
  const rows: RadarRow[] = [];
  for (let i = 0; i < 300; i++) rows.push(row(`eng-${String(i).padStart(3, "0")}`, "Pune", { title: "Backend Engineer", posted: `2026-12-${String(1 + (i % 14)).padStart(2, "0")}` }));
  for (const [d, t] of Object.entries(titles)) for (let i = 0; i < 10; i++) rows.push(row(`${d}-${i}`, "Pune", { title: t, posted: `2026-11-${String(10 + i).padStart(2, "0")}` }));
  for (let i = 0; i < rows.length; i += 100) s.add(rows.slice(i, i + 100));
  const snap = s.build("v4", "2026-12-15T03:00:00.000Z");
  const per = new Map<string, number>();
  for (const j of snap.jobs) per.set(j.dept, (per.get(j.dept) ?? 0) + 1);
  eq("city still capped", snap.jobs.length, MAX_PER_CITY);
  eq("every department present", [...per.keys()].sort(), [...RADAR_DEPTS].sort());
  eq("small departments kept whole (10 each)", Object.keys(titles).map((d) => per.get(d)), [10, 10, 10, 10, 10, 10]);
  eq("engineering fills the rest", per.get("engineering"), MAX_PER_CITY - 60);
  eq("first 7 are one of each department", new Set(snap.jobs.slice(0, 7).map((j) => j.dept)).size, 7);
  const fin = snap.jobs.filter((j) => j.dept === "finance").map((j) => j.postedAt!);
  eq("newest first within a department", fin.every((d, i) => i === 0 || fin[i - 1] >= d), true);

  // Many cities, each with jobs of every department: the first 50-job slice mixes departments.
  const m = new RadarSelector();
  const cities = ["Bengaluru", "Hyderabad", "Pune", "Chennai", "Mumbai", "Noida", "Gurgaon", "Kolkata", "Jaipur", "Kochi"];
  const all = ["Backend Engineer", ...Object.values(titles)];
  const mrows: RadarRow[] = [];
  for (const c of cities) for (let i = 0; i < 70; i++) mrows.push(row(`${c}-${i}`, `${c}, India`, { title: all[i % all.length] }));
  m.add(mrows);
  const first = m.build("v4", "2026-12-15T03:00:00.000Z").jobs.slice(0, 50);
  eq("first slice spans >= 6 departments", new Set(first.map((j) => j.dept)).size >= 6, true);
  eq("first slice spans all 10 cities", new Set(first.map((j) => j.cityId)).size, 10);
  const top = Math.max(...[...first.reduce((acc, j) => acc.set(j.dept, (acc.get(j.dept) ?? 0) + 1), new Map<string, number>()).values()]);
  eq("no department above a third of the first slice", top <= 17, true);
}

console.log("rebuild clock");
const T = (s: string) => Date.parse(s);
eq("boundary same day after 02:00Z", new Date(latestCrawlBoundary(T("2026-12-15T05:00:00Z"))).toISOString(), "2026-12-15T02:00:00.000Z");
eq("boundary previous day before 02:00Z", new Date(latestCrawlBoundary(T("2026-12-15T01:59:00Z"))).toISOString(), "2026-12-14T02:00:00.000Z");
eq("built after the boundary, 3 h old: fresh", freshness("2026-12-15T02:30:00Z", T("2026-12-15T05:30:00Z")), "fresh");
eq("built before today's crawl: stale", freshness("2026-12-15T01:00:00Z", T("2026-12-15T02:30:00Z")), "stale");
eq("13 h old: stale", freshness("2026-12-15T02:30:00Z", T("2026-12-15T15:31:00Z")), "stale");
eq("3 days old: expired", freshness("2026-12-12T02:30:00Z", T("2026-12-15T05:00:00Z")), "expired");
eq("garbage: expired", freshness("nope", Date.now()), "expired");

if (fails) { console.error(`\n${fails} failing`); process.exit(1); }
console.log("\nall passed");
