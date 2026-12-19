import type { LLMToolCall } from '@kalio/types';
import type { ContextManagedLLMMessage } from '../../../common/utils/context-managed-llm-message.util';
import type { LLMToolDef, StreamChatOptions } from '../llm.types';
import { LLMProviderError } from './base-openai-compatible.provider';
import { rememberReasoningItems } from './openai-responses-reasoning.cache';
import { PREFIX_DEBUG_ENV, responsesRequestFingerprint } from './openai-responses.fingerprint';
import { buildResponsesRequestBody, parseResponsesUsage } from './openai-responses.mapping';

export interface ResponsesTransportContext {
  providerName: string;
  model: string;
  debug(message: string, meta?: Record<string, unknown>): void;
  warn(message: string): void;
  fetchStream(body: string, abortSignal?: AbortSignal, requestTimeoutMs?: number): Promise<Response>;
  buildHttpError(status: number, statusText: string, errorText: string): LLMProviderError;
  normalizeThrownError(err: unknown): LLMProviderError;
  parseStructuredOutput(
    raw: string,
    structuredOutput: NonNullable<StreamChatOptions['structuredOutput']>,
  ): { value: unknown; mode: string };
}

interface PendingCall {
  callId: string;
  name: string;
  argsRaw: string;
}

type SseEvent = Record<string, unknown>;

function str(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined;
}

