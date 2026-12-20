import type { LLMStructuredOutputRequest, LLMToolCall } from '@kalio/types';
import { Logger } from '@nestjs/common';
import type { ILLMProvider, LLMToolDef, StreamChatOptions } from '../llm.types';
import type { ContextManagedLLMMessage } from '../../../common/utils/context-managed-llm-message.util';
import { buildProviderCompatHeaders, resolveLlmProviderBaseUrl } from '../../../common/utils/llm-provider-http.util';
import { LLMProviderError } from './base-openai-compatible.provider';
import { buildAnthropicMessages, buildAnthropicTools } from './anthropic-message-mapper';
import { sanitizeSchemaForAnthropic } from './anthropic-schema-sanitizer';
import { AnthropicStreamAccumulator, mapAnthropicErrorType } from './anthropic-stream';
import { parseStructuredOutputResponse } from './structured-output.parser';
import { createIdleTimeout, withIdleTimeoutBody } from './idle-timeout';

const PROVIDER_NAME = 'anthropic';
const MAX_PROVIDER_ATTEMPTS = 3;
const PROVIDER_TIMEOUT_MS = 120_000;
const DEFAULT_MAX_OUTPUT_TOKENS = 32_000;
const RETRYABLE_STATUSES = new Set([408, 429, 500, 502, 503, 504, 529]);
// Models that think by default with display "omitted" stream empty thinking deltas, so a long thinking phase looks
// like silence to idle budgets (T-86). Asking for summarized thinking keeps the default adaptive mode and streams
// readable progress. Older models are left alone: there, sending `thinking` would switch thinking on.
const ALWAYS_THINKING_MODEL = /^claude-(fable|mythos|opus-5|sonnet-5)/;
// Those models allow 128k output tokens and their thinking counts against max_tokens: at 32k a live Fable 5.2 turn
// spent the whole budget thinking and never wrote its tool call (T-86). Older models keep 32k (some cap at 64k).
const ALWAYS_THINKING_MAX_OUTPUT_TOKENS = 128_000;

/** Native Anthropic Messages API provider (POST {baseUrl}/messages, SSE streaming). */
export class AnthropicProvider implements ILLMProvider {
  private readonly logger = new Logger(AnthropicProvider.name);
  private readonly baseUrl: string;

  constructor(
    private readonly apiKey: string,
    private readonly model: string,
    baseUrl?: string,
  ) {
    this.baseUrl = resolveLlmProviderBaseUrl(PROVIDER_NAME, baseUrl);
  }

  async streamChat(
    messages: ContextManagedLLMMessage[],
    tools: LLMToolDef[],
    options: StreamChatOptions,
  ): Promise<LLMToolCall[]> {
    const { sessionId, messageId, onChunk, onToolArgChunk, abortSignal, structuredOutput } = options;
    if (abortSignal?.aborted) {
      return [];
    }

    const body = JSON.stringify(this.buildRequestBody(messages, tools, options));
    const response = await this.fetchWithRetry(body, abortSignal, options.requestTimeoutMs);
    if (!response.ok || !response.body) {
      const errorText = await response.text().catch(() => '');
      throw this.buildHttpError(response.status, response.statusText, errorText);
    }

    let structuredRaw = '';
    const accumulator = new AnthropicStreamAccumulator(PROVIDER_NAME, {
      onText: (delta) => {
        if (structuredOutput) {
          structuredRaw += delta;
        } else {
          onChunk({ delta, done: false, sessionId, messageId });
        }
      },
      onThinking: (delta) => onChunk({ delta, done: false, sessionId, messageId, thinking: true }),
      onToolArgs: (toolName, deltaChars) => onToolArgChunk?.(toolName, deltaChars),
    });

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (true) {
        if (abortSignal?.aborted) {
          return [];
        }
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';
        for (const line of lines) {
          this.handleSseLine(line, accumulator);
        }
      }
      this.handleSseLine(buffer, accumulator);
    } catch (err) {
      if (abortSignal?.aborted) throw err;
      throw this.normalizeThrownError(err);
    } finally {
      reader.releaseLock();
    }

