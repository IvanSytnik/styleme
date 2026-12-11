/**
 * Model bake-off runner (M1-02, ADR-022, decision D-2).
 *
 *   npm run bakeoff --workspace=@styleme/api -- --photos <dir> [--models a,b]
 *     [--styles-female 1,5,9] [--styles-male 21,23,39] [--out bakeoff-out]
 *     [--timeout-ms 120000] [--yes]
 *
 * <dir> holds `female/` and `male/` subfolders (presets are gendered); the
 * plan is 12 photos (6 + 6) × 3 presets × 5 models = 180 runs.
 *
 * Runs every photo × style × model through the same preparation the api
 * uses (prepareImage) and the same preset prompts, then writes
 * `<out>/report.html` (summary + side-by-side grid) and `<out>/results.json`.
 *
 * Without --yes it is a dry run: it checks every model's input fields
 * against its live Replicate schema and prints the plan and the estimated
 * cost, and calls no model. With --yes it calls the REAL Replicate API with
 * REPLICATE_API_TOKEN from apps/api/.env and spends money.
 *
 * The photos are real faces: keep them and <out> out of the repository
 * (`bakeoff-out/` is gitignored) and delete them after judging.
 */

import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import Replicate from 'replicate';

import { HAIRSTYLE_CANONICAL_NAME_EN } from '@styleme/shared';
import { getPrompt } from '@styleme/shared/hairstyles/prompts';

import { env } from '../env';
import { prepareImage } from '../lib/image-input';
import { IMAGE_MODELS, findImageModel, type ImageModelSpec } from '../lib/image-models';
import { extractResultUrl } from '../lib/replicate-retry';
import {
  ArgsError,
  classifyFailure,
  estimateCost,
  missingInputFields,
  parseArgs,
  planJobs,
  type Photo,
  renderReport,
  summarize,
  type JobResult,
} from './bakeoff-lib';

const PHOTO_EXT = /\.(jpe?g|png|webp)$/i;

/* eslint-disable no-console -- a CLI reports on stdout */

