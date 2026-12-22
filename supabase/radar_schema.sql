-- Job Radar's own database (the RADAR_SUPABASE_URL project). Apply once, in the Supabase SQL editor
-- or with `supabase db query`, BEFORE the first deploy and before scripts/migrate-hrs-from-hft.mts.
-- Idempotent: safe to run again.
--
--   radar_hrs            recruiters (filled once by scripts/migrate-hrs-from-hft.mts)
--   radar_jobs           job postings (filled by the radar's own crawler, Phase 2; empty until then)
--   contact_suppression  the global do-not-contact list (email / domain / LinkedIn slug)
--   radar_hr_reveal      audit: one row per recruiter email a visitor revealed
--
-- Every table: RLS on, no policies, server (service role) only. The app reads them with the service
-- role key from src/lib/radar/db.ts and never from the browser.

begin;

-- ---------- radar_hrs ----------
create table if not exists public.radar_hrs (
  profile_id          text primary key,
  full_name           text,
  title               text,
  company_name        text not null,
  company_name_norm   text,
  location            text,
  email               text,
  email_status        text,
  linkedin_url        text,
  is_staffing_agency  boolean,
  last_activity_date  timestamptz,
  migrated_at         timestamptz not null default now()
);
-- The snapshot build's two keyset scans (src/lib/radar/radarHrsSnapshot.ts).
create index if not exists radar_hrs_activity_idx on public.radar_hrs (last_activity_date desc, profile_id desc) where last_activity_date is not null;
comment on table public.radar_hrs is 'Job Radar recruiters. Service role only; emails leave the server one at a time via /api/radar/hr-reveal.';
alter table public.radar_hrs enable row level security;
revoke all on table public.radar_hrs from public, anon, authenticated;
grant select, insert, update, delete on table public.radar_hrs to service_role;

-- ---------- radar_jobs ----------
create table if not exists public.radar_jobs (
  id            text primary key,
  company       text,
  company_norm  text,
  title         text,
  location      text,
  primary_url   text,
  posted        timestamptz,
  last_seen     timestamptz not null default now(),
  work_mode     text check (work_mode is null or work_mode in ('remote', 'hybrid', 'onsite')),
  closed        boolean not null default false
);
-- The snapshot build's keyset scan (src/lib/radar/radarJobsSnapshot.ts): open rows, newest first.
create index if not exists radar_jobs_open_seen_idx on public.radar_jobs (last_seen desc, id desc) where closed = false;
comment on table public.radar_jobs is 'Job Radar postings, written by the radar crawler. Service role only.';
alter table public.radar_jobs enable row level security;
revoke all on table public.radar_jobs from public, anon, authenticated;
grant select, insert, update, delete on table public.radar_jobs to service_role;

-- ---------- contact_suppression ----------
create table if not exists public.contact_suppression (
  id          bigint generated always as identity primary key,
  kind        text not null check (kind in ('email', 'domain', 'linkedin')),
  value       text not null check (value = lower(btrim(value)) and value <> ''),
  reason      text not null check (reason in ('bounced', 'invalid', 'unsubscribed', 'complaint', 'objection', 'manual')),
  source      text not null,
  note        text,
  created_at  timestamptz not null default now(),
  created_by  text,
  constraint contact_suppression_kind_value_key unique (kind, value)
);
comment on table public.contact_suppression is
  'Global recruiter Do-Not-Contact list (email / domain / linkedin slug). Checked by Job Radar before caching or showing a recruiter and on every reveal. Service role only.';
alter table public.contact_suppression enable row level security;
revoke all on table public.contact_suppression from public, anon, authenticated;
grant select, insert, update, delete on table public.contact_suppression to service_role;

-- ---------- radar_hr_reveal ----------
-- user_id holds a keyed hash of the visitor's session subject (radarScope), never the raw id.
create table if not exists public.radar_hr_reveal (
  id           bigint generated always as identity primary key,
  user_id      text not null,
  profile_id   text not null,
  revealed_at  timestamptz not null default now()
);
create index if not exists radar_hr_reveal_user_idx on public.radar_hr_reveal (user_id, revealed_at desc);
comment on table public.radar_hr_reveal is 'Audit: one row per recruiter email a visitor revealed on Job Radar. Server (service role) only.';
alter table public.radar_hr_reveal enable row level security;
revoke all on table public.radar_hr_reveal from public, anon, authenticated;
grant select, insert on table public.radar_hr_reveal to service_role;

commit;

-- The HR migration (scripts/migrate-hrs-from-hft.mts) seeds contact_suppression itself: the migrated rows'
-- bad statuses plus HFT's matching suppression rows. To re-run only the status part by hand:
-- insert into public.contact_suppression (kind, value, reason, source)
-- select distinct 'email', lower(btrim(email)), case when email_status = 'bounced' then 'bounced' else 'invalid' end, 'radar_hrs.email_status'
-- from public.radar_hrs
-- where email_status in ('bounced', 'invalid-rejected') and email is not null and btrim(email) like '%_@_%'
-- on conflict (kind, value) do nothing;