    if (abortSignal?.aborted) {
      return [];
    }
    if (!accumulator.messageStopped) {
      throw new LLMProviderError('LLM_PROVIDER_DOWN', `[${PROVIDER_NAME}] Stream ended before message_stop`);
    }

    const toolCalls = accumulator.calls;
    const usage = accumulator.usage;
    if (usage) {
      onChunk({ delta: '', done: false, sessionId, messageId, usage });
    }
    onChunk({ delta: '', done: true, sessionId, messageId });

    if (structuredOutput && toolCalls.length === 0) {
      this.deliverStructuredOutput(structuredRaw, accumulator.stopReason, structuredOutput, options);
    }
    if (accumulator.truncated) options.onOutputTruncated?.({ providerReason: 'max_tokens' });
    this.logger.debug(`[${PROVIDER_NAME}] Streaming complete`, {
      stopReason: accumulator.stopReason,
      toolCallsCount: toolCalls.length,
    });
    return toolCalls;
  }

  private buildRequestBody(
    messages: ContextManagedLLMMessage[],
    tools: LLMToolDef[],
    options: StreamChatOptions,
  ): Record<string, unknown> {
    const { system, messages: mapped } = buildAnthropicMessages(messages);
    return {
      model: this.model,
      max_tokens: options.maxOutputTokens
        ?? (ALWAYS_THINKING_MODEL.test(this.model) ? ALWAYS_THINKING_MAX_OUTPUT_TOKENS : DEFAULT_MAX_OUTPUT_TOKENS),
      stream: true,
      // Prompt caching (T-65): Anthropic caches only marked prefixes. The breakpoint on the system prompt covers tools
      // + system; top-level automatic caching moves a second breakpoint to the end of the growing conversation.
      system: system ? [{ type: 'text', text: system, cache_control: { type: 'ephemeral' } }] : undefined,
      cache_control: { type: 'ephemeral' },
      messages: mapped,
      tools: tools.length > 0 ? buildAnthropicTools(tools) : undefined,
      thinking: ALWAYS_THINKING_MODEL.test(this.model) ? { type: 'adaptive', display: 'summarized' } : undefined,
      output_config: options.structuredOutput
        ? { format: { type: 'json_schema', schema: sanitizeSchemaForAnthropic(options.structuredOutput.schema) } }
        : undefined,
    };
  }

  private handleSseLine(line: string, accumulator: AnthropicStreamAccumulator): void {
    const trimmed = line.trim();
    if (!trimmed.startsWith('data:')) return;
    const data = trimmed.slice(5).trim();
    if (!data) return;
    let event: unknown;
    try {
      event = JSON.parse(data);
    } catch {
      this.logger.warn(`[${PROVIDER_NAME}] Failed to parse SSE chunk: ${data.slice(0, 100)}`);
      return;
    }
    if (typeof event === 'object' && event !== null && !Array.isArray(event)) {
      accumulator.handleEvent(event as Record<string, unknown>);
    }
  }

  /** Validates against the ORIGINAL schema: the API only saw the sanitized one. */
  private deliverStructuredOutput(
    raw: string,
    stopReason: string | null,
    request: LLMStructuredOutputRequest,
    options: StreamChatOptions,
  ): void {
    // Any stop other than end_turn (stop_sequence, max_tokens, refusal, tool_use) can cut the JSON short or skip it.
    if (stopReason !== 'end_turn') {
      throw new LLMProviderError(
        'LLM_BAD_STRUCTURED_OUTPUT',
        `[${PROVIDER_NAME}] Structured output is incomplete or refused (stop_reason=${stopReason ?? 'none'}). Preview: ${raw.replace(/\s+/g, ' ').trim().slice(0, 200)}`,
      );
    }
    if (raw.trim().length === 0) {
      throw new LLMProviderError('LLM_BAD_STRUCTURED_OUTPUT', `[${PROVIDER_NAME}] Structured output response was empty`);
    }
    const parsed = parseStructuredOutputResponse(raw, request);
    if (!('value' in parsed)) {
      const detail = parsed.details ? ` (${parsed.details})` : '';
      throw new LLMProviderError(
        'LLM_BAD_STRUCTURED_OUTPUT',
        `[${PROVIDER_NAME}] Structured output response failed ${parsed.reason}${detail}. Preview: ${parsed.preview}`,
      );
    }
    if (parsed.mode !== 'strict') {
      this.logger.warn(`[${PROVIDER_NAME}] Recovered structured output via ${parsed.mode}`);
    }
    options.onStructuredOutput?.(parsed.value);
  }

  private buildHeaders(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      ...buildProviderCompatHeaders(PROVIDER_NAME, this.apiKey || undefined),
    };
  }

  private async fetchWithRetry(
    body: string,
    abortSignal?: AbortSignal,
    requestTimeoutMs = PROVIDER_TIMEOUT_MS,
  ): Promise<Response> {
    let lastError: unknown;
    for (let attempt = 1; attempt <= MAX_PROVIDER_ATTEMPTS; attempt++) {
      const idle = createIdleTimeout(requestTimeoutMs);
      const timeoutSignal = idle.signal;
      const signal = abortSignal ? AbortSignal.any([abortSignal, timeoutSignal]) : timeoutSignal;
      try {
        const response = await fetch(`${this.baseUrl}/messages`, {
          method: 'POST',
          headers: this.buildHeaders(),
          body,
          signal,
        });
        if (response.ok || !RETRYABLE_STATUSES.has(response.status)) {
          return withIdleTimeoutBody(response, idle);
        }
        const errorText = await response.text().catch(() => '');
        idle.clear();
        const error = this.buildHttpError(response.status, response.statusText, errorText);
        if (!isRetryable(error) || attempt === MAX_PROVIDER_ATTEMPTS) throw error;
        this.logger.warn(`[${PROVIDER_NAME}] transient LLM failure ${response.status}; retrying attempt ${attempt + 1}/${MAX_PROVIDER_ATTEMPTS}`);
      } catch (err) {
        idle.clear();
        lastError = err;
        if (abortSignal?.aborted) throw err;
        const normalized = this.normalizeThrownError(err);
        if (!isRetryable(normalized) || attempt === MAX_PROVIDER_ATTEMPTS) throw normalized;
        this.logger.warn(`[${PROVIDER_NAME}] transient LLM transport failure; retrying attempt ${attempt + 1}/${MAX_PROVIDER_ATTEMPTS}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 25 * attempt + Math.floor(Math.random() * 10)));
    }
    throw this.normalizeThrownError(lastError);
  }

  private buildHttpError(status: number, statusText: string, errorText: string): LLMProviderError {
    const message = `[${PROVIDER_NAME}] LLM request failed: ${status} ${statusText} - ${errorText}`;
    if (status === 401 || status === 403) return new LLMProviderError('LLM_AUTH', message);
    if (status === 429) return new LLMProviderError('LLM_RATE_LIMIT', message);
    if (/credit balance is too low/i.test(errorText)) return new LLMProviderError('LLM_QUOTA', message);
    if (RETRYABLE_STATUSES.has(status)) return new LLMProviderError('LLM_PROVIDER_DOWN', message);
    return new LLMProviderError(mapAnthropicErrorType(readErrorType(errorText)), message);
  }

  private normalizeThrownError(err: unknown): LLMProviderError {
    if (err instanceof LLMProviderError) return err;
    if ((err instanceof DOMException || err instanceof Error) && err.name === 'TimeoutError') {
      return new LLMProviderError('LLM_TIMEOUT', `[${PROVIDER_NAME}] LLM request timed out`);
    }
    return new LLMProviderError(
      'LLM_PROVIDER_DOWN',
      `[${PROVIDER_NAME}] LLM transport failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

function isRetryable(err: LLMProviderError): boolean {
  return err.code === 'LLM_RATE_LIMIT' || err.code === 'LLM_PROVIDER_DOWN' || err.code === 'LLM_TIMEOUT';
}

function readErrorType(errorText: string): string {
  try {
    const parsed = JSON.parse(errorText) as { error?: { type?: unknown } };
    return typeof parsed.error?.type === 'string' ? parsed.error.type : '';
  } catch {
    return '';
  }
}
