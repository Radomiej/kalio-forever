import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Logger } from '@nestjs/common';
import { AGENT_BUDGET_APPROVAL_TIMEOUT_MS, AgentBudgetApprovalService } from '../agent-budget-approval.service';
import type { RuntimeAuditLogger } from '../runtime-audit-logger.service';
import type { StreamContext } from '../interfaces/stream-context.interface';

// Regression: stopping an architecture run while a budget gate was open crashed the API process, because the
// run's emitter throws "Architecture run was stopped by the user" inside the abort listener (uncaught in Node).
const input = {
  currentLimit: 30, usedIterations: 30, runtimeKind: 'agent-flow-branch' as const,
  nodeId: 'judge', roleSlotId: 'judge-slot', runId: 'run-1', timeoutMs: AGENT_BUDGET_APPROVAL_TIMEOUT_MS,
};

function setup() {
  const runtimeAudit = { log: vi.fn().mockResolvedValue('audit-id') };
  const service = new AgentBudgetApprovalService(runtimeAudit as unknown as RuntimeAuditLogger);
  const controller = new AbortController();
  const emit = vi.fn((event: string) => {
    if (event === 'agent:budget_invalidated') throw new Error('Architecture run was stopped by the user.');
  });
  const ctx = { sessionId: 'judge-session', turnId: 't', messageId: 'm', abortSignal: controller.signal,
    state: {} as StreamContext['state'], emit } as unknown as StreamContext;
  return { service, controller, ctx, emit };
}

describe('AgentBudgetApprovalService when the run emitter throws', () => {
  let uncaught: unknown[];
  const onUncaught = (err: unknown) => { uncaught.push(err); };
  beforeEach(() => {
    uncaught = [];
    process.on('uncaughtException', onUncaught);
    vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    process.off('uncaughtException', onUncaught);
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('settles an aborted gate without letting the emitter error escape the abort listener', async () => {
    const { service, controller, ctx } = setup();
    const pending = service.requestAdditionalBudget(ctx, input);
    expect(() => controller.abort()).not.toThrow();
    await expect(pending).resolves.toBeNull();
    await new Promise((resolve) => setImmediate(resolve));
    expect(uncaught).toEqual([]);
    expect(Logger.prototype.warn).toHaveBeenCalledWith(expect.stringContaining('Architecture run was stopped by the user.'));
  });

  it('still rejects a timed-out gate with the timeout error when the emitter throws', async () => {
    vi.useFakeTimers();
    const { service, ctx } = setup();
    const pending = service.requestAdditionalBudget(ctx, input);
    const assertion = expect(pending).rejects.toThrow(/Budget extension was not answered within 10 min/);
    await vi.advanceTimersByTimeAsync(AGENT_BUDGET_APPROVAL_TIMEOUT_MS + 1);
    await assertion;
  });
});
