const DEFAULT_XIAOMI_BASE_URL = 'https://token-plan-ams.xiaomimimo.com/v1';

export const XIAOMI_COMPAT_HEADERS: Record<string, string> = {
  'HTTP-Referer': 'https://github.com/RooVetGit/Roo-Cline',
  Referer: 'https://github.com/RooVetGit/Roo-Cline',
  Origin: 'https://github.com/RooVetGit/Roo-Cline',
  'X-Title': 'Roo Code',
  'User-Agent': 'RooCode/3.17.0',
  'X-Client-Source': 'roo-code',
  'X-AI-Code-Tool': 'Roo Code',
  'X-Coding-Agent': 'Roo Code',
};

export const XIAOMI_CROSS_BORDER_HEADER = 'X-MiFE-Allow-Cross-Border-Access';

const DEFAULT_LLM_PROVIDER_BASE_URLS: Record<string, string> = {
  openai: 'https://api.openai.com/v1',
  anthropic: 'https://api.anthropic.com/v1',
  xiaomimimo: DEFAULT_XIAOMI_BASE_URL,
  deepseek: 'https://api.deepseek.com/v1',
  cometapi: 'https://api.cometapi.com/v1',
  openrouter: 'https://openrouter.ai/api/v1',
  ollama: 'http://localhost:11434/v1',
  bitnet: 'http://localhost:8080/v1',
};

const ANTHROPIC_API_VERSION = '2023-06-01';

export const XIAOMI_BASE_URL = DEFAULT_XIAOMI_BASE_URL;

const OPENAI_FALLBACK_BASE_URL = 'https://api.openai.com/v1';

function normalizeProviderKey(provider: unknown): string {
  return typeof provider === 'string' ? provider.toLowerCase() : '';
}

export function readEnvBooleanFlag(value: string | boolean | undefined, defaultValue: boolean): boolean {
  if (value === undefined) {
    return defaultValue;
  }

  if (typeof value === 'boolean') {
    return value;
  }

  const normalized = value.trim().toLowerCase();
  if (normalized === 'true') {
    return true;
  }
  if (normalized === 'false') {
    return false;
  }

  return defaultValue;
}

function xiaomiCompatHeaders(apiKey?: string): Record<string, string> {
  const allowCrossBorderAccess = readEnvBooleanFlag(
    process.env.XIAOMI_MIFE_ALLOW_CROSS_BORDER_ACCESS,
    true,
  );
  return {
    ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
    ...XIAOMI_COMPAT_HEADERS,
    ...(allowCrossBorderAccess ? { [XIAOMI_CROSS_BORDER_HEADER]: 'true' } : {}),
  };
}

export function isBuiltInLlmProvider(provider: string): boolean {
  return normalizeProviderKey(provider) in DEFAULT_LLM_PROVIDER_BASE_URLS;
}

export function requiresExplicitLlmProviderBaseUrl(provider: string): boolean {
  const normalized = provider.trim().toLowerCase();
  if (normalized === 'mock') {
    return false;
  }
  return !isBuiltInLlmProvider(provider);
}

export function resolveLlmProviderBaseUrl(provider: string, baseUrl?: string): string {
  const trimmedBaseUrl = baseUrl?.trim();
  if (trimmedBaseUrl) {
    return trimmedBaseUrl.replace(/\/$/, '');
  }

  return DEFAULT_LLM_PROVIDER_BASE_URLS[normalizeProviderKey(provider)] ?? OPENAI_FALLBACK_BASE_URL;
}

export function buildProviderCompatHeaders(provider: string, apiKey?: string): Record<string, string> {
  if (normalizeProviderKey(provider) === 'xiaomimimo') {
    return xiaomiCompatHeaders(apiKey);
  }

  if (normalizeProviderKey(provider) === 'anthropic') {
    // Chat completions (OpenAI-compat layer) reads Bearer; the native /models endpoint requires x-api-key + version.
    return apiKey
      ? { Authorization: `Bearer ${apiKey}`, 'x-api-key': apiKey, 'anthropic-version': ANTHROPIC_API_VERSION }
      : {};
  }

  return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
}