async function fetchSchema(spec: ImageModelSpec): Promise<unknown> {
  const res = await fetch(`https://api.replicate.com/v1/models/${spec.replicateModel}`, {
    headers: { Authorization: `Bearer ${env.REPLICATE_API_TOKEN}` },
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`${spec.replicateModel}: schema request answered ${res.status}`);
  return res.json();
}

async function download(url: string, file: string): Promise<void> {
  const res = await fetch(url, { signal: AbortSignal.timeout(60_000) });
  if (!res.ok) throw new Error(`download answered ${res.status}`);
  await writeFile(file, Buffer.from(await res.arrayBuffer()));
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2), IMAGE_MODELS.map((m) => m.id));
  const models = args.modelIds.map((id) => findImageModel(id)!);

  const photos: Photo[] = [];
  for (const gender of ['female', 'male'] as const) {
    const dir = path.join(args.photosDir, gender);
    const files = await readdir(dir).catch(() => [] as string[]);
    for (const f of files.filter((name) => PHOTO_EXT.test(name)).sort()) photos.push({ file: `${gender}/${f}`, gender });
  }
  if (photos.length === 0) {
    throw new ArgsError(`No .jpg/.png/.webp photos in ${args.photosDir}/female or ${args.photosDir}/male`);
  }
  const allStyles = [...args.styleIds.female, ...args.styleIds.male];
  const prompts = new Map(allStyles.map((id) => [id, getPrompt('hairstyle', id)]));
  const noPrompt = [...prompts].filter(([, p]) => !p).map(([id]) => id);
  if (noPrompt.length > 0) throw new ArgsError(`Unknown style id(s): ${noPrompt.join(', ')}`);

  // Pre-flight: every field we send must exist in the model's live schema.
  console.log('Checking model schemas…');
  for (const spec of models) {
    const missing = missingInputFields(spec, await fetchSchema(spec));
    if (missing.length > 0) {
      throw new Error(`${spec.id}: the live schema has no input field(s) ${missing.join(', ')}; fix lib/image-models.ts`);
    }
    console.log(`  ✓ ${spec.id} (${spec.replicateModel})`);
  }

  const jobs = planJobs(photos, args.modelIds, args.styleIds);
  const cost = estimateCost(jobs, models);
  const perGender = (g: 'female' | 'male'): string =>
    `${photos.filter((p) => p.gender === g).length} ${g} × ${args.styleIds[g].length} styles`;
  console.log(`\n(${perGender('female')} + ${perGender('male')}) × ${models.length} models = ${jobs.length} runs`);
  console.log(`Estimated: $${cost.knownUsd.toFixed(2)} for priced models`);
  for (const [id, n] of Object.entries(cost.unpriced)) {
    console.log(`  + ${n} runs of ${id}: no list price in lib/image-models.ts, check its Replicate page`);
  }
  if (!args.yes) {
    console.log('\nDry run: no model was called. Add --yes to run (this spends money).');
    return;
  }

  const outDir = path.resolve(args.outDir);
  await mkdir(path.join(outDir, 'sources'), { recursive: true });
  for (const m of models) await mkdir(path.join(outDir, 'images', m.id), { recursive: true });

  const replicate = new Replicate({ auth: env.REPLICATE_API_TOKEN });
  const sources = new Map<string, string>();
  const dataUrls = new Map<string, string>();
  for (const { file, gender } of photos) {
    const prepared = await prepareImage(await readFile(path.join(args.photosDir, file)));
    const rel = `sources/${gender}-${path.parse(file).name}.jpg`;
    await writeFile(path.join(outDir, rel), prepared);
    sources.set(file, rel);
    dataUrls.set(file, `data:image/jpeg;base64,${prepared.toString('base64')}`);
  }

  const startedAt = new Date().toISOString();
  const results: JobResult[] = [];
  const save = async (): Promise<void> => {
    await writeFile(path.join(outDir, 'results.json'), JSON.stringify(results, null, 2));
    await writeFile(
      path.join(outDir, 'report.html'),
      renderReport({ results, models, styleNames: HAIRSTYLE_CANONICAL_NAME_EN, sources, startedAt }),
    );
  };

  // Sequential: Replicate throttles low-balance accounts to 6 req/min, and
  // parallel runs would skew each other's latency.
  for (const [i, job] of jobs.entries()) {
    const spec = findImageModel(job.modelId)!;
    const input = spec.buildInput(prompts.get(job.styleId)!, [dataUrls.get(job.photo)!]);
    const t0 = Date.now();
    let result: JobResult;
    try {
      const output = await replicate.run(spec.replicateModel, {
        input,
        signal: AbortSignal.timeout(args.timeoutMs),
      });
      const latencyMs = Date.now() - t0;
      const url = extractResultUrl(output);
      const ext = path.extname(new URL(url).pathname) || '.png';
      const image = `images/${spec.id}/${job.photo.replace('/', '-').replace(PHOTO_EXT, '')}-${job.styleId}${ext}`;
      await download(url, path.join(outDir, image));
      result = { ...job, outcome: 'ok', latencyMs, image };
    } catch (err) {
      const latencyMs = Date.now() - t0;
      const message = err instanceof Error ? err.message : String(err);
      const timedOut = err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
      result = { ...job, outcome: timedOut ? 'timeout' : classifyFailure(message), latencyMs, error: message };
    }
    results.push(result);
    console.log(
      `[${i + 1}/${jobs.length}] ${job.modelId} · ${job.photo} · #${job.styleId}: ${result.outcome} (${(result.latencyMs / 1000).toFixed(1)} s)`,
    );
    await save(); // a stopped run keeps everything so far
  }

  console.log('\nSummary');
  console.table(summarize(results, models));
  console.log(`Report: ${path.join(outDir, 'report.html')}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof ArgsError ? `Error: ${err.message}` : err);
  process.exitCode = 1;
});
