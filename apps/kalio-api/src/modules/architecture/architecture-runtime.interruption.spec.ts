import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ArchitectureRun } from '@kalio/types';
import * as schema from '../../database/schema';
import { DrizzleService } from '../../database/drizzle.service';
import { AuditService } from '../chat/audit.service';
import { ChatService } from '../chat/chat.service';
import { RunJournalService } from '../chat/run-journal.service';
import { SessionsService } from '../chat/sessions.service';
import { SessionManagerService } from '../chat/session-manager.service';
import { SessionEventsService } from '../chat/session-events.service';
import { DrizzleMessageRepository } from '../chat/drizzle-message.repository';
import { SessionPipelineService } from '../chat/session-pipeline.service';
import { SessionProfileAdmissionService } from '../chat/session-profile-admission.service';
import { SessionRuntimeStopService } from '../chat/session-runtime-stop.service';
import { HitlRequestService } from '../hitl/hitl-request.service';
import { ArchitectureRegistryService } from './architecture-registry.service';
import { ArchitectureRuntimeService } from './architecture-runtime.service';
import { ArchitectureRunsController } from './architecture-runs.controller';
import type { ArchitectureRunPreparationService } from './architecture-run-preparation.service';
import { ArchitectureRouteDecisionRecorder } from './architecture-route-decision-recorder.service';
import { ArchitectureRouteDecisionService } from './architecture-route-decision.service';
import { unknownSessions } from './workflow-launch-host-guard.test-stub';

const clients: Database.Database[] = [];
afterEach(() => { vi.restoreAllMocks(); clients.splice(0).forEach(client => client.close()); });

