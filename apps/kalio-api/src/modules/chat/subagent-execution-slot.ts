import { nanoid } from 'nanoid';
import type { RuntimeExecutionLeaseController } from '../agent-runtime/runtime-execution-lease.controller';
import type { BeginManualToolWait } from './interfaces/stream-context.interface';

/**
 * All chats and sub-agents share a few execution slots. A sub-agent gives its slot back while it waits for a person
 * or for its own sub-agent, and queues for a new one before it goes on. The queue does not count as its working time.
 */
export function createSubagentSlotCallbacks(
  slot: RuntimeExecutionLeaseController | undefined,
  pauseClock: BeginManualToolWait,
  signal: AbortSignal,
) {
  const release = async () => { slot?.release(); };
  const acquire = async () => {
    if (!slot || slot.lease) return;
    const resumeClock = pauseClock(`execution-slot:${nanoid()}`);
    try {
      await slot.acquire(signal);
    } finally {
      resumeClock();
    }
  };
  return { acquire, callbacks: { onWaitingForHuman: release, onWaitingForChild: release, onToolRunning: acquire } };
}
