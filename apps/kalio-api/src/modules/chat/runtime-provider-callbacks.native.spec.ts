import { describe, expect, it, vi } from 'vitest';
import { resolve } from 'node:path';
import type { ToolConfirmationRequest, ToolMeta } from '@kalio/types';
import { NativeApprovalService } from '../agent-runtime/native-approval.service';
import { HitlPolicyService } from '../hitl/hitl-policy.service';
import { NativeApprovalPolicyService } from './native-approval-policy.service';
import { createNativeApprovalCallback } from './runtime-provider-callbacks';
import { buildSubagentProviderOptions } from './subagent-provider-options';

const cwd = resolve('native-policy-project-fixture');
const toolMetas = [{ name: 'terminal_spawn' } as ToolMeta];
const command = 'powershell -Command "Get-Content C:/outside/MEMORY.md"';
const request = { method: 'item/commandExecution/requestApproval', params: { cwd, command, sandbox_permissions: 'require_escalated' } };

function fixture() {
  const approvals = new NativeApprovalService();
  const hitl = new HitlPolicyService({ getConfig: async () => ({ mode: 'bypass', rules: [] }) } as never, {} as never);
  const policy = new NativeApprovalPolicyService(hitl, { isAllowed: vi.fn().mockResolvedValue(true), isAllowedWithinRoot: vi.fn().mockResolvedValue(true) } as never);
  const emit = vi.fn();
  const hitlRequests = {
    create: vi.fn(async () => ({ revision: 1 })), resolve: vi.fn(async () => true),
  };
  return { approvals, policy, emit, hitlRequests };
}

describe('native provider callback policy integration', () => {
  it.each(['shared-chat-resume-callback', 'subagent'] as const)('retains the complete command and durable human HITL in %s', async surface => {
    const { approvals, policy, emit, hitlRequests } = fixture();
    const callback = surface === 'subagent'
      ? buildSubagentProviderOptions({
        sessionId: 's1', turnId: 't1', runId: 'r1', abortSignal: new AbortController().signal,
        sessions: {} as never, trackingEmit: emit, nativeApprovals: approvals,
        nativeApprovalPolicy: policy, nativeApprovalScope: { cwd, toolMetas }, hitlRequests: hitlRequests as never,
      }).onNativeApprovalRequested
      : createNativeApprovalCallback(approvals, {
        sessionId: 's1', turnId: 't1', runId: 'r1', emit,
        nativePolicy: policy, scope: { cwd, toolMetas }, hitlRequests: hitlRequests as never,
      });
    const decision = callback!(request);
    await vi.waitFor(() => expect(emit).toHaveBeenCalledWith('tool:confirmation_required', expect.anything()));
    const pending = emit.mock.calls[0]![1] as ToolConfirmationRequest;
    expect(pending.args).toEqual({ method: request.method, params: request.params });
    expect(hitlRequests.create).toHaveBeenCalledWith(expect.objectContaining({ kind: 'tool_confirmation', sessionId: 's1',
      payload: expect.objectContaining({ nativeApproval: true, args: { method: request.method, params: request.params } }) }));
    await approvals.resolve(pending.requestId, 's1', 'cancel');
    expect(await decision).toBe('cancel');
    expect(hitlRequests.resolve).toHaveBeenCalledWith(pending.requestId, 1, 'cancelled', undefined);
  });

  it('cannot use the native callback to bypass the effective tool allowlist', async () => {
    const { approvals, policy, emit, hitlRequests } = fixture();
    const callback = createNativeApprovalCallback(approvals, { sessionId: 's1', emit,
      nativePolicy: policy, scope: { cwd, toolMetas: [] }, hitlRequests: hitlRequests as never });
    expect(await callback!(request)).toBe('decline');
    expect(emit).not.toHaveBeenCalled();
    expect(hitlRequests.create).not.toHaveBeenCalled();
  });

  it.each(['claude.native_approval', 'devin.session.request_permission'])(
    'preserves existing manual approval for %s without invoking Codex policy', async method => {
      const { approvals, policy, emit } = fixture();
      const evaluate = vi.spyOn(policy, 'evaluate');
      const callback = createNativeApprovalCallback(approvals, { sessionId: 's1', emit, nativePolicy: policy });
      const decision = callback!({ method, params: { toolName: 'Bash', command: 'git status' } });
      await vi.waitFor(() => expect(emit).toHaveBeenCalledWith('tool:confirmation_required', expect.anything()));
      const pending = emit.mock.calls[0]![1] as ToolConfirmationRequest;
      await approvals.resolve(pending.requestId, 's1', 'accept');
      expect(await decision).toBe('accept');
      expect(evaluate).not.toHaveBeenCalled();
    },
  );
});
