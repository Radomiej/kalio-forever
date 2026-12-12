import { isLocalLlmProviderConfig, PROVIDER_LABELS } from './llm-provider-settings';
import type { ActiveRuntimeConfig, EnvDefaultProvider, LLMConfigWithSource } from './llm-panel.types';

export function buildLLMPanelDerivedState({
  activeRuntimeConfig,
  runtimeConfig,
  lastEnvRuntimeConfig,
  showForm,
  allowsKeylessAuth,
  activeId,
  envDefault,
}: {
  activeRuntimeConfig: ActiveRuntimeConfig | null;
  runtimeConfig: LLMConfigWithSource | null;
  lastEnvRuntimeConfig: LLMConfigWithSource | null;
  showForm: boolean;
  allowsKeylessAuth: boolean;
  activeId: string | null;
  /** GET /llm/env-default; null when unavailable (older server) so the legacy session-based inference applies. */
  envDefault: EnvDefaultProvider | null;
}) {
  const envRuntimeSnapshot = runtimeConfig?.source === 'env' ? runtimeConfig : lastEnvRuntimeConfig;
  // GET /llm/env-default exposes the env provider even while a saved provider is in use, so the server-default
  // row stays visible. Without it (older server) fall back to what GET /llm/config reported this session.
  // The test-only mock is shown as a notice, never as a selectable choice.
  const envProvider = envDefault?.provider ?? envRuntimeSnapshot?.provider;
  const showEnvFallback = runtimeConfig !== null && (envDefault
    ? envDefault.available
    : (!activeId || (lastEnvRuntimeConfig !== null && envRuntimeSnapshot?.provider.toLowerCase() !== 'mock')));
  return {
    showEnvFallback,
    envFallbackProviderId: envProvider ?? 'env',
    envFallbackProviderLabel: envProvider ? (PROVIDER_LABELS[envProvider] ?? envProvider) : undefined,
    envFallbackModel: envDefault?.model ?? envRuntimeSnapshot?.model,
    providerEmptyStateMessage: runtimeConfig?.source === 'env'
      ? 'No credentials configured. Runtime currently uses the env fallback.'
      : 'No credentials configured. Add one below.',
    activeProviderLabel: activeRuntimeConfig
      ? (PROVIDER_LABELS[activeRuntimeConfig.provider] ?? activeRuntimeConfig.provider)
      : 'Not configured',
    activeProviderModel: activeRuntimeConfig?.model || 'No model selected',
    activeProviderSource: activeRuntimeConfig
      ? (activeRuntimeConfig.source === 'env' ? 'env fallback' : 'database')
      : 'unknown',
    showWindowsLocalHint: Boolean(
      (activeRuntimeConfig && isLocalLlmProviderConfig(activeRuntimeConfig.provider, activeRuntimeConfig.baseUrl || undefined))
        || (showForm && allowsKeylessAuth),
    ),
  };
}
