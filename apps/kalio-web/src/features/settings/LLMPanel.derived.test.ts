import { describe, expect, it } from 'vitest';
import { buildLLMPanelDerivedState } from './LLMPanel.derived';
import type { LLMConfigWithSource } from './llm-panel.types';

const effective: LLMConfigWithSource = {
  provider: 'anthropic', model: 'claude-haiku-5-5', baseUrl: '', contextWindowSize: 1, maxToolAttempts: 1, source: 'db',
};

function derive(overrides: Partial<Parameters<typeof buildLLMPanelDerivedState>[0]>) {
  return buildLLMPanelDerivedState({
    activeRuntimeConfig: null,
    runtimeConfig: effective,
    lastEnvRuntimeConfig: null,
    showForm: false,
    allowsKeylessAuth: false,
    activeId: 'c1',
    envDefault: null,
    ...overrides,
  });
}

describe('buildLLMPanelDerivedState env default', () => {
  it('shows the server default row from env-default even when the env provider was never effective this session', () => {
    const d = derive({ envDefault: { provider: 'openai', model: 'gpt-6-luna', baseUrl: '', available: true } });
    expect(d.showEnvFallback).toBe(true);
    expect(d.envFallbackProviderId).toBe('openai');
    expect(d.envFallbackProviderLabel).toBe('OpenAI');
    expect(d.envFallbackModel).toBe('gpt-6-luna');
  });

  it('hides the row when the env default is unavailable', () => {
    expect(derive({ envDefault: { provider: 'openai', model: '', baseUrl: '', available: false } }).showEnvFallback).toBe(false);
  });

  it('falls back to session inference when env-default is unavailable on an older server', () => {
    expect(derive({ envDefault: null }).showEnvFallback).toBe(false);
    expect(derive({ envDefault: null, activeId: null }).showEnvFallback).toBe(true);
  });
});
