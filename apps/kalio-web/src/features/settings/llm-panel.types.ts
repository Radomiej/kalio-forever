export interface LLMConfigWithSource {
  provider: string;
  model: string;
  baseUrl: string;
  apiKey?: string;
  contextWindowSize: number;
  maxToolAttempts: number;
  source: 'db' | 'env';
}

export interface AddForm {
  name: string;
  provider: string;
  apiKey: string;
  baseUrl: string;
  model: string;
  nameEdited?: boolean;
}

export type ProviderTestState = 'idle' | 'testing' | 'ok' | 'error';

export interface ActiveRuntimeConfig {
  source: 'db' | 'env';
  provider: string;
  model: string;
  baseUrl: string;
  displayName: string;
  credentialId?: string;
}

/** Mirrors the API's provider agent-path checklist (apps/kalio-api .../provider-agent-check.service.ts). */
export interface AgentCheckItem {
  ok: boolean;
  skipped?: boolean;
  error?: string;
}

export interface ProviderAgentChecks {
  keyValid: AgentCheckItem;
  modelAvailable: AgentCheckItem;
  chat: AgentCheckItem;
  toolCalling: AgentCheckItem;
}

export interface ProviderAgentCheckResult {
  ok: boolean;
  latencyMs: number;
  modelCount?: number;
  error?: string;
  checks: ProviderAgentChecks;
}

/** GET /api/llm/env-default: the environment provider, independent of the effective one. Never has a key. */
export interface EnvDefaultProvider {
  provider: string;
  model: string;
  baseUrl: string;
  available: boolean;
}
