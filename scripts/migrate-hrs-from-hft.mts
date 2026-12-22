// One-time migration: up to 1,500 recruiters from HFT's lead_pool into the radar's own radar_hrs.
// A standalone CLI script: nothing in src/ imports it, and the app never reads OLD_* variables.
//
//   Source (READ ONLY):  OLD_SUPABASE_URL, OLD_SUPABASE_SERVICE_ROLE_KEY   (HFT, lead_pool)
//   Target (WRITE):      RADAR_SUPABASE_URL, RADAR_SUPABASE_SERVICE_ROLE_KEY (radar, radar_hrs)
//
// Run (put the variables in a local .env.migrate, which .gitignore already keeps out of git):
//   npx tsx --env-file=.env.migrate scripts/migrate-hrs-from-hft.mts --dry-run   # read + report, no write
//   npx tsx --env-file=.env.migrate scripts/migrate-hrs-from-hft.mts             # read + upsert
//
// What it reads: lead_pool rows with function_bucket = 'hr', newest LinkedIn activity first
// (last_activity_date desc nulls last, then profile_id), in pages of PAGE (200), until VALID_TARGET
// (1,500) valid rows are collected or SCAN_CAP (3,000) rows have been read. Only these columns, and
// lead_pool's own names are renamed to radar_hrs's in the select (PostgREST `alias:column`):
//   profile_id, full_name, title (job_title), company_name, company_name_norm,
//   location (person_city), email, email_status, linkedin_url (profile_url),
//   is_staffing_agency, last_activity_date
// A row without profile_id or company_name is skipped. No job postings are copied: the radar's
// jobs come from its own crawler.
//
// What it writes: radar_hrs, upserted in batches of UPSERT_BATCH (100) on profile_id. Re-running it
// updates the same rows. Then contact_suppression, insert-only (existing (kind, value) rows are kept):
//   - every migrated address whose email_status is bounced / invalid-rejected (reason bounced / invalid);
//   - HFT's own contact_suppression rows (read only) that match a migrated recruiter's email, email
//     domain or LinkedIn slug (opt-outs, complaints, objections, bounces), source "hft:<source>".
// Suppressed recruiters never enter the snapshot, so no reveal is spent on them.
// Last: exact row counts of both tables, and, when UPSTASH_REDIS_REST_URL / _TOKEN are set, the
// radar:hrs:snapshot:v1 pointer is deleted if it holds an empty snapshot (so the next request rebuilds).
// The schema is supabase/radar_schema.sql.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { OFF_MAP_LABEL, resolveJobLocation } from "../src/lib/radar/indiaCities.ts";
import { BAD_EMAIL_STATUS, suppressionKeys } from "../src/lib/radar/radarHrs.ts";

const PAGE = 200;
const VALID_TARGET = 1_500;
const SCAN_CAP = 3_000;
const UPSERT_BATCH = 100;
const IN_CHUNK = 100;
const HRS_SNAPSHOT_KEY = "radar:hrs:snapshot:v1";

type Suppression = { kind: "email" | "domain" | "linkedin"; value: string; reason: string; source: string; note: string | null };
const SUPPRESSION_REASONS = new Set(["bounced", "invalid", "unsubscribed", "complaint", "objection", "manual"]);

const SELECT =
  "profile_id,full_name,title:job_title,company_name,company_name_norm,location:person_city,email,email_status,linkedin_url:profile_url,is_staffing_agency,last_activity_date";

type HrRow = {
  profile_id: string;
  full_name: string | null;
  title: string | null;
  company_name: string;
  company_name_norm: string | null;
  location: string | null;
  email: string | null;
  email_status: string | null;
  linkedin_url: string | null;
  is_staffing_agency: boolean | null;
  last_activity_date: string | null;
};

const dryRun = process.argv.includes("--dry-run");

function need(name: string): string {
  const v = (process.env[name] ?? "").trim();
  if (!v) {
    console.error(`Missing ${name}. Put it in a local .env.migrate (never in Vercel) and pass --env-file=.env.migrate.`);
    process.exit(2);
  }
  return v;
}

const client = (url: string, key: string): SupabaseClient =>
  createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });

const str = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const t = v.replace(/\s+/g, " ").trim();
  return t || null;
};

