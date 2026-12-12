/** OpenAI image model catalogue, request mapping and routing rules (direct api.openai.com). */

export type ImageQuality = 'low' | 'medium' | 'high' | 'xhigh' | 'max' | 'auto';

/** Selectable OpenAI image models (gpt-image family, newest first). */
export const OPENAI_IMAGE_MODELS = [
  'gpt-image-2.6-flare',
  'gpt-image-2.6-sunburst',
  'gpt-image-2.5-flare',
  'gpt-image-2.5-sunburst',
  'gpt-image-2',
  'gpt-image-1',
] as const;

/** Fast everyday model; verified live against POST /v1/images/generations. */
export const DEFAULT_OPENAI_IMAGE_MODEL = 'gpt-image-2.6-flare';

const GPT_IMAGE_SIZES = [
  { size: '1024x1024', ratio: 1 },
  { size: '1536x1024', ratio: 1536 / 1024 },
  { size: '1024x1536', ratio: 1024 / 1536 },
] as const;

export function isGptImageModel(model: string): boolean {
  return /(^|\/)gpt-image/i.test(model);
}

export function isDallEModel(model: string): boolean {
  return /(^|\/)dall-e/i.test(model);
}

/** True for models the OpenAI images API itself serves (not FLUX/Kling/etc). */
export function isOpenAiImageModel(model: string): boolean {
  return isGptImageModel(model) || isDallEModel(model);
}

/** True when the endpoint is OpenAI itself rather than a proxy that may serve other models. */
export function isDirectOpenAi(provider: string | undefined, baseUrl: string | undefined): boolean {
  if (provider !== 'openai') return false;
  return !baseUrl || baseUrl.toLowerCase().includes('api.openai.com');
}

/** Maps any WxH (or "auto") to the nearest size supported by gpt-image models. */
export function mapGptImageSize(size: string): string {
  if (size === 'auto') return 'auto';
  const match = /^(\d+)\s*x\s*(\d+)$/i.exec(size.trim());
  if (!match) return '1024x1024';
  const ratio = Number(match[1]) / Number(match[2]);
  if (!Number.isFinite(ratio) || ratio <= 0) return '1024x1024';
  let best: (typeof GPT_IMAGE_SIZES)[number] = GPT_IMAGE_SIZES[0];
  for (const candidate of GPT_IMAGE_SIZES) {
    if (Math.abs(Math.log(ratio / candidate.ratio)) < Math.abs(Math.log(ratio / best.ratio))) best = candidate;
  }
  return best.size;
}

/** Maps any WxH to a dall-e-3 supported size. */
export function mapDallESize(size: string): string {
  const match = /^(\d+)\s*x\s*(\d+)$/i.exec(size.trim());
  if (!match) return '1024x1024';
  const ratio = Number(match[1]) / Number(match[2]);
  if (ratio > 1.2) return '1792x1024';
  if (ratio < 0.83) return '1024x1792';
  return '1024x1024';
}

/** gpt-image quality: pass through known tiers; anything else becomes "auto". */
export function mapGptImageQuality(quality: string): ImageQuality {
  const q = quality.toLowerCase();
  return q === 'low' || q === 'medium' || q === 'high' || q === 'xhigh' || q === 'max' ? q : 'auto';
}

/**
 * Builds the body for POST /v1/images/generations on OpenAI.
 * gpt-image-*: size/quality/output_format only; never width/height/response_format (rejected as unknown params).
 * dall-e-*: size + hd/standard quality + response_format b64_json.
 */
export function buildOpenAiImagePayload(
  model: string,
  prompt: string,
  size: string,
  quality: string,
  outputFormat: string,
): Record<string, unknown> {
  if (isGptImageModel(model)) {
    return { model, prompt, n: 1, size: mapGptImageSize(size), quality: mapGptImageQuality(quality), output_format: outputFormat };
  }
  // b64_json keeps the image in the response: a URL response would be downloaded with the provider's auth headers.
  const payload: Record<string, unknown> = { model, prompt, n: 1, size: mapDallESize(size), response_format: 'b64_json' };
  if (/dall-e-3/i.test(model)) payload['quality'] = ['high', 'xhigh', 'max'].includes(quality) ? 'hd' : 'standard';
  return payload;
}

export type OpenAiModelResolution = { model: string; substitutedFrom?: string };

/**
 * Routing rule for provider=openai: a non-OpenAI model (flux-*, kling-*, ...) is never forwarded to OpenAI.
 * Fall back to the configured model when it is an OpenAI image model, else to DEFAULT_OPENAI_IMAGE_MODEL.
 */
export function resolveOpenAiImageModel(requested: string, configured: string | undefined): OpenAiModelResolution {
  if (isOpenAiImageModel(requested)) return { model: requested };
  const fallback = configured && isOpenAiImageModel(configured) ? configured : DEFAULT_OPENAI_IMAGE_MODEL;
  return { model: fallback, substitutedFrom: requested };
}
