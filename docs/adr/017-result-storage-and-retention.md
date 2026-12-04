# ADR-017: Result storage, signed URLs, deletion and retention

Date: 2026-12-04
Status: Accepted

## Context

History stored only Replicate's delivery URL, which dies after about an hour,
so every history image older than that was a 404 (audit F-01). Fixing that
means StyleMe itself stores images of users' faces, which turns deletion and
retention from a backlog item into a legal requirement (audit F-15, GDPR
Art. 17). ADR-008 chose soft delete to keep an audit trail for billing
reconciliation and deferred hard delete to "a background job".

## Decision

### D1. Private bucket, service role only

Results live in the Supabase Storage bucket `generations`, private, with no
`storage.objects` policies: only the api's service role can read or write.
Object path `<user_id>/<generation_id>.jpg`, recorded in
`generations.result_path`. The api re-encodes every result as JPEG
(`LIMITS.JPEG_QUALITY`), so the bucket holds one content type, capped at
`LIMITS.MAX_RESULT_BYTES` (also the bucket's own limit).

The user `UPDATE` policy on `generations` is dropped (DATA-01): with a storage
path on the row, a user able to edit their row could point it at another
user's object and have the api sign it.

### D2. Clients get short-lived signed URLs only

The transform response and every history page carry signed URLs valid for
`LIMITS.RESULT_SIGNED_URL_TTL_SECONDS` (1 h); a page is signed in one
`createSignedUrls` call. The web refetches History every 50 min while it is
open. `Generation.resultUrl` is `null` when the image is gone (legacy row past
Replicate's ~1 h, signing failed, or erased), and the UI shows a placeholder.

### D3. Storing is best effort; the paid result is never lost

Persisting runs after the credit is consumed, under its own budget
(`LIMITS.PERSIST_RESULT_TIMEOUT_MS`, 15 s). Any failure is logged once at
error level and the transform still answers 200 with the upstream URL; the
row is saved with `result_path = NULL` and will read as expired after an
hour. The client timeout grew to 170 s to cover this step.

### D4. Delete = remove the object, then scrub the row

Deleting one result, all of a user's results, or an expired result all do
the same two steps: remove the Storage object, then
`scrub_generations(ids)` erases the row's content (result URL and path,
custom prompt, and the prompt copy custom rows keep in `style_name`) and sets
`deleted_at`, in one statement. What remains (id, user, created_at, mode,
style id, cost) carries no user content and keeps ADR-008's billing audit
trail. Objects go first: if Storage fails, the row keeps its path and a retry
or the next sweep can finish.

"Still holds content" is exactly `result_url IS NOT NULL`.

### D5. 30-day retention inside the api

`LIMITS.RESULT_RETENTION_DAYS` = 30 (decision D-10). A sweep in the api
process erases older rows: 1 min after start, then every 6 h, at most 2 000
rows per run, never rejecting. It needs no new infrastructure; the Render
service is kept awake by the uptime monitor (D-4), and sweeps are idempotent,
so a missed or repeated run is harmless.

## Alternatives considered

- **Public bucket with unguessable names.** Simpler URLs, but a leaked link
  would expose a face photo forever. Rejected.
- **Hard `DELETE` of the row.** Loses the billing trail ADR-008 kept on
  purpose; the row's remaining columns are not personal content.
- **pg_cron for retention.** Deleting from `storage.objects` in SQL removes
  only the metadata row, not the stored file, so the job has to call the
  Storage API anyway.

## Consequences

- Deploy order: apply `20261204000000_result_storage.sql` and
  `20261204000100_scrub_generations.sql`, then the api.
- An upload that finishes after its timeout leaves an orphan object with no
  row pointing at it. Rare; a bucket-level sweep can be added if it shows up.
- "Delete all my data" erases results and prompts, not the anonymous
  `auth.users` row or short-lived Redis counters (quota keys expire within a
  day, rewarded credits within `QUOTA.REWARD_TTL_DAYS`). Anonymous-user
  cleanup is DATA-04.
- The privacy policy (M1-10) can now state the real storage and retention.
