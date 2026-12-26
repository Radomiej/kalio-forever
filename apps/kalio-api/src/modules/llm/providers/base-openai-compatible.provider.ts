import type { ILLMProvider, LLMToolDef, StreamChatOptions } from '../llm.types';
import type { LLMToolCall } from '@kalio/types';
import { Logger } from '@nestjs/common';
import { buildProviderCompatHeaders, resolveLlmProviderBaseUrl } from '../../../common/utils/llm-provider-http.util';
import type { ContextManagedLLMMessage } from '../../../common/utils/context-managed-llm-message.util';
import { getReasoningContent } from '../../../common/utils/context-managed-llm-message.util';
import { parseStructuredOutputResponse } from './structured-output.parser';
import { createIdleTimeout, withIdleTimeoutBody } from './idle-timeout';

export type LLMProviderErrorCode =
  | 'LLM_ERROR'
  | 'LLM_RATE_LIMIT'
  | 'LLM_TIMEOUT'
  | 'LLM_AUTH'
  | 'LLM_PROVIDER_DOWN'
  | 'LLM_QUOTA'
  | 'LLM_BAD_TOOL_ARGS'
  | 'LLM_BAD_STRUCTURED_OUTPUT';

export class LLMProviderError extends Error {
  constructor(
    public readonly code: LLMProviderErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'LLMProviderError';
  }
}

let _toolCallCounter = 0;
function uniqueToolCallId(): string {
  return `call_${Date.now()}_${++_toolCallCounter}`;
}

const MAX_PROVIDER_ATTEMPTS = 3;
const PROVIDER_TIMEOUT_MS = 120_000;
const QUOTA_PROVIDER_ERROR_CODES = new Set(['insufficient_quota', 'quota_exceeded']);

interface ProviderErrorPayload {
  code?: string;
  type?: string;
  message?: string;
}

export class BaseOpenAICompatibleProvider implements ILLMProvider {
  protected readonly logger = new Logger(BaseOpenAICompatibleProvider.name);
  protected readonly providerName: string;
  protected readonly apiKey: string;
  protected readonly model: string;
  protected readonly baseUrl: string;

  constructor(
    providerName: string,
    apiKey: string,
    model: string,
    baseUrl?: string,
  ) {
    this.providerName = providerName;
    this.apiKey = apiKey;
    this.model = model;
    this.baseUrl = resolveLlmProviderBaseUrl(providerName.toLowerCase(), baseUrl);
  }

