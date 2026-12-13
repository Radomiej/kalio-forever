import { describe, expect, it, vi } from 'vitest';
import { RemoteLaunchGoalFlowAdapter } from './remote-launch.goal-flow-adapter';

describe('RemoteLaunchGoalFlowAdapter', () => {
  it('starts the durable goal guard flow with proof requirements', async () => {
    const runtime = { run: vi.fn(), start: vi.fn().mockResolvedValue({}) };
    await new RemoteLaunchGoalFlowAdapter(runtime as never).startGoalMaster({ goal: 'g', parentSessionId: 's', maxSteps: 64, context: { a: 1 } });
    expect(runtime.start).toHaveBeenCalledWith({ flowId: 'goal_guard_delivery_loop', goal: 'g', parentSessionId: 's', startMode: 'durable',
      returnMode: 'summary', maxSteps: 64, context: { a: 1, requireGoalMasterLoopProof: true, requireImplementerWriteProof: true } });
  });
  it('throws when the runtime cannot start runs', async () => {
    const runtime = { run: vi.fn() };
    await expect(new RemoteLaunchGoalFlowAdapter(runtime as never).startGoalMaster({ goal: 'g', parentSessionId: 's', maxSteps: 1, context: {} })).rejects.toThrow();
  });
});
