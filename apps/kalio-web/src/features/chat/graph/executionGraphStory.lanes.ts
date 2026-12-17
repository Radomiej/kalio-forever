import type { ArchitectureExecutionEvent, ArchitectureGraphProjection } from '@kalio/types';
import type { StoryLane, StoryRunInfo } from './executionGraphStory.types';

export interface StoryLaneLayout {
  lanes: StoryLane[];
  laneIndex: Map<string, number>;
  /** Targets of schema back-edges (loops), when the schema graph is known. */
  backEdgeTargets: string[] | null;
}

function backEdgeIds(graph: ArchitectureGraphProjection): Set<string> {
  const nodeIds = graph.nodes.map((node) => node.id);
  const outgoing = new Map<string, ArchitectureGraphProjection['edges']>();
  graph.edges.forEach((edge) => outgoing.set(edge.fromNodeId, [...(outgoing.get(edge.fromNodeId) ?? []), edge]));
  const hasIncoming = new Set(graph.edges.map((edge) => edge.toNodeId));
  const roots = nodeIds.filter((id) => !hasIncoming.has(id));
  const visitState = new Map<string, 'active' | 'done'>();
  const back = new Set<string>();

  const visit = (nodeId: string) => {
    visitState.set(nodeId, 'active');
    for (const edge of outgoing.get(nodeId) ?? []) {
      const state = visitState.get(edge.toNodeId);
      if (state === 'active') back.add(edge.id);
      else if (!state) visit(edge.toNodeId);
    }
    visitState.set(nodeId, 'done');
  };
  [...roots, ...nodeIds].forEach((nodeId) => {
    if (!visitState.has(nodeId)) visit(nodeId);
  });
  return back;
}

function topologicalOrder(graph: ArchitectureGraphProjection, back: Set<string>): string[] {
  const order = graph.nodes.map((node) => node.id);
  const forward = graph.edges.filter((edge) => !back.has(edge.id) && order.includes(edge.fromNodeId) && order.includes(edge.toNodeId));
  const inDegree = new Map(order.map((id) => [id, 0]));
  forward.forEach((edge) => inDegree.set(edge.toNodeId, (inDegree.get(edge.toNodeId) ?? 0) + 1));
  const result: string[] = [];
  const remaining = new Set(order);
  while (remaining.size > 0) {
    const next = order.find((id) => remaining.has(id) && (inDegree.get(id) ?? 0) === 0)
      ?? order.find((id) => remaining.has(id));
    if (!next) break;
    remaining.delete(next);
    result.push(next);
    forward.filter((edge) => edge.fromNodeId === next)
      .forEach((edge) => inDegree.set(edge.toNodeId, (inDegree.get(edge.toNodeId) ?? 1) - 1));
  }
  return result;
}

function labelFromStartMessage(message: string, nodeId: string): string {
  const label = message.replace(/\s+started\.?$/i, '').trim();
  return label || nodeId;
}

export function computeStoryLanes(
  graph: ArchitectureGraphProjection | null,
  events: ArchitectureExecutionEvent[],
  run: StoryRunInfo | null,
): StoryLaneLayout {
  const lanes: StoryLane[] = [];
  let backEdgeTargets: string[] | null = null;
  const sessionFor = (nodeId: string, roleSlotId?: string) => run?.branchSessionIds?.[roleSlotId ?? nodeId] ?? run?.branchSessionIds?.[nodeId];

  if (graph && graph.nodes.length > 0) {
    const back = backEdgeIds(graph);
    backEdgeTargets = graph.edges.filter((edge) => back.has(edge.id)).map((edge) => edge.toNodeId);
    const byId = new Map(graph.nodes.map((node) => [node.id, node]));
    topologicalOrder(graph, back).forEach((nodeId) => {
      const node = byId.get(nodeId);
      if (!node) return;
      lanes.push({
        nodeId,
        label: node.label || nodeId,
        kind: node.kind,
        roleSlotId: node.roleSlotId,
        sessionId: node.sessionId ?? sessionFor(nodeId, node.roleSlotId),
      });
    });
  }

  const known = new Set(lanes.map((lane) => lane.nodeId));
  events.forEach((event) => {
    if (!event.nodeId || known.has(event.nodeId) || event.type !== 'node_started') return;
    known.add(event.nodeId);
    lanes.push({
      nodeId: event.nodeId,
      label: labelFromStartMessage(event.message, event.nodeId),
      roleSlotId: event.roleSlotId,
      sessionId: sessionFor(event.nodeId, event.roleSlotId),
    });
  });

  return { lanes, laneIndex: new Map(lanes.map((lane, index) => [lane.nodeId, index])), backEdgeTargets };
}
