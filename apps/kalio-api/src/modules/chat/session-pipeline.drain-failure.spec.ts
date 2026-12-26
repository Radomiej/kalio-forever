import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatRunSnapshot } from '@kalio/types';
import type { ChatService } from './chat.service';
import type { RunJournalService } from './run-journal.service';
import { SessionPipelineService } from './session-pipeline.service';
import { SessionProfileAdmissionService } from './session-profile-admission.service';

const queued = (id: string) => ({ id, turnId: `turn-${id}` }) as ChatRunSnapshot;
const claimed = (id: string) => ({ ...queued(id), queuedPayload: { content: id, personaId: 'persona' } }) as ChatRunSnapshot;

function fixture(options: { failClaimOf: Set<string> }) {
  const turns: string[] = [];
  const chat = { abort: vi.fn(), handleTurn: vi.fn(async (_session: string, content: string) => { turns.push(content); }) };
  const journal = {
    listQueuedRuns: vi.fn(async () => [queued('one'), queued('two')]),
    claimQueuedRun: vi.fn(async (_session: string, id: string) => {
      if (options.failClaimOf.has(id)) throw new Error('database or disk is full');
      return claimed(id);
    }),
    startRun: vi.fn(async ({ turnId }: { turnId: string }) => ({ id: `run-${turnId}`, turnId })),
  };
  const pipeline = new SessionPipelineService(chat as unknown as ChatService, journal as unknown as RunJournalService,
    undefined, new SessionProfileAdmissionService());
  return { pipeline, turns };
}

describe('queue drain when the database fails (L1)', () => {
  const unhandled = vi.fn();
  afterEach(() => { process.off('unhandledRejection', unhandled); unhandled.mockReset(); });

  it('reports the message, keeps it queued and never leaves an unhandled rejection', async () => {
    process.on('unhandledRejection', unhandled);
    const failClaimOf = new Set(['two']);
    const { pipeline, turns } = fixture({ failClaimOf });
    const emit = vi.fn();

    await pipeline.resumeQueuedSession('session', emit);
    await vi.waitFor(() => expect(emit).toHaveBeenCalledWith('chat:error', expect.objectContaining({ code: 'RUNTIME_PERSISTENCE_FAILED' })));
    await new Promise<void>((resolve) => { setTimeout(resolve, 20); });

    expect(unhandled).not.toHaveBeenCalled();
    expect(turns).toEqual(['one']);
    expect(pipeline.getSessionStatus('session')).toMatchObject({ active: false, queueLength: 1 });

    failClaimOf.clear();
    await pipeline.submit({ sessionId: 'session', personaId: 'persona', content: 'three' }, emit);
    expect(turns).toEqual(['one', 'three', 'two']);
  });

  it('an emit that throws in the background drain is logged, not left unhandled', async () => {
    process.on('unhandledRejection', unhandled);
    const { pipeline } = fixture({ failClaimOf: new Set(['two']) });
    await pipeline.resumeQueuedSession('session', () => { throw new Error('socket gone'); });
    await new Promise<void>((resolve) => { setTimeout(resolve, 20); });
    expect(unhandled).not.toHaveBeenCalled();
  });
});
