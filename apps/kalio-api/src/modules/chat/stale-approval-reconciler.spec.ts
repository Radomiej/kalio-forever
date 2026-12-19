import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { resolve } from 'node:path';
import { Test } from '@nestjs/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as schema from '../../database/schema';
import { DrizzleService } from '../../database/drizzle.service';
import { HitlRequestService } from '../hitl/hitl-request.service';
import { CredentialsService } from '../credentials/credentials.service';
import { ChildExecutionContinuationService } from './child-execution-continuation.service';
import { ContextAssemblyService } from './context-assembly.service';
import { LLMTurnRuntimeService } from './llm-turn-runtime.service';
import { RunJournalService } from './run-journal.service';
import { RuntimeAuditLogger } from './runtime-audit-logger.service';
import { SessionManagerService } from './session-manager.service';
import { SessionsService } from './sessions.service';
import { StaleApprovalReconciler } from './stale-approval-reconciler';

const clients: Database.Database[] = [];
afterEach(() => { vi.restoreAllMocks(); clients.splice(0).forEach(client => client.close()); });

function seededDatabase() {
  const client = new Database(':memory:'); clients.push(client);
  const db = drizzle(client, { schema });
  migrate(db, { migrationsFolder: resolve(__dirname, '../../database/migrations') });
  client.exec(`INSERT INTO personas(id,name,model,created_at,updated_at) VALUES ('persona','test','mock',1,1);
    INSERT INTO sessions(id,persona_id,created_at,updated_at) VALUES ('session','persona',1,1);
    INSERT INTO chat_runs(id,session_id,turn_id,phase,status,revision,started_at,updated_at,last_heartbeat_at)
      VALUES ('native-run','session','turn','tool_pending','waiting_for_human',1,1,1,1),
             ('active-run','session','other-turn','llm_streaming','active',1,0,0,0);`);
  const insert = client.prepare(`INSERT INTO hitl_requests(id,kind,session_id,turn_id,run_id,tool_call_id,payload,continuation,revision,created_at,updated_at)
    VALUES (?,'tool_confirmation','session',?,?,?,?,?,1,1,1)`);
  const payload = JSON.stringify({ toolName: 'fs_write', args: {} });
  insert.run('native', 'turn', 'native-run', 'call-native', payload, JSON.stringify({ version: 1, kind: 'codex_native_approval', executionState: 'pending' }));
  insert.run('host', 'turn', 'native-run', 'call-host', JSON.stringify({ toolName: 'terminal_spawn', args: {} }), JSON.stringify({
    version: 1, kind: 'approved_tool_then_resume_turn', executionState: 'pending',
    hostConfirmationRequirement: { kind: 'human_only', toolName: 'terminal_spawn', callId: 'call-host' } }));
  insert.run('unbound', null, null, 'call-unbound', payload, JSON.stringify({ version: 1, kind: 'approved_tool_then_resume_turn',
    executionState: 'pending', runtimeKind: 'chat', promptMessageId: 'p', iteration: 1, currentLimit: 8 }));
  const database = Object.assign(Object.create(DrizzleService.prototype) as DrizzleService, { db });
  return { client, database };
}

describe('T-27 bootstrap stale approval sweep', () => {
  it('J6: runs in the Nest init phase, after journal recovery and before ChildExecutionContinuationService bootstraps', async () => {
    const { client, database } = seededDatabase();
    const seenAtChildBootstrap: unknown[] = [];
    vi.spyOn(ChildExecutionContinuationService.prototype, 'onApplicationBootstrap').mockImplementation(async () => {
      seenAtChildBootstrap.push(...client.prepare('SELECT id,status FROM hitl_requests ORDER BY id').all(),
        client.prepare("SELECT status,error_code FROM chat_runs WHERE id='native-run'").get(),
        client.prepare("SELECT status FROM chat_runs WHERE id='active-run'").get());
    });
    const audit = { log: vi.fn(async () => 'audit') };
    const moduleRef = await Test.createTestingModule({
      providers: [
        // Child continuation is declared first, so provider order cannot be what orders the sweep.
        ChildExecutionContinuationService, StaleApprovalReconciler, HitlRequestService, RunJournalService,
        { provide: DrizzleService, useValue: { db: database.db } },
        { provide: RuntimeAuditLogger, useValue: audit },
        { provide: SessionsService, useValue: {} }, { provide: SessionManagerService, useValue: {} },
        { provide: ContextAssemblyService, useValue: {} }, { provide: LLMTurnRuntimeService, useValue: {} },
        { provide: CredentialsService, useValue: {} },
      ],
    }).compile();
    await moduleRef.init();
    await moduleRef.close();
    expect(seenAtChildBootstrap).toEqual([
      { id: 'host', status: 'cancelled' }, { id: 'native', status: 'expired' }, { id: 'unbound', status: 'expired' },
      { status: 'interrupted', error_code: 'APPROVAL_STALE' },
      { status: 'interrupted_needs_retry' },
    ]);
    expect(audit.log).toHaveBeenCalledWith(expect.objectContaining({ eventName: 'hitl.approval.stale_bootstrap',
      data: { counts: { process_restarted: 2, run_unbound: 1 }, interruptedRuns: 1 } }));
  });

  it('emits replay_stale per closed row on an admission sweep', async () => {
    const { database } = seededDatabase();
    const requests = new HitlRequestService(database);
    const journal = new RunJournalService(database);
    const reconciler = new StaleApprovalReconciler(requests, journal, { log: async () => 'audit' } as unknown as RuntimeAuditLogger,
      { getPendingConfirmations: () => [{ requestId: 'native' }] } as never);
    await journal.complete('native-run');
    const emit = vi.fn();
    const result = await reconciler.reconcileSession('session', { mode: 'runtime', emit });
    // 'native' has a live waiter and is exempt; the host row's run is completed.
    expect(result.closed.map(close => close.requestId)).toEqual(['host']);
    expect(emit).toHaveBeenCalledWith('tool:confirmation_invalidated', expect.objectContaining({ requestId: 'host', reason: 'replay_stale' }));
  });
});
