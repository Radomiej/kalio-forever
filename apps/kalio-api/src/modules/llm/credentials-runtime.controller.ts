import { Body, Controller, Param, Post } from '@nestjs/common';
import { CredentialsService } from '../credentials/credentials.service';
import { isLocalLlmProvider } from '../../common/utils/local-llm-provider.util';
import { LLMService, type LLMToolDef } from './llm.service';
import { ProviderAgentCheckService, type AgentCheckItem, type ProviderAgentCheckResult } from './provider-agent-check.service';

@Controller('credentials')
export class CredentialsRuntimeController {
  constructor(
    private readonly credentialsService: CredentialsService,
    private readonly llm: LLMService,
    private readonly agentCheck: ProviderAgentCheckService,
  ) {}

  private runtimeSmokeMessages(): Array<{ role: 'system' | 'user'; content: string }> {
    return [
      {
        role: 'system',
        content: [
          'You are the Kalio LLM runtime smoke-test role.',
          'Verify that the active provider, model, streaming, reasoning, and tool schema transport are usable.',
          'Do not execute tools. Return one compact JSON object with status, providerPath, modelObserved, and notes.',
        ].join(' '),
      },
      {
        role: 'user',
        content: [
          'Run a bounded Kalio runtime readiness smoke.',
          'Confirm only that this request can stream a short response with the supplied tool schema available.',
          'Return JSON only. Do not call any tool and do not perform project work.',
        ].join(' '),
      },
    ];
  }

  private runtimeSmokeTools(): LLMToolDef[] {
    return [
      {
        name: 'runtime_smoke_tool',
        description: 'No-op tool schema used only to verify provider tool-schema transport during readiness smoke.',
        parameters: {
          type: 'object',
          properties: {
            status: { type: 'string' },
            note: { type: 'string' },
          },
          required: ['status'],
        },
      },
    ];
  }

  /** Draft test (key in body): key, model, chat and tool-calling checklist through the real runtime provider. */
  @Post('test')
  async testConnection(
    @Body() body: { provider: string; apiKey: string; model: string; baseUrl?: string },
  ): Promise<ProviderAgentCheckResult> {
    return this.agentCheck.run({
      provider: body.provider,
      apiKey: body.apiKey ?? '',
      model: body.model,
      ...(body.baseUrl ? { baseUrl: body.baseUrl.trim() } : {}),
    });
  }

  /** Saved-credential test (key looked up server-side), same checklist as the draft test. */
  @Post(':id/test-agent')
  async testAgentById(@Param('id') id: string): Promise<ProviderAgentCheckResult> {
    const config = await this.credentialsService.getProviderConfigForCredential(id);
    if (!config) {
      const failed: AgentCheckItem = { ok: false, error: 'Credential not found or API key not available' };
      const skip: AgentCheckItem = { ok: false, skipped: true };
      return {
        ok: false,
        latencyMs: 0,
        error: failed.error,
        checks: { keyValid: failed, modelAvailable: skip, chat: skip, toolCalling: skip },
      };
    }
    return this.agentCheck.run(config);
  }

  @Post(':id/test-completion')
  async testCompletionById(
    @Param('id') id: string,
    @Body() body?: { model?: string; maxOutputTokens?: number },
  ): Promise<{
    ok: boolean;
    latencyMs: number;
    mode: 'runtime_smoke';
    provider: string;
    model: string;
    source: 'db';
    error?: string;
  }> {
    const start = Date.now();
    let smokeProvider = 'unknown';
    let smokeModel = 'unknown';
    try {
      const all = await this.credentialsService.findAll();
      const cred = all.find((c) => c.id === id);
      if (!cred) {
        return {
          ok: false,
          latencyMs: Date.now() - start,
          mode: 'runtime_smoke',
          provider: '',
          model: '',
          source: 'db',
          error: 'Credential not found',
        };
      }
      smokeProvider = cred.provider;
      const requestedModel = typeof body?.model === 'string' ? body.model.trim() : '';
      smokeModel = requestedModel || cred.model || '';
      const maxOutputTokens = body?.maxOutputTokens ?? 64;
      if (!Number.isInteger(maxOutputTokens) || maxOutputTokens < 1 || maxOutputTokens > 256) {
        return {
          ok: false,
          latencyMs: Date.now() - start,
          mode: 'runtime_smoke',
          provider: smokeProvider,
          model: smokeModel,
          source: 'db',
          error: 'maxOutputTokens must be an integer between 1 and 256',
        };
      }

      const isLocal = isLocalLlmProvider(cred.provider, cred.baseUrl ?? undefined);
      const apiKey = await this.credentialsService.getApiKey(id);
      if (!apiKey && !isLocal) {
        return {
          ok: false,
          latencyMs: Date.now() - start,
          mode: 'runtime_smoke',
          provider: cred.provider,
          model: cred.model ?? '',
          source: 'db',
          error: 'API key not available',
        };
      }
      if (!smokeModel) {
        return {
          ok: false,
          latencyMs: Date.now() - start,
          mode: 'runtime_smoke',
          provider: cred.provider,
          model: smokeModel,
          source: 'db',
          error: 'Credential model is not set',
        };
      }

      const providerConfig = {
        provider: cred.provider,
        apiKey: apiKey ?? '',
        model: smokeModel,
        ...(cred.baseUrl ? { baseUrl: cred.baseUrl } : {}),
      };
      await this.llm.streamChatWithConfig(
        providerConfig,
        this.runtimeSmokeMessages(),
        this.runtimeSmokeTools(),
        {
          sessionId: 'credential-completion-test-session',
          messageId: 'credential-completion-test-msg',
          maxOutputTokens,
          onChunk: () => { /* drain chunks */ },
        },
      );
      return {
        ok: true,
        latencyMs: Date.now() - start,
        mode: 'runtime_smoke',
        provider: cred.provider,
        model: smokeModel,
        source: 'db',
      };
    } catch (err) {
      return {
        ok: false,
        latencyMs: Date.now() - start,
        mode: 'runtime_smoke',
        provider: smokeProvider,
        model: smokeModel,
        source: 'db',
        error: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
