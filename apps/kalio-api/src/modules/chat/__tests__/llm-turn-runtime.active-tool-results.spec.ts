import { expect, it, vi } from 'vitest';
import type { ChatMessage } from '@kalio/types';
import { LLMTurnRuntimeService } from '../llm-turn-runtime.service';
import { SessionManagerService } from '../session-manager.service';
import { StreamProcessorService } from '../stream-processor.service';
import { TextDeltaHandler } from '../handlers/text-delta.handler';
import { DoneHandler } from '../handlers/done.handler';
import type { ToolDispatchService } from '../tool-dispatch.service';
import type { IMessageRepository } from '../interfaces/message-repository.interface';
import type { InternalLLMChunk } from '../interfaces/llm-chunk.types';
import type { ContextManagedLLMMessage } from '../../../common/utils/context-managed-llm-message.util';

type Deps = ConstructorParameters<typeof SessionManagerService>;
const words = (chars: number) => 'lorem ipsum '.repeat(Math.ceil(chars / 12)).slice(0, chars);

// T-13: the provider request of the running turn carries whole reads, also across an in-turn approval message.
it('sends both same-turn reads whole to the provider, before and after an approval message', async () => {
  const notes = words(2_334);
  const plan = words(3_100);
  const saved: ChatMessage[] = [
    { id: 'u', sessionId: 's', role: 'user', content: 'build the page', turnId: 't', createdAt: 1 },
    { id: 'a1', sessionId: 's', role: 'assistant', content: '', turnId: 't', createdAt: 2, toolCalls: [{ id: 'c1', name: 'vfs_read', args: {} }] },
    { id: 'r1', sessionId: 's', role: 'tool_result', toolCallId: 'c1', turnId: 't', createdAt: 3, content: JSON.stringify({ filePath: 'design/design-notes.md', content: notes }) },
    { id: 'ok', sessionId: 's', role: 'user', content: 'approved', turnId: 't', createdAt: 4 },
    { id: 'a2', sessionId: 's', role: 'assistant', content: '', turnId: 't', createdAt: 5, toolCalls: [{ id: 'c2', name: 'vfs_read', args: {} }] },
    { id: 'r2', sessionId: 's', role: 'tool_result', toolCallId: 'c2', turnId: 't', createdAt: 6, content: JSON.stringify({ filePath: 'plan.md', content: plan }) },
  ];
  const repo = {
    ensureSession: async () => undefined,
    loadHistory: async () => saved,
    saveMessage: async (message: ChatMessage) => { saved.push(message); },
  } as unknown as IMessageRepository;
  const manager = new SessionManagerService(repo, {} as Deps[1],
    { getContextWindowSize: async () => 32_000 } as unknown as Deps[2],
    { getNonReplayableTurnIds: async () => new Set<string>() } as unknown as Deps[3]);
  const processor = new StreamProcessorService([new TextDeltaHandler(), new DoneHandler(manager)], []);
  processor.onModuleInit();
  const seen: ContextManagedLLMMessage[][] = [];
  const source = {
    getConfig: async () => ({ provider: 'anthropic', model: 'claude' }),
    async *stream(params: { messages: ContextManagedLLMMessage[] }): AsyncIterable<InternalLLMChunk> {
      seen.push(params.messages);
      yield { type: 'text_delta', delta: 'Done.' };
      yield { type: 'done' } as InternalLLMChunk;
    },
  };
  const runtime = new LLMTurnRuntimeService(source as never, processor, manager, {} as ToolDispatchService);
  await runtime.runAgentLoop({ runtimeKind: 'chat', sessionId: 's', personaId: 'p', vfsSessionId: 's',
    firstMessageId: 'answer', turnId: 't', promptMessageId: 'u', effectiveSystemPrompt: '',
    toolMetas: [], abortSignal: new AbortController().signal, emit: vi.fn(), maxIterations: 1 });

  const tools = seen[0]!.filter((m) => m.role === 'tool').map((m) => JSON.parse(m.content as string) as { content: string });
  expect(tools.map((t) => t.content)).toEqual([notes, plan]);
});
