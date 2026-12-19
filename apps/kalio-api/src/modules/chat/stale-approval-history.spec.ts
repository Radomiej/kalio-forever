import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ChatSession } from '@kalio/types';
import * as schema from '../../database/schema';
import { DrizzleService } from '../../database/drizzle.service';
import { HitlRequestService } from '../hitl/hitl-request.service';
import { ChatService } from './chat.service';
import { DrizzleMessageRepository } from './drizzle-message.repository';
import { RunJournalService } from './run-journal.service';
import type { RuntimeAuditLogger } from './runtime-audit-logger.service';
import { SessionEventsService } from './session-events.service';
import { SessionManagerService } from './session-manager.service';
import { SessionPipelineService } from './session-pipeline.service';
import { SessionProfileAdmissionService } from './session-profile-admission.service';
import { SessionRuntimeWatchlistService } from './session-runtime-watchlist.service';
import { StaleApprovalReconciler } from './stale-approval-reconciler';

const clients: Database.Database[] = [];
afterEach(() => { vi.restoreAllMocks(); clients.splice(0).forEach(client => client.close()); });

async function fixture() {
  const client = new Database(':memory:'); clients.push(client); client.pragma('foreign_keys = ON');
  const db = drizzle(client, { schema });
  migrate(db, { migrationsFolder: resolve(__dirname, '../../database/migrations') });
  client.exec(`INSERT INTO personas(id,name,model,created_at,updated_at) VALUES ('persona','test','mock',1,1);
    INSERT INTO sessions(id,persona_id,created_at,updated_at) VALUES ('session','persona',1,1);`);
  const database = Object.assign(Object.create(DrizzleService.prototype) as DrizzleService, { db });
  const requests = new HitlRequestService(database);
  const journal = new RunJournalService(database);
  const repository = new DrizzleMessageRepository(database, new SessionEventsService());
  const manager = new SessionManagerService(repository, {} as never, { getContextWindowSize: async () => 200_000 } as never, journal);
  const reconciler = new StaleApprovalReconciler(requests, journal, { log: async () => 'audit' } as unknown as RuntimeAuditLogger);
  const chat = Object.create(ChatService.prototype) as ChatService;
  Object.assign(chat, { hitlRequests: requests, runJournal: journal, abortControllers: new Map() });
  const pipeline = new SessionPipelineService(chat, journal, undefined, new SessionProfileAdmissionService(), reconciler);

  /** A turn that asked for image_generate approval and was left waiting (e.g. by a restart). */
  const oldTurn = async (status: 'waiting_for_human' | 'completed' | null = 'waiting_for_human') => {
    const run = status ? await journal.startRun({ sessionId: 'session', turnId: 'old' }) : null;
    if (run && status) await journal.checkpoint(run.id, { status, phase: 'tool_pending' });
    await manager.persistUserMessage('session', 'draw a cat', undefined, { turnId: 'old', messageId: 'old-prompt' });
    await repository.saveMessage({ id: 'old-assistant', sessionId: 'session', role: 'assistant', content: '', turnId: 'old',
      promptMessageId: 'old-prompt', toolCalls: [{ id: 'call-image', name: 'image_generate', args: { prompt: 'cat' } }], createdAt: Date.now() });
    await requests.create({ id: 'approval', kind: 'tool_confirmation', sessionId: 'session', turnId: 'old', toolCallId: 'call-image',
      ...(run ? { runId: run.id } : {}), payload: { toolName: 'image_generate', args: { prompt: 'cat' } },
      continuation: { version: 1, kind: 'approved_tool_then_resume_turn', executionState: 'pending', runtimeKind: 'chat',
        promptMessageId: 'old-prompt', iteration: 1, currentLimit: 8 } });
    return run;
  };
  /** Every assistant tool call in the provider request must be followed by its result. */
  const danglingToolCalls = async () => {
    const { history } = await manager.loadHistoryForLLM('session', { systemPrompt: 'system', toolMetas: [] });
    const answered = new Set(history.flatMap(message => message.role === 'tool' && message.toolCallId ? [message.toolCallId] : []));
    return history.flatMap(message => message.role === 'assistant' ? (message.toolCalls ?? []).map(call => call.id) : [])
      .filter(id => !answered.has(id));
  };
  return { client, requests, journal, manager, reconciler, chat, pipeline, oldTurn, danglingToolCalls };
}

const STALE_RESULT = '{"status":"cancelled","errorMessage":"Closed as stale: the turn that asked for this approval is no longer active, so the tool did not run."}';

describe('T-27 J7: provider history after a stale approval sweep', () => {
  it('commits the admission sweep before the new turn starts and leaves no tool call without a result', async () => {
    const f = await fixture();
    const old = await f.oldTurn();
    expect(await f.danglingToolCalls()).toEqual(['call-image']);
    let seenAtFirstLlmCall: unknown;
    vi.spyOn(f.chat, 'handleTurn').mockImplementation(async (...args) => {
      seenAtFirstLlmCall = {
        approval: (await f.requests.getById('approval'))?.status,
        oldRun: f.client.prepare('SELECT status FROM chat_runs WHERE id=?').get(old!.id),
        dangling: await f.danglingToolCalls(),
      };
      await f.journal.complete(args[6]!);
    });
    const emit = vi.fn();
    await f.pipeline.submit({ sessionId: 'session', personaId: 'persona', content: 'new message' }, emit);
    expect(seenAtFirstLlmCall).toEqual({ approval: 'expired', oldRun: { status: 'interrupted' }, dangling: [] });
    expect(emit).toHaveBeenCalledWith('tool:confirmation_invalidated', expect.objectContaining({ requestId: 'approval', reason: 'replay_stale' }));
    // D-41: a stale approval is shown as cancelled after F5 too, so its call always gets a durable cancelled result.
    expect(f.client.prepare("SELECT content FROM messages WHERE role='tool_result'").all()).toEqual([{ content: STALE_RESULT }]);
  });

  it.each([
    { name: 'run_terminal (completed run)', status: 'completed' as const },
    { name: 'run_unbound (chat row without run)', status: null },
  ])('bootstrap $name: the dead turn stays replayable, so the sweep closes its call with a cancelled result', async ({ status }) => {
    const f = await fixture();
    await f.oldTurn(status);
    expect(await f.danglingToolCalls()).toEqual(['call-image']);
    await f.reconciler.onModuleInit();
    expect(await f.danglingToolCalls()).toEqual([]);
    expect(f.client.prepare("SELECT content,turn_id,prompt_message_id FROM messages WHERE role='tool_result'").get()).toEqual({
      content: STALE_RESULT,
      turn_id: 'old', prompt_message_id: 'old-prompt' });
  });

  it('E6/E11: after the admission sweep the old session is no longer pending_confirmation', async () => {
    const f = await fixture();
    await f.oldTurn();
    const sessions: ChatSession[] = [{ id: 'session', personaId: 'persona', title: 'Old chat', createdAt: 1, updatedAt: 1 }];
    const watchlist = new SessionRuntimeWatchlistService({ list: async () => sessions } as never, f.pipeline,
      { getPendingConfirmations: () => [] } as never, { getPendingApprovals: () => [] } as never);
    expect((await watchlist.list())[0]?.reasons).toContain('pending_confirmation');
    vi.spyOn(f.chat, 'handleTurn').mockImplementation(async (...args) => { await f.journal.complete(args[6]!); });
    await f.pipeline.submit({ sessionId: 'session', personaId: 'persona', content: 'new message' }, vi.fn());
    expect(await watchlist.list()).toEqual([]);
  });
});
