import { describe, expect, it } from 'vitest';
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
});
