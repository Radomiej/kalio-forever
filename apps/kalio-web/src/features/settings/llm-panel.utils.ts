import type { Credential } from '@kalio/types';
import {
  PROVIDER_BASE_URLS,
  PROVIDER_DEFAULT_MODELS,
  PROVIDER_LABELS,
} from './llm-provider-settings';
import type { ActiveRuntimeConfig, AddForm, EnvDefaultProvider, LLMConfigWithSource } from './llm-panel.types';

export async function readResponseErrorMessage(res: Response, context: string): Promise<string> {
  const body = await res.text();
  if (!body) {
    return res.statusText ? `HTTP ${res.status}: ${res.statusText}` : `HTTP ${res.status}`;
  }

  const contentType = res.headers.get('content-type') ?? '';
  const looksLikeJson = contentType.toLowerCase().includes('application/json');

  if (!looksLikeJson) {
    return `HTTP ${res.status}: ${body}`;
  }

  try {
    const parsed = JSON.parse(body) as { error?: unknown; message?: unknown };
    if (typeof parsed.error === 'string' && parsed.error.trim().length > 0) {
      return parsed.error;
    }
    if (typeof parsed.message === 'string' && parsed.message.trim().length > 0) {
      return parsed.message;
    }
  } catch (err) {
    console.error(
      `[LLMPanel] Failed to parse ${context} error body`,
      err instanceof Error ? err : new Error(String(err)),
    );
  }

  return `HTTP ${res.status}: ${body}`;
}

export async function apiFetch<T>(path: string, opts?: RequestInit): Promise<T> {
  const method = opts?.method?.toUpperCase() ?? 'GET';
  const res = await fetch(`/api${path}`, {
    headers: { 'Content-Type': 'application/json' },
    cache: method === 'GET' ? 'no-store' : undefined,
    ...opts,
  });
  if (!res.ok) {
    throw new Error(await readResponseErrorMessage(res, `apiFetch(${path})`));
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export function emptyForm(): AddForm {
  return {
    name: PROVIDER_LABELS['openai'] ?? '',
    provider: 'openai',
    apiKey: '',
    baseUrl: PROVIDER_BASE_URLS['openai'] ?? '',
    model: PROVIDER_DEFAULT_MODELS['openai'] ?? '',
    nameEdited: false,
  };
}

export function normalizeOptionalText(value: string): string | undefined {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function normalizeProviderName(name: string, provider: string): string {
  return normalizeOptionalText(name) ?? PROVIDER_LABELS[provider] ?? provider;
}

/** Environment default provider; null when the endpoint is unavailable (older server). */
export async function fetchEnvDefault(): Promise<EnvDefaultProvider | null> {
  try {
    const result = await apiFetch<EnvDefaultProvider>('/llm/env-default');
    return result && typeof result.provider === 'string' ? result : null;
  } catch (err) {
    console.error('[LLMPanel] Failed to load env default provider', err instanceof Error ? err : new Error(String(err)));
    return null;
  }
}

/**
 * The provider/model the runtime really uses. A selected credential only counts while it is in use; when the
 * server runs something else (`selectionNotInUse`), describe the effective config so model lists and labels agree.
 */
export function buildActiveRuntimeConfig(
  activeCredential: Credential | null,
  runtimeConfig: LLMConfigWithSource | null,
  selectionNotInUse = false,
): ActiveRuntimeConfig | null {
  if (activeCredential && !(selectionNotInUse && runtimeConfig)) {
    return {
      source: 'db',
      provider: activeCredential.provider,
      model: activeCredential.model ?? '',
      baseUrl: activeCredential.baseUrl ?? '',
      displayName: activeCredential.name,
      credentialId: activeCredential.id,
    };
  }

  if (!runtimeConfig) {
    return null;
  }

  return {
    source: runtimeConfig.source,
    provider: runtimeConfig.provider,
    model: runtimeConfig.model,
    baseUrl: runtimeConfig.baseUrl,
    displayName: PROVIDER_LABELS[runtimeConfig.provider] ?? runtimeConfig.provider,
  };
}

const MIN_MAX_TOOL_ATTEMPTS = 1;
const MAX_MAX_TOOL_ATTEMPTS = 100;

export function normalizeMaxToolAttempts(size: number): number {
  return Math.max(MIN_MAX_TOOL_ATTEMPTS, Math.min(MAX_MAX_TOOL_ATTEMPTS, Math.round(size)));
}
