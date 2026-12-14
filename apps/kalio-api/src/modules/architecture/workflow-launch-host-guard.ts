import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { SessionsService } from '../chat/sessions.service';
import { isWorkflowChildRuntimeContext } from '../../common/utils/workflow-child-session.util';
import { getPersistedArchitectureHostSessionId, getPersistedArchitectureParentSessionId } from './architecture-session-context';

/**
 * T-17 §12.2 gaps 3/4 (docs/spec/workflow-child-read-only.md): a user-started run (HTTP) may not be hosted by a workflow
 * child session. Runs before any runtime call, so a 400 leaves no run, session or journal row. Nested runs started by the
 * run_sub_agentflow tool go through AgentFlowRuntimeService in process and never reach this guard.
 */
export async function assertLaunchHostIsNotWorkflowChild(
  sessions: Pick<SessionsService, 'get'>,
  context: unknown,
  extraSessionIds: ReadonlyArray<string | undefined> = [],
): Promise<void> {
  const record = context && typeof context === 'object' && !Array.isArray(context) ? context as Record<string, unknown> : undefined;
  const ids = new Set([
    getPersistedArchitectureHostSessionId(record), // the runtime's own resolver: hostSessionId ?? parentSessionId
    getPersistedArchitectureParentSessionId(record),
    ...extraSessionIds.map((id) => id?.trim()),
  ].filter((id): id is string => Boolean(id)));
  for (const id of ids) {
    let runtimeContext;
    try {
      runtimeContext = (await sessions.get(id)).runtimeContext;
    } catch (error) {
      if (error instanceof NotFoundException) continue; // Unknown or synthetic hosts (e.g. architect-ui) launch as today.
      throw error;
    }
    if (isWorkflowChildRuntimeContext(runtimeContext)) throw new BadRequestException('WORKFLOW_CHILD_READ_ONLY');
  }
}
