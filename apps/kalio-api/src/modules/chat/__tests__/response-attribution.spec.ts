import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage, ExecutionProfile, LLMConfig } from '@kalio/types';
import { MockLLMProvider } from '../../llm/providers/mock.provider';
import type { InternalLLMChunk } from '../interfaces/llm-chunk.types';
import type { ILLMSource } from '../interfaces/llm-source.interface';
import type { StreamContext } from '../interfaces/stream-context.interface';
import { LLMTurnRuntimeService } from '../llm-turn-runtime.service';
import { resolveResponseAttribution } from '../response-attribution';
import { DoneHandler } from '../handlers/done.handler';
import { TextDeltaHandler } from '../handlers/text-delta.handler';
import { SessionManagerService } from '../session-manager.service';
import type { IMessageRepository } from '../interfaces/message-repository.interface';
import type { StreamProcessorService } from '../stream-processor.service';
import type { ToolDispatchService } from '../tool-dispatch.service';

const active = (provider: LLMConfig['provider'], model: string) => ({
  getConfig: async () => ({ provider, model, apiKey: '', baseUrl: '', source: 'db' as const }),
});
const profile = (patch: Partial<ExecutionProfile>): ExecutionProfile => ({
  id: 'p', name: 'p', kind: 'direct-llm', model: '', approvalMode: 'codex_guard', enabled: true,
  capabilitiesVersion: '1', createdAt: 0, updatedAt: 0, ...patch,
});

describe('resolveResponseAttribution', () => {
  it('uses the request model override over the active provider model without a profile', async () => {
    expect(await resolveResponseAttribution({ model: 'gpt-6-luna' }, active('openai', 'gpt-6-sol')))
      .toEqual({ runtimeKind: 'direct-llm', provider: 'openai', model: 'gpt-6-luna' });
  });

  it('falls back to the active provider and model when nothing overrides', async () => {
    expect(await resolveResponseAttribution({}, active('anthropic', 'claude-haiku-5-5')))
      .toEqual({ runtimeKind: 'direct-llm', provider: 'anthropic', model: 'claude-haiku-5-5' });
  });

  it('ignores the request override for a direct-llm profile, matching adapter routing', async () => {
    expect(await resolveResponseAttribution(
      { model: 'ignored', executionProfile: profile({ provider: 'anthropic', model: 'claude-haiku-5-5' }) },
      active('openai', 'gpt-6-sol'),
    )).toEqual({ runtimeKind: 'direct-llm', provider: 'anthropic', model: 'claude-haiku-5-5' });
  });

  it('never claims the active model for a credential-bound profile without its own model', async () => {
    expect(await resolveResponseAttribution(
      { executionProfile: profile({ provider: 'openai', authProfileId: 'cred-1' }) }, active('openai', 'gpt-6-sol'),
    )).toEqual({ runtimeKind: 'direct-llm', provider: 'openai' });
  });

  it('reports the CLI runtime kind with the profile model', async () => {
    expect(await resolveResponseAttribution(
      { executionProfile: profile({ kind: 'claude-agent-sdk', model: 'claude-sonnet-5-5' }) }, active('openai', 'x'),
    )).toEqual({ runtimeKind: 'claude-agent-sdk', model: 'claude-sonnet-5-5' });
  });

  it('returns undefined when the active config cannot be read', async () => {
    expect(await resolveResponseAttribution({}, { getConfig: async () => { throw new Error('boom'); } })).toBeUndefined();
  });
});

describe('assistant message attribution through the agent loop', () => {
  it('persists and streams the effective provider/model captured at generation time (MockLLMProvider)', async () => {
    const mock = new MockLLMProvider({ delay: async () => undefined });
    const llmSource: ILLMSource = {
      ...active('openai', 'gpt-6-sol'),
      async *stream(params): AsyncIterable<InternalLLMChunk> {
        const chunks: string[] = [];
        await mock.streamChat(params.messages, [], { sessionId: params.sessionId, messageId: params.messageId,
          onChunk: (chunk) => { if (chunk.delta) chunks.push(chunk.delta); } });
        for (const delta of chunks) yield { type: 'text_delta', delta };
        yield { type: 'done' };
      },
    };
    const saved: ChatMessage[] = [];
    const repo = { saveMessage: vi.fn(async (message: ChatMessage) => { saved.push(message); }) } as unknown as IMessageRepository;
    const sessionManager = Object.assign(Object.create(SessionManagerService.prototype), {
      repo,
      loadHistoryForLLM: vi.fn().mockResolvedValue({ history: [{ role: 'user', content: 'hi' }], unboundedHistoryCount: 1 }),
    }) as SessionManagerService;
    const text = new TextDeltaHandler();
    const done = new DoneHandler(sessionManager);
    const processor = {
      process: async (chunk: InternalLLMChunk, ctx: StreamContext) => {
        if (chunk.type === 'text_delta') await text.handle(chunk, ctx);
        if (chunk.type === 'done') await done.handle(chunk, ctx);
      },
    } as unknown as StreamProcessorService;
    const emit = vi.fn();
    const runtime = new LLMTurnRuntimeService(llmSource, processor, sessionManager, {} as ToolDispatchService);

    await runtime.runAgentLoop({
      runtimeKind: 'chat', sessionId: 's1', turnId: 't1', promptMessageId: 'p1', personaId: 'default',
      effectiveSystemPrompt: '', toolMetas: [], model: 'gpt-6-luna', abortSignal: new AbortController().signal,
      emit, maxIterations: 1,
    });

    const assistant = saved.find((message) => message.role === 'assistant');
    expect(assistant?.attribution).toEqual({ runtimeKind: 'direct-llm', provider: 'openai', model: 'gpt-6-luna' });
    const chunkEvents = emit.mock.calls.filter(([event]) => event === 'chat:chunk').map(([, payload]) => payload);
    expect(chunkEvents.length).toBeGreaterThan(0);
    for (const chunk of chunkEvents) {
      expect(chunk.attribution).toEqual({ runtimeKind: 'direct-llm', provider: 'openai', model: 'gpt-6-luna' });
    }
  });
});