function rec(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function streamErrorCode(code: string | undefined): LLMProviderError['code'] {
  if (code === 'insufficient_quota' || code === 'quota_exceeded') return 'LLM_QUOTA';
  if (code === 'rate_limit_exceeded') return 'LLM_RATE_LIMIT';
  if (code === 'server_error' || code === 'overloaded') return 'LLM_PROVIDER_DOWN';
  return 'LLM_ERROR';
}

/** Streams one /v1/responses request and maps it to Kalio chunks and tool calls. */
export async function streamOpenAIResponses(
  ctx: ResponsesTransportContext,
  messages: ContextManagedLLMMessage[],
  tools: LLMToolDef[],
  options: StreamChatOptions,
): Promise<LLMToolCall[]> {
  const { sessionId, messageId, onChunk, onToolArgChunk, abortSignal, structuredOutput } = options;
  if (abortSignal?.aborted) return [];

  const body = buildResponsesRequestBody(ctx.model, messages, tools, options);
  if (process.env[PREFIX_DEBUG_ENV] === 'true') {
    ctx.warn(`[prefix-debug] session=${sessionId ?? 'none'} model=${ctx.model} ${responsesRequestFingerprint(body)}`);
  }
  const response = await ctx.fetchStream(body, abortSignal, options.requestTimeoutMs);
  if (!response.ok || !response.body) {
    const errorText = await response.text().catch(() => '');
    throw ctx.buildHttpError(response.status, response.statusText, errorText);
  }
  ctx.debug(`[${ctx.providerName}] Responses stream started`, { status: response.status, model: ctx.model });

  const pending = new Map<number, PendingCall>();
  let structuredRaw = '';
  let terminal = false;
  let truncated = false;
  const reasoningItems: Array<Record<string, unknown>> = [];

  const slot = (event: SseEvent): PendingCall => {
    const index = typeof event['output_index'] === 'number' ? event['output_index'] : 0;
    let call = pending.get(index);
    if (!call) {
      call = { callId: '', name: '', argsRaw: '' };
      pending.set(index, call);
    }
    return call;
  };

  const handle = (event: SseEvent): void => {
    const type = str(event['type']);
    switch (type) {
      case 'response.output_text.delta':
      case 'response.refusal.delta': {
        const delta = str(event['delta']);
        if (!delta) return;
        if (structuredOutput) structuredRaw += delta;
        else onChunk({ delta, done: false, sessionId, messageId });
        return;
      }
      case 'response.reasoning_summary_text.delta':
      case 'response.reasoning_text.delta': {
        const delta = str(event['delta']);
        if (delta) onChunk({ delta, done: false, sessionId, messageId, thinking: true });
        return;
      }
      case 'response.output_item.added':
      case 'response.output_item.done': {
        const item = rec(event['item']);
        if (item?.['type'] === 'reasoning' && type === 'response.output_item.done') {
          reasoningItems.push(item);
          return;
        }
        if (item?.['type'] !== 'function_call') return;
        const call = slot(event);
        call.callId = str(item['call_id']) ?? call.callId;
        call.name = str(item['name']) ?? call.name;
        const finalArgs = type === 'response.output_item.done' ? str(item['arguments']) : undefined;
        if (finalArgs !== undefined) call.argsRaw = finalArgs;
        if (type === 'response.output_item.added') onToolArgChunk?.(call.name, 0);
        return;
      }
      case 'response.function_call_arguments.delta': {
        const delta = str(event['delta']);
        if (delta === undefined) return;
        const call = slot(event);
        call.argsRaw += delta;
        onToolArgChunk?.(call.name, delta.length);
        return;
      }
      case 'response.function_call_arguments.done': {
        const call = slot(event);
        call.argsRaw = str(event['arguments']) ?? call.argsRaw;
        call.name = str(event['name']) ?? call.name;
        return;
      }
      case 'response.completed':
      case 'response.incomplete': {
        const resp = rec(event['response']);
        const usage = parseResponsesUsage(resp?.['usage']);
        if (usage) onChunk({ delta: '', done: false, sessionId, messageId, usage });
        if (type === 'response.incomplete') {
          const reason = str(rec(resp?.['incomplete_details'])?.['reason']);
          truncated = reason === 'max_output_tokens';
          ctx.warn(`[${ctx.providerName}] Response incomplete: ${reason ?? 'unknown'}`);
        }
        terminal = true;
        onChunk({ delta: '', done: true, sessionId, messageId });
        return;
      }
      case 'response.failed':
      case 'error': {
        const err = type === 'error' ? event : rec(rec(event['response'])?.['error']) ?? {};
        const code = str(err['code']);
        throw new LLMProviderError(
          streamErrorCode(code),
          `[${ctx.providerName}] Responses stream error${code ? ` (${code})` : ''}: ${str(err['message']) ?? 'unknown error'}`,
        );
      }
      default:
        return;
    }
  };

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    while (true) {
      if (abortSignal?.aborted) return [];
      const { done, value } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() ?? '';
      for (const line of lines) {
        const trimmed = line.trim();
        if (!trimmed.startsWith('data:')) continue;
        const data = trimmed.slice(5).trim();
        if (data === '[DONE]' || data.length === 0) continue;
        let parsed: SseEvent;
        try {
          parsed = JSON.parse(data) as SseEvent;
        } catch {
          ctx.warn(`[${ctx.providerName}] Failed to parse Responses SSE chunk: ${data.slice(0, 100)}`);
          continue;
        }
        handle(parsed);
      }
    }
  } catch (err) {
    if (abortSignal?.aborted) throw err;
    throw ctx.normalizeThrownError(err);
  } finally {
    reader.releaseLock();
  }

  if (!terminal && !abortSignal?.aborted) {
    throw new LLMProviderError('LLM_PROVIDER_DOWN', `[${ctx.providerName}] Responses stream ended before response.completed`);
  }

  const toolCalls: LLMToolCall[] = [];
  for (const [, call] of [...pending.entries()].sort((a, b) => a[0] - b[0])) {
    let args: Record<string, unknown>;
    try {
      args = call.argsRaw.trim().length > 0 ? JSON.parse(call.argsRaw) as Record<string, unknown> : {};
    } catch {
      // max_output_tokens cuts the last call short: drop it (docs/spec/llm-output-truncation.md).
      if (truncated) continue;
      throw new LLMProviderError(
        'LLM_BAD_TOOL_ARGS',
        `[${ctx.providerName}] Tool call ${call.name || 'unknown'} streamed malformed JSON arguments`,
      );
    }
    toolCalls.push({ id: call.callId || `call_${Date.now()}_${toolCalls.length}`, name: call.name, args });
  }

  // Stateless mode: replay this response's reasoning with its function calls on the next request (T-49).
  if (toolCalls.length > 0) rememberReasoningItems(toolCalls[0].id, reasoningItems);

  if (structuredOutput && !abortSignal?.aborted && structuredRaw.trim().length > 0) {
    const parsed = ctx.parseStructuredOutput(structuredRaw, structuredOutput);
    if (parsed.mode !== 'strict') ctx.warn(`[${ctx.providerName}] Recovered structured output via ${parsed.mode}`);
    options.onStructuredOutput?.(parsed.value);
  } else if (structuredOutput && !abortSignal?.aborted && toolCalls.length === 0) {
    throw new LLMProviderError('LLM_BAD_STRUCTURED_OUTPUT', `[${ctx.providerName}] Structured output response was empty`);
  }
  if (truncated && !abortSignal?.aborted) options.onOutputTruncated?.({ providerReason: 'max_output_tokens' });

  return toolCalls;
}
