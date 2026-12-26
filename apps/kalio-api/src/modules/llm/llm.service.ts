import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { ExecutionProfile, LLMToolCall, LLMConfig, LLMProviderType } from '@kalio/types';
import type { ILLMProvider, ProviderConfig, LLMToolDef, StreamChatOptions } from './llm.types';
import { createRuntimeLLMProvider } from './providers/provider-factory';
import { CredentialsService } from '../credentials/credentials.service';
import { TimeoutSettingsService } from '../credentials/timeout-settings.service';
import type { ContextManagedLLMMessage } from '../../common/utils/context-managed-llm-message.util';
import { assertDirectLLMConfig } from './direct-llm-config';
import { ProviderStreamLimiterService } from './provider-stream-limiter.service';
import { isLocalLlmProvider } from '../../common/utils/local-llm-provider.util';

export type { ILLMProvider, StreamChatOptions, LLMToolDef } from './llm.types';

@Injectable()
export class LLMService {
  private readonly logger = new Logger(LLMService.name);
  /** Cached fallback provider built from the current effective .env config. */
  private envProvider: ILLMProvider | null = null;
  private envProviderKey = '';
  private readonly envConfig: ProviderConfig;
  private readonly forceEnvLlm: boolean;

  constructor(
    private readonly config: ConfigService,
    private readonly credentialsService: CredentialsService,
    private readonly timeoutSettings: TimeoutSettingsService,
    private readonly streamLimiter: ProviderStreamLimiterService,
  ) {
    const apiKey = this.config.get<string>('LLM_API_KEY', '').trim();
    const provider = (this.config.get<string>('LLM_PROVIDER', '').trim() || 'openai') as LLMProviderType;
    const configuredBaseUrl = this.config.get<string>('LLM_BASE_URL', '').trim();
    const model = this.config.get<string>('LLM_MODEL', '').trim();
    this.forceEnvLlm = this.config.get<string>('KALIO_FORCE_ENV_LLM', '') === '1';

    const baseUrl = configuredBaseUrl === 'mock' ? undefined : configuredBaseUrl;

    this.envConfig = { provider, apiKey, model, baseUrl };

    if (this.forceEnvLlm) {
      this.logger.warn('LLM provider forced to env config; active DB credential is ignored');
    } else if (provider === 'mock') {
      this.logger.log('Explicit mock LLM provider configured');
    } else if (!model) {
      this.logger.log('Direct LLM not configured; CLI agents remain available');
    } else {
      this.logger.log(`LLM provider (env fallback): ${provider} / ${model}`);
    }
  }

  private getProviderConfigKey(config: ProviderConfig): string {
    return [config.provider, config.apiKey, config.model, config.baseUrl ?? ''].join('::');
  }

  private normalizeEnvDisplayValue(value?: string): string {
    return value === 'mock' ? '' : (value ?? '');
  }

  private async getEffectiveEnvConfig(): Promise<ProviderConfig> {
    const modelOverride = await this.credentialsService.getEnvModelOverride();

    return {
      ...this.envConfig,
      model: modelOverride ?? this.envConfig.model,
      baseUrl: this.envConfig.baseUrl === 'mock' ? undefined : this.envConfig.baseUrl,
    };
  }

  private getOrCreateEnvProvider(config: ProviderConfig): ILLMProvider {
    const nextKey = this.getProviderConfigKey(config);
    if (!this.envProvider || nextKey !== this.envProviderKey) {
      this.envProvider = createRuntimeLLMProvider(config);
      this.envProviderKey = nextKey;
    }
    return this.envProvider;
  }

  /**
   * Returns the active provider: DB-selected credential > .env fallback.
   * Called per-request so credential changes are reflected immediately.
   */
  private async getActiveProvider(): Promise<{ provider: ILLMProvider; config: ProviderConfig }> {
    if (!this.forceEnvLlm) {
      const dbConfig = await this.credentialsService.getActiveProviderConfig();
      if (dbConfig) {
        this.logger.log(`LLM provider: ${dbConfig.provider} / ${dbConfig.model} (from DB)`);
        return { provider: createRuntimeLLMProvider(dbConfig), config: dbConfig };
      }
    }

    const envConfig = await this.getEffectiveEnvConfig();
    return { provider: this.getOrCreateEnvProvider(envConfig), config: envConfig };
  }