function fixture() {
  const client = new Database(':memory:'); clients.push(client); client.pragma('foreign_keys = ON');
  const db = drizzle(client, { schema });
  migrate(db, { migrationsFolder: resolve(__dirname, '../../database/migrations') });
  client.exec(`INSERT INTO personas(id,name,model,created_at,updated_at) VALUES ('persona','Test','mock',1,1);
    INSERT INTO sessions(id,persona_id,created_at,updated_at) VALUES ('host','persona',1,1),('other','persona',1,1);
    INSERT INTO sessions(id,persona_id,parent_session_id,created_at,updated_at) VALUES ('root','persona','host',1,1);
    INSERT INTO sessions(id,persona_id,parent_session_id,created_at,updated_at) VALUES ('branch','persona','root',1,1);
    INSERT INTO sessions(id,persona_id,parent_session_id,created_at,updated_at) VALUES ('child','persona','branch',1,1);`);
  const database = Object.assign(Object.create(DrizzleService.prototype) as DrizzleService, { db });
  const repository = new DrizzleMessageRepository(database, new SessionEventsService());
  const sessions = Object.assign(Object.create(SessionsService.prototype) as SessionsService, { drizzle: database, repo: repository });
  const journal = new RunJournalService(database);
  const requests = new HitlRequestService(database);
  const chat = Object.assign(Object.create(ChatService.prototype) as ChatService, {
    hitlRequests: requests, runJournal: journal, abortControllers: new Map<string, AbortController>(),
  });
  const pipeline = new SessionPipelineService(chat, journal, undefined, new SessionProfileAdmissionService());
  const stop = new SessionRuntimeStopService(sessions, pipeline);
  const audit = new AuditService(database);
  const registry = new ArchitectureRegistryService();
  const runtimeSchema = registry.findOne('strategic-decision-council')!;
  const run: ArchitectureRun = { id: 'interrupted-run', schemaId: runtimeSchema.id, prompt: 'Interrupted work',
    executionMode: 'subagent_execution', status: 'running', rootSessionId: 'root',
    branchSessionIds: { pragmatist: 'branch' }, createdAt: 1, updatedAt: 1 };
  const projection = Object.assign(Object.create(SessionManagerService.prototype) as SessionManagerService, { repo: repository });
  const executor = { execute: vi.fn(async () => ({ message: 'Fixture output', data: {} })) };
  const recorder = new ArchitectureRouteDecisionRecorder(requests);
  const open = (preparation?: ArchitectureRunPreparationService) => new ArchitectureRuntimeService(
    registry, sessions, projection, executor, audit, undefined, undefined, undefined, preparation,
    undefined, undefined, undefined, undefined, undefined, undefined, undefined, stop, recorder,
  );
  const seed = async (terminal?: 'completed' | 'failed' | 'cancelled') => {
    await audit.logRequired('start', { sessionId: 'root', type: 'architecture_event', label: 'Fixture start', data: {
      kind: 'architecture_event', runId: run.id, schemaId: run.schemaId, rootSessionId: 'root',
      branchSessionIds: run.branchSessionIds, executionMode: run.executionMode, prompt: run.prompt,
      eventId: 'started', eventType: 'run_created', sequence: 1,
    } });
    await audit.logRequired('progress', { sessionId: 'root', type: 'architecture_event', label: 'Fixture progress', data: {
      kind: 'architecture_event', runId: run.id, schemaId: run.schemaId,
      eventId: 'progress', eventType: 'node_started', nodeId: 'pragmatist', sequence: 23,
    } });
    if (terminal) await audit.logRequired('terminal', { sessionId: 'root', type: 'architecture_event', label: 'Fixture terminal', data: {
      kind: 'architecture_event', runId: run.id, schemaId: run.schemaId, sequence: 24,
      eventId: 'terminal', eventType: terminal === 'completed' ? 'final_artifact' : 'router_decision',
      status: terminal === 'completed' ? 'done' : terminal,
    } });
  };
  const seedTurn = async (sessionId: string, confirmation = true) => {
    const turn = await journal.startRun({ sessionId, turnId: `turn-${sessionId}` });
    if (confirmation) await requests.create({ id: `approval-${sessionId}`, kind: 'tool_confirmation', sessionId,
      runId: turn.id, turnId: turn.turnId, toolCallId: `call-${sessionId}`,
      payload: { toolName: 'fs_write', args: {} },
      continuation: { sessionId, runId: turn.id, turnId: turn.turnId, promptMessageId: 'prompt', executionState: 'pending' },
    });
    return turn;
  };
  /** The run finished its open step, then the router asked the user where to go. */
  const pause = async (options: { stepStillRunning?: boolean } = {}) => {
    const row = (id: string, eventType: string, nodeId: string, sequence: number, extra: Record<string, unknown> = {}) =>
      audit.logRequired(id, { sessionId: 'root', type: 'architecture_event', label: id, data: {
        kind: 'architecture_event', runId: run.id, schemaId: run.schemaId, eventId: id, eventType, nodeId, sequence, ...extra } });
    if (!options.stepStillRunning) await row('step-done', 'node_completed', 'pragmatist', 24);
    await row('pause', 'human_gate', 'router', 25, { reasonCode: 'runtime_pause' });
    await row('router-done', 'node_completed', 'router', 26);
    recorder.onEvent({ ...run, context: { parentSessionId: 'host', projectNote: 'keep me' }, slotOverrides: { pragmatist: 'persona' } }, {
      id: 'pause', runId: run.id, sequence: 25, type: 'human_gate', nodeId: 'router', message: 'Pick', createdAt: 2, reasonCode: 'runtime_pause',
      data: { reasonCode: 'runtime_pause', humanDecision: { routerLabel: 'Router', question: 'Which way?', options: [{ id: 'pragmatist', label: 'Pragmatist' }] } },
    });
    await vi.waitFor(async () => expect(await requests.listPendingByKind('route_decision')).toHaveLength(1));
  };
  return { recorder, pause, client, journal, requests, stop, audit, registry, runtimeSchema, run, executor, open, seed, seedTurn, repository };
}

