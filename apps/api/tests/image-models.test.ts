/**
 * M1-02 (ADR-022): the image model registry.
 */
import { describe, expect, it } from 'vitest';

import { parseEnv } from '../src/env-config';
import {
  DEFAULT_IMAGE_MODEL_ID,
  IMAGE_MODELS,
  PRODUCTION_IMAGE_MODEL_IDS,
  findImageModel,
} from '../src/lib/image-models';

const IMG = 'data:image/jpeg;base64,AAAA';
const REF = 'data:image/jpeg;base64,BBBB';

describe('registry', () => {
  it('has unique ids', () => {
    const ids = IMAGE_MODELS.map((m) => m.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('the default is nano-banana with the exact input the route sent before the seam', () => {
    const spec = findImageModel(DEFAULT_IMAGE_MODEL_ID)!;
    expect(spec.replicateModel).toBe('google/nano-banana');
    expect(spec.buildInput('p', [IMG, REF])).toEqual({ prompt: 'p', image_input: [IMG, REF] });
    expect(spec.costCents).toBe(4);
  });

  it.each(IMAGE_MODELS.map((m) => [m.id, m] as const))('%s: input uses only its declared fields', (_id, spec) => {
    const input = spec.buildInput('p', [IMG].slice(0, spec.maxInputImages));
    expect(Object.keys(input).sort()).toEqual([...spec.inputFields].sort());
    expect(JSON.stringify(input)).toContain(IMG);
  });

  it('every production spec has a cost (it is stored on each generation row)', () => {
    for (const id of PRODUCTION_IMAGE_MODEL_IDS) {
      expect(findImageModel(id)!.costCents).toEqual(expect.any(Number));
    }
  });

  it('a single-image model takes the person photo', () => {
    expect(findImageModel('flux-kontext-pro')!.buildInput('p', [IMG])).toEqual({ prompt: 'p', input_image: IMG });
  });
});

describe('IMAGE_MODEL', () => {
  const base = { REPLICATE_API_TOKEN: 'stub', NODE_ENV: 'test' };

  it('defaults to nano-banana', () => {
    expect(parseEnv(base).imageModel.id).toBe('nano-banana');
  });

  it('accepts a production spec', () => {
    expect(parseEnv({ ...base, IMAGE_MODEL: 'nano-banana' }).imageModel.replicateModel).toBe('google/nano-banana');
  });

  it.each(['flux-kontext-pro', 'no-such-model'])('refuses %s (candidate or unknown)', (id) => {
    expect(() => parseEnv({ ...base, IMAGE_MODEL: id })).toThrow(/IMAGE_MODEL/);
  });
});
