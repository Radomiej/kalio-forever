import { describe, expect, it } from 'vitest';
import type { ConfigService } from '@nestjs/config';
import type { Credential } from '@kalio/types';
import type { CredentialsService } from '../credentials/credentials.service';
import type { ImageConfigService } from '../image/image-config.service';
import { OpenAiVideoKeyService } from './openai-video-key.service';

interface Setup {
  saved?: Array<Partial<Credential> & { id: string; key: string }>;
  activeId?: string;
  image?: { provider: string; baseUrl?: string; key: string };
  env?: Record<string, string>;
}

function resolve({ saved = [], activeId, image, env = {} }: Setup) {
  const credentials = {
    getActiveCredentialId: async () => activeId ?? null,
    findAll: async () => saved.map(({ key: _key, ...rest }) => ({ name: rest.id, provider: 'openai', createdAt: 0, ...rest })),
    getApiKey: async (id: string) => saved.find((item) => item.id === id)?.key ?? null,
  };
  const imageConfig = {
    getConfig: async () => ({ provider: image?.provider ?? 'auto', baseUrl: image?.baseUrl }),
    getApiKey: async () => image?.key ?? null,
  };
  const config = { get: (name: string, fallback: string) => env[name] ?? fallback };
  return new OpenAiVideoKeyService(
    credentials as unknown as CredentialsService,
    imageConfig as unknown as ImageConfigService,
    config as unknown as ConfigService,
  ).resolve();
}

describe('OpenAiVideoKeyService', () => {
  it('uses a saved OpenAI key while the chat runs on another provider, preferring the active one', async () => {
    const saved = [
      { id: 'claude', provider: 'anthropic' as const, key: 'sk-ant' },
      { id: 'first', key: 'sk-first' },
      { id: 'second', key: 'sk-second' },
    ];
    await expect(resolve({ saved, activeId: 'claude' })).resolves.toBe('sk-first');
    await expect(resolve({ saved, activeId: 'second' })).resolves.toBe('sk-second');
  });

  it('never takes a key meant for a proxy or a look-alike host', async () => {
    await expect(resolve({
      saved: [
        { id: 'proxy', baseUrl: 'https://proxy.example/v1', key: 'sk-proxy' },
        { id: 'fake', baseUrl: 'https://api.openai.com.evil.example/v1', key: 'sk-fake' },
        { id: 'plain', baseUrl: 'http://api.openai.com/v1', key: 'sk-plain' },
      ],
      image: { provider: 'openai', baseUrl: 'https://proxy.example/v1', key: 'sk-image' },
      env: { LLM_PROVIDER: 'openrouter', LLM_API_KEY: 'sk-or' },
    })).resolves.toBeNull();
  });

  it('falls back to the image settings key, then the .env key', async () => {
    const env = { LLM_API_KEY: 'sk-env' };
    await expect(resolve({ image: { provider: 'openai', key: 'sk-image' }, env })).resolves.toBe('sk-image');
    await expect(resolve({ image: { provider: 'cometapi', key: 'sk-comet' }, env })).resolves.toBe('sk-env');
    await expect(resolve({})).resolves.toBeNull();
  });
});
