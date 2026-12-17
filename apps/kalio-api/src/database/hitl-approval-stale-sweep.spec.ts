import Database from 'better-sqlite3';
import { drizzle } from 'drizzle-orm/better-sqlite3';
import { migrate } from 'drizzle-orm/better-sqlite3/migrator';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import * as schema from './schema';
import { DrizzleService } from './drizzle.service';
import { sweepStalePendingApprovals } from './hitl-approval-stale-sweep';
import { HitlRequestService } from '../modules/hitl/hitl-request.service';
import { RunJournalService } from '../modules/chat/run-journal.service';

const clients: Database.Database[] = [];
afterEach(() => clients.splice(0).forEach(client => client.close()));

function fixture() {
  const client = new Database(':memory:'); clients.push(client); client.pragma('foreign_keys = ON');
  const db = drizzle(client, { schema });
  migrate(db, { migrationsFolder: resolve(__dirname, 'migrations') });
  client.exec(`INSERT INTO personas(id,name,model,created_at,updated_at) VALUES ('persona','test','mock',1,1);
    INSERT INTO sessions(id,persona_id,created_at,updated_at) VALUES ('session','persona',1,1);`);
  const service = Object.assign(Object.create(DrizzleService.prototype) as DrizzleService, { db });
  const requests = new HitlRequestService(service);
  const journal = new RunJournalService(service);
  const approval = (id: string, run: { id: string; turnId: string } | null, continuation: Record<string, unknown> = {}) =>
    requests.create({ id, kind: 'tool_confirmation', sessionId: 'session', toolCallId: `call-${id}`,
      ...(run ? { runId: run.id, turnId: run.turnId } : { turnId: 'child-turn' }),
      payload: { toolName: 'fs_write', args: { path: 'file' } },
      continuation: { version: 1, kind: 'approved_tool_then_resume_turn', executionState: 'pending', runtimeKind: 'chat',
        promptMessageId: 'prompt', iteration: 1, currentLimit: 8, ...continuation } });
  const waiting = async (turnId: string) => {
    const run = await journal.startRun({ sessionId: 'session', turnId });
    await journal.checkpoint(run.id, { phase: 'tool_pending', status: 'waiting_for_human' });
    return run;
  };
  const status = (table: 'hitl_requests' | 'chat_runs', id: string) =>
    client.prepare(`SELECT status${table === 'chat_runs' ? ',error_code' : ',outcome'} FROM ${table} WHERE id=?`).get(id);
  const sweep = (mode: 'bootstrap' | 'runtime' | 'stop', heldTurnIds?: Set<string>) =>
    sweepStalePendingApprovals(db, { mode, ...(mode === 'bootstrap' ? {} : { sessionId: 'session' }), ...(heldTurnIds ? { heldTurnIds } : {}) });
  return { client, db, requests, journal, approval, waiting, status, sweep };
}

