import {
  ROUTE_DECISION_FINALIZE_OPTION_ID,
  type AgentFlowContinuationCursor,
  type ArchitectureExecutionEvent,
  type ArchitectureRouteDecision,
  type ArchitectureRouterOutput,
  type ArchitectureSchema,
  type ArchitectureSchemaNode,
  type RouteDecisionOption,
} from '@kalio/types';

/** Router ask_human pause as a pickable decision (T-74, docs/spec/router-human-decision.md). */
export interface RouterHumanDecision {
  routerLabel: string;
  question: string;
  options: RouteDecisionOption[];
  /** Node a finalize choice routes to; absent when the graph has no finalizer outside the router's edges. */
  finalizeNodeId?: string;
}

export function routerHumanDecision(schema: ArchitectureSchema, node: ArchitectureSchemaNode,
  route: ArchitectureRouteDecision, routerOutput: ArchitectureRouterOutput): RouterHumanDecision {
  const label = (id: string) => schema.nodes.find((candidate) => candidate.id === id)?.label ?? id;
  const outgoing = [...new Set(route.rejectedNodeIds ?? [])].filter((id) => id !== node.id);
  const options: RouteDecisionOption[] = outgoing.map((id) => ({ id, label: label(id) }));
  const finalizerSlotIds = new Set(schema.roleSlots.filter((slot) => slot.slotType === 'finalizer').map((slot) => slot.id));
  const finalizer = schema.nodes.find((candidate) => candidate.roleSlotId !== undefined
    && finalizerSlotIds.has(candidate.roleSlotId) && candidate.id !== node.id && !outgoing.includes(candidate.id));
  if (finalizer) options.push({ id: ROUTE_DECISION_FINALIZE_OPTION_ID, label: 'Finish with current results' });
  return {
    routerLabel: node.label,
    question: (routerOutput.response ?? routerOutput.mergedDecision ?? '').trim() || `${node.label} needs a routing decision.`,
    options,
    ...(finalizer ? { finalizeNodeId: finalizer.id } : {}),
  };
}

/** Reads the decision a router pause event carries; undefined for every other event. */
export function routerHumanDecisionFromEvent(event: ArchitectureExecutionEvent): RouterHumanDecision | undefined {
  if (event.type !== 'human_gate' || event.data?.['reasonCode'] !== 'runtime_pause') return undefined;
  const raw = event.data['humanDecision'];
  if (!raw || typeof raw !== 'object') return undefined;
  const value = raw as Record<string, unknown>;
  const options = Array.isArray(value['options']) ? value['options'].filter((option): option is RouteDecisionOption =>
    !!option && typeof option === 'object' && typeof (option as RouteDecisionOption).id === 'string'
    && typeof (option as RouteDecisionOption).label === 'string') : [];
  if (typeof value['question'] !== 'string' || options.length === 0) return undefined;
  return {
    routerLabel: typeof value['routerLabel'] === 'string' ? value['routerLabel'] : event.nodeId ?? 'Router',
    question: value['question'],
    options,
    ...(typeof value['finalizeNodeId'] === 'string' ? { finalizeNodeId: value['finalizeNodeId'] } : {}),
  };
}

/** Cursor that resumes the run at the chosen node instead of re-running the router. */
export function routeDecisionResumeCursor(events: readonly ArchitectureExecutionEvent[], routerNodeId: string,
  targetNodeId: string): AgentFlowContinuationCursor {
  const visitCounts: Record<string, number> = {};
  for (const event of events) {
    if (event.type === 'node_completed' && event.nodeId) visitCounts[event.nodeId] = (visitCounts[event.nodeId] ?? 0) + 1;
  }
  return { reason: 'runtime_pause', waitingNodeId: targetNodeId, pendingNodeIds: [targetNodeId], visitCounts,
    lastCompletedNodeId: routerNodeId };
}

/** Nothing but the router's own completion followed the pause. */
export function isLatestRouterPause(events: readonly ArchitectureExecutionEvent[], pauseSequence: number, routerNodeId: string): boolean {
  return !events.some((event) => event.sequence > pauseSequence
    && !(event.type === 'node_completed' && event.nodeId === routerNodeId));
}

/** True when no other step was still working when the events end, so waiting is all the run was doing. */
export function hasNoStepInFlight(events: readonly ArchitectureExecutionEvent[], routerNodeId: string): boolean {
  const open = new Map<string, number>();
  for (const event of events) {
    if (!event.nodeId || event.nodeId === routerNodeId) continue;
    if (event.type === 'node_started') open.set(event.nodeId, (open.get(event.nodeId) ?? 0) + 1);
    if (event.type === 'node_completed' || event.type === 'node_failed') open.set(event.nodeId, (open.get(event.nodeId) ?? 0) - 1);
  }
  return [...open.values()].every((count) => count <= 0);
}
