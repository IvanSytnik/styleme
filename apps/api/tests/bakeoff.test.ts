/**
 * M1-02 (ADR-022): the bake-off's pure parts. The runner itself calls the
 * real Replicate API and is exercised by hand (dry run without --yes).
 */
import { describe, expect, it } from 'vitest';

import { IMAGE_MODELS, findImageModel } from '../src/lib/image-models';
import {
  ArgsError,
  DEFAULT_STYLE_IDS,
  classifyFailure,
  estimateCost,
  missingInputFields,
  parseArgs,
  planJobs,
  renderReport,
  summarize,
  type JobResult,
} from '../src/scripts/bakeoff-lib';

const IDS = IMAGE_MODELS.map((m) => m.id);

describe('parseArgs', () => {
  it('is a dry run over every model and the default presets unless told otherwise', () => {
    expect(parseArgs(['--photos', 'p'], IDS)).toEqual({
      photosDir: 'p',
      outDir: 'bakeoff-out',
      modelIds: IDS,
      styleIds: DEFAULT_STYLE_IDS,
      yes: false,
      timeoutMs: 120_000,
    });
  });

  it('reads every option', () => {
    const args = parseArgs(
      ['--photos', 'p', '--models', 'nano-banana, flux-kontext-pro', '--styles-male', '22', '--out', 'o', '--timeout-ms', '5000', '--yes'],
      IDS,
    );
    expect(args).toMatchObject({
      modelIds: ['nano-banana', 'flux-kontext-pro'],
      styleIds: { female: DEFAULT_STYLE_IDS.female, male: [22] },
      outDir: 'o',
      timeoutMs: 5000,
      yes: true,
    });
  });

  it.each([
    [[], /--photos/],
    [['--photos'], /needs a value/],
    [['--photos', 'p', '--models', 'gpt-9'], /Unknown model/],
    [['--photos', 'p', '--styles-female', 'x'], /styles-female/],
    [['--photos', 'p', '--colour', 'red'], /Unknown option/],
    [['--photos', 'p', 'stray'], /Unexpected argument/],
  ])('rejects %j', (argv, message) => {
    expect(() => parseArgs(argv, IDS)).toThrow(ArgsError);
    expect(() => parseArgs(argv, IDS)).toThrow(message);
  });

  it('default presets are gendered catalog ids', () => {
    expect(DEFAULT_STYLE_IDS.female.every((id) => id >= 1 && id <= 20)).toBe(true);
    expect(DEFAULT_STYLE_IDS.male.every((id) => id >= 21 && id <= 40)).toBe(true);
  });
});

describe('planJobs and estimateCost', () => {
  const photos = [
    { file: 'female/a.jpg', gender: 'female' as const },
    { file: 'male/b.jpg', gender: 'male' as const },
  ];

  it('gives each photo its own gender presets, photo-major', () => {
    const jobs = planJobs(photos, ['nano-banana', 'gpt-image-2'], { female: [1, 5], male: [21] });
    expect(jobs).toHaveLength(6);
    expect(jobs.slice(0, 4).every((j) => j.photo === 'female/a.jpg')).toBe(true);
    expect(jobs.filter((j) => j.photo === 'male/b.jpg').map((j) => j.styleId)).toEqual([21, 21]);
  });

  it('prices known models and lists the rest', () => {
    const jobs = planJobs(photos, ['nano-banana', 'gpt-image-2'], { female: [1, 5, 9], male: [21, 23, 39] });
    expect(estimateCost(jobs, IMAGE_MODELS)).toEqual({ knownUsd: 0.23, unpriced: { 'gpt-image-2': 6 } });
  });
});

describe('missingInputFields', () => {
  const schema = (props: string[]): unknown => ({
    latest_version: {
      openapi_schema: { components: { schemas: { Input: { properties: Object.fromEntries(props.map((p) => [p, {}])) } } } },
    },
  });
  const spec = findImageModel('gpt-image-2')!;

  it('is empty when the schema has every field', () => {
    expect(missingInputFields(spec, schema(['prompt', 'input_images', 'quality', 'background']))).toEqual([]);
  });

  it('names the missing ones', () => {
    expect(missingInputFields(spec, schema(['prompt']))).toEqual(['input_images', 'quality']);
  });

  it('treats an unreadable schema as missing everything', () => {
    expect(missingInputFields(spec, { detail: 'Not found' })).toEqual([...spec.inputFields]);
  });
});

describe('results', () => {
  const r = (modelId: string, outcome: JobResult['outcome'], latencyMs: number, extra: Partial<JobResult> = {}): JobResult => ({
    modelId,
    photo: 'female/a.jpg',
    styleId: 1,
    outcome,
    latencyMs,
    ...extra,
  });

  it('classifies safety refusals apart from other failures', () => {
    expect(classifyFailure('Prediction failed: E005 input flagged as sensitive')).toBe('refused');
    expect(classifyFailure('Your request was rejected by the safety system')).toBe('refused');
    expect(classifyFailure('Internal server error')).toBe('failed');
  });

  it('summarizes outcomes, latency percentiles of successful runs, and cost', () => {
    const results = [
      r('nano-banana', 'ok', 10_000),
      r('nano-banana', 'ok', 20_000, { styleId: 5 }),
      r('nano-banana', 'refused', 1_000, { styleId: 9 }),
      r('gpt-image-2', 'timeout', 120_000),
    ];
    expect(summarize(results, IMAGE_MODELS)).toEqual([
      { modelId: 'nano-banana', runs: 3, ok: 2, refused: 1, failed: 0, timeout: 0, p50Ms: 10_000, p90Ms: 20_000, usd: 0.08 },
      { modelId: 'gpt-image-2', runs: 1, ok: 0, refused: 0, failed: 0, timeout: 1, p50Ms: null, p90Ms: null, usd: null },
    ]);
  });

  it('renders a grid with escaped text and relative image paths', () => {
    const html = renderReport({
      results: [
        r('nano-banana', 'ok', 12_300, { image: 'images/nano-banana/female-a-1.png' }),
        r('gpt-image-2', 'failed', 900, { error: '<script>alert(1)</script>' }),
      ],
      models: IMAGE_MODELS,
      styleNames: new Map([[1, 'Classic Bob']]),
      sources: new Map([['female/a.jpg', 'sources/female-a.jpg']]),
      startedAt: '2026-12-11T00:00:00Z',
    });
    expect(html).toContain('src="images/nano-banana/female-a-1.png"');
    expect(html).toContain('src="sources/female-a.jpg"');
    expect(html).toContain('Classic Bob');
    expect(html).toContain('12.3 s');
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
  });
});
