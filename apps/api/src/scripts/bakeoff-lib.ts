/**
 * Model bake-off (M1-02, ADR-022): the pure parts — arguments, plan, schema
 * pre-flight, summary and the HTML grid. No network, no env: unit-tested in
 * tests/bakeoff.test.ts. The runner is bakeoff.ts.
 */

import type { Gender } from '@styleme/shared';

import type { ImageModelSpec } from '../lib/image-models';

export interface BakeoffArgs {
  /** Holds `female/` and `male/` subfolders: presets are gendered. */
  photosDir: string;
  outDir: string;
  modelIds: string[];
  styleIds: Record<Gender, number[]>;
  /** Spend money only with --yes; the default is a dry run. */
  yes: boolean;
  timeoutMs: number;
}

/**
 * Three presets per gender that differ a lot (catalog ids): Classic Bob,
 * Cascade, Afro Curls; Fade, Pompadour, Long Hair (male). A short, a long
 * and a texture or length change, the hardest for identity.
 */
export const DEFAULT_STYLE_IDS: Record<Gender, number[]> = { female: [1, 5, 9], male: [21, 23, 39] };
export const DEFAULT_TIMEOUT_MS = 120_000;

export class ArgsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ArgsError';
  }
}

export function parseArgs(argv: readonly string[], allModelIds: readonly string[]): BakeoffArgs {
  const opts = new Map<string, string>();
  let yes = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]!;
    if (arg === '--yes') {
      yes = true;
      continue;
    }
    if (!arg.startsWith('--')) throw new ArgsError(`Unexpected argument: ${arg}`);
    const value = argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new ArgsError(`${arg} needs a value`);
    opts.set(arg.slice(2), value);
    i += 1;
  }
  const known = new Set(['photos', 'out', 'models', 'styles-female', 'styles-male', 'timeout-ms']);
  for (const key of opts.keys()) {
    if (!known.has(key)) throw new ArgsError(`Unknown option --${key}`);
  }

  const photosDir = opts.get('photos');
  if (!photosDir) throw new ArgsError('--photos <dir> is required');

  const modelIds = opts.get('models')?.split(',').map((s) => s.trim()).filter(Boolean) ?? [...allModelIds];
  const unknown = modelIds.filter((id) => !allModelIds.includes(id));
  if (unknown.length > 0) throw new ArgsError(`Unknown model(s): ${unknown.join(', ')}`);

  const styles = (gender: Gender): number[] => {
    const raw = opts.get(`styles-${gender}`);
    if (!raw) return DEFAULT_STYLE_IDS[gender];
    const ids = raw.split(',').map((s) => Number.parseInt(s, 10));
    if (ids.some((n) => !Number.isInteger(n) || n <= 0)) throw new ArgsError(`--styles-${gender} takes ids like 1,5,9`);
    return ids;
  };
  const styleIds = { female: styles('female'), male: styles('male') };

  const timeoutMs = opts.has('timeout-ms') ? Number.parseInt(opts.get('timeout-ms')!, 10) : DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeoutMs) || timeoutMs <= 0) throw new ArgsError('--timeout-ms takes a positive integer');

  return { photosDir, outDir: opts.get('out') ?? 'bakeoff-out', modelIds, styleIds, yes, timeoutMs };
}

export interface Job {
  modelId: string;
  photo: string;
  styleId: number;
}

export interface Photo {
  /** Path relative to the photos dir, e.g. `female/anna.jpg`. */
  file: string;
  gender: Gender;
}

/**
 * Photo-major order: a stopped run still has every model on the first
 * photos. Each photo gets its own gender's presets.
 */
export function planJobs(
  photos: readonly Photo[],
  modelIds: readonly string[],
  styleIds: Readonly<Record<Gender, readonly number[]>>,
): Job[] {
  const jobs: Job[] = [];
  for (const photo of photos) {
    for (const styleId of styleIds[photo.gender]) {
      for (const modelId of modelIds) jobs.push({ modelId, photo: photo.file, styleId });
    }
  }
  return jobs;
}

export interface CostEstimate {
  /** Sum over models with a known list price. */
  knownUsd: number;
  /** Models without a list price, and how many runs each. */
  unpriced: Record<string, number>;
}

export function estimateCost(jobs: readonly Job[], models: readonly ImageModelSpec[]): CostEstimate {
  const byId = new Map(models.map((m) => [m.id, m]));
  let knownUsd = 0;
  const unpriced: Record<string, number> = {};
  for (const job of jobs) {
    const price = byId.get(job.modelId)?.listPriceUsd;
    if (price === null || price === undefined) unpriced[job.modelId] = (unpriced[job.modelId] ?? 0) + 1;
    else knownUsd += price;
  }
  return { knownUsd: Math.round(knownUsd * 100) / 100, unpriced };
}

/**
 * Input fields a spec uses that the model's live schema does not have.
 * `schema` is GET /v1/models/{owner}/{name} from the Replicate API.
 */
export function missingInputFields(spec: ImageModelSpec, schema: unknown): string[] {
  const props = (schema as {
    latest_version?: { openapi_schema?: { components?: { schemas?: { Input?: { properties?: object } } } } };
  })?.latest_version?.openapi_schema?.components?.schemas?.Input?.properties;
  if (!props || typeof props !== 'object') return [...spec.inputFields];
  return spec.inputFields.filter((f) => !Object.prototype.hasOwnProperty.call(props, f));
}

export type Outcome = 'ok' | 'refused' | 'failed' | 'timeout';

