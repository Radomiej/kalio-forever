import { describe, expect, it } from 'vitest';
import {
  buildClaudeApiKeyEnvironment,
  buildClaudeSubscriptionEnvironment,
  normalizeAnthropicRootUrl,
  parseClaudeAuthMode,
} from './claude-auth-env';

const base: NodeJS.ProcessEnv = {
  PATH: '/usr/bin',
  ANTHROPIC_API_KEY: 'sk-ambient',
  ANTHROPIC_AUTH_TOKEN: 'ambient-token',
  ANTHROPIC_BASE_URL: 'https://someone-elses-gateway.example',
  CLAUDE_CODE_OAUTH_TOKEN: 'oauth-ambient',
  CLAUDE_CODE_USE_BEDROCK: '1',
  CLAUDE_CODE_USE_VERTEX: '1',
  CLAUDE_CONFIG_DIR: '/home/me/.claude',
};

describe('claude auth environment', () => {
  it('defaults unknown modes to subscription', () => {
    expect(parseClaudeAuthMode(undefined)).toBe('subscription');
    expect(parseClaudeAuthMode('bogus')).toBe('subscription');
    expect(parseClaudeAuthMode('apiKey')).toBe('apiKey');
  });

  it.each([
    [undefined, 'https://api.anthropic.com'],
    ['', 'https://api.anthropic.com'],
    ['https://api.anthropic.com/v1', 'https://api.anthropic.com'],
    ['https://api.anthropic.com/v1/', 'https://api.anthropic.com'],
    ['https://proxy.example/anthropic/', 'https://proxy.example/anthropic'],
    ['https://proxy.example/anthropic/v1', 'https://proxy.example/anthropic'],
  ])('normalizes base URL %s to %s', (input, expected) => {
    expect(normalizeAnthropicRootUrl(input)).toBe(expected);
  });

  it('subscription mode strips API credentials and keeps the rest', () => {
    const env = buildClaudeSubscriptionEnvironment(base);
    expect(env['ANTHROPIC_API_KEY']).toBeUndefined();
    expect(env['ANTHROPIC_AUTH_TOKEN']).toBeUndefined();
    expect(env['CLAUDE_CODE_USE_BEDROCK']).toBeUndefined();
    expect(env['CLAUDE_CODE_USE_VERTEX']).toBeUndefined();
    expect(env['PATH']).toBe('/usr/bin');
    expect(env['CLAUDE_AGENT_SDK_CLIENT_APP']).toBe('kalio/claude-agent-sdk');
  });

  it('apiKey mode sets the key, explicit root URL and isolated config dir, and clears OAuth/other providers', () => {
    const env = buildClaudeApiKeyEnvironment(base, { apiKey: 'sk-saved', baseUrl: 'https://api.anthropic.com/v1' }, '/data/claude-config');
    expect(env['ANTHROPIC_API_KEY']).toBe('sk-saved');
    expect(env['ANTHROPIC_BASE_URL']).toBe('https://api.anthropic.com');
    expect(env['CLAUDE_CONFIG_DIR']).toBe('/data/claude-config');
    for (const name of ['ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN', 'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']) {
      expect(env[name]).toBeUndefined();
    }
    expect(env['PATH']).toBe('/usr/bin');
  });

  it('apiKey mode never inherits an ambient base URL when the credential has none', () => {
    const env = buildClaudeApiKeyEnvironment(base, { apiKey: 'sk-saved' }, '/c');
    expect(env['ANTHROPIC_BASE_URL']).toBe('https://api.anthropic.com');
  });
});
