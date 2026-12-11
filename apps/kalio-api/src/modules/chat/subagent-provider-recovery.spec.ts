import type { ExecutionProfile } from '@kalio/types';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createWorkflowError } from '../../common/utils/workflow-error.util';
import { DevinAcpIdleTimeoutError } from '../agent-runtime/devin-cli-acp.execution-guard';
import { isSubagentApprovalRejection, recoverTimedOutSubagent } from './subagent-provider-recovery';

const profile: ExecutionProfile = { id: 'devin', name: 'Devin', kind: 'devin-cli-acp', model: 'swe-2-1-high',
  enabled: true, approvalMode: 'kalio_strict', capabilitiesVersion: '1', createdAt: 1, updatedAt: 1 };
const timeout = () => createWorkflowError('SUBAGENT_TIMEOUT', 'No progress', { source: 'subagent-runtime' });
afterEach(() => vi.useRealTimers());
function fixture(error: Error = timeout()) {
  const retireSession = vi.fn(async () => true);
  const bindExternalThread = vi.fn(async () => undefined);
  return { error, executionProfile: profile, sessionId: 'branch', controller: new AbortController(),
    approvalRejected: false, registry: { retireSession }, sessions: { bindExternalThread } };
}

describe('timed-out Devin subagent invalidation', () => {
  it.each([timeout(), new DevinAcpIdleTimeoutError(300_000, false)])('retires the host and drains the old loop before clearing the binding (%s)', async error => {
    const f = fixture(error);
    let release!: () => void;
    const loopExecution = new Promise<void>(resolve => { release = resolve; });
    let settled = false;
    const recovery = recoverTimedOutSubagent({ ...f, loopExecution }).then(result => { settled = true; return result; });
    await vi.waitFor(() => expect(f.registry.retireSession).toHaveBeenCalledWith('branch'));
    expect(f.controller.signal.aborted).toBe(true);
    expect(f.sessions.bindExternalThread).not.toHaveBeenCalled();
    expect(settled).toBe(false);
    release();
    await expect(recovery).resolves.toMatchObject({ source: 'devin-cli-acp-poisoned-session', retryable: true });
    expect(f.sessions.bindExternalThread).toHaveBeenCalledWith('branch', '');
  });

  it.each(['cancel', 'approval', 'nonretryable'] as const)('cleans up but never authorizes recovery after %s', async mode => {
    const original = mode === 'nonretryable'
      ? createWorkflowError('SUBAGENT_TIMEOUT', 'No retry', { retryable: false }) : timeout();
    const f = fixture(original); const controller = new AbortController();
    if (mode === 'cancel') controller.abort();
    const result = await recoverTimedOutSubagent({ ...f, parentSignal: controller.signal,
      approvalRejected: mode === 'approval' });
    if (mode === 'approval') expect(result).toMatchObject({ retryable: false, source: 'subagent-runtime' });
    else expect(result).toBe(original);
    expect(f.registry.retireSession).toHaveBeenCalledOnce();
  });

  it.each([createWorkflowError('CONTRACT_VIOLATION', 'Bad contract', { retryable: true }),
    createWorkflowError('PROVIDER_UNAUTHORIZED', 'Denied', { retryable: false })])('does not classify other errors as a poisoned timeout (%s)', async error => {
    const f = fixture(error);
    await expect(recoverTimedOutSubagent(f)).resolves.toBe(error);
    expect(f.registry.retireSession).not.toHaveBeenCalled();
  });

  it('fails closed when cleanup fails and does not clear the old binding', async () => {
    const f = fixture(); f.registry.retireSession.mockRejectedValue(new Error('Process failed to close'));
    await expect(recoverTimedOutSubagent(f)).rejects.toMatchObject({ code: 'CONTRACT_VIOLATION', retryable: false });
    expect(f.sessions.bindExternalThread).not.toHaveBeenCalled();
  });

  it('fails closed within a bounded deadline when a closed host loop does not drain', async () => {
    vi.useFakeTimers();
    const f = fixture();
    const check = expect(recoverTimedOutSubagent({ ...f, loopExecution: new Promise(() => undefined) }))
      .rejects.toMatchObject({ code: 'CONTRACT_VIOLATION', retryable: false });
    await vi.advanceTimersByTimeAsync(10_000);
    await check;
    expect(f.sessions.bindExternalThread).not.toHaveBeenCalled();
  });

  it('does not authorize retry without a scoped host or for another provider', async () => {
    const f = fixture(); f.registry.retireSession.mockResolvedValue(false);
    await expect(recoverTimedOutSubagent(f)).resolves.toBe(f.error);
    expect(f.sessions.bindExternalThread).not.toHaveBeenCalled();
    const other = fixture();
    await expect(recoverTimedOutSubagent({ ...other, executionProfile: { ...profile, kind: 'claude-agent-sdk' } })).resolves.toBe(other.error);
    expect(other.registry.retireSession).not.toHaveBeenCalled();
  });

  it('recognizes typed Kalio approval refusal and cancellation without reading prose', () => {
    expect(isSubagentApprovalRejection('tool:result', { status: 'cancelled' })).toBe(true);
    expect(isSubagentApprovalRejection('tool:result', { errorCode: 'APPROVAL_VALIDATION_FAILED' })).toBe(true);
    expect(isSubagentApprovalRejection('tool:result', { status: 'success' })).toBe(false);
  });
});
