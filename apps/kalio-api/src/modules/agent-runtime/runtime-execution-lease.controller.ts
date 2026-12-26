import type { RuntimeExecutionLease, RuntimeExecutionPriority, RuntimeExecutionRequest, RuntimeExecutionScheduler } from './runtime-execution.scheduler';

export interface RuntimeExecutionLeaseController {
  /** Rejects with the abort reason as soon as `signal` aborts, even while the queue is full. */
  acquire(signal?: AbortSignal): Promise<void>;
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
    async acquire(signal?: AbortSignal): Promise<void> {
      if (!scheduler || activeLease) return;
      signal?.throwIfAborted();
      const ownTicket = ++ticket;
      const queued = scheduler.acquire(request).then((lease) => {
        // Released or stopped while it was still in the queue: nobody would give this slot back.
        if (ownTicket === ticket) activeLease = lease;
        else lease.release();
      });
      if (!signal) return queued;
      let onAbort = () => {};
      const aborted = new Promise<never>((_, reject) => {
        onAbort = () => {
          if (ownTicket === ticket) ticket += 1;
          reject(signal.reason);
        };
        signal.addEventListener('abort', onAbort, { once: true });
      });
      try {
        await Promise.race([queued, aborted]);
      } finally {
        signal.removeEventListener('abort', onAbort);
      }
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
