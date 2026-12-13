-- ============================================================================
-- 20261204000100_scrub_generations.sql
--
-- M1-09 (audit F-15 / DATA-02, decision D-10): delete on request and a
-- 30-day retention.
--
-- "Deleting" a generation now means: the API removes the image from Storage
-- immediately, then calls scrub_generations() on the row. Everything that
-- carries the user's content is erased (result URL and path, the custom
-- prompt, which custom rows also hold in style_name); what stays is a
-- content-free stub (id, user_id, created_at, mode, style_id, cost) for
-- billing reconciliation, the reason ADR-008 chose soft delete. The same
-- happens to every row older than LIMITS.RESULT_RETENTION_DAYS.
--
-- "Still holds content" is exactly `result_url IS NOT NULL`: every insert
-- sets it, only scrubbing clears it.
--
-- Additive & idempotent — safe to re-run. Apply before deploying the api
-- that calls scrub_generations().
-- ============================================================================

-- 1. Scrubbed rows have no result URL.
alter table public.generations
  alter column result_url drop not null;

-- 2. One statement per batch, so a row is never half-scrubbed.
create or replace function public.scrub_generations(p_ids uuid[])
returns integer
language sql
as $$
  with scrubbed as (
    update public.generations
       set result_url    = null,
           result_path   = null,
           custom_prompt = null,
           style_name    = case when mode = 'custom' then '' else style_name end,
           deleted_at    = coalesce(deleted_at, now())
     where id = any(p_ids)
    returning 1
  )
  select count(*)::integer from scrubbed;
$$;

-- Only the API (service role) may call it.
revoke all on function public.scrub_generations(uuid[]) from public, anon, authenticated;
grant execute on function public.scrub_generations(uuid[]) to service_role;

-- 3. Retention sweeps look for old rows that still hold content.
create index if not exists generations_unscrubbed_created_at_idx
  on public.generations (created_at)
  where result_url is not null;
