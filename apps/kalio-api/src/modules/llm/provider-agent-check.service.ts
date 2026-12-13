import { Injectable, Logger } from '@nestjs/common';
import { TimeoutSettingsService } from '../credentials/timeout-settings.service';
import {
  buildProviderCompatHeaders,
  requiresExplicitLlmProviderBaseUrl,
  resolveLlmProviderBaseUrl,
} from '../../common/utils/llm-provider-http.util';
import { isLocalLlmProvider } from '../../common/utils/local-llm-provider.util';
import { LLMService } from './llm.service';
import type { LLMToolDef, ProviderConfig } from './llm.types';

export interface AgentCheckItem {
  ok: boolean;
  /** True when the step could not run (an earlier step failed or the endpoint does not support it). */
  skipped?: boolean;
  /** Provider error text on failure. */
  error?: string;
}

export interface ProviderAgentCheckResult {
  ok: boolean;
  latencyMs: number;
  modelCount?: number;
  error?: string;
  checks: {
    keyValid: AgentCheckItem;
    modelAvailable: AgentCheckItem;
    chat: AgentCheckItem;
    toolCalling: AgentCheckItem;
  };
}

const CHECK_TOOL_NAME = 'kalio_check_tool';
// Reasoning models spend output budget before the tool call; 128 caused false toolCalling failures.
const CHECK_MAX_OUTPUT_TOKENS = 1024;
/** Providers whose /models route is optional (custom/local gateways): treat these statuses as "cannot list". */
const MODELS_UNSUPPORTED_STATUSES = new Set([404, 405, 501]);

const CHECK_TOOLS: LLMToolDef[] = [
  {
    name: CHECK_TOOL_NAME,
    description: 'Echo a short text. Used only to verify that the provider accepts and can call tools.',
    parameters: {
      type: 'object',
      properties: { text: { type: 'string', description: 'Text to echo' } },
      required: ['text'],
    },
  },
];

function skipped(): AgentCheckItem {
  return { ok: false, skipped: true };
}

function parseProviderError(status: number, text: string): string {
  try {
    const parsed = JSON.parse(text) as { error?: { message?: string } | string; message?: string };
    if (typeof parsed.error === 'string' && parsed.error) return parsed.error;
    if (typeof parsed.error === 'object' && parsed.error?.message) return parsed.error.message;
    if (parsed.message) return parsed.message;
  } catch {
    // Body is not JSON; fall through to the status-based message.
  }
  return `Provider error: ${status}`;
}

/**
 * Exercises the same path Kalio uses at runtime: key check against /models, model presence, then one tiny
 * streamed chat request carrying a dummy function tool through the real provider class (Responses API for
 * gpt-6.x, native Messages for Anthropic).
 */
@Injectable()
export class ProviderAgentCheckService {
  private readonly logger = new Logger(ProviderAgentCheckService.name);

  constructor(
    private readonly llm: LLMService,
    private readonly timeoutSettings: TimeoutSettingsService,
  ) {}

  async run(config: ProviderConfig): Promise<ProviderAgentCheckResult> {
    const start = Date.now();
    const checks: ProviderAgentCheckResult['checks'] = {
      keyValid: skipped(),
      modelAvailable: skipped(),
      chat: skipped(),
      toolCalling: skipped(),
    };
    const finish = (extra: Partial<ProviderAgentCheckResult> = {}): ProviderAgentCheckResult => {
      const failed = Object.values(checks).find((item) => !item.ok && !item.skipped);
      const ok = checks.chat.ok && checks.toolCalling.ok;
      return { ok, latencyMs: Date.now() - start, ...(failed?.error ? { error: failed.error } : {}), checks, ...extra };
    };

    if (requiresExplicitLlmProviderBaseUrl(config.provider) && !config.baseUrl?.trim()) {
      checks.keyValid = { ok: false, error: 'baseUrl is required for custom or unrecognized providers' };
      return finish();
    }

    const listing = await this.checkModelsEndpoint(config);
    checks.keyValid = listing.keyValid;
    checks.modelAvailable = listing.modelAvailable;
    if (checks.keyValid.error) {
      return finish({ ...(listing.modelCount !== undefined ? { modelCount: listing.modelCount } : {}) });
    }

    try {
      const calls = await this.llm.streamChatWithConfig(
        config,
        [
          { role: 'system', content: 'You are a connectivity check. Reply briefly.' },
          { role: 'user', content: `Call the tool ${CHECK_TOOL_NAME} with text "ok".` },
        ],
        CHECK_TOOLS,
        {
          sessionId: 'provider-agent-check-session',
          messageId: 'provider-agent-check-msg',
          maxOutputTokens: CHECK_MAX_OUTPUT_TOKENS,
          onChunk: () => { /* drain chunks */ },
        },
      );
      checks.chat = { ok: true };
      checks.toolCalling = calls.some((call) => call.name === CHECK_TOOL_NAME)
        ? { ok: true }
        : { ok: false, error: 'Request with a tool schema succeeded, but the model did not call the test tool' };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.warn(`Agent-path check failed for ${config.provider}/${config.model}: ${message}`);
      checks.chat = { ok: false, error: message };
    }
    return finish({ ...(listing.modelCount !== undefined ? { modelCount: listing.modelCount } : {}) });
  }

  private async checkModelsEndpoint(config: ProviderConfig): Promise<{
    keyValid: AgentCheckItem;
    modelAvailable: AgentCheckItem;
    modelCount?: number;
  }> {
    if (config.provider === 'mock') {
      return { keyValid: { ok: true, skipped: true }, modelAvailable: skipped() };
    }
    const isLocal = isLocalLlmProvider(config.provider, config.baseUrl);
    if (!config.apiKey && !isLocal) {
      return { keyValid: { ok: false, error: 'API key not available' }, modelAvailable: skipped() };
    }
    const endpoint = `${resolveLlmProviderBaseUrl(config.provider, config.baseUrl)}/models`;
    const timeoutMs = await this.timeoutSettings.getProviderTimeoutMs(isLocal);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await fetch(endpoint, {
        headers: buildProviderCompatHeaders(config.provider, config.apiKey || undefined),
        signal: controller.signal,
      });
      if (MODELS_UNSUPPORTED_STATUSES.has(res.status)) {
        // Endpoint not offered by this gateway: the chat step below is the real proof.
        return { keyValid: { ok: true, skipped: true }, modelAvailable: skipped() };
      }
      if (!res.ok) {
        return { keyValid: { ok: false, error: parseProviderError(res.status, await res.text().catch(() => '')) }, modelAvailable: skipped() };
      }
      const json = await res.json() as { data?: Array<string | { id?: string }>; models?: Array<string | { id?: string }> };
      const ids = (json.data ?? json.models ?? [])
        .map((item) => (typeof item === 'string' ? item : item.id ?? ''))
        .filter(Boolean);
      const wanted = config.model.replace(/^models\//, '');
      const available = ids.some((id) => id.replace(/^models\//, '') === wanted);
      return {
        keyValid: { ok: true },
        modelAvailable: ids.length === 0
          ? skipped()
          : available ? { ok: true } : { ok: false, error: `Model "${config.model}" is not in the provider's model list` },
        modelCount: ids.length,
      };
    } catch (err) {
      const message = err instanceof Error && err.name === 'AbortError'
        ? `Request timed out after ${timeoutMs}ms`
        : err instanceof Error ? err.message : String(err);
      return { keyValid: { ok: false, error: message }, modelAvailable: skipped() };
    } finally {
      clearTimeout(timer);
    }
  }
}
