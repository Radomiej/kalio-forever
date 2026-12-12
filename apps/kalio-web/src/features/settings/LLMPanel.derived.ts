import { isLocalLlmProviderConfig, PROVIDER_LABELS } from './llm-provider-settings';
import type { ActiveRuntimeConfig, LLMConfigWithSource } from './llm-panel.types';

export function buildLLMPanelDerivedState({
  activeRuntimeConfig,
  runtimeConfig,
  lastEnvRuntimeConfig,
  showForm,
  allowsKeylessAuth,
  activeId,
}: {
  activeRuntimeConfig: ActiveRuntimeConfig | null;
  runtimeConfig: LLMConfigWithSource | null;
  lastEnvRuntimeConfig: LLMConfigWithSource | null;
  showForm: boolean;
  allowsKeylessAuth: boolean;
  activeId: string | null;
}) {
  const envRuntimeSnapshot = runtimeConfig?.source === 'env' ? runtimeConfig : lastEnvRuntimeConfig;
  // The env provider is only known once GET /llm/config reported source=env in this session (no endpoint
  // exposes it while a saved provider is in use). Never offer the test-only mock as a choice.
  const showEnvFallback = runtimeConfig !== null
    && (!activeId || (lastEnvRuntimeConfig !== null && envRuntimeSnapshot?.provider.toLowerCase() !== 'mock'));
  return {
    showEnvFallback,
    envFallbackProviderId: envRuntimeSnapshot?.provider ?? 'env',
    envFallbackProviderLabel: envRuntimeSnapshot
      ? (PROVIDER_LABELS[envRuntimeSnapshot.provider] ?? envRuntimeSnapshot.provider)
      : undefined,
    envFallbackModel: envRuntimeSnapshot?.model,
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
