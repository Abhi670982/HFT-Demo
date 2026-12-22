// Run: npm run test:radar-hrs — Job Radar recruiters (src/lib/radar/radarHrs.ts): the flag, email masking,
// LinkedIn normalising, the suppression rule (lead_pool status + global list by email, domain and
// LinkedIn), the shared snapshot's caps (1,500 in all, 80 per city) and round-robin order, staffing
// agencies out, off-map counted, and no raw email anywhere in the payload. Plus the reveal day (src/lib/radar/radarHrsSnapshot istDay).
// Offline (no DB, no Redis).
import {
  HrSelector, MAX_HRS, MAX_HRS_PER_CITY, isSuppressed, linkedinHref, listOn, linkedinLink, linkedinSlug, linkedinVanity, maskEmail, normEmail,
  type HrPoolRow, type SuppressedSets,
} from "../src/lib/radar/radarHrs.ts";
import { istDay } from "../src/lib/radar/radarHrsSnapshot.ts";

let fails = 0;
function eq(name: string, got: unknown, want: unknown) {
  const ok = JSON.stringify(got) === JSON.stringify(want);
  console.log(`  ${ok ? "PASS" : "FAIL"}  ${name}${ok ? "" : `  -> got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`);
  if (!ok) fails++;
}

const none: SuppressedSets = { emails: new Set(), domains: new Set(), linkedin: new Set() };
const row = (id: string, city: string | null, o: Partial<HrPoolRow> = {}): HrPoolRow => ({
  profile_id: id,
  full_name: `Person ${id}`,
  title: "Talent Acquisition Lead",
  company_name: "Acme Labs",
  company_name_norm: null,
  location: city,
  email: `${id}@acme.example`,
  email_status: "found",
  linkedin_url: `https://www.linkedin.com/in/${id}`,
  is_staffing_agency: false,
  ...o,
});

console.log("flag");
eq("unset = off", listOn("u1", undefined), false);
eq("empty = off", listOn("u1", ""), false);
eq("listed = on", listOn("u1", "u0, u1"), true);
eq("star = on", listOn("u9", "*"), true);

console.log("masking and keys");
eq("mask", maskEmail("  Asha.Rao@Acme.com "), "a***@acme.com");
eq("mask one-letter local", maskEmail("a@b.co"), "a***@b.co");
eq("mask junk", [maskEmail("not an email"), maskEmail(null), maskEmail("")], [null, null, null]);
eq("normEmail", normEmail(" X@Y.IN "), "x@y.in");
eq("slug", linkedinSlug("linkedin.com/in/Jane-Doe-12AB/?trk=x"), "jane-doe-12ab");
eq("slug encoded", linkedinSlug("https://in.linkedin.com/in/j%C3%B6rg"), "jörg");
eq("slug not linkedin", [linkedinSlug("https://example.com/in/x"), linkedinSlug("https://www.linkedin.com/company/acme")], ["", ""]);
eq("href keeps case (slugs are case-sensitive)", linkedinHref("http://linkedin.com/in/Jane-Doe/?trk=x#a"), "https://www.linkedin.com/in/Jane-Doe");
eq("member token is not a profile link", linkedinHref("https://www.linkedin.com/in/ACwAAA__EgQB4NKt3O7fVBAn7ng2vgjqE5KnsdM"), null);
eq("rejects pub / sales / company / junk", ["https://www.linkedin.com/pub/jane/1/2/3", "https://www.linkedin.com/sales/people/ACwAAC83Hn8B,NAME_SEARCH", "https://www.linkedin.com/company/acme", "https://linkedin.com/in/", "https://linkedin.com/in/null", "https://linkedin.com/in/a", "linkedin.com/in/bad%ZZ", "https://notlinkedin.com/in/jane", "https://www.linkedin.com/in/jane doe"].map(linkedinVanity), ["", "", "", "", "", "", "", "", ""]);
eq("vanity unicode ok", linkedinVanity("https://in.linkedin.com/in/j%C3%B6rg-m"), "jörg-m");
eq("link: own vanity", linkedinLink({ linkedin_url: "https://www.linkedin.com/in/architha-iyer-40485598", enrichment_source_url: null }, "Architha Iyer", "Acme"), { url: "https://www.linkedin.com/in/architha-iyer-40485598", kind: "profile" });
eq("link: token -> enrichment slug with the first name", linkedinLink({ linkedin_url: "https://www.linkedin.com/in/ACwAAA__EgQB4NKt3O7fVBAn7ng2vgjqE5KnsdM", enrichment_source_url: "https://www.linkedin.com/in/sateesh-bestha-058b48204" }, "Sateesh Bestha", "Acme"), { url: "https://www.linkedin.com/in/sateesh-bestha-058b48204", kind: "profile" });
eq("link: title skipped for first name", linkedinLink({ linkedin_url: null, enrichment_source_url: "https://www.linkedin.com/in/prof-dr-bushra-malik-1b9939156" }, "Prof. (Dr) Bushra Malik", "X").kind, "profile");
eq("link: enrichment slug of someone else -> search", linkedinLink({ linkedin_url: "https://www.linkedin.com/in/ACwAAA__EgQB4NKt3O7fVBAn7ng2vgjqE5KnsdM", enrichment_source_url: "https://www.linkedin.com/in/rahul-k" }, "Sateesh Bestha", "Acme Labs"), { url: "https://www.linkedin.com/search/results/people/?keywords=Sateesh%20Bestha%20Acme%20Labs", kind: "search" });
eq("link: posts URL is not a profile -> search", linkedinLink({ linkedin_url: null, enrichment_source_url: "https://www.linkedin.com/posts/abhishek-kumar-94014a179_x-activity-1" }, "Abhishek Kumar", "A&B").url, "https://www.linkedin.com/search/results/people/?keywords=Abhishek%20Kumar%20A%26B");

