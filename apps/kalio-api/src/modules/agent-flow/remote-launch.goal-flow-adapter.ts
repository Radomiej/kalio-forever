import { Inject, Injectable } from '@nestjs/common';
import type { RemoteLaunchGoalFlowPort } from '@kalio/types';
import { AGENT_FLOW_RUNTIME, type AgentFlowRuntimePort } from './agent-flow-runtime.port';

@Injectable()
export class RemoteLaunchGoalFlowAdapter implements RemoteLaunchGoalFlowPort {
  constructor(@Inject(AGENT_FLOW_RUNTIME) private readonly runtime: AgentFlowRuntimePort) {}

  async startGoalMaster(input: { goal: string; parentSessionId: string; maxSteps: number; context: Record<string, unknown> }): Promise<void> {
    if (!this.runtime.start) throw new Error('AgentFlow runtime cannot start durable runs');
    await this.runtime.start({ flowId: 'goal_guard_delivery_loop', goal: input.goal, parentSessionId: input.parentSessionId,
      startMode: 'durable', returnMode: 'summary', maxSteps: input.maxSteps,
      context: { ...input.context, requireGoalMasterLoopProof: true, requireImplementerWriteProof: true } });
  }
}