  async streamChatWithConfig(
    config: ProviderConfig,
    messages: ContextManagedLLMMessage[],
    tools: LLMToolDef[],
    options: StreamChatOptions,
  ): Promise<LLMToolCall[]> {
    return this.runStreamChatWithConfig(config, messages, tools, await this.withGenerationDefaults(options, config));
  }

  async streamChat(
    messages: ContextManagedLLMMessage[],
    tools: LLMToolDef[],
    options: StreamChatOptions,
  ): Promise<LLMToolCall[]> {
    const active = await this.getActiveProvider();
    return this.runStreamChatWithConfig(
      active.config,
      messages,
      tools,
      await this.withGenerationDefaults(options, active.config),
      active.provider,
    );
  }

  async streamChatWithExecutionProfile(
    profile: ExecutionProfile,
    messages: ContextManagedLLMMessage[],
    tools: LLMToolDef[],
    options: StreamChatOptions,
  ): Promise<LLMToolCall[]> {
    if (profile.kind !== 'direct-llm') {
      throw new BadRequestException('Direct LLM execution requires a direct-llm execution profile.');
    }

    const config = await this.getExecutionProfileConfig(profile);
    return this.runStreamChatWithConfig(
      config,
      messages,
      tools,
      await this.withGenerationDefaults({ ...options, modelOverride: undefined }, config),
    );
  }

  private async withGenerationDefaults(options: StreamChatOptions, config: ProviderConfig): Promise<StreamChatOptions> {
    if (options.maxOutputTokens !== undefined) {
      return options;
    }
    const { maxTokens, maxTokensIsDefault } = await this.credentialsService.getGenerationSettings();
    // Claude's thinking counts against the limit, so its adapter knows better defaults per model (T-86).
    if (maxTokensIsDefault && config.provider === 'anthropic') return options;
    return { ...options, maxOutputTokens: maxTokens };
  }

  async getConfig(): Promise<LLMConfig & { source: 'db' | 'env' }> {
    if (!this.forceEnvLlm) {
      const dbConfig = await this.credentialsService.getActiveProviderConfig();
      if (dbConfig) {
        return {
          provider: dbConfig.provider as LLMProviderType,
          apiKey: '',  // never expose in API
          baseUrl: dbConfig.baseUrl ?? '',
          model: dbConfig.model,
          source: 'db',
        };
      }
    }

    const envConfig = await this.getEffectiveEnvConfig();

    return {
      provider: envConfig.provider as LLMProviderType,
      apiKey: '',
      baseUrl: this.normalizeEnvDisplayValue(envConfig.baseUrl),
      model: envConfig.model,
      source: 'env',
    };
  }

  private async getExecutionProfileConfig(profile: ExecutionProfile): Promise<ProviderConfig> {
    if (profile.authProfileId) {
      const credentialConfig = await this.credentialsService.getProviderConfigForCredential(profile.authProfileId);
      if (!credentialConfig) {
        throw new BadRequestException(`Credential for execution profile is unavailable: ${profile.authProfileId}`);
      }
      if (profile.provider && credentialConfig.provider !== profile.provider) {
        throw new BadRequestException(`Credential provider does not match execution profile ${profile.id}.`);
      }
      return { ...credentialConfig, model: profile.model || credentialConfig.model };
    }

    const active = await this.getActiveProvider();
    if (profile.provider && active.config.provider !== profile.provider) {
      throw new BadRequestException(`Execution profile ${profile.id} is not bound to the active provider.`);
    }
    return { ...active.config, model: profile.model || active.config.model };
  }

  /**
   * Models of the EFFECTIVE provider (the one `getConfig()` reports), tagged with that provider so callers
   * never present one provider's list under another provider's name.
   */
  async getActiveModelsWithProvider(): Promise<{ models: string[]; provider: string; source: 'db' | 'env' }> {
    const dbConfig = this.forceEnvLlm ? null : await this.credentialsService.getActiveProviderConfig();
    const config = dbConfig ?? await this.getEffectiveEnvConfig();
    const source = dbConfig ? 'db' : 'env';
    if (!config.model && config.provider !== 'mock') return { models: [], provider: config.provider, source };
    const models = await this.credentialsService.getModelsForProviderConfig(config);
    return { models, provider: config.provider, source };
  }

