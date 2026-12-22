import "server-only";
// The global recruiter suppression list (public.contact_suppression in the radar database,
// supabase/radar_schema.sql): account-wide, for every visitor (Privacy Policy 6.5). Read-only here: given the emails, domains
// and LinkedIn slugs about to be shown, which of them are suppressed. Each read is an
// `in (...)` of at most CHUNK values on the (kind, value) unique index. Never the whole table.
//
// Fails CLOSED: a read error throws, so the caller shows no recruiter rather than an unchecked one.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { SuppressedSets } from "./radarHrs";

const CHUNK = 100;

async function suppressedOfKind(sb: SupabaseClient, kind: "email" | "domain" | "linkedin", values: string[]): Promise<Set<string>> {
  const out = new Set<string>();
  const uniq = [...new Set(values.filter(Boolean))];
  for (let i = 0; i < uniq.length; i += CHUNK) {
    const { data, error } = await sb.from("contact_suppression").select("value").eq("kind", kind).in("value", uniq.slice(i, i + CHUNK));
    if (error) throw new Error(`contact_suppression read failed: ${error.message}`);
    for (const r of (data ?? []) as { value: string }[]) out.add(r.value);
  }
  return out;
}

export async function suppressedSets(
  sb: SupabaseClient,
  keys: { emails: string[]; domains: string[]; linkedin: string[] },
): Promise<SuppressedSets> {
  const [emails, domains, linkedin] = await Promise.all([
    suppressedOfKind(sb, "email", keys.emails),
    suppressedOfKind(sb, "domain", keys.domains),
    suppressedOfKind(sb, "linkedin", keys.linkedin),
  ]);
  return { emails, domains, linkedin };
}