describe('architecture interruption recovery (isolated migrated SQLite, no servers)', () => {
  it('fails an orphan durably and settles branch/descendant turns and approvals, preserving unrelated work', async () => {
    const f = fixture(); await f.seed();
    await f.seedTurn('branch'); await f.seedTurn('child'); await f.seedTurn('root', false);
    await f.seedTurn('other'); await f.seedTurn('host');
    await f.journal.recoverStaleActiveRuns();
    const runtime = f.open();
    const controller = new ArchitectureRunsController(runtime, () => undefined, unknownSessions as never);
    const result = await controller.findOne(f.run.id);
    expect(result).toMatchObject({ status: 'failed', completedAt: expect.any(Number) });
    const terminal = (await controller.events(f.run.id)).at(-1);
    expect(terminal).toMatchObject({ sequence: 24, type: 'router_decision', lifecycle: 'failed', status: 'failed',
      reasonCode: 'runtime_missing' });
    expect(terminal?.message).toContain('API restarted');
    for (const id of ['root', 'branch', 'child']) expect(await f.journal.getCurrentRun(id)).toBeNull();
    for (const id of ['branch', 'child']) {
      expect(await f.requests.listPending(id)).toEqual([]);
      expect(await f.journal.getTurn(id, `turn-${id}`)).toMatchObject({ status: 'interrupted', safeResume: false });
      expect(f.client.prepare('SELECT role,turn_id FROM messages WHERE session_id=?').all(id))
        .toEqual([{ role: 'tool_result', turn_id: `turn-${id}` }]);
    }
    for (const id of ['other', 'host']) expect(await f.requests.listPending(id)).toHaveLength(1);
    const fresh = await f.open().findRunDurable(f.run.id);
    expect(fresh).toEqual(result);
    expect((await runtime.getGraphDurable(f.run.id))?.status).toBe('failed');
    expect((await runtime.getChatDurable(f.run.id))?.messages.at(-1)?.content).toContain('API restarted');
    expect((await f.repository.loadHistory('root')).at(-1)).toMatchObject({
      id: `architecture:${f.run.id}:text:${f.run.id}:interrupted`,
      content: expect.stringContaining('API restarted'), turnId: `architecture-turn-${f.run.id}`,
    });
    expect(result).toMatchObject({ errorCode: 'ARCHITECTURE_RUN_INTERRUPTED',
      reasonCode: 'runtime_missing',
      failure: { retryable: false, code: 'ARCHITECTURE_RUN_INTERRUPTED', source: 'architecture-runtime',
        message: expect.stringContaining('API restarted') } });
    expect(terminal?.errorCode).toBe('ARCHITECTURE_RUN_INTERRUPTED');
    expect(terminal?.failure).toEqual(result.failure);
  });

  it.each(['completed', 'failed', 'cancelled'] as const)('leaves terminal %s runs unchanged', async status => {
    const f = fixture(); await f.seed(status); const cleanup = vi.spyOn(f.stop, 'stopSessionTrees');
    const before = f.client.prepare('SELECT * FROM audit_log').all();
    expect(await f.open().findRunDurable(f.run.id)).toMatchObject({ status });
    expect(cleanup).not.toHaveBeenCalled();
    expect(f.client.prepare('SELECT * FROM audit_log').all()).toEqual(before);
  });

  it('coalesces concurrent recovery and is idempotent across fresh API instances', async () => {
    const f = fixture(); await f.seed(); const runtime = f.open();
    const cleanup = vi.spyOn(f.stop, 'stopSessionTrees');
    const results = await Promise.all(Array.from({ length: 5 }, () => runtime.findRunDurable(f.run.id)));
    expect(results.every(result => result?.status === 'failed')).toBe(true);
    expect(cleanup).toHaveBeenCalledTimes(1);
    const before = f.client.prepare('SELECT * FROM audit_log').all();
    await f.open().findRunDurable(f.run.id); await f.open().findRunDurable(f.run.id);
    expect(f.client.prepare('SELECT * FROM audit_log').all()).toEqual(before);
    expect(cleanup).toHaveBeenCalledTimes(1);
  });

  it('keeps a run that waits for a routing decision, and continues it with its own settings after the answer', async () => {
    const f = fixture(); await f.seed(); await f.pause();
    const cleanup = vi.spyOn(f.stop, 'stopSessionTrees');
    const runtime = f.open(); // a new process: nothing in memory
    const decisions = new ArchitectureRouteDecisionService(f.requests, runtime, f.recorder);

    const [pending] = await decisions.listPending('root');
    expect(pending).toMatchObject({ id: 'route-pause', question: 'Which way?' });
    expect(cleanup).not.toHaveBeenCalled();
    expect(runtime.findRun(f.run.id)).toMatchObject({ status: 'running', prompt: 'Interrupted work',
      context: { projectNote: 'keep me' }, slotOverrides: { pragmatist: 'persona' } });

    const resume = vi.spyOn(runtime, 'resumeRun');
    expect(await decisions.answer(pending!.id, pending!.revision, 'pragmatist', 'web')).toBe('resumed');
    await resume.mock.results[0]!.value;
    expect(f.executor.execute).toHaveBeenCalled();
    const input = (f.executor.execute.mock.calls as unknown as [{ run: ArchitectureRun; personaId: string }][])[0]![0];
    expect(input.run.context).toMatchObject({ projectNote: 'keep me' });
    expect(input.personaId).toBe('persona');
  });

  it('Stop still ends a run that was kept across the restart', async () => {
    const f = fixture(); await f.seed(); await f.pause();
    const runtime = f.open();
    await runtime.findRunDurable(f.run.id);
    expect(await runtime.stopRunsForSessions(['root'])).toEqual([f.run.id]);
    expect(await new ArchitectureRouteDecisionService(f.requests, runtime, f.recorder).listPending()).toEqual([]);
  });

  it('still fails a run whose other step was working when the API stopped', async () => {
    const f = fixture(); await f.seed(); await f.pause({ stepStillRunning: true });
    expect(await f.open().findRunDurable(f.run.id)).toMatchObject({ status: 'failed', errorCode: 'ARCHITECTURE_RUN_INTERRUPTED' });
  });

  it('leaves an in-process executor untouched', async () => {
    const f = fixture(); await f.seed();
    let release!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    f.executor.execute.mockImplementation(async () => { await held; return { message: 'Fixture output', data: {} }; });
    const preparation = { prepareRun: async () => ({ run: f.run, schema: f.runtimeSchema, hydration: null }),
      resolveArchitecturePersonaId: () => 'persona' } as unknown as ArchitectureRunPreparationService;
    const runtime = f.open(preparation); const cleanup = vi.spyOn(f.stop, 'stopSessionTrees');
    try {
      await runtime.createRunAsync({ schemaId: f.run.schemaId, prompt: f.run.prompt });
      expect(await runtime.findRunDurable(f.run.id)).toMatchObject({ status: 'running' });
      expect(cleanup).not.toHaveBeenCalled();
      expect((await runtime.getEventsDurable(f.run.id)).map(event => event.errorCode)).not.toContain('ARCHITECTURE_RUN_INTERRUPTED');
    } finally { release(); await runtime.stopRunsForSessions(['root']); }
  });

  it.each(['cleanup', 'audit'] as const)('does not publish success when %s fails, and permits retry', async failure => {
    const f = fixture(); await f.seed(); const runtime = f.open();
    const failing = failure === 'cleanup' ? vi.spyOn(f.stop, 'stopSessionTrees').mockRejectedValueOnce(new Error('cleanup failed'))
      : vi.spyOn(f.audit, 'logRequired').mockRejectedValueOnce(new Error('audit failed'));
    await expect(runtime.findRunDurable(f.run.id)).rejects.toThrow(`${failure} failed`);
    expect(runtime.findRun(f.run.id)).toBeNull();
    failing.mockRestore();
    expect(await runtime.findRunDurable(f.run.id)).toMatchObject({ status: 'failed', errorCode: 'ARCHITECTURE_RUN_INTERRUPTED' });
  });
});
