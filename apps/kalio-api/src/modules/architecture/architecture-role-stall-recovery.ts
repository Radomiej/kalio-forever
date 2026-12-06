import { workflowFailureFromError } from '../../common/utils/workflow-error.util';
import type { ArchitectureGraphContext } from './architecture-graph-runtime.context';
import type { ArchitectureRoleExecutionInput, ArchitectureRoleExecutionResult } from './architecture-role-executor';

export function roleStallRetryUsed(ctx: ArchitectureGraphContext,
  input: Pick<ArchitectureRoleExecutionInput, 'node' | 'slot'>,
): boolean {
  return ctx.events.some(event => event.nodeId === input.node?.id && event.roleSlotId === input.slot.id
    && event.data?.event === 'role.retry' && event.data.retryVisit === ctx.visitCount(input.node?.id ?? input.slot.id) + 1);
}

/** Use the durable graph event lane for roles, routers and finalizers alike. */
export async function executeRoleWithStallRecovery(ctx: ArchitectureGraphContext, input: ArchitectureRoleExecutionInput,
  retryAllowed = true,
): Promise<ArchitectureRoleExecutionResult> {
  try { return await ctx.options.roleExecutor.execute(input); }
  catch (error) {
    const failure = workflowFailureFromError(error);
    if (!retryAllowed || input.hostRuntimeReceiptObserver || input.purpose || ctx.isStopped()
      || failure.source !== 'devin-cli-acp-poisoned-session' || !failure.retryable
      || (failure.code !== 'SUBAGENT_TIMEOUT' && failure.code !== 'TIMEOUT') || roleStallRetryUsed(ctx, input)) throw error;
    ctx.push('router_decision', `${input.slot.label} stalled; retrying once on a fresh provider session.`, {
      nodeId: input.node?.id, roleSlotId: input.slot.id,
      actionSummary: 'Retrying a stalled role on a fresh provider session.',
      data: { event: 'role.retry', role: input.slot.id, reason: failure.code, attempt: 1,
        retryVisit: ctx.visitCount(input.node?.id ?? input.slot.id) + 1, failure },
    });
    if (ctx.isStopped()) throw error;
    return ctx.options.roleExecutor.execute({ ...input, resumeChildTurnId: undefined,
      correction: ['The previous attempt stalled. This is a fresh provider session in the same worktree. '
        + 'Inspect git status and git diff for partial work, then continue from there without discarding it.', input.correction]
        .filter(Boolean).join('\n\n') });
  }
}
