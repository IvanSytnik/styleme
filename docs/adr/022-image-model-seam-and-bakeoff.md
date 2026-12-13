# ADR-022: Image model seam and bake-off

Date: 2026-12-11
Status: Accepted (the model choice itself waits for the bake-off run)

## Context

Decision D-2: pick the image model by a bake-off on real photos before
building preset previews (M1-03) and before inviting testers. The transform
route named `google/nano-banana`, its input fields and its cost inline
(ARCH-05), so trying another model meant editing the route.

## Decision

1. **A model is a spec** (`apps/api/src/lib/image-models.ts`): Replicate
   id, `buildInput(prompt, images)`, the input field names it uses, max
   input images, billing cost in cents, list price, and `production`.
   Pure data, no env import.
2. **The api runs the spec `IMAGE_MODEL` selects** (default `nano-banana`).
   The env schema admits only `production` specs, and every production spec
   must carry a cost (it is stored on each generation row). The route keeps
   retry, deadline, mock and storage; only the model id, the input and the
   cost moved. nano-banana's input is byte-identical to before (a test pins
   it). A mode needing more images than the model takes (reference mode on a
   one-image model) answers 400 `NOT_IMPLEMENTED` and refunds the credit.
3. **Candidates** (all `production: false`): `nano-banana-2`,
   `seedream-5-lite`, `flux-kontext-pro` (one input image: no reference
   mode), `gpt-image-2` at `quality: low`. D-2 named GPT Image 1.5, but on
   2026-12-11 the Replicate API answered 404 for `openai/gpt-image-1.5`,
   and `openai/gpt-image-1` requires the caller's own OpenAI key. All five
   specs passed the live-schema check that day. List prices are left null:
   only third-party figures were found; read them off each model's
   Replicate page before the run.
4. **Bake-off runner** (`npm run bakeoff --workspace=@styleme/api --
   --photos <dir>`). `<dir>` holds `female/` and `male/` subfolders, since
   presets are gendered. Defaults: 3 presets per gender (Classic Bob,
   Cascade, Afro Curls; Fade, Pompadour, Long Hair), every candidate, 120 s
   per run, sequential. Photos go through the api's own `prepareImage` and
   the production preset prompts.
   - Without `--yes`: a dry run. It checks every spec's input fields against
     the model's live Replicate schema and prints the plan and cost
     estimate. No model is called.
   - With `--yes`: calls the real API and writes `<out>/report.html`
     (summary: ok / refused / failed, p50 / p90 latency, cost; then a grid
     of photo × preset rows with each model's output side by side) and
     `results.json`, saved after every run so a stopped run keeps its data.
   - Photos and output are real faces: `bakeoff-out/` and
     `bakeoff-photos/` are gitignored; delete them after judging.

## Switching to the winner

Set the winner's `costCents` and `listPriceUsd`, set `production: true`,
deploy, then set `IMAGE_MODEL=<id>` on Render. Rolling back is unsetting
`IMAGE_MODEL`. If the winner takes one input image, decide what reference
mode does before switching.

## Consequences

- The model is configuration; a second domain or a cheaper model later
  needs a spec, not a route change.
- Refusal counting in the report matches error text (the providers word
  refusals differently). Acceptable in a spike report; request handling
  still never matches on messages.
- 12 photos × 3 presets × 5 models = 180 runs. At roughly $0.04–0.14 per
  image (unverified third-party prices), ≈ $8–15: within or slightly above
  the ≈ $8–10 estimate. The dry run prints the exact plan.
