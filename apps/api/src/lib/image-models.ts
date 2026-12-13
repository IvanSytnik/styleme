/**
 * Image model seam (M1-02, ADR-022, ARCH-05).
 *
 * The transform route used to name `google/nano-banana` and its input shape
 * inline. Every model on Replicate takes different input fields, so a model
 * is now a spec: its Replicate id, how a prompt and input images become its
 * input, how many images it takes, and what one generation costs. The api
 * runs the spec selected by IMAGE_MODEL (env-config.ts); the bake-off script
 * (src/scripts/bakeoff.ts) runs the candidates side by side.
 *
 * Pure data, no env import: env-config.ts and the script both import it.
 *
 * A candidate becomes selectable in the api only with `production: true`,
 * which needs a measured cost and a bake-off verdict. Input field names of
 * the candidates come from each model's Replicate API page (2026-12-11);
 * the bake-off checks them against the live schema before spending (all
 * five passed that check on 2026-12-11).
 */

/** Replicate model id, `owner/name` (official models run without a version). */
export type ReplicateModelId = `${string}/${string}`;

export interface ImageModelSpec {
  /** Stable id used in config (IMAGE_MODEL) and reports. */
  readonly id: string;
  readonly label: string;
  readonly replicateModel: ReplicateModelId;
  /** Input images the model takes; reference mode needs 2. */
  readonly maxInputImages: number;
  /**
   * Billing cost per generation in whole cents, stored on each generation
   * row; null until measured. Required for `production`.
   */
  readonly costCents: number | null;
  /** Price per output image in USD as listed by Replicate; null = check the model page. */
  readonly listPriceUsd: number | null;
  /** Selectable as IMAGE_MODEL in the api. */
  readonly production: boolean;
  /**
   * Model input for a prompt and input images (data or https URLs, the
   * person's photo first). Field names must exist in the model's schema:
   * `inputFields` lists them for the bake-off's pre-flight check.
   */
  buildInput(prompt: string, images: readonly string[]): Record<string, unknown>;
  readonly inputFields: readonly string[];
}

const NANO_BANANA: ImageModelSpec = {
  id: 'nano-banana',
  label: 'Nano Banana (Gemini 2.5 Flash Image)',
  replicateModel: 'google/nano-banana',
  maxInputImages: 2,
  // $0.039 per image, rounded up to whole cents for the billing column.
  costCents: 4,
  listPriceUsd: 0.039,
  production: true,
  // Exactly the input the route sent before the seam.
  buildInput: (prompt, images) => ({ prompt, image_input: [...images] }),
  inputFields: ['prompt', 'image_input'],
};

/** Bake-off candidates (decision D-2). Not selectable until measured. */
const CANDIDATES: readonly ImageModelSpec[] = [
  {
    id: 'nano-banana-2',
    label: 'Nano Banana 2 (Gemini 3.1 Flash Image)',
    replicateModel: 'google/nano-banana-2',
    maxInputImages: 14,
    costCents: null,
    listPriceUsd: null,
    production: false,
    buildInput: (prompt, images) => ({ prompt, image_input: [...images] }),
    inputFields: ['prompt', 'image_input'],
  },
  {
    id: 'seedream-5-lite',
    label: 'Seedream 5.0 lite (ByteDance)',
    replicateModel: 'bytedance/seedream-5-lite',
    maxInputImages: 14,
    costCents: null,
    listPriceUsd: null,
    production: false,
    buildInput: (prompt, images) => ({ prompt, image_input: [...images] }),
    inputFields: ['prompt', 'image_input'],
  },
  {
    id: 'flux-kontext-pro',
    label: 'FLUX.1 Kontext [pro]',
    replicateModel: 'black-forest-labs/flux-kontext-pro',
    // One input image: presets and custom only, no reference mode.
    maxInputImages: 1,
    costCents: null,
    listPriceUsd: null,
    production: false,
    buildInput: (prompt, images) => ({ prompt, input_image: images[0] }),
    inputFields: ['prompt', 'input_image'],
  },
  {
    // D-2 named GPT Image 1.5; on 2026-12-11 the Replicate API answers 404
    // for openai/gpt-image-1.5 and gpt-image-1 requires the caller's own
    // OpenAI key, so the OpenAI slot of the bake-off is gpt-image-2.
    id: 'gpt-image-2',
    label: 'GPT Image 2 (OpenAI)',
    replicateModel: 'openai/gpt-image-2',
    maxInputImages: 10,
    costCents: null,
    listPriceUsd: null,
    production: false,
    // Cheapest tier per D-2. No input_fidelity field on this model.
    buildInput: (prompt, images) => ({ prompt, input_images: [...images], quality: 'low' }),
    inputFields: ['prompt', 'input_images', 'quality'],
  },
];

export const IMAGE_MODELS: readonly ImageModelSpec[] = [NANO_BANANA, ...CANDIDATES];

/** Ids selectable as IMAGE_MODEL: production specs only. */
export const PRODUCTION_IMAGE_MODEL_IDS = IMAGE_MODELS.filter((m) => m.production).map((m) => m.id) as [
  string,
  ...string[],
];

export const DEFAULT_IMAGE_MODEL_ID = NANO_BANANA.id;

export function findImageModel(id: string): ImageModelSpec | undefined {
  return IMAGE_MODELS.find((m) => m.id === id);
}