export interface JobResult extends Job {
  outcome: Outcome;
  latencyMs: number;
  /** Output file, relative to the report. */
  image?: string;
  error?: string;
}

/**
 * Sorts a failed run into refused (the model's safety filter) or failed.
 * Matching the message is acceptable here: a spike report, not request
 * handling, and providers word refusals differently.
 */
export function classifyFailure(message: string): Exclude<Outcome, 'ok' | 'timeout'> {
  return /sensitive|safety|flagged|moderat|nsfw|content policy|E005/i.test(message) ? 'refused' : 'failed';
}

export interface ModelSummary {
  modelId: string;
  runs: number;
  ok: number;
  refused: number;
  failed: number;
  timeout: number;
  p50Ms: number | null;
  p90Ms: number | null;
  usd: number | null;
}

function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]!;
}

export function summarize(results: readonly JobResult[], models: readonly ImageModelSpec[]): ModelSummary[] {
  return models
    .filter((m) => results.some((r) => r.modelId === m.id))
    .map((m) => {
      const mine = results.filter((r) => r.modelId === m.id);
      const count = (o: Outcome): number => mine.filter((r) => r.outcome === o).length;
      const latencies = mine.filter((r) => r.outcome === 'ok').map((r) => r.latencyMs).sort((a, b) => a - b);
      const ok = count('ok');
      return {
        modelId: m.id,
        runs: mine.length,
        ok,
        refused: count('refused'),
        failed: count('failed'),
        timeout: count('timeout'),
        p50Ms: percentile(latencies, 50),
        p90Ms: percentile(latencies, 90),
        usd: m.listPriceUsd === null ? null : Math.round(ok * m.listPriceUsd * 100) / 100,
      };
    });
}

const escapeHtml = (s: string): string =>
  s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const seconds = (ms: number | null): string => (ms === null ? '—' : `${(ms / 1000).toFixed(1)} s`);

/**
 * One self-contained page: a summary table, then one row per photo × style
 * with the source photo and every model's output side by side. Images are
 * referenced by relative path, so the folder can be zipped and shared.
 */
export function renderReport(input: {
  results: readonly JobResult[];
  models: readonly ImageModelSpec[];
  styleNames: ReadonlyMap<number, string>;
  sources: ReadonlyMap<string, string>;
  startedAt: string;
}): string {
  const { results, models, styleNames, sources, startedAt } = input;
  const used = models.filter((m) => results.some((r) => r.modelId === m.id));
  const summary = summarize(results, models);

  const summaryRows = summary
    .map((s) => {
      const label = escapeHtml(used.find((m) => m.id === s.modelId)!.label);
      return `<tr><th>${label}</th><td>${s.ok}/${s.runs}</td><td>${s.refused}</td><td>${s.failed + s.timeout}</td><td>${seconds(s.p50Ms)}</td><td>${seconds(s.p90Ms)}</td><td>${s.usd === null ? 'price?' : `$${s.usd.toFixed(2)}`}</td></tr>`;
    })
    .join('\n');

  const keys = [...new Set(results.map((r) => `${r.photo}\u0000${r.styleId}`))];
  const gridRows = keys
    .map((key) => {
      const [photo, style] = key.split('\u0000') as [string, string];
      const styleId = Number(style);
      const cells = used
        .map((m) => {
          const r = results.find((x) => x.modelId === m.id && x.photo === photo && x.styleId === styleId);
          if (!r) return '<td class="miss">not run</td>';
          if (r.outcome === 'ok' && r.image) {
            return `<td><img loading="lazy" src="${escapeHtml(r.image)}" alt=""><div class="t">${seconds(r.latencyMs)}</div></td>`;
          }
          return `<td class="${r.outcome}"><b>${r.outcome}</b><div class="t">${escapeHtml((r.error ?? '').slice(0, 160))}</div></td>`;
        })
        .join('');
      const src = sources.get(photo);
      return `<tr><th><div>${escapeHtml(photo)}</div><div class="t">${escapeHtml(styleNames.get(styleId) ?? `#${styleId}`)}</div>${src ? `<img loading="lazy" src="${escapeHtml(src)}" alt="">` : ''}</th>${cells}</tr>`;
    })
    .join('\n');

  const head = used.map((m) => `<th>${escapeHtml(m.label)}</th>`).join('');
  return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>StyleMe model bake-off</title>
<style>
body{font:14px/1.4 system-ui,sans-serif;margin:24px;color:#111;background:#fafafa}
table{border-collapse:collapse;margin-bottom:32px}
th,td{border:1px solid #ddd;padding:6px;vertical-align:top;text-align:left;background:#fff}
.grid img{width:220px;height:auto;display:block}
.t{color:#666;font-size:12px}
.refused{background:#fff4e5}.failed,.timeout{background:#fdecec}.miss{color:#999}
</style></head><body>
<h1>Model bake-off</h1>
<p class="t">Started ${escapeHtml(startedAt)} · ${results.length} runs. Judge identity preservation first, then hair realism. Cost uses Replicate list prices for successful runs.</p>
<table><thead><tr><th>Model</th><th>OK</th><th>Refused</th><th>Failed</th><th>p50</th><th>p90</th><th>Cost</th></tr></thead><tbody>
${summaryRows}
</tbody></table>
<table class="grid"><thead><tr><th>Photo · style</th>${head}</tr></thead><tbody>
${gridRows}
</tbody></table>
</body></html>
`;
}