function clean(r: Record<string, unknown>): HrRow | null {
  const profile_id = str(r.profile_id);
  const company_name = str(r.company_name);
  if (!profile_id || !company_name) return null;
  return {
    profile_id,
    full_name: str(r.full_name),
    title: str(r.title),
    company_name,
    company_name_norm: str(r.company_name_norm),
    location: str(r.location),
    email: str(r.email)?.toLowerCase() ?? null,
    email_status: str(r.email_status),
    linkedin_url: str(r.linkedin_url),
    is_staffing_agency: typeof r.is_staffing_agency === "boolean" ? r.is_staffing_agency : null,
    last_activity_date: str(r.last_activity_date),
  };
}

async function readSource(src: SupabaseClient): Promise<{ rows: HrRow[]; scanned: number; skipped: number }> {
  const byId = new Map<string, HrRow>();
  let scanned = 0;
  let skipped = 0;
  for (let from = 0; from < SCAN_CAP && byId.size < VALID_TARGET; from += PAGE) {
    const to = Math.min(from + PAGE, SCAN_CAP) - 1;
    const { data, error } = await src
      .from("lead_pool")
      .select(SELECT)
      .eq("function_bucket", "hr")
      .order("last_activity_date", { ascending: false, nullsFirst: false })
      .order("profile_id", { ascending: true })
      .range(from, to);
    if (error) throw new Error(`lead_pool read failed at rows ${from}-${to}: ${error.message}`);
    const page = (data ?? []) as unknown as Record<string, unknown>[];
    scanned += page.length;
    for (const raw of page) {
      const row = clean(raw);
      if (!row || byId.has(row.profile_id)) {
        skipped++;
        continue;
      }
      byId.set(row.profile_id, row);
      if (byId.size >= VALID_TARGET) break;
    }
    process.stdout.write(`\r  read ${scanned} rows, ${byId.size} valid`);
    if (page.length < to - from + 1) break;
  }
  process.stdout.write("\n");
  return { rows: [...byId.values()], scanned, skipped };
}

function cityDistribution(rows: HrRow[], top = 12): [string, number][] {
  const n = new Map<string, number>();
  for (const r of rows) {
    const loc = resolveJobLocation(r.location, r.profile_id);
    const name = loc.kind === "off_map" ? OFF_MAP_LABEL : loc.city.name;
    n.set(name, (n.get(name) ?? 0) + 1);
  }
  return [...n.entries()].sort((a, b) => b[1] - a[1]).slice(0, top);
}

const maskTail = (s: string | null, keep = 1) => (s ? `${s.slice(0, keep)}${"*".repeat(Math.max(3, Math.min(8, s.length - keep)))}` : null);

function masked(r: HrRow) {
  const at = r.email?.lastIndexOf("@") ?? -1;
  return {
    profile_id: maskTail(r.profile_id, 3),
    full_name: r.full_name ? r.full_name.split(" ").map((p) => maskTail(p)).join(" ") : null,
    title: r.title,
    company_name: r.company_name,
    location: r.location,
    email: r.email && at > 0 ? `${r.email[0]}***@${r.email.slice(at + 1)}` : null,
    email_status: r.email_status,
    linkedin_url: r.linkedin_url ? "https://www.linkedin.com/in/***" : null,
    is_staffing_agency: r.is_staffing_agency,
    last_activity_date: r.last_activity_date,
  };
}

