-- ============================================================================
-- 20261204000200_events.sql
--
-- M1-11 (audit OPS-04, decision D-12.a, ADR-019): a minimal first-party
-- event log, so the beta can be measured without a new data processor.
--
-- One row per product event: who (the pseudonymous Supabase user id), what
-- (a fixed name), when, where from (?ref=), UI locale, and a few small
-- fixed props (mode, error code, upload source…). No IP, no user agent, no
-- prompt or image content.
--
-- Written only by the api (service role); no RLS policies, so clients can
-- neither read nor write. Deleted with "delete all my data", with the
-- auth user (cascade, for the anonymous-user cleanup in DATA-04), and after
-- LIMITS.EVENT_RETENTION_DAYS by the api's retention sweep.
--
-- Additive & idempotent — safe to re-run. Apply before deploying the api
-- that writes events (until then inserts fail and are only logged).
-- ============================================================================

create table if not exists public.events (
  id         bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  user_id    uuid references auth.users(id) on delete cascade,
  name       text not null check (name in (
               'visit', 'upload', 'download', 'share',
               'generate_start', 'generate_ok', 'generate_fail', 'quota_hit')),
  ref        text check (ref ~ '^[a-z0-9_-]{1,32}$'),
  locale     text check (locale in ('en', 'de', 'uk', 'ru')),
  props      jsonb not null default '{}'::jsonb
);

alter table public.events enable row level security;

-- Funnel queries (M2-07) group by name over a time range; the retention
-- sweep deletes by created_at; delete-my-data deletes by user_id.
create index if not exists events_name_created_at_idx on public.events (name, created_at);
create index if not exists events_created_at_idx on public.events (created_at);
create index if not exists events_user_id_idx on public.events (user_id);
