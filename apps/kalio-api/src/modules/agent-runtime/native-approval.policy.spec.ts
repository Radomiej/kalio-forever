import { describe, expect, it, vi } from 'vitest';
import type { ToolConfirmationRequest, ToolConfirmationInvalidated } from '@kalio/types';
import { NativeApprovalService } from './native-approval.service';

describe('Codex native policy boundary', () => {
  it.each(['item/commandExecution/requestApproval', 'item/fileChange/requestApproval', 'item/permissions/requestApproval'])(
    'cannot approve %s after Kalio policy rejects it', async method => {
      const service = new NativeApprovalService();
      const evaluatePolicy = vi.fn().mockResolvedValue({ status: 'rejected', source: 'rule', reason: 'Denied by HITL rule no-native' });
      const emit = vi.fn((_event: string, data: ToolConfirmationRequest | ToolConfirmationInvalidated) => {
        queueMicrotask(() => { void service.resolve(data.requestId, 's1', 'accept'); });
      });
      const decision = await service.request({ sessionId: 's1', method, params: { command: 'Remove-Item C:/private', cwd: 'E:/project' }, evaluatePolicy, emit });
      expect(decision).toBe('decline');
      expect(evaluatePolicy).toHaveBeenCalledOnce();
      expect(emit).not.toHaveBeenCalled();
    },
  );

  it('declines Codex without a host policy evaluator', async () => {
    const service = new NativeApprovalService();
    const emit = vi.fn((_event: string, data: ToolConfirmationRequest | ToolConfirmationInvalidated) => {
      queueMicrotask(() => { void service.resolve(data.requestId, 's1', 'accept'); });
    });
    expect(await service.request({ sessionId: 's1', method: 'item/commandExecution/requestApproval', params: { command: 'pnpm test' }, emit })).toBe('decline');
    expect(emit).not.toHaveBeenCalled();
  });

  it('cancels pre-aborted approval without creating or emitting it', async () => {
    const service = new NativeApprovalService();
    const controller = new AbortController();
    controller.abort();
    const persistence = { create: vi.fn().mockResolvedValue(1), resolve: vi.fn().mockResolvedValue(true) };
    const emit = vi.fn((_event: string, data: ToolConfirmationRequest | ToolConfirmationInvalidated) => {
      queueMicrotask(() => { void service.resolve(data.requestId, 's1', 'accept'); });
    });
    const decision = await service.request({ sessionId: 's1', method: 'item/commandExecution/requestApproval', params: {}, emit, persistence, abortSignal: controller.signal,
      evaluatePolicy: vi.fn().mockResolvedValue({ status: 'manual', source: 'manual' }) });
    expect(decision).toBe('cancel');
    expect(persistence.create).not.toHaveBeenCalled();
    expect(emit).not.toHaveBeenCalled();
  });

  it('settles durable approval when stop occurs during persistence without emitting a ghost card', async () => {
    const service = new NativeApprovalService();
    const controller = new AbortController();
    const persistence = {
      create: vi.fn(async () => { controller.abort(); return 2; }),
      resolve: vi.fn().mockResolvedValue(true),
    };
    const emit = vi.fn();
    expect(await service.request({ sessionId: 's1', method: 'item/commandExecution/requestApproval', params: {},
      evaluatePolicy: async () => ({ status: 'manual' }), emit, persistence, abortSignal: controller.signal })).toBe('cancel');
    expect(persistence.resolve).toHaveBeenCalledWith(expect.any(String), 2, 'cancelled');
    expect(emit).not.toHaveBeenCalled();
    expect(service.getPending('s1')).toEqual([]);
  });

  it('rechecks current policy on confirm and prevents concurrent settlement', async () => {
    const service = new NativeApprovalService();
    const evaluatePolicy = vi.fn().mockResolvedValueOnce({ status: 'manual' }).mockResolvedValue({ status: 'rejected' });
    const emit = vi.fn();
    const decision = service.request({ sessionId: 's1', method: 'item/commandExecution/requestApproval', params: { command: 'git status' }, evaluatePolicy, emit });
    await vi.waitFor(() => expect(emit).toHaveBeenCalledOnce());
    const request = emit.mock.calls[0]![1] as ToolConfirmationRequest;
    const first = service.resolve(request.requestId, 's1', 'accept');
    expect(await service.resolve(request.requestId, 's1', 'accept')).toBe(false);
    expect(await first).toBe(true);
    expect(await decision).toBe('decline');
    expect(emit).toHaveBeenCalledWith('tool:confirmation_invalidated', expect.objectContaining({ reason: 'cancelled' }));
  });

  it('never returns native accept when stopped during approval persistence', async () => {
    const service = new NativeApprovalService();
    const controller = new AbortController();
    let release!: (value: boolean) => void;
    const persistence = { create: vi.fn().mockResolvedValue(1), resolve: vi.fn(() => new Promise<boolean>(resolve => { release = resolve; })) };
    const emit = vi.fn();
    const decision = service.request({ sessionId: 's1', method: 'item/commandExecution/requestApproval', params: {}, emit, persistence,
      abortSignal: controller.signal, evaluatePolicy: async () => ({ status: 'manual' }) });
    await vi.waitFor(() => expect(emit).toHaveBeenCalledOnce());
    const request = emit.mock.calls[0]![1] as ToolConfirmationRequest;
    const confirm = service.resolve(request.requestId, 's1', 'accept');
    await vi.waitFor(() => expect(persistence.resolve).toHaveBeenCalledOnce());
    controller.abort();
    release(true);
    expect(await confirm).toBe(true);
    expect(await decision).toBe('cancel');
  });

  it('allows retry after a persistence failure without accepting execution', async () => {
    const service = new NativeApprovalService();
    const persistence = { create: vi.fn().mockResolvedValue(1), resolve: vi.fn().mockRejectedValueOnce(new Error('fixture store offline')).mockResolvedValue(true) };
    const emit = vi.fn();
    const decision = service.request({ sessionId: 's1', method: 'item/commandExecution/requestApproval', params: {}, emit, persistence,
      evaluatePolicy: async () => ({ status: 'manual' }) });
    await vi.waitFor(() => expect(emit).toHaveBeenCalledOnce());
    const request = emit.mock.calls[0]![1] as ToolConfirmationRequest;
    await expect(service.resolve(request.requestId, 's1', 'accept')).resolves.toBe(false);
    expect(service.getPending('s1')).toHaveLength(1);
    expect(await service.resolve(request.requestId, 's1', 'cancel')).toBe(true);
    expect(await decision).toBe('cancel');
  });
});
