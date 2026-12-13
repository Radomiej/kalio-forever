import { expect, it, vi } from 'vitest';
import type { ChatMessage } from '@kalio/types';
import { LLMTurnRuntimeService } from '../llm-turn-runtime.service';
import { SessionManagerService } from '../session-manager.service';
import { StreamProcessorService } from '../stream-processor.service';
import { TextDeltaHandler } from '../handlers/text-delta.handler';
import { DoneHandler } from '../handlers/done.handler';
import { ToolImageInputService } from '../tool-image-input.service';
import { LLMProviderError } from '../../llm/providers/base-openai-compatible.provider';
import type { ToolDispatchService } from '../tool-dispatch.service';
import type { IMessageRepository } from '../interfaces/message-repository.interface';
import type { InternalLLMChunk } from '../interfaces/llm-chunk.types';
import type { ContextManagedLLMMessage } from '../../../common/utils/context-managed-llm-message.util';

// T-11b wiring: the runtime appends current-turn tool images after compaction and retries once without them on refusal.
it('streams the mockup to a direct model and falls back once to the plain request when the provider refuses images', async () => {
  const saved: ChatMessage[] = [];
  const repo: IMessageRepository = {
    ensureSession: async () => undefined,
    loadMessagesForTurn: async () => [],
    loadHistory: async () => saved,
    loadHistoryPage: async () => ({ messages: saved, totalCount: saved.length, hasMoreBefore: false, oldestLoadedMessageId: null }),
    saveMessage: async (message) => { saved.push(message); },
  };
  const manager = new SessionManagerService(repo,
    {} as ConstructorParameters<typeof SessionManagerService>[1],
    {} as ConstructorParameters<typeof SessionManagerService>[2],
    {} as ConstructorParameters<typeof SessionManagerService>[3]);
  const rawMessages: ChatMessage[] = [
    { id: 'p', sessionId: 'session', role: 'user', content: 'build', turnId: 'turn', promptMessageId: 'p', createdAt: 1 },
    { id: 'a', sessionId: 'session', role: 'assistant', content: '', turnId: 'turn', toolCalls: [{ id: 'view', name: 'image_view', args: {} }], createdAt: 2 },
    { id: 'r', sessionId: 'session', role: 'tool_result', toolCallId: 'view', turnId: 'turn', createdAt: 3,
      content: JSON.stringify({ output_type: 'image', path: 'images/m.png', vfs_session_id: 'vfs', image_url: '/api/sessions/vfs/vfs/serve?path=images%2Fm.png' }) },
  ];
  const history: ContextManagedLLMMessage[] = [
    { role: 'user', content: 'build' },
    { role: 'assistant', content: '', toolCalls: [{ id: 'view', name: 'image_view', args: {} }] },
    { role: 'tool', content: '[inline binary omitted; path=images/m.png]', toolCallId: 'view' },
  ];
  vi.spyOn(manager, 'loadHistoryForLLM').mockResolvedValue({ history, unboundedHistoryCount: 3, compacted: false, rawMessages });
  const processor = new StreamProcessorService([new TextDeltaHandler(), new DoneHandler(manager)], []);
  processor.onModuleInit();
  const toolImages = new ToolImageInputService(
    { hydrate: vi.fn(async () => [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AA==' } }]) } as never,
    { getToolImageInput: async () => ({ mode: 'auto', updatedAt: 0 }), getContextWindowSize: async () => 200_000 } as never,
  );
  const seen: ContextManagedLLMMessage[][] = [];
  const source = {
    getConfig: async () => ({ provider: 'anthropic', model: 'claude' }),
    async *stream(params: { messages: ContextManagedLLMMessage[] }): AsyncIterable<InternalLLMChunk> {
      seen.push(params.messages);
      if (params.messages.some((m) => Array.isArray(m.content))) {
        throw new LLMProviderError('LLM_ERROR', '[anthropic] LLM request failed: 400 Bad Request - model does not support images');
      }
      yield { type: 'text_delta', delta: 'Built from notes.' };
      yield { type: 'done' } as InternalLLMChunk;
    },
  };
  const runtime = new LLMTurnRuntimeService(source as never, processor, manager, {} as ToolDispatchService, undefined, undefined, undefined, toolImages);
  const result = await runtime.runAgentLoop({ runtimeKind: 'chat', sessionId: 'session', personaId: 'persona', vfsSessionId: 'vfs',
    firstMessageId: 'answer', turnId: 'turn', promptMessageId: 'p', effectiveSystemPrompt: '',
    toolMetas: [], abortSignal: new AbortController().signal, emit: vi.fn(), maxIterations: 1 });

  expect(seen).toHaveLength(2);
  expect(seen[0]?.at(-1)).toMatchObject({ role: 'user', syntheticToolImages: true });
  expect(seen[0]?.slice(0, 3)).toEqual(history);
  expect(seen[1]?.at(-1)).toMatchObject({ syntheticToolImages: true, content: expect.stringContaining('This model rejected image input') });
  expect(result.finalText).toBe('Built from notes.');
  expect(saved.filter((m) => m.role === 'assistant')).toHaveLength(1);
});
