import type { ExecutionProfile, LLMConfig } from '@kalio/types';

type RuntimeLLMConfig = Pick<LLMConfig, 'provider' | 'model'> & {
  source?: 'db' | 'env' | 'persona' | 'request';
};

export function buildSubagentLLMAuditData(
  runtimeConfig: RuntimeLLMConfig | undefined,
  personaModel: string | undefined,
  requestModel: string | undefined,
  executionProfile?: Pick<ExecutionProfile, 'provider' | 'model'>,
) {
  // Same precedence as the model the branch actually runs (subagent-runtime effectiveModel):
  // execution profile, then request, then persona, then the global active config (T-34).
  const profileModel = executionProfile?.model?.trim();
  const requestOverride = requestModel?.trim();
  const personaOverride = personaModel?.trim();
  const override = profileModel || requestOverride || personaOverride;
  return {
    provider: (profileModel && executionProfile?.provider) || runtimeConfig?.provider,
    model: override || runtimeConfig?.model,
    modelSource: profileModel ? 'profile' : requestOverride ? 'request' : personaOverride ? 'persona' : runtimeConfig?.source,
    personaModel: personaOverride ?? '',
    requestModel: requestOverride ?? '',
  };
}
