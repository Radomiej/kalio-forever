import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage, ChatRunSnapshot, SocketEvents } from '@kalio/types';
import type { SubagentEmit, RunSubagentRequest } from '../../tool/subagent-runtime.port';
import type { IMessageRepository } from '../interfaces/message-repository.interface';
import type { RunJournalService } from '../run-journal.service';
import { SubagentResultReplayService } from '../subagent-result-replay.service';

describe('SubagentResultReplayService', () => {
  it.each(['valid', 'corrupt', 'missing'])('replays exact child evidence atomically (%s result)', async (resultState) => {
    const messages: ChatMessage[] = [
      {
        id: 'call-message',
        sessionId: 'child-session',
        turnId: 'child-turn',
        role: 'assistant',
        content: '',
        toolCalls: [{ id: 'write-call', name: 'vfs_write', args: { path: 'proof.json', content: '{}' } }],
        createdAt: 1,
      },
      {
        id: 'result-message',
        sessionId: 'child-session',
        turnId: 'child-turn',
        role: 'tool_result',
        content: resultState === 'corrupt' ? '{' : JSON.stringify({ path: 'proof.json', bytesWritten: 2 }),
        toolCallId: 'write-call',
        createdAt: 2,
      },
      {
        id: 'final-message',
        sessionId: 'child-session',
        turnId: 'child-turn',
        role: 'assistant',
        content: 'Wrote proof.json.',
        createdAt: 3,
      },
      {
        id: 'other-turn-message',
        sessionId: 'child-session',
        turnId: 'other-turn',
        role: 'assistant',
        content: 'Not part of this replay.',
        toolCalls: [{ id: 'other-call', name: 'vfs_write', args: { path: 'other.json', content: '{}' } }],
        createdAt: 4,
      },
    ];
    if (resultState === 'missing') messages.splice(1, 1);
    const runs = {
      getCompletedTurn: vi.fn().mockResolvedValue({
        outcome: { finalText: 'Wrote proof.json.' },
      } as ChatRunSnapshot),
    } as unknown as RunJournalService;
    const repository = {
      loadMessagesForTurn: vi.fn(async (sessionId: string, turnId: string) =>
        messages.filter((message) => message.sessionId === sessionId && message.turnId === turnId)),
    } as unknown as IMessageRepository;
    const emitted: Array<{ event: keyof SocketEvents; data: unknown }> = [];
    const emit: SubagentEmit = (event, data) => emitted.push({ event, data });
    const request: RunSubagentRequest = {
      parentSessionId: 'parent-session',
      parentToolCallId: 'architecture:run-1:implementer',
      objective: 'Write proof.json.',
      childSessionId: 'child-session',
      resumeTurnId: 'child-turn',
      timeoutMs: 10_000,
      vfsMode: 'shared',
      copyOutputs: false,
      emit,
    };
    const service = new SubagentResultReplayService(runs, repository);

    const replay = service.replay(request, 'child-session', 'child-session', 20);
    if (resultState !== 'valid') {
      await expect(replay).rejects.toThrow('Unable to replay tool result');
      expect(emitted).toEqual([]);
      return;
    }
    const result = await replay;

    expect(result).toMatchObject({ status: 'completed', result: 'Wrote proof.json.' });
    expect(repository.loadMessagesForTurn).toHaveBeenCalledWith('child-session', 'child-turn');
    expect(emitted).toEqual([
      {
        event: 'tool:start',
        data: {
          callId: 'write-call',
          toolName: 'vfs_write',
          args: { path: 'proof.json', content: '{}' },
          sessionId: 'child-session',
          turnId: 'child-turn',
        },
      },
      {
        event: 'tool:result',
        data: {
          callId: 'write-call',
          toolName: 'vfs_write',
          sessionId: 'child-session',
          status: 'success',
          data: { path: 'proof.json', bytesWritten: 2 },
        },
      },
    ]);
  });

  it('replays a legacy image row with the VFS reference instead of the stored bytes (T-08)', async () => {
    const image = { output_type: 'image', path: 'images/m.png', image_url: 'data:image/png;base64,aGVsbG8=',
      download_url: '/api/sessions/child-session/vfs/download?path=images%2Fm.png' };
    const messages: ChatMessage[] = [
      { id: 'a', sessionId: 'child-session', turnId: 't', role: 'assistant', content: '',
        toolCalls: [{ id: 'img', name: 'image_generate', args: { prompt: 'x' } }], createdAt: 1 },
      { id: 'r', sessionId: 'child-session', turnId: 't', role: 'tool_result', content: JSON.stringify(image), toolCallId: 'img', createdAt: 2 },
    ];
    const runs = { getCompletedTurn: vi.fn().mockResolvedValue({ outcome: { finalText: 'done' } } as ChatRunSnapshot) } as unknown as RunJournalService;
    const repository = { loadMessagesForTurn: vi.fn(async () => messages) } as unknown as IMessageRepository;
    const emitted: Array<{ event: keyof SocketEvents; data: unknown }> = [];
    const service = new SubagentResultReplayService(runs, repository);
    await service.replay({
      parentSessionId: 'p', parentToolCallId: 'c', objective: 'o', childSessionId: 'child-session', resumeTurnId: 't',
      timeoutMs: 10_000, vfsMode: 'shared', copyOutputs: false, emit: (event, data) => emitted.push({ event, data }),
    }, 'child-session', 'child-session', 20);
    expect(JSON.stringify(emitted)).not.toContain('data:image');
    expect(emitted[1]?.data).toMatchObject({ data: { image_url: '/api/sessions/child-session/vfs/serve?path=images%2Fm.png' } });
  });
});
