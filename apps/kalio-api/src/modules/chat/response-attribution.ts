import { Logger } from '@nestjs/common';
import type { ExecutionProfile, ResponseAttribution } from '@kalio/types';
import type { ILLMSource } from './interfaces/llm-source.interface';

const logger = new Logger('ResponseAttribution');

/**
 * Resolves the effective runtime/provider/model for one agent loop at generation time.
 * Mirrors LLMServiceAdapter routing: a direct-llm execution profile ignores the request
 * model override; without a profile the override wins over the active provider model.
 * CLI/agent runtimes report the profile's own provider/model. Returns undefined when
 * nothing can be attributed (no profile and no active LLM config).
 */
export async function resolveResponseAttribution(
  request: { executionProfile?: ExecutionProfile; model?: string },
  source: Pick<ILLMSource, 'getConfig'>,
): Promise<ResponseAttribution | undefined> {
  const profile = request.executionProfile;
  const runtimeKind = profile?.kind ?? 'direct-llm';
  const pick = (value: string | undefined): string | undefined => value?.trim() || undefined;
  if (runtimeKind !== 'direct-llm') {
    const model = pick(profile?.model) ?? pick(request.model);
    const provider = pick(profile?.provider);
    return { runtimeKind, ...(provider ? { provider } : {}), ...(model ? { model } : {}) };
  }
  let activeProvider: string | undefined;
  let activeModel: string | undefined;
  try {
    const config = await source.getConfig?.();
    activeProvider = pick(config?.provider);
    activeModel = pick(config?.model);
  } catch (error) {
    logger.warn(`Active LLM config unavailable for attribution: ${error instanceof Error ? error.message : String(error)}`);
  }
  const provider = pick(profile?.provider) ?? activeProvider;
  // A credential-bound profile may use another credential's model; never claim the active model for it.
  const model = profile
    ? pick(profile.model) ?? (profile.authProfileId ? undefined : activeModel)
    : pick(request.model) ?? activeModel;
  if (!provider && !model) return undefined;
  return { runtimeKind, ...(provider ? { provider } : {}), ...(model ? { model } : {}) };
}
