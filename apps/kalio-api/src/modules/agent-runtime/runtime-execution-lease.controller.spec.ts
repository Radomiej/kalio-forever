import { describe, expect, it, vi } from 'vitest';
import { createRuntimeExecutionLeaseController } from './runtime-execution-lease.controller';
import { RuntimeExecutionScheduler } from './runtime-execution.scheduler';

describe('execution lease controller', () => {
  it('gives back a slot that arrives after the owner has stopped waiting for it', async () => {
    const scheduler = new RuntimeExecutionScheduler({ maxConcurrentExecutions: 1 });
    const request = { projectId: 'p', priority: 'child' as const, label: 'x' };
    const running = await scheduler.acquire(request);
    const stopped = createRuntimeExecutionLeaseController(scheduler, request);
    const waiting = stopped.acquire();
    stopped.release();
    running.release();
    await waiting;
    expect(stopped.lease).toBeUndefined();
    expect(scheduler.activeCount).toBe(0);
  });

  it('stops waiting at once when the owner is stopped, although every slot is taken', async () => {
    const scheduler = new RuntimeExecutionScheduler({ maxConcurrentExecutions: 1 });
    const request = { projectId: 'p', priority: 'child' as const, label: 'x' };
    const running = await scheduler.acquire(request);
    const slot = createRuntimeExecutionLeaseController(scheduler, request);
    const controller = new AbortController();
    const waiting = slot.acquire(controller.signal);
    controller.abort(new Error('stopped by the user'));
    await expect(waiting).rejects.toThrow('stopped by the user');

    running.release();
    await vi.waitFor(() => expect(scheduler.activeCount).toBe(0));
    expect(slot.lease).toBeUndefined();
  });
});
