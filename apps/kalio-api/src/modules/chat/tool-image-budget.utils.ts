import sharp from 'sharp';
import type { LLMImagePart } from '@kalio/types';

/** Flat estimate when the size cannot be read: ≈ 1568² / 750, the largest image the hydrator sends. */
export const IMAGE_TOKEN_RESERVE = 3_300;
/** Below this long side a downscaled image is not worth sending (docs/spec/tool-image-context-budget.md §2). */
export const MIN_IMAGE_LONG_SIDE = 512;
const PIXELS_PER_TOKEN = 750; // Anthropic's w·h/750; at least OpenAI's tile cost for ≤1568 px images.
const DOWNSCALE_JPEG_QUALITY = 85;

export interface SizedImagePart {
  part: LLMImagePart;
  tokens: number;
  size?: { width: number; height: number };
  downscaled?: boolean;
}

export function imageTokens(width: number, height: number): number {
  return Math.ceil((width * height) / PIXELS_PER_TOKEN);
}

/** Smallest cost any image can be downscaled to (a square at the minimum long side). */
export const MIN_IMAGE_TOKENS = imageTokens(MIN_IMAGE_LONG_SIDE, MIN_IMAGE_LONG_SIDE);

function decode(part: LLMImagePart): Buffer {
  const match = /^data:[^;,]+;base64,(.*)$/s.exec(part.image_url.url);
  if (!match?.[1]) throw new Error('tool image part is not a base64 data URL');
  return Buffer.from(match[1], 'base64');
}

/** Throws when the image cannot be read; the caller falls back to IMAGE_TOKEN_RESERVE. */
export async function measureImagePart(part: LLMImagePart): Promise<SizedImagePart> {
  const { width, height } = await sharp(decode(part)).metadata();
  if (!width || !height) throw new Error('tool image has no dimensions');
  return { part, tokens: imageTokens(width, height), size: { width, height } };
}

/** Re-encodes to at most `maxTokens`; null when that would go below MIN_IMAGE_LONG_SIDE or the size is unknown. */
export async function downscaleImagePart(image: SizedImagePart, maxTokens: number): Promise<SizedImagePart | null> {
  if (!image.size || maxTokens < 1) return null;
  const { width, height } = image.size;
  const scale = Math.sqrt((maxTokens * PIXELS_PER_TOKEN) / (width * height));
  const target = { width: Math.floor(width * scale), height: Math.floor(height * scale) };
  if (Math.max(target.width, target.height) < MIN_IMAGE_LONG_SIDE) return null;
  const { data, info } = await sharp(decode(image.part))
    .resize({ ...target, fit: 'inside', withoutEnlargement: true })
    .jpeg({ quality: DOWNSCALE_JPEG_QUALITY })
    .toBuffer({ resolveWithObject: true });
  const tokens = imageTokens(info.width, info.height);
  if (tokens > maxTokens) return null;
  return {
    part: { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${data.toString('base64')}` } },
    tokens, size: { width: info.width, height: info.height }, downscaled: true,
  };
}
