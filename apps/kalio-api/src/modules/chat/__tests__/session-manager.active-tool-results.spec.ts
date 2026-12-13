import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@kalio/types';
import { SessionManagerService } from '../session-manager.service';
import { ActiveTurnContextBudgetError, sanitizeToolResultContentForLLM } from '../llm-history.utils';
import type { IMessageRepository } from '../interfaces/message-repository.interface';

type Deps = ConstructorParameters<typeof SessionManagerService>;
const words = (chars: number) => 'lorem ipsum '.repeat(Math.ceil(chars / 12)).slice(0, chars);

function manager(rows: ChatMessage[], contextWindowSize: number) {
  const repo = { loadHistory: async () => rows } as unknown as IMessageRepository;
  return new SessionManagerService(repo, {} as Deps[1],
    { getContextWindowSize: async () => contextWindowSize } as unknown as Deps[2],
    { getNonReplayableTurnIds: async () => new Set<string>() } as unknown as Deps[3]);
}
function turnRows(notes: string): ChatMessage[] {
  return [
    { id: 'u', sessionId: 's', role: 'user', content: 'build the page', turnId: 't', createdAt: 1 },
    { id: 'a', sessionId: 's', role: 'assistant', content: '', turnId: 't', createdAt: 2, toolCalls: [{ id: 'c', name: 'vfs_read', args: {} }] },
    { id: 'r', sessionId: 's', role: 'tool_result', toolCallId: 'c', turnId: 't', createdAt: 3,
      content: JSON.stringify({ filePath: 'design/design-notes.md', content: notes }) },
  ];
}
const toolContent = (history: Array<{ role: string; content: unknown }>) => history.find((m) => m.role === 'tool')?.content;

describe('SessionManagerService.loadHistoryForLLM active tool results (T-13)', () => {
  it('sends the whole notes of the running turn and keeps the strict projection without an active turn', async () => {
    const notes = words(2_334);
    const rows = turnRows(notes);
    const active = await manager(rows, 32_000).loadHistoryForLLM('s', { systemPrompt: '', toolMetas: [], activeTurnId: 't' });
    expect(toolContent(active.history)).toBe(JSON.stringify({ filePath: 'design/design-notes.md', content: notes }));
    const preview = await manager(rows, 32_000).loadHistoryForLLM('s', { systemPrompt: '', toolMetas: [] });
    expect(toolContent(preview.history)).toBe(sanitizeToolResultContentForLLM(rows[2]!.content));
  });

  it('falls back to strict rows when the wide projection would exceed the budget (F13)', async () => {
    const rows = turnRows(words(3_000));
    const systemPrompt = words(23_000);
    const loaded = await manager(rows, 8_000).loadHistoryForLLM('s', { systemPrompt, toolMetas: [], activeTurnId: 't' });
    expect(toolContent(loaded.history)).toBe(sanitizeToolResultContentForLLM(rows[2]!.content));
  });

  it('still fails when even the strict projection does not fit', async () => {
    await expect(manager(turnRows(words(3_000)), 8_000)
      .loadHistoryForLLM('s', { systemPrompt: words(40_000), toolMetas: [], activeTurnId: 't' }))
      .rejects.toBeInstanceOf(ActiveTurnContextBudgetError);
  });
});
