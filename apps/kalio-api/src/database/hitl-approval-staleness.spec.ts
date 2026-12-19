import { describe, expect, it } from 'vitest';
import type { ChatRunStatus } from '@kalio/types';
import { classifyPendingApproval, type ApprovalClassificationMode, type ApprovalFacts } from './hitl-approval-staleness';
import type { HitlRequestRow } from './schema';

function row(patch: Partial<HitlRequestRow> = {}): HitlRequestRow {
  return {
    id: 'request', kind: 'tool_confirmation', status: 'pending', sessionId: 'session', turnId: 'turn', runId: 'run',
    toolCallId: 'call', payload: { toolName: 'fs_write', args: { path: 'file' } },
    continuation: { version: 1, kind: 'approved_tool_then_resume_turn', executionState: 'pending', runtimeKind: 'chat',
      promptMessageId: 'prompt', iteration: 1, currentLimit: 8 },
    outcome: null, revision: 1, createdAt: new Date(10), updatedAt: new Date(10), resolvedAt: null, ...patch,
  };
}
function facts(patch: Partial<ApprovalFacts> = {}): ApprovalFacts {
  return { row: row(), sessionExists: true, runStatus: 'waiting_for_human', superseded: false, ...patch };
}
const classify = (input: ApprovalFacts, mode: ApprovalClassificationMode = 'runtime', liveWaiterIds = new Set<string>(),
  resumable?: boolean) => classifyPendingApproval(input, { mode, liveWaiterIds, ...(resumable !== undefined ? { resumable } : {}) });
const childContinuation = { version: 1, kind: 'approved_tool_then_resume_turn', executionState: 'pending',
  runtimeKind: 'subagent', promptMessageId: 'prompt', iteration: 2, currentLimit: 8 };
const host = { kind: 'human_only', toolName: 'terminal_spawn', callId: 'call' };

describe('T-27 pending approval staleness rule (pure)', () => {
  it.each<ChatRunStatus>(['active', 'waiting_for_human', 'interrupted_needs_retry'])('keeps a row whose run is %s', status => {
    expect(classify(facts({ runStatus: status }))).toEqual({ kind: 'live' });
  });
  it.each<ChatRunStatus>(['completed', 'failed', 'cancelled', 'interrupted', 'queued'])('closes a row whose run is %s', status => {
    expect(classify(facts({ runStatus: status }))).toEqual({ kind: 'stale', code: 'run_terminal', status: 'expired' });
  });
  it('applies the first matching rule in table order', () => {
    expect(classify(facts({ sessionExists: false, runStatus: null, superseded: true })))
      .toMatchObject({ code: 'session_missing' });
    expect(classify(facts({ runStatus: null, superseded: true }))).toMatchObject({ code: 'run_missing' });
    expect(classify(facts({ runStatus: 'completed', superseded: true }))).toMatchObject({ code: 'run_terminal' });
    expect(classify(facts({ superseded: true }))).toMatchObject({ code: 'turn_superseded' });
    expect(classify(facts({ row: row({ continuation: { kind: 'other' } }) }))).toMatchObject({ code: 'unresumable' });
    expect(classify(facts({ row: row({ continuation: null }) }))).toMatchObject({ code: 'unresumable' });
  });
  it('exempts a row with a live in-memory waiter from every rule', () => {
    expect(classify(facts({ sessionExists: false, runStatus: 'completed', superseded: true }), 'bootstrap', new Set(['request'])))
      .toEqual({ kind: 'exempt_waiter' });
  });
  it('reports a stale protected goal row instead of closing it (Q1)', () => {
    const protectedRow = row({ continuation: { kind: 'approved_tool_then_resume_turn', hostConfirmationRequirement: { kind: 'human_only', toolName: 'run_sub_agentflow', goalLaunch: {} } } });
    expect(classify(facts({ row: protectedRow, runStatus: 'completed' }))).toEqual({ kind: 'protected_stale', code: 'run_terminal' });
    expect(classify(facts({ row: protectedRow }))).toEqual({ kind: 'live' });
  });
  it('cancels instead of expiring a terminal_spawn host row', () => {
    const hostRow = row({ continuation: { kind: 'approved_tool_then_resume_turn', hostConfirmationRequirement: host } });
    expect(classify(facts({ row: hostRow, superseded: true }))).toEqual({ kind: 'stale', code: 'turn_superseded', status: 'cancelled' });
    expect(classify(facts({ row: hostRow }), 'bootstrap')).toEqual({ kind: 'stale', code: 'process_restarted', status: 'cancelled' });
  });
  it('fires process_restarted and run_unbound only at bootstrap', () => {
    const native = row({ continuation: { version: 1, kind: 'codex_native_approval', executionState: 'pending' } });
    expect(classify(facts({ row: native }))).toEqual({ kind: 'live' });
    expect(classify(facts({ row: native }), 'bootstrap')).toMatchObject({ code: 'process_restarted', status: 'expired' });
    const unbound = facts({ row: row({ runId: null }), runStatus: null });
    expect(classify(unbound)).toEqual({ kind: 'live' });
    expect(classify(unbound, 'bootstrap')).toMatchObject({ code: 'run_unbound' });
  });
  it('J8: keeps a run-unbound child approval that can still be resumed at bootstrap', () => {
    const child = facts({ row: row({ runId: null, continuation: childContinuation }), runStatus: null });
    expect(classify(child, 'bootstrap')).toEqual({ kind: 'live' });
    const brokenChild = facts({ row: row({ runId: null, continuation: { ...childContinuation, iteration: undefined } }), runStatus: null });
    expect(classify(brokenChild, 'bootstrap')).toMatchObject({ code: 'run_unbound' });
    const nativeUnbound = facts({ row: row({ runId: null, continuation: { kind: 'codex_native_approval' } }), runStatus: null });
    expect(classify(nativeUnbound, 'bootstrap')).toMatchObject({ code: 'run_unbound' });
  });
  it('J5: the read filter judges only the run, never session or continuation shape', () => {
    expect(classify(facts({ sessionExists: false }), 'read')).toEqual({ kind: 'live' });
    expect(classify(facts({ row: row({ continuation: null }) }), 'read')).toEqual({ kind: 'live' });
    expect(classify(facts({ superseded: true }), 'read')).toMatchObject({ code: 'turn_superseded' });
  });
  it('Stop judges only the run, so its own batch still cancels every row it can', () => {
    expect(classify(facts({ row: row({ continuation: null }) }), 'stop')).toEqual({ kind: 'live' });
    expect(classify(facts({ runStatus: 'completed' }), 'stop')).toMatchObject({ code: 'run_terminal' });
  });
  it('approve closes a live row that the caller cannot resume', () => {
    expect(classify(facts(), 'approve', new Set(), true)).toEqual({ kind: 'live' });
    expect(classify(facts(), 'approve', new Set(), false)).toMatchObject({ code: 'unresumable', status: 'expired' });
  });
  it('ignores rows outside its scope', () => {
    expect(classify(facts({ row: row({ kind: 'tool_budget' }), runStatus: 'completed' }))).toEqual({ kind: 'live' });
    expect(classify(facts({ row: row({ status: 'approved' }), runStatus: 'completed' }))).toEqual({ kind: 'live' });
  });
});
