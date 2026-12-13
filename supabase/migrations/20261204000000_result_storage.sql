-- ============================================================================
-- 20261204000000_result_storage.sql
--
-- M1-06 (audit F-01 / FEAT-01, DATA-01): results that survive.
--
-- Why:
--   1. `result_url` holds Replicate's delivery URL, which dies after about an
--      hour, so every history image older than that is a 404. The API now
--      copies each result into a PRIVATE Storage bucket and records the
--      object path here; clients only ever get short-lived signed URLs.
--      Legacy rows keep `result_path` NULL and are reported as expired.
--   2. The "soft-delete" UPDATE policy let a user change ANY column of their
--      own rows (DATA-01). With a storage path on the row that would let a
--      user point their row at someone else's object and have the API sign
--      it. All writes go through the API's service role, which bypasses RLS,
--      so the policy is not needed: drop it.
--   3. The bucket is private and has NO storage.objects policies: only the
--      service role (the API) can read or write it.
--
-- Apply BEFORE deploying the api that writes `result_path`: against the old
-- schema the insert fails, and insert failures are non-fatal, so history
-- rows would be silently dropped.
--
-- Additive & idempotent — safe to re-run.
-- ============================================================================

-- 1. Object path inside the `generations` bucket: '<user_id>/<id>.jpg'.
alter table public.generations
  add column if not exists result_path text;

-- 2. Drop the user UPDATE policy (DATA-01). SELECT-own stays.
drop policy if exists "Users can soft-delete their own generations" on public.generations;

-- 3. Private bucket. Limits mirror the API: it only ever uploads JPEGs it
--    re-encoded itself, at most LIMITS.MAX_RESULT_BYTES.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('generations', 'generations', false, 20971520, array['image/jpeg'])
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;
