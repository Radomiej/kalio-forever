import type { LLMProviderType } from '@kalio/types';

export type ClaudeAuthMode = 'subscription' | 'apiKey';
export type ClaudeEnvironment = Record<string, string | undefined>;

export const CLAUDE_AUTH_MODE_SETTING = 'claude.authMode';
export const ANTHROPIC_PROVIDER: LLMProviderType = 'anthropic';
const DEFAULT_ANTHROPIC_ROOT_URL = 'https://api.anthropic.com';

export class ClaudeApiKeyMissingError extends Error {
  constructor() {
    super('Claude authentication is set to "Anthropic API key", but no Anthropic credential is saved. '
      + 'Add one under Settings -> Providers, or switch Settings -> Agent runtimes -> Claude Code to "Claude subscription login".');
    this.name = 'ClaudeApiKeyMissingError';
  }
}

export function parseClaudeAuthMode(value: unknown): ClaudeAuthMode {
  return value === 'apiKey' ? 'apiKey' : 'subscription';
}

/** Claude Code and the Agent SDK append /v1/messages themselves, so they expect the API root. */
export function normalizeAnthropicRootUrl(baseUrl: string | undefined): string {
  const trimmed = baseUrl?.trim().replace(/\/+$/, '').replace(/\/v1$/i, '').replace(/\/+$/, '');
  return trimmed ? trimmed : DEFAULT_ANTHROPIC_ROOT_URL;
}

/** Subscription mode for the Agent SDK: never forward API credentials, rely on the local Claude login. */
export function buildClaudeSubscriptionEnvironment(base: NodeJS.ProcessEnv): ClaudeEnvironment {
  return {
    ...base,
    ANTHROPIC_API_KEY: undefined,
    ANTHROPIC_AUTH_TOKEN: undefined,
    CLAUDE_CODE_USE_BEDROCK: undefined,
    CLAUDE_CODE_USE_VERTEX: undefined,
    CLAUDE_AGENT_SDK_CLIENT_APP: 'kalio/claude-agent-sdk',
  };
}

/**
 * API-key mode: the saved Anthropic credential is the only credential. The base URL is always set
 * explicitly (an inherited ANTHROPIC_BASE_URL may point at someone else's gateway) and the config
 * dir is isolated so a personal ~/.claude login is never mixed in.
 */
export function buildClaudeApiKeyEnvironment(
  base: NodeJS.ProcessEnv,
  credential: { apiKey: string; baseUrl?: string },
  configDir: string,
): ClaudeEnvironment {
  return {
    ...base,
    ANTHROPIC_API_KEY: credential.apiKey,
    ANTHROPIC_BASE_URL: normalizeAnthropicRootUrl(credential.baseUrl),
    ANTHROPIC_AUTH_TOKEN: undefined,
    CLAUDE_CODE_OAUTH_TOKEN: undefined,
    CLAUDE_CODE_USE_BEDROCK: undefined,
    CLAUDE_CODE_USE_VERTEX: undefined,
    CLAUDE_CODE_USE_FOUNDRY: undefined,
    CLAUDE_CONFIG_DIR: configDir,
    CLAUDE_AGENT_SDK_CLIENT_APP: 'kalio/claude-agent-sdk',
  };
}
