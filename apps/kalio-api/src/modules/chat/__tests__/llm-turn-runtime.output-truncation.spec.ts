import { describe, expect, it, vi } from 'vitest';
import type { LLMStreamChunk, LLMToolCall } from '@kalio/types';
import type { EmitFn, StreamContext } from '../interfaces/stream-context.interface';
import type { ILLMSource } from '../interfaces/llm-source.interface';
import type { InternalLLMChunk } from '../interfaces/llm-chunk.types';
import { LLMTurnRuntimeService } from '../llm-turn-runtime.service';
import { LLMServiceAdapter } from '../llm-service.adapter';
import type { LLMService } from '../../llm/llm.service';
import type { SessionManagerService } from '../session-manager.service';
import type { StreamProcessorService } from '../stream-processor.service';
import type { ToolDispatchService } from '../tool-dispatch.service';

// T-20261217-40 (docs/spec/llm-output-truncation.md): a response cut off at the output-token
// limit must never be a successful final answer.

const truncated = { type: 'output_truncated', providerReason: 'max_tokens' } as InternalLLMChunk;

async function* streamFrom(chunks: InternalLLMChunk[]): AsyncIterable<InternalLLMChunk> {
  for (const chunk of chunks) yield chunk;
}

type Messages = Array<{ role: string; content: unknown }>;

function harness(streams: InternalLLMChunk[][], onStream?: (call: number) => void) {
  let call = 0;
  const llmSource: ILLMSource = {
    stream: vi.fn(() => {
      onStream?.(call);
      return streamFrom(streams[Math.min(call++, streams.length - 1)]!);
    }),
  };
  const sessionManager = {
    loadHistoryForLLM: vi.fn().mockResolvedValue({
      history: [{ role: 'system', content: 'prompt' }, { role: 'user', content: 'write the script' }],
      unboundedHistoryCount: 2,
    }),
    saveToolResult: vi.fn().mockResolvedValue(undefined),
  } satisfies Pick<SessionManagerService, 'loadHistoryForLLM' | 'saveToolResult'>;
  const processor = {
    process: vi.fn(async (chunk: InternalLLMChunk, ctx: StreamContext) => {
      if (chunk.type === 'text_delta') ctx.state.appendText(chunk.delta);
      if (chunk.type === 'tool_call') ctx.state.addToolCall({ id: chunk.callId, name: chunk.name, args: chunk.args });
    }),
  } satisfies Pick<StreamProcessorService, 'process'>;
  const toolDispatch = {
    dispatch: vi.fn().mockResolvedValue({ callId: 'call-1', status: 'success', data: { ok: true } }),
  } satisfies Pick<ToolDispatchService, 'dispatch'>;
  const runtime = new LLMTurnRuntimeService(
    llmSource,
    processor as unknown as StreamProcessorService,
    sessionManager as unknown as SessionManagerService,
    toolDispatch as unknown as ToolDispatchService,
  );
  const messagesOf = (index: number): Messages =>
    ((llmSource.stream as ReturnType<typeof vi.fn>).mock.calls[index]?.[0] as { messages: Messages }).messages;
  return { runtime, llmSource, toolDispatch, messagesOf };
}

function run(runtime: LLMTurnRuntimeService, abortSignal = new AbortController().signal, maxIterations = 3) {
  return runtime.runAgentLoop({
    runtimeKind: 'subagent',
    sessionId: 'arch-outfit',
    turnId: 'turn-1',
    personaId: 'outfit-specialist',
    effectiveSystemPrompt: 'prompt',
    toolMetas: [],
    abortSignal,
    emit: vi.fn() as EmitFn,
    maxIterations,
  });
}

describe('LLMTurnRuntimeService output truncation', () => {
  it('retries a truncated no-tool response with a non-persisted corrective nudge', async () => {
    const { runtime, llmSource, messagesOf } = harness([
      [{ type: 'text_delta', delta: 'Here is the scr' }, truncated, { type: 'done' }],
      [{ type: 'text_delta', delta: 'Written in parts.' }, { type: 'done' }],
    ]);

    const result = await run(runtime);

    expect(llmSource.stream).toHaveBeenCalledTimes(2);
    expect(messagesOf(0)).toHaveLength(2);
    expect(messagesOf(1)).toHaveLength(3);
    expect(messagesOf(1)[2]).toMatchObject({ role: 'user', content: expect.stringContaining('output token limit') });
    expect(result).toMatchObject({ finalText: 'Written in parts.', exhausted: false, aborted: false, iterationCount: 1 });
  });

  it('fails the turn with an output-limit error after the retries are exhausted', async () => {
    const { runtime, llmSource } = harness([[truncated, { type: 'done' }]]);

    await expect(run(runtime)).rejects.toMatchObject({
      message: expect.stringContaining('output token limit'),
      source: 'llm-output-limit',
      retryable: false,
    });
    expect(llmSource.stream).toHaveBeenCalledTimes(3);
  });

  it('dispatches complete tool calls from a truncated response and nudges the next request', async () => {
    const { runtime, toolDispatch, messagesOf } = harness([
      [{ type: 'tool_call', callId: 'call-1', name: 'write_file', args: { path: 'a.py' } }, truncated, { type: 'done' }],
      [{ type: 'text_delta', delta: 'All parts written.' }, { type: 'done' }],
    ]);

    const result = await run(runtime);

    expect(toolDispatch.dispatch).toHaveBeenCalledTimes(1);
    expect(messagesOf(1).at(-1)).toMatchObject({ role: 'user', content: expect.stringContaining('output token limit') });
    expect(result).toMatchObject({ finalText: 'All parts written.', iterationCount: 2 });
  });

  it('leaves normal end_turn responses unchanged (single request, no nudge)', async () => {
    const { runtime, llmSource, messagesOf } = harness([[{ type: 'text_delta', delta: 'done' }, { type: 'done' }]]);

    const result = await run(runtime);

    expect(llmSource.stream).toHaveBeenCalledTimes(1);
    expect(messagesOf(0)).toHaveLength(2);
    expect(result.finalText).toBe('done');
  });

  it('returns aborted instead of failing when the run is stopped before a truncation retry', async () => {
    const controller = new AbortController();
    const { runtime, llmSource } = harness([[truncated, { type: 'done' }]], (call) => {
      if (call === 1) controller.abort();
    });

    const result = await run(runtime, controller.signal);

    expect(result.aborted).toBe(true);
    expect(llmSource.stream).toHaveBeenCalledTimes(2);
  });
});

describe('LLMServiceAdapter output truncation', () => {
  it('maps the provider truncation callback to an output_truncated chunk before tool calls and done', async () => {
    const streamChat = vi.fn(async (
      _messages: unknown,
      _tools: unknown,
      options: { onChunk: (c: LLMStreamChunk) => void; onOutputTruncated?: (info: { providerReason: string }) => void },
    ): Promise<LLMToolCall[]> => {
      options.onOutputTruncated?.({ providerReason: 'length' });
      return [{ id: 'c1', name: 'write_file', args: {} }];
    });
    const adapter = new LLMServiceAdapter({ streamChat } as unknown as LLMService);
    const out: InternalLLMChunk[] = [];
    for await (const chunk of adapter.stream({ messages: [{ role: 'user', content: 'x' }], tools: [], sessionId: 's', messageId: 'm' })) {
      out.push(chunk);
    }
    expect(out).toEqual([
      { type: 'output_truncated', providerReason: 'length' },
      { type: 'tool_call', callId: 'c1', name: 'write_file', args: {} },
      { type: 'done' },
    ]);
  });
});
