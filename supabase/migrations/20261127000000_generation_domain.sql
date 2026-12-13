-- ============================================================================
-- 20261127000000_generation_domain.sql
--
-- ADR-010 seam 1: explicit catalog `domain` on every generation.
--
-- Why:
--   `style_id` is only unique within one catalog. Once a second domain exists
--   (see CATALOG_DOMAINS in packages/shared/src/constants/domains.ts), a row
--   without a domain cannot be resolved to a prompt or a display name. Adding
--   the column now, while only 'hairstyle' exists, means the backfill is a
--   constant and a second domain becomes purely additive.
--
-- Same pattern as `mode` (ADR-008): explicit discriminator column, not
-- inferred from other fields.
--
-- Additive & idempotent — safe to re-run.
-- ============================================================================

-- 1. Add the column. The default backfills every existing row in the same
--    statement; it also keeps an older api build (which does not send
--    `domain`) working during a rolling deploy.
alter table public.generations
  add column if not exists domain text not null default 'hairstyle';

-- 2. Allowed values. Must match CATALOG_DOMAINS in @styleme/shared.
alter table public.generations
  drop constraint if exists generations_domain_check;

alter table public.generations
  add constraint generations_domain_check
  check (domain in ('hairstyle'));

-- No index change: history is listed per user across all domains, so
-- generations_user_recent_active_idx (user_id, created_at desc) still fits.