/** The suppressions to seed for the migrated rows: their own bad statuses, then HFT's matching list rows. */
async function suppressionsFor(src: SupabaseClient, rows: HrRow[]): Promise<{ list: Suppression[]; fromStatus: number; fromHft: number }> {
  const out = new Map<string, Suppression>();
  const add = (x: Suppression) => {
    const k = `${x.kind}|${x.value}`;
    if (x.value && !out.has(k)) out.set(k, x);
  };
  for (const r of rows) {
    if (!r.email_status || !BAD_EMAIL_STATUS.has(r.email_status)) continue;
    const { email } = suppressionKeys(r);
    if (email) add({ kind: "email", value: email, reason: r.email_status === "bounced" ? "bounced" : "invalid", source: "radar_hrs.email_status", note: null });
  }
  const fromStatus = out.size;
  const keys = rows.map(suppressionKeys);
  const wanted: Record<Suppression["kind"], string[]> = {
    email: [...new Set(keys.map((k) => k.email).filter(Boolean))],
    domain: [...new Set(keys.map((k) => k.domain).filter(Boolean))],
    linkedin: [...new Set(keys.map((k) => k.linkedin).filter(Boolean))],
  };
  let fromHft = 0;
  for (const kind of ["email", "domain", "linkedin"] as const) {
    const values = wanted[kind];
    for (let i = 0; i < values.length; i += IN_CHUNK) {
      const { data, error } = await src.from("contact_suppression").select("kind,value,reason,source,note").eq("kind", kind).in("value", values.slice(i, i + IN_CHUNK));
      if (error) throw new Error(`HFT contact_suppression read failed: ${error.message}`);
      for (const x of (data ?? []) as { kind: Suppression["kind"]; value: string; reason: string; source: string | null; note: string | null }[]) {
        const before = out.size;
        add({ kind: x.kind, value: x.value, reason: SUPPRESSION_REASONS.has(x.reason) ? x.reason : "manual", source: `hft:${x.source ?? "contact_suppression"}`.slice(0, 200), note: x.note });
        if (out.size > before) fromHft++;
      }
    }
  }
  return { list: [...out.values()], fromStatus, fromHft };
}

async function exactCount(sb: SupabaseClient, table: string): Promise<number | string> {
  const { count, error } = await sb.from(table).select("*", { count: "exact", head: true });
  return error ? `unreadable (${error.message})` : (count ?? 0);
}

/** Delete the recruiter snapshot pointer when it is empty, so the next request builds from radar_hrs. */
async function clearEmptyHrSnapshot(): Promise<string> {
  const url = (process.env.UPSTASH_REDIS_REST_URL ?? "").replace(/\/+$/, "");
  const token = process.env.UPSTASH_REDIS_REST_TOKEN ?? "";
  if (!url || !token) return "skipped (UPSTASH_REDIS_REST_URL / _TOKEN not set)";
  const call = async (cmd: string[]) => {
    const res = await fetch(`${url}/pipeline`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify([cmd]) });
    if (!res.ok) throw new Error(`Upstash HTTP ${res.status}`);
    const [r] = (await res.json()) as { result?: unknown; error?: string }[];
    if (r?.error) throw new Error(r.error);
    return r?.result ?? null;
  };
  const raw = await call(["GET", HRS_SNAPSHOT_KEY]);
  if (typeof raw !== "string") return `${HRS_SNAPSHOT_KEY} not present (the first request will build it)`;
  let total: unknown;
  try {
    total = (JSON.parse(raw) as { total?: unknown }).total;
  } catch {
    total = undefined;
  }
  if (total === 0) {
    await call(["DEL", HRS_SNAPSHOT_KEY]);
    return `${HRS_SNAPSHOT_KEY} held an EMPTY snapshot: deleted`;
  }
  return `${HRS_SNAPSHOT_KEY} holds ${String(total)} recruiters: kept (it refreshes at 07:30 IST / 12 h; DEL it to rebuild now)`;
}

