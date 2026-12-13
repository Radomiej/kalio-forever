import { describe, expect, it } from 'vitest';
import {
  DEFAULT_OPENAI_IMAGE_MODEL,
  buildOpenAiImagePayload,
  isDirectOpenAi,
  mapDallESize,
  mapGptImageQuality,
  mapGptImageSize,
  resolveOpenAiImageModel,
} from './openai-image.helpers';

describe('openai-image.helpers', () => {
  it('maps arbitrary sizes to the nearest gpt-image size', () => {
    expect(mapGptImageSize('1024x1024')).toBe('1024x1024');
    expect(mapGptImageSize('512x512')).toBe('1024x1024');
    expect(mapGptImageSize('1792x1024')).toBe('1536x1024');
    expect(mapGptImageSize('1024x1792')).toBe('1024x1536');
    expect(mapGptImageSize('1920x1080')).toBe('1536x1024');
    expect(mapGptImageSize('garbage')).toBe('1024x1024');
    expect(mapGptImageSize('auto')).toBe('auto');
  });

  it('maps dall-e sizes and qualities', () => {
    expect(mapDallESize('1536x1024')).toBe('1792x1024');
    expect(mapDallESize('1024x1536')).toBe('1024x1792');
    expect(mapGptImageQuality('HIGH')).toBe('high');
    expect(mapGptImageQuality('xhigh')).toBe('xhigh');
    expect(mapGptImageQuality('standard')).toBe('auto');
  });

  it.each(['gpt-image-2.6-flare', 'gpt-image-2.6-sunburst', 'gpt-image-2.5-flare', 'gpt-image-2', 'gpt-image-1'])(
    'builds a gpt-image payload for %s without width/height/response_format',
    (model) => {
      const payload = buildOpenAiImagePayload(model, 'p', '1536x1024', 'medium', 'png');
      expect(payload).toEqual({ model, prompt: 'p', n: 1, size: '1536x1024', quality: 'medium', output_format: 'png' });
      expect(payload).not.toHaveProperty('width');
      expect(payload).not.toHaveProperty('height');
      expect(payload).not.toHaveProperty('response_format');
    },
  );

  it('builds a dall-e-3 payload with response_format b64_json so no image URL is fetched with provider auth', () => {
    const payload = buildOpenAiImagePayload('dall-e-3', 'p', '1536x1024', 'high', 'png');
    expect(payload).toEqual({ model: 'dall-e-3', prompt: 'p', n: 1, size: '1792x1024', quality: 'hd', response_format: 'b64_json' });
  });

  it('detects direct OpenAI endpoints only', () => {
    expect(isDirectOpenAi('openai', undefined)).toBe(true);
    expect(isDirectOpenAi('openai', 'https://api.openai.com/v1')).toBe(true);
    expect(isDirectOpenAi('openai', 'https://proxy.example.com/v1')).toBe(false);
    expect(isDirectOpenAi('cometapi', undefined)).toBe(false);
  });

  it('routes non-OpenAI models to the configured or default OpenAI model', () => {
    expect(resolveOpenAiImageModel('gpt-image-2', 'flux-schnell')).toEqual({ model: 'gpt-image-2' });
    expect(resolveOpenAiImageModel('flux-schnell', 'gpt-image-2.5-sunburst')).toEqual({ model: 'gpt-image-2.5-sunburst', substitutedFrom: 'flux-schnell' });
    expect(resolveOpenAiImageModel('flux-schnell', 'flux-schnell')).toEqual({ model: DEFAULT_OPENAI_IMAGE_MODEL, substitutedFrom: 'flux-schnell' });
  });
});
