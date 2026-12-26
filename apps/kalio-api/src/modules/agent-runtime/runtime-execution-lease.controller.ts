import type { RuntimeExecutionLease, RuntimeExecutionPriority, RuntimeExecutionRequest, RuntimeExecutionScheduler } from './runtime-execution.scheduler';

export interface RuntimeExecutionLeaseController {
  acquire(): Promise<void>;
  release(): void;
  readonly lease: RuntimeExecutionLease | undefined;
}

export function createRuntimeExecutionLeaseController(
  scheduler: RuntimeExecutionScheduler | undefined,
  request: RuntimeExecutionRequest,
): RuntimeExecutionLeaseController {
  let activeLease: RuntimeExecutionLease | undefined;
  let ticket = 0;
  return {
    get lease() {
      return activeLease;
    },
    async acquire(): Promise<void> {
      if (!scheduler || activeLease) return;
      const ownTicket = ++ticket;
      const lease = await scheduler.acquire(request);
      // Released (for example stopped) while it was still in the queue: nobody would give this slot back.
      if (ownTicket === ticket) activeLease = lease;
      else lease.release();
    },
    release(): void {
      ticket += 1;
      activeLease?.release();
      activeLease = undefined;
    },
  };
}

export function runtimeExecutionPriority(runtimeKind: string | undefined): RuntimeExecutionPriority {
  return runtimeKind === 'chat' || runtimeKind === undefined ? 'foreground' : 'child';
}