async function main() {
  const oldUrl = need("OLD_SUPABASE_URL");
  const oldKey = need("OLD_SUPABASE_SERVICE_ROLE_KEY");
  let target: SupabaseClient | null = null;
  if (!dryRun) {
    const newUrl = need("RADAR_SUPABASE_URL");
    const newKey = need("RADAR_SUPABASE_SERVICE_ROLE_KEY");
    if (newUrl.replace(/\/+$/, "") === oldUrl.replace(/\/+$/, "")) {
      console.error("RADAR_SUPABASE_URL is the same project as OLD_SUPABASE_URL. Refusing to write into the source database.");
      process.exit(2);
    }
    target = client(newUrl, newKey);
  }

  console.log(`Job Radar HR migration${dryRun ? " (DRY RUN: nothing is written)" : ""}`);
  console.log(`  source: lead_pool (function_bucket = 'hr'), pages of ${PAGE}, target ${VALID_TARGET} valid, scan cap ${SCAN_CAP}`);
  const src = client(oldUrl, oldKey);
  const { rows, scanned, skipped } = await readSource(src);

  console.log(`\n  scanned ${scanned} rows, ${rows.length} valid, ${skipped} skipped (no profile_id / company_name, or duplicate)`);
  if (rows.length < VALID_TARGET) console.log(`  note: fewer than ${VALID_TARGET} valid rows within the ${SCAN_CAP}-row scan cap`);
  console.log("\n  top cities:");
  for (const [name, n] of cityDistribution(rows)) console.log(`    ${String(n).padStart(5)}  ${name}`);

  const statuses = new Map<string, number>();
  for (const r of rows) statuses.set(r.email_status ?? "(none)", (statuses.get(r.email_status ?? "(none)") ?? 0) + 1);
  console.log("\n  email_status:", [...statuses.entries()].sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k} ${n}`).join(", "));
  const filled = (k: keyof HrRow) => rows.filter((r) => r[k] !== null && r[k] !== "").length;
  console.log(`  column fill (of ${rows.length}): title ${filled("title")}, location ${filled("location")}, linkedin_url ${filled("linkedin_url")}, email ${filled("email")}, last_activity_date ${filled("last_activity_date")}`);

  const sup = await suppressionsFor(src, rows);
  console.log(`\n  suppressions to seed: ${sup.list.length} (${sup.fromStatus} from bad email_status, ${sup.fromHft} more from HFT contact_suppression)`);

  if (dryRun || !target) {
    if (rows[0]) console.log("\n  sample row (masked):\n", JSON.stringify(masked(rows[0]), null, 2).replace(/^/gm, "    "));
    console.log("\nDry run complete. Nothing was written.");
    return;
  }

  console.log(`\n  upserting into radar_hrs in batches of ${UPSERT_BATCH} (onConflict: profile_id)`);
  const migratedAt = new Date().toISOString();
  let written = 0;
  for (let i = 0; i < rows.length; i += UPSERT_BATCH) {
    const batch = rows.slice(i, i + UPSERT_BATCH).map((r) => ({ ...r, migrated_at: migratedAt }));
    const { error } = await target.from("radar_hrs").upsert(batch, { onConflict: "profile_id" });
    if (error) throw new Error(`radar_hrs upsert failed at batch ${i / UPSERT_BATCH + 1} (rows ${i}-${i + batch.length - 1}): ${error.message}. ${written} rows were written before it; re-running is safe (upsert).`);
    written += batch.length;
    process.stdout.write(`\r  wrote ${written} / ${rows.length}`);
  }
  process.stdout.write("\n");

  let seeded = 0;
  for (let i = 0; i < sup.list.length; i += UPSERT_BATCH) {
    const batch = sup.list.slice(i, i + UPSERT_BATCH).map((x) => ({ ...x, created_by: "migrate-hrs-from-hft" }));
    const { error } = await target.from("contact_suppression").upsert(batch, { onConflict: "kind,value", ignoreDuplicates: true });
    if (error) throw new Error(`contact_suppression seed failed at rows ${i}-${i + batch.length - 1}: ${error.message}. radar_hrs is written; re-running is safe.`);
    seeded += batch.length;
  }
  console.log(`  seeded ${seeded} suppressions (existing (kind, value) rows kept)`);

  console.log(`\nDone: ${written} recruiters upserted into radar_hrs (scanned ${scanned}, skipped ${skipped}).`);
  console.log(`  radar_hrs rows now: ${await exactCount(target, "radar_hrs")}`);
  console.log(`  contact_suppression rows now: ${await exactCount(target, "contact_suppression")}`);
  try {
    console.log(`  redis: ${await clearEmptyHrSnapshot()}`);
  } catch (e) {
    console.log(`  redis: check failed (${e instanceof Error ? e.message : String(e)}); DEL ${HRS_SNAPSHOT_KEY} by hand if it is empty`);
  }
  console.log("\nREMINDER: OLD_SUPABASE_URL and OLD_SUPABASE_SERVICE_ROLE_KEY are for this one-time run only.");
  console.log("Do NOT add them to Vercel (or any deployed environment), and delete .env.migrate when you are done.");
}

main().catch((e) => {
  console.error(`\nMigration failed: ${e instanceof Error ? e.message : String(e)}`);
  process.exit(1);
});