describe('T-27 stale approval sweep (migrated SQLite)', () => {
  it('closes a superseded row and interrupts its run when nothing else holds it', async () => {
    const f = fixture(); const old = await f.waiting('old'); await f.approval('stale', old);
    await f.journal.startRun({ sessionId: 'session', turnId: 'new' });
    const result = f.sweep('runtime', new Set(['new']));
    expect(result.closed).toEqual([expect.objectContaining({ requestId: 'stale', code: 'turn_superseded', status: 'expired' })]);
    expect(result.interruptedRunIds).toEqual([old.id]);
    expect(f.status('hitl_requests', 'stale')).toEqual({ status: 'expired', outcome: '{"reason":"stale","staleCode":"turn_superseded"}' });
    expect(f.status('chat_runs', old.id)).toEqual({ status: 'interrupted', error_code: 'APPROVAL_STALE' });
  });

  it.each(['runtime', 'stop', 'bootstrap'] as const)('J1: an approved-unclaimed row keeps its run through the %s sweep', async mode => {
    const f = fixture(); const old = await f.waiting('old');
    await f.approval('approved', old); await f.approval('stale', old);
    expect(await f.requests.resolve('approved', 1, 'approved')).toBe(true);
    await f.journal.startRun({ sessionId: 'session', turnId: 'new' });
    expect(f.sweep(mode).closed.map(close => close.requestId)).toEqual(['stale']);
    expect(f.status('chat_runs', old.id)).toEqual({ status: 'waiting_for_human', error_code: null });
  });

  it.each(['tool_budget', 'raapp_native'] as const)('J1: a pending %s row holds the run', async kind => {
    const f = fixture(); const old = await f.waiting('old'); await f.approval('stale', old);
    await f.requests.create({ id: 'other', kind, sessionId: 'session', runId: old.id, turnId: 'old', payload: {} });
    await f.journal.startRun({ sessionId: 'session', turnId: 'new' });
    expect(f.sweep('runtime').closed).toHaveLength(1);
    expect(f.status('chat_runs', old.id)).toEqual({ status: 'waiting_for_human', error_code: null });
  });

  it('J1: a committed approved row is no longer a hold', async () => {
    const f = fixture(); const old = await f.waiting('old'); await f.approval('done', old); await f.approval('stale', old);
    f.client.prepare(`UPDATE hitl_requests SET status='approved',continuation=json_set(continuation,'$.executionState','tool_result_committed')
      WHERE id='done'`).run();
    await f.journal.startRun({ sessionId: 'session', turnId: 'new' });
    expect(f.sweep('runtime').interruptedRunIds).toEqual([old.id]);
  });

  it('J2: never closes a waiting run without a closed row, nor a run whose turn holds a slot', async () => {
    const f = fixture(); const bare = await f.waiting('bare');
    f.sweep('bootstrap'); f.sweep('runtime');
    expect(f.status('chat_runs', bare.id)).toEqual({ status: 'waiting_for_human', error_code: null });
    const g = fixture(); const old = await g.waiting('old'); await g.approval('stale', old);
    await g.journal.startRun({ sessionId: 'session', turnId: 'new' });
    expect(g.sweep('runtime', new Set(['old'])).closed).toHaveLength(1);
    expect(g.status('chat_runs', old.id)).toEqual({ status: 'waiting_for_human', error_code: null });
  });

  it('J2: the run close is a CAS on waiting_for_human', async () => {
    const f = fixture(); const old = await f.waiting('old'); await f.approval('stale', old);
    f.client.prepare("UPDATE chat_runs SET status='completed' WHERE id=?").run(old.id);
    expect(f.sweep('runtime').interruptedRunIds).toEqual([]);
    expect(f.status('chat_runs', old.id)).toEqual({ status: 'completed', error_code: null });
  });

  it('J4: a follow-up queued before the approval does not supersede it when the queue drains after restart', async () => {
    const f = fixture(); const old = await f.waiting('old');
    const queued = await f.journal.acceptQueuedRun({ sessionId: 'session', turnId: 'queued', queueIdempotencyKey: 'k',
      queuedPayload: { content: 'next', personaId: 'persona' } });
    const row = await f.approval('approval', old);
    f.client.prepare('UPDATE chat_runs SET queued_at=? WHERE id=?').run(row.createdAt.getTime() - 5, queued.id);
    await f.journal.recoverStaleActiveRuns();
    f.sweep('bootstrap');
    expect(await f.journal.claimQueuedRun('session')).toMatchObject({ id: queued.id });
    expect(f.sweep('runtime', new Set(['queued'])).closed).toEqual([]);
    expect(f.status('hitl_requests', 'approval')).toMatchObject({ status: 'pending' });
    expect(f.status('chat_runs', old.id)).toEqual({ status: 'waiting_for_human', error_code: null });
  });

  it('J4: a follow-up queued after the approval does supersede it once claimed', async () => {
    const f = fixture(); const old = await f.waiting('old'); const row = await f.approval('approval', old);
    const queued = await f.journal.acceptQueuedRun({ sessionId: 'session', turnId: 'queued', queueIdempotencyKey: 'k',
      queuedPayload: { content: 'next', personaId: 'persona' } });
    f.client.prepare('UPDATE chat_runs SET queued_at=? WHERE id=?').run(row.createdAt.getTime() + 5, queued.id);
    expect(f.sweep('runtime').closed).toEqual([]);
    await f.journal.claimQueuedRun('session');
    expect(f.sweep('runtime', new Set(['queued'])).closed).toEqual([expect.objectContaining({ code: 'turn_superseded' })]);
  });

  it('J4: a system-initiated turn does not supersede', async () => {
    const f = fixture(); const old = await f.waiting('old'); await f.approval('approval', old);
    await f.journal.startRun({ sessionId: 'session', turnId: 'host-build', runtimeKind: 'chat' });
    await f.journal.startRun({ sessionId: 'session', turnId: 'child', runtimeKind: 'subagent' });
    expect(f.sweep('runtime').closed).toEqual([]);
  });

  it('bootstrap closes codex native, host and run-unbound rows and interrupts their run', async () => {
    const f = fixture(); const run = await f.waiting('turn');
    await f.approval('native', run, { kind: 'codex_native_approval' });
    await f.approval('host', run, { hostConfirmationRequirement: { kind: 'human_only', toolName: 'terminal_spawn', callId: 'call-host' } });
    await f.approval('unbound', null);
    const result = f.sweep('bootstrap');
    expect(Object.fromEntries(result.closed.map(close => [close.requestId, [close.code, close.status]]))).toEqual({
      native: ['process_restarted', 'expired'], host: ['process_restarted', 'cancelled'], unbound: ['run_unbound', 'expired'] });
    expect(result.interruptedRunIds).toEqual([run.id]);
  });

  it('J8: a resumable run-unbound child approval survives the bootstrap sweep and stays resumable', async () => {
    const f = fixture();
    await f.approval('child', null, { runtimeKind: 'subagent' });
    expect(f.sweep('bootstrap').closed).toEqual([]);
    const result = await f.requests.approveIfLive({ id: 'child', revision: 1, sessionId: 'session', liveWaiterIds: new Set(), resumable: true });
    expect(result.status).toBe('approved');
    expect(await f.requests.claimApprovedContinuation('child', 2, { requireLive: true })).toMatchObject({ id: 'child', revision: 3 });
  });

  it('closes orphan rows of a deleted session (session_missing)', async () => {
    const f = fixture(); const run = await f.waiting('turn'); await f.approval('orphan', run);
    f.client.exec("PRAGMA foreign_keys = OFF; DELETE FROM sessions WHERE id='session'");
    expect(f.sweep('runtime').closed).toEqual([expect.objectContaining({ code: 'session_missing' })]);
  });

  it('reports a stale protected goal row and leaves it pending (Q1)', async () => {
    const f = fixture(); const run = await f.waiting('turn');
    await f.approval('goal', run, { hostConfirmationRequirement: { kind: 'human_only', toolName: 'run_sub_agentflow', callId: 'call-goal', goalLaunch: {} } });
    f.client.prepare("UPDATE chat_runs SET status='completed' WHERE id=?").run(run.id);
    const result = f.sweep('bootstrap');
    expect(result.closed).toEqual([]);
    expect(result.protectedStale).toEqual([{ requestId: 'goal', sessionId: 'session', runId: run.id, code: 'run_terminal' }]);
    expect(f.status('hitl_requests', 'goal')).toMatchObject({ status: 'pending' });
  });
});