  async streamChat(
    messages: ContextManagedLLMMessage[],
    tools: LLMToolDef[],
    options: StreamChatOptions,
  ): Promise<LLMToolCall[]> {
    const { sessionId, messageId, onChunk, onToolArgChunk, abortSignal, maxOutputTokens } = options;
    if (abortSignal?.aborted) {
      return [];
    }
    const requestTools = options.structuredOutput && !this.supportsToolsWithStructuredOutput()
      ? []
      : tools;

    const body = JSON.stringify({
      model: this.model,
      messages: messages.map((m) => this.buildRequestMessage(m)),
      stream: true,
      stream_options: { include_usage: true },
      [this.maxOutputTokensParam()]: maxOutputTokens,
      tools: requestTools.length > 0
        ? requestTools.map((t) => ({
            type: 'function',
            function: { name: t.name, description: t.description, parameters: t.parameters },
          }))
        : undefined,
      response_format: options.structuredOutput
        ? { type: 'json_schema', json_schema: options.structuredOutput }
        : undefined,
      provider: this.buildProviderPreferences(options),
      ...this.buildThinkingParams(),
    });

    const response = await this.fetchStreamingResponse(body, abortSignal, options.requestTimeoutMs);

    if (!response.ok || !response.body) {
      const errorText = await response.text().catch(() => '');
      throw this.buildHttpError(response.status, response.statusText, errorText);
    }

    this.logger.debug(`[${this.providerName}] Streaming response started`, {
      status: response.status,
      model: this.model,
    });

    const toolCalls: LLMToolCall[] = [];
    const toolCallBuffers: Record<string, { name: string; argsRaw: string }> = {};
    let structuredOutputRaw = '';
    let finishReason: string | undefined;
    let sawDone = false;
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = '';

    try {
      while (true) {
        if (abortSignal?.aborted) {
          return [];
        }
        const { done, value } = await reader.read();
        // The last line may come without a line break.
        buffer += done ? `${decoder.decode()}\n` : decoder.decode(value, { stream: true });
        const lines = buffer.split('\n');
        buffer = lines.pop() ?? '';

        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith('data:')) continue;
          const data = trimmed.slice(5).trim();
          if (data === '[DONE]') {
            sawDone = true;
            onChunk({ delta: '', done: true, sessionId, messageId });
            continue;
          }

          let parsed: Record<string, unknown>;
          try {
            parsed = JSON.parse(data) as Record<string, unknown>;
          } catch {
            this.logger.warn(`[${this.providerName}] Failed to parse SSE chunk: ${data.slice(0, 100)}`);
            continue;
          }

          if (isPlainRecord(parsed['error'])) {
            throw this.buildHttpError(response.status, 'error inside the stream', data);
          }
          const usage = this.parseUsage(parsed['usage']);
          if (usage) {
            onChunk({ delta: '', done: false, sessionId, messageId, usage });
          }

          const choices = parsed['choices'] as Array<Record<string, unknown>> | undefined;
          const choiceFinish = choices?.[0]?.['finish_reason'];
          if (typeof choiceFinish === 'string') finishReason = choiceFinish;
          const delta = choices?.[0]?.['delta'] as Record<string, unknown> | undefined;
          if (!delta) continue;

          const content = delta['content'];
          if (typeof content === 'string' && content) {
            if (options.structuredOutput) {
              structuredOutputRaw += content;
            } else {
              onChunk({ delta: content, done: false, sessionId, messageId });
            }
          }

          // Thinking / reasoning tokens (DeepSeek R1 / MiMo style)
          const reasoning = delta['reasoning_content'];
          if (typeof reasoning === 'string' && reasoning) {
            onChunk({ delta: reasoning, done: false, sessionId, messageId, thinking: true });
          }

          const rawToolCalls = delta['tool_calls'] as Array<Record<string, unknown>> | undefined;
          if (rawToolCalls) {
            for (const tc of rawToolCalls) {
              const idx = String(tc['index'] ?? 0);
              const fn = tc['function'] as Record<string, unknown> | undefined;
              if (!toolCallBuffers[idx]) {
                toolCallBuffers[idx] = { name: '', argsRaw: '' };
              }
              if (typeof fn?.['name'] === 'string') {
                toolCallBuffers[idx]!.name += fn['name'];
                onToolArgChunk?.(toolCallBuffers[idx]!.name, 0);
              }
              if (typeof fn?.['arguments'] === 'string') {
                toolCallBuffers[idx]!.argsRaw += fn['arguments'];
                onToolArgChunk?.(toolCallBuffers[idx]!.name, fn['arguments'].length);
              }
            }
          }
        }
        if (done) break;
      }
      // Without either marker the connection was cut: half an answer must not be saved as a finished one.
      if (!finishReason && !sawDone && !abortSignal?.aborted) {
        throw new LLMProviderError('LLM_PROVIDER_DOWN', `[${this.providerName}] Stream ended before the answer was finished`);
      }
    } catch (err) {
      if (abortSignal?.aborted) throw err;
      throw this.normalizeThrownError(err);
    } finally {
      reader.releaseLock();
    }

    for (const [, buf] of Object.entries(toolCallBuffers)) {
      let args: Record<string, unknown>;
      try {
        args = buf.argsRaw.trim().length > 0
          ? JSON.parse(buf.argsRaw) as Record<string, unknown>
          : {};
      } catch {
        // finish_reason 'length' cuts the last call short: drop it (docs/spec/llm-output-truncation.md).
        if (finishReason === 'length') continue;
        throw new LLMProviderError(
          'LLM_BAD_TOOL_ARGS',
          `[${this.providerName}] Tool call ${buf.name || 'unknown'} streamed malformed JSON arguments`,
        );
      }
      toolCalls.push({ id: uniqueToolCallId(), name: buf.name, args });
    }

    if (options.structuredOutput && !abortSignal?.aborted && structuredOutputRaw.trim().length > 0) {
      const parsed = this.parseStructuredOutput(structuredOutputRaw, options.structuredOutput);
      if (parsed.mode !== 'strict') {
        this.logger.warn(`[${this.providerName}] Recovered structured output via ${parsed.mode}`);
      }
      options.onStructuredOutput?.(parsed.value);
    } else if (options.structuredOutput && !abortSignal?.aborted && toolCalls.length === 0) {
      throw new LLMProviderError('LLM_BAD_STRUCTURED_OUTPUT', `[${this.providerName}] Structured output response was empty`);
    }

    if (finishReason === 'length' && !abortSignal?.aborted) options.onOutputTruncated?.({ providerReason: 'length' });
    this.logger.debug(`[${this.providerName}] Streaming complete`, { finishReason, toolCallsCount: toolCalls.length });

    return toolCalls;
  }

  protected buildHeaders(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      ...buildProviderCompatHeaders(this.providerName, this.apiKey || undefined),
    };
  }

  /** Name of the output-cap request field. OpenAI's own API rejects `max_tokens` on newer models. */
  protected maxOutputTokensParam(): 'max_tokens' | 'max_completion_tokens' {
    return 'max_tokens';
  }

  /** Path appended to baseUrl for the streaming request. */
  protected streamingEndpointPath(): string {
    return '/chat/completions';
  }

  protected buildThinkingParams(): Record<string, unknown> {
    return {};
  }

  protected buildProviderPreferences(options: StreamChatOptions): Record<string, unknown> | undefined {
    void options;
    return undefined;
  }

  private parseUsage(value: unknown): { promptTokens: number; completionTokens: number; totalTokens?: number; cachedPromptTokens?: number } | null {
    if (!value || typeof value !== 'object') {
      return null;
    }
    const usage = value as Record<string, unknown>;
    const promptTokens = this.readNumber(usage['prompt_tokens'] ?? usage['promptTokens']);
    const completionTokens = this.readNumber(usage['completion_tokens'] ?? usage['completionTokens']);
    const totalTokens = this.readNumber(usage['total_tokens'] ?? usage['totalTokens']);
    if (promptTokens === undefined && completionTokens === undefined && totalTokens === undefined) {
      return null;
    }
    const details = usage['prompt_tokens_details'];
    const cached = details && typeof details === 'object' ? this.readNumber((details as Record<string, unknown>)['cached_tokens']) : undefined;
    return {
      promptTokens: promptTokens ?? 0,
      completionTokens: completionTokens ?? Math.max((totalTokens ?? 0) - (promptTokens ?? 0), 0),
      totalTokens,
      ...(cached ? { cachedPromptTokens: cached } : {}),
    };
  }

  private readNumber(value: unknown): number | undefined {
    return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
  }

  protected parseStructuredOutput(
    raw: string,
    structuredOutput: NonNullable<StreamChatOptions['structuredOutput']>,
  ): { value: unknown; mode: string } {
    const parsed = parseStructuredOutputResponse(raw, structuredOutput);
    if ('value' in parsed) {
      return parsed;
    }
    const detail = parsed.details ? ` (${parsed.details})` : '';
    throw new LLMProviderError(
      'LLM_BAD_STRUCTURED_OUTPUT',
      `[${this.providerName}] Structured output response failed ${parsed.reason}${detail}. Preview: ${parsed.preview}`,
    );
  }

  protected async fetchStreamingResponse(
    body: string,
    abortSignal?: AbortSignal,
    requestTimeoutMs = PROVIDER_TIMEOUT_MS,
  ): Promise<Response> {
    let lastError: unknown;

    for (let attempt = 1; attempt <= MAX_PROVIDER_ATTEMPTS; attempt++) {
      const idle = createIdleTimeout(requestTimeoutMs);
      const timeoutSignal = idle.signal;
      const signal = abortSignal
        ? AbortSignal.any([abortSignal, timeoutSignal])
        : timeoutSignal;

      try {
        const response = await fetch(`${this.baseUrl}${this.streamingEndpointPath()}`, {
          method: 'POST',
          headers: this.buildHeaders(),
          body,
          signal,
        });

        if (response.ok || !this.shouldRetryStatus(response.status)) {
          return withIdleTimeoutBody(response, idle);
        }

        const errorText = await response.text().catch(() => '');
        idle.clear();
        const error = this.buildHttpError(response.status, response.statusText, errorText);
        if (!this.shouldRetryError(error) || attempt === MAX_PROVIDER_ATTEMPTS) {
          throw error;
        }

        this.logger.warn(`[${this.providerName}] transient LLM failure ${response.status}; retrying attempt ${attempt + 1}/${MAX_PROVIDER_ATTEMPTS}`);
        await this.delayBeforeRetry(attempt);
      } catch (err) {
        idle.clear();
        lastError = err;
        if (abortSignal?.aborted) {
          throw err;
        }
        const normalized = this.normalizeThrownError(err);
        if (!this.shouldRetryError(normalized) || attempt === MAX_PROVIDER_ATTEMPTS) {
          throw normalized;
        }
        this.logger.warn(`[${this.providerName}] transient LLM transport failure; retrying attempt ${attempt + 1}/${MAX_PROVIDER_ATTEMPTS}`);
        await this.delayBeforeRetry(attempt);
      }
    }

    throw this.normalizeThrownError(lastError);
  }

  private shouldRetryStatus(status: number): boolean {
    return status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
  }

  private shouldRetryError(err: LLMProviderError): boolean {
    return err.code === 'LLM_RATE_LIMIT' || err.code === 'LLM_PROVIDER_DOWN' || err.code === 'LLM_TIMEOUT';
  }

  protected buildHttpError(status: number, statusText: string, errorText: string): LLMProviderError {
    const providerError = parseProviderErrorPayload(errorText);
    const message = `[${this.providerName}] LLM request failed: ${status} ${statusText} - ${errorText}`;

    if (status === 401 || status === 403) {
      return new LLMProviderError('LLM_AUTH', message);
    }
    if (isQuotaProviderError(providerError)) {
      return new LLMProviderError('LLM_QUOTA', message);
    }
    if (status === 429) {
      return new LLMProviderError('LLM_RATE_LIMIT', message);
    }
    if (status === 408 || status === 500 || status === 502 || status === 503 || status === 504) {
      return new LLMProviderError('LLM_PROVIDER_DOWN', message);
    }
    return new LLMProviderError('LLM_ERROR', message);
  }

  protected normalizeThrownError(err: unknown): LLMProviderError {
    if (err instanceof LLMProviderError) {
      return err;
    }
    if (err instanceof DOMException && err.name === 'TimeoutError') {
      return new LLMProviderError('LLM_TIMEOUT', `[${this.providerName}] LLM request timed out`);
    }
    if (err instanceof Error && err.name === 'TimeoutError') {
      return new LLMProviderError('LLM_TIMEOUT', `[${this.providerName}] LLM request timed out`);
    }
    return new LLMProviderError(
      'LLM_PROVIDER_DOWN',
      `[${this.providerName}] LLM transport failed: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  private async delayBeforeRetry(attempt: number): Promise<void> {
    const jitter = Math.floor(Math.random() * 10);
    await new Promise((resolve) => setTimeout(resolve, 25 * attempt + jitter));
  }

  protected supportsReasoningContentHistory(): boolean {
    return false;
  }

  protected supportsToolsWithStructuredOutput(): boolean {
    return true;
  }

  private buildRequestMessage(message: ContextManagedLLMMessage): Record<string, unknown> {
    if (message.role === 'tool' && message.toolCallId) {
      return { role: 'tool', content: message.content, tool_call_id: message.toolCallId };
    }

    if (message.role === 'assistant') {
      const reasoningContent = this.getReasoningContent(message);

      if (message.toolCalls && message.toolCalls.length > 0) {
        return {
          role: 'assistant',
          content: this.normalizeAssistantContent(message.content),
          ...(reasoningContent ? { reasoning_content: reasoningContent } : {}),
          tool_calls: message.toolCalls.map((tc) => ({
            id: tc.id,
            type: 'function',
            function: { name: tc.name, arguments: JSON.stringify(tc.args) },
          })),
        };
      }

      return {
        role: 'assistant',
        content: reasoningContent ? this.normalizeAssistantContent(message.content) : message.content,
        ...(reasoningContent ? { reasoning_content: reasoningContent } : {}),
      };
    }

    return { role: message.role, content: message.content };
  }

  private getReasoningContent(message: ContextManagedLLMMessage): string | undefined {
    if (!this.supportsReasoningContentHistory()) {
      return undefined;
    }

    const reasoningContent = getReasoningContent(message);
    if (reasoningContent.length === 0) {
      return undefined;
    }

    return reasoningContent;
  }

  private normalizeAssistantContent(content: ContextManagedLLMMessage['content']): ContextManagedLLMMessage['content'] | null {
    return typeof content === 'string' && content.length === 0 ? null : content;
  }
}

function parseProviderErrorPayload(errorText: string): ProviderErrorPayload | null {
  try {
    const parsed = JSON.parse(errorText) as unknown;
    if (!isPlainRecord(parsed)) {
      return null;
    }
    const rawError = isPlainRecord(parsed['error']) ? parsed['error'] : parsed;
    return {
      code: stringValue(rawError['code']),
      type: stringValue(rawError['type']),
      message: stringValue(rawError['message']),
    };
  } catch {
    return null;
  }
}

function isQuotaProviderError(error: ProviderErrorPayload | null): boolean {
  if (!error) {
    return false;
  }
  return matchesQuotaCode(error.code) || matchesQuotaCode(error.type);
}

function matchesQuotaCode(value: string | undefined): boolean {
  return value !== undefined && QUOTA_PROVIDER_ERROR_CODES.has(value.toLowerCase());
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value : undefined;
}
