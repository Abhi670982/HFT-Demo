import "server-only";
// Job Radar: the ONE database client. SERVER ONLY.
//
// The radar has its own Supabase project (RADAR_SUPABASE_URL + RADAR_SUPABASE_SERVICE_ROLE_KEY)
// and nothing else: no other database, no actor header. Tables it reads: radar_jobs, radar_hrs,
// contact_suppression; writes: radar_hr_reveal (the reveal audit). See supabase/radar_schema.sql.
import { createClient, type SupabaseClient } from "@supabase/supabase-js";

let client: SupabaseClient | null = null;

export function radarDb(): SupabaseClient {
  if (client) return client;
  const url = process.env.RADAR_SUPABASE_URL;
  const key = process.env.RADAR_SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Missing RADAR_SUPABASE_URL or RADAR_SUPABASE_SERVICE_ROLE_KEY env var");
  client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } });
  return client;
}

/** PostgREST filter value, double-quoted (timestamps carry ':' and '+'). */
export const pgQuote = (s: string) => `"${s.replace(/["\\]/g, "")}"`;