  async getActiveModels(): Promise<string[]> {
    return (await this.getActiveModelsWithProvider()).models;
  }

  /**
   * The environment-configured provider, independent of whether a saved credential currently overrides it.
   * Never exposes the key; `available` means the server could actually use it if selected.
   */
  async getEnvDefault(): Promise<{ provider: string; model: string; baseUrl: string; available: boolean }> {
    const env = await this.getEffectiveEnvConfig();
    const isMock = env.provider === 'mock';
    const usable = isMock
      || (env.model.length > 0 && (env.apiKey.length > 0 || isLocalLlmProvider(env.provider, env.baseUrl)));
    return {
      provider: env.provider,
      model: env.model,
      baseUrl: this.normalizeEnvDisplayValue(env.baseUrl),
      available: usable,
    };
  }

  async updateActiveModel(model: string): Promise<LLMConfig & { source: 'db' | 'env' }> {
    const normalizedModel = model.trim();
    if (normalizedModel.length === 0) {
      throw new BadRequestException('Model must be a non-empty string');
    }

    const activeCredentialId = this.forceEnvLlm ? null : await this.credentialsService.getActiveCredentialId();
    if (activeCredentialId) {
      await this.credentialsService.updateModel(activeCredentialId, normalizedModel);
    } else {
      await this.credentialsService.setEnvModelOverride(normalizedModel);
    }

    return this.getConfig();
  }

  createProvider(config: ProviderConfig): ILLMProvider {
    assertDirectLLMConfig(config);
    return createRuntimeLLMProvider(config);
  }

  private async runStreamChatWithConfig(
    config: ProviderConfig,
    messages: ContextManagedLLMMessage[],
    tools: LLMToolDef[],
    options: StreamChatOptions,
    provider?: ILLMProvider,
  ): Promise<LLMToolCall[]> {
    const override = options.modelOverride?.trim();
    const effectiveConfig = override && override !== config.model
      ? { ...config, model: override }
      : config;
    assertDirectLLMConfig(effectiveConfig);
    const providerToUse = override && override !== config.model
      ? this.createProvider(effectiveConfig)
      : (provider ?? this.createProvider(effectiveConfig));
    const limiterKey = this.providerLimiterKey(effectiveConfig);
    const maxConcurrent = await this.maxConcurrentStreamsFor(effectiveConfig.provider);
    const requestTimeoutMs = await this.timeoutSettings.getProviderRequestTimeoutMs();
    return this.streamLimiter.run(
      limiterKey,
      maxConcurrent,
      () => providerToUse.streamChat(messages, tools, { ...options, requestTimeoutMs }),
    );
  }

  private providerLimiterKey(config: ProviderConfig): string {
    const base = config.baseUrl?.trim() || 'default';
    return `${config.provider}:${base}`;
  }

  private async maxConcurrentStreamsFor(provider: string): Promise<number> {
    const normalizedProvider = provider.trim().toLowerCase();
    const rawOverrides = this.config.get<string>('LLM_PROVIDER_MAX_CONCURRENT_STREAMS_BY_PROVIDER', '');
    const override = this.maxConcurrentOverride(rawOverrides, normalizedProvider);
    if (override !== undefined) {
      return override;
    }
    const configuredDefault = await this.timeoutSettings.getProviderMaxConcurrentStreams();
    const rawDefault = this.config.get<string>('LLM_PROVIDER_MAX_CONCURRENT_STREAMS', String(configuredDefault));
    const parsed = Number.parseInt(rawDefault, 10);
    return Number.isFinite(parsed) && parsed > 0 ? Math.min(parsed, 20) : 2;
  }

  private maxConcurrentOverride(raw: string, provider: string): number | undefined {
    if (!raw.trim()) {
      return undefined;
    }
    try {
      const parsed = JSON.parse(raw) as unknown;
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return undefined;
      }
      const value = (parsed as Record<string, unknown>)[provider];
      return typeof value === 'number' && Number.isFinite(value) && value > 0
        ? Math.min(Math.floor(value), 20)
        : undefined;
    } catch {
      return undefined;
    }
  }
}