console.log("suppression");
eq("bounced status", isSuppressed(row("a", "Pune", { email_status: "bounced" }), none), true);
eq("invalid status", isSuppressed(row("a", "Pune", { email_status: "invalid-rejected" }), none), true);
eq("found, clean", isSuppressed(row("a", "Pune"), none), false);
eq("email listed (case-folded)", isSuppressed(row("a", "Pune", { email: "A@Acme.Example" }), { ...none, emails: new Set(["a@acme.example"]) }), true);
eq("domain listed", isSuppressed(row("a", "Pune"), { ...none, domains: new Set(["acme.example"]) }), true);
eq("linkedin listed", isSuppressed(row("b", "Pune", { email: null }), { ...none, linkedin: new Set(["b"]) }), true);

console.log("selection");
{
  const s = new HrSelector();
  s.add([
    row("h1", "Noida, UP"),
    row("h2", "Bengaluru", { email_status: "bounced" }),
    row("h3", "Pune", { is_staffing_agency: true }),
    row("h4", "London"),
    row("h5", "Hyderabad, Telangana"),
    row("h6", "Pune", { email: null }),
    row("h7", "Pune", { full_name: " " }),
    row("h1", "Noida, UP"),
    row("h8", "Chennai"),
  ], { ...none, emails: new Set(["h8@acme.example"]) }, (c) => (c === "Acme Labs" ? 3 : 0));
  const b = s.build();
  eq("kept", b.items.map((h) => h.id).sort(), ["h1", "h5", "h6"]);
  eq("suppressed counted (status + list)", b.suppressedCount, 2);
  eq("off-map counted", b.offMapCount, 1);
  eq("scanned counts every row", b.scanned, 9);
  const h1 = b.items.find((h) => h.id === "h1")!;
  eq("payload keys only", Object.keys(h1).sort(), ["cityId", "cityName", "company", "id", "lat", "linkedinKind", "linkedinUrl", "lng", "logoDomain", "maskedEmail", "name", "openRolesCount", "title"]);
  eq("h1 fields", [h1.cityId, h1.cityName, h1.maskedEmail, h1.openRolesCount, h1.linkedinUrl], ["noida", "Noida", "h***@acme.example", 3, "https://www.linkedin.com/search/results/people/?keywords=Person%20h1%20Acme%20Labs"]); // "h1" is too short for a vanity slug
  eq("location with a state suffix resolves", b.items.find((h) => h.id === "h5")!.cityId, "hyderabad");
  eq("logo from the work email", h1.logoDomain, "acme.example");
  eq("no email -> no logoDomain", "logoDomain" in b.items.find((h) => h.id === "h6")!, false);
  eq("no email -> null mask", b.items.find((h) => h.id === "h6")!.maskedEmail, null);
  const addrs = JSON.stringify(b.items).match(/[^"\s]+@[^"\s]+/g) ?? [];
  eq("NO raw email anywhere in the payload (every address is masked)", addrs.filter((a) => !/^.\*\*\*@/.test(a)), []);
  eq("cities carry centres", b.cities.find((c) => c.id === "noida"), { id: "noida", name: "Noida", lat: 28.5355, lng: 77.391, count: 1 });
}
{
  const s = new HrSelector();
  const cities = ["Bengaluru", "Pune", "Hyderabad", "Chennai", "Mumbai", "Noida", "Gurgaon", "Kolkata", "Jaipur", "Kochi",
    "Indore", "Lucknow", "Ahmedabad", "Coimbatore", "Nagpur", "Bhopal", "Mysore", "Vizag", "Patna", "Goa"];
  const rows: HrPoolRow[] = [];
  for (const c of cities) for (let i = 0; i < 90; i++) rows.push(row(`${c}-${String(i).padStart(2, "0")}`, c));
  for (let i = 0; i < rows.length; i += 100) s.add(rows.slice(i, i + 100), none, () => 0);
  const b = s.build();
  const per = new Map<string, number>();
  for (const h of b.items) per.set(h.cityId, (per.get(h.cityId) ?? 0) + 1);
  eq("caps are 1,500 / 80", [MAX_HRS, MAX_HRS_PER_CITY], [1500, 80]);
  eq("capped at 1,500", b.items.length, MAX_HRS);
  eq("<= 80 per city", Math.max(...per.values()) <= MAX_HRS_PER_CITY, true);
  eq("all 20 cities present", per.size, 20);
  eq("first slice of 50 spreads over 20 cities", new Set(b.items.slice(0, 50).map((h) => h.cityId)).size, 20);
  eq("signal order kept within a city (first rows win)", b.items.filter((h) => h.cityId === "bengaluru")[0].id, "Bengaluru-00");
  eq("ids unique", new Set(b.items.map((h) => h.id)).size, b.items.length);
  eq("city counts sum to total", b.cities.reduce((n, c) => n + c.count, 0), b.items.length);
  eq("not saturated below 2x the cap (1,600 kept): the scan goes on", s.saturated, false);
}

console.log("reveal day");
eq("IST day rolls at 18:30Z", [istDay(Date.parse("2026-12-15T18:29:00Z")), istDay(Date.parse("2026-12-15T18:30:00Z"))], ["2026-12-15", "2026-12-16"]);

if (fails) { console.error(`\n${fails} failing`); process.exit(1); }
console.log("\nall passed");
