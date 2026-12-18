/**
 * Anthropic Messages API SSE event accumulator.
 * Events: message_start, content_block_start/delta/stop, message_delta, message_stop, ping, error.
 */
import type { LLMToolCall } from '@kalio/types';
import { LLMProviderError } from './base-openai-compatible.provider';

export interface AnthropicStreamHandlers {
  onText: (delta: string) => void;
  onThinking: (delta: string) => void;
  onToolArgs: (toolName: string, deltaChars: number) => void;
}

export interface AnthropicUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedPromptTokens?: number;
}

interface BlockState {
  type: string;
  toolId?: string;
  toolName?: string;
  argsRaw: string;
}

export class AnthropicStreamAccumulator {
  stopReason: string | null = null;
  messageStopped = false;
  private readonly blocks = new Map<number, BlockState>();
  private readonly toolCalls: LLMToolCall[] = [];
  private inputTokens = 0;
  private outputTokens = 0;
  private cachedInputTokens = 0;
  private sawUsage = false;
  private malformedToolName: string | undefined;

  constructor(
    private readonly providerName: string,
    private readonly handlers: AnthropicStreamHandlers,
  ) {}

  get calls(): LLMToolCall[] {
    if (this.malformedToolName !== undefined && !this.truncated) {
      throw new LLMProviderError(
        'LLM_BAD_TOOL_ARGS',
        `[${this.providerName}] Tool call ${this.malformedToolName || 'unknown'} streamed malformed JSON arguments`,
      );
    }
    return this.toolCalls;
  }

  /** max_tokens cuts the last tool_use short; such a call is dropped, never run (docs/spec/llm-output-truncation.md). */
  get truncated(): boolean {
    return this.stopReason === 'max_tokens';
  }

  get usage(): AnthropicUsage | null {
    if (!this.sawUsage) return null;
    return {
      promptTokens: this.inputTokens,
      completionTokens: this.outputTokens,
      totalTokens: this.inputTokens + this.outputTokens,
      ...(this.cachedInputTokens > 0 ? { cachedPromptTokens: this.cachedInputTokens } : {}),
    };
  }

  handleEvent(event: Record<string, unknown>): void {
    switch (event['type']) {
      case 'message_start':
        this.readUsage(asRecord(asRecord(event['message'])?.['usage']));
        break;
      case 'content_block_start':
        this.startBlock(event);
        break;
      case 'content_block_delta':
        this.applyDelta(event);
        break;
      case 'content_block_stop':
        this.stopBlock(event);
        break;
      case 'message_delta': {
        const stop = asRecord(event['delta'])?.['stop_reason'];
        if (typeof stop === 'string') this.stopReason = stop;
        this.readUsage(asRecord(event['usage']));
        break;
      }
      case 'message_stop':
        this.messageStopped = true;
        break;
      case 'error':
        throw this.buildStreamError(asRecord(event['error']));
      default:
        break; // ping and unknown future events are ignored
    }
  }

  private startBlock(event: Record<string, unknown>): void {
    const index = readIndex(event);
    const block = asRecord(event['content_block']);
    const type = typeof block?.['type'] === 'string' ? block['type'] : 'unknown';
    const state: BlockState = { type, argsRaw: '' };
    if (type === 'tool_use') {
      state.toolId = typeof block?.['id'] === 'string' ? block['id'] : undefined;
      state.toolName = typeof block?.['name'] === 'string' ? block['name'] : '';
      this.handlers.onToolArgs(state.toolName, 0);
    }
    this.blocks.set(index, state);
  }

  private applyDelta(event: Record<string, unknown>): void {
    const delta = asRecord(event['delta']);
    const state = this.blocks.get(readIndex(event));
    if (!delta) return;
    switch (delta['type']) {
      case 'text_delta':
        if (typeof delta['text'] === 'string' && delta['text']) this.handlers.onText(delta['text']);
        break;
      case 'thinking_delta':
        if (typeof delta['thinking'] === 'string' && delta['thinking']) this.handlers.onThinking(delta['thinking']);
        break;
      case 'input_json_delta':
        if (state && typeof delta['partial_json'] === 'string') {
          state.argsRaw += delta['partial_json'];
          this.handlers.onToolArgs(state.toolName ?? '', delta['partial_json'].length);
        }
        break;
      default:
        break; // signature_delta, citations_delta: not surfaced
    }
  }

  private stopBlock(event: Record<string, unknown>): void {
    const index = readIndex(event);
    const state = this.blocks.get(index);
    this.blocks.delete(index);
    if (!state || state.type !== 'tool_use') return;
    let args: Record<string, unknown> = {};
    if (state.argsRaw.trim().length > 0) {
      try {
        const parsed: unknown = JSON.parse(state.argsRaw);
        args = asRecord(parsed) ?? {};
      } catch {
        // stop_reason arrives after content_block_stop; `calls` decides between drop (max_tokens) and LLM_BAD_TOOL_ARGS.
        this.malformedToolName ??= state.toolName ?? '';
        return;
      }
    }
    this.toolCalls.push({ id: state.toolId ?? `toolu_${this.toolCalls.length}`, name: state.toolName ?? '', args });
  }

  private readUsage(usage: Record<string, unknown> | null): void {
    if (!usage) return;
    const input = num(usage['input_tokens']);
    const cacheCreate = num(usage['cache_creation_input_tokens']);
    const cacheRead = num(usage['cache_read_input_tokens']);
    const output = num(usage['output_tokens']);
    if (input !== undefined || cacheCreate !== undefined || cacheRead !== undefined) {
      // message_delta may repeat input counters; the latest cumulative value wins.
      this.inputTokens = (input ?? 0) + (cacheCreate ?? 0) + (cacheRead ?? 0);
      this.cachedInputTokens = cacheRead ?? 0;
      this.sawUsage = true;
    }
    if (output !== undefined) {
      this.outputTokens = output;
      this.sawUsage = true;
    }
  }

  private buildStreamError(error: Record<string, unknown> | null): LLMProviderError {
    const type = typeof error?.['type'] === 'string' ? error['type'] : 'api_error';
    const message = `[${this.providerName}] LLM stream error: ${type} - ${String(error?.['message'] ?? '')}`;
    return new LLMProviderError(mapAnthropicErrorType(type), message);
  }
}

export function mapAnthropicErrorType(type: string): 'LLM_AUTH' | 'LLM_RATE_LIMIT' | 'LLM_PROVIDER_DOWN' | 'LLM_TIMEOUT' | 'LLM_ERROR' {
  switch (type) {
    case 'authentication_error':
    case 'permission_error':
      return 'LLM_AUTH';
    case 'rate_limit_error':
      return 'LLM_RATE_LIMIT';
    case 'overloaded_error':
    case 'api_error':
      return 'LLM_PROVIDER_DOWN';
    case 'timeout_error':
      return 'LLM_TIMEOUT';
    default:
      return 'LLM_ERROR';
  }
}

function readIndex(event: Record<string, unknown>): number {
  return typeof event['index'] === 'number' ? event['index'] : 0;
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}
