import { architectureSessionIdForRunSlot, type ArchitectureChatRunSummary, type ChatSession } from '@kalio/types';
import { architectureContextStringField } from '../sessions/architectureSessionContext';
import type { ArchitectureGraphNodeSummary, ArchitectureRunSummaryWithGraph } from './architectureChatSummary';

export type TraceStep = ArchitectureChatRunSummary['trace'][number] & {
  plannedLabel?: string;
  plannedStatus?: ArchitectureGraphNodeSummary['status'];
  hasRuntimeEvidence?: boolean;
};

export type TraceStage =
  | { kind: 'step'; step: TraceStep }
  | { kind: 'parallel'; steps: TraceStep[] };

export type TimelineStatus = 'pending' | 'running' | 'completed' | 'waiting' | 'failed' | 'cancelled';

export function nodeLabel(step: TraceStep): string {
  if (step.plannedLabel) {
    return step.plannedLabel;
  }
  const raw = firstNonEmptyString(step.nodeId, step.nextNodeId, step.speaker) ?? 'unknown';
  return raw
    .split(/[-_]/)
    .filter(Boolean)
    .map((part) => `${part[0]?.toUpperCase() ?? ''}${part.slice(1)}`)
    .join(' ');
}

function firstNonEmptyString(...values: unknown[]): string | undefined {
  for (const value of values) {
    if (typeof value === 'string' && value.trim().length > 0) {
      return value.trim();
    }
  }
  return undefined;
}

export function buildTimelineStages(run: ArchitectureChatRunSummary): TraceStage[] {
  const graphRun = run as ArchitectureRunSummaryWithGraph;
  const graphNodes = graphRun.graphNodes;
  if (!graphNodes || graphNodes.length === 0) {
    return buildTraceStages(run.trace);
  }

  const nodeById = new Map(graphNodes.map((node) => [node.id, node]));
  const consumedNodeIds = new Set<string>();
  const stages: TraceStage[] = [];

  for (const node of graphNodes) {
    if (consumedNodeIds.has(node.id)) {
      continue;
    }
    consumedNodeIds.add(node.id);

    if (isUnevidencedArtifactNode(run, node)) {
      continue;
    }

    if (node.kind === 'parallel' || node.kind === 'router') {
      stages.push({ kind: 'step', step: stepFromGraphNode(run, node, graphRun) });
      const branchNodes = fanOutBranchNodes(node.id, graphRun, nodeById)
        .filter((branchNode) => !consumedNodeIds.has(branchNode.id))
        .filter((branchNode) => !isUnevidencedArtifactNode(run, branchNode));
      if (branchNodes.length > 1) {
        branchNodes.forEach((branchNode) => consumedNodeIds.add(branchNode.id));
        stages.push({
          kind: 'parallel',
          steps: branchNodes.map((branchNode) => stepFromGraphNode(run, branchNode, graphRun)),
        });
      }
      continue;
    }

    stages.push({ kind: 'step', step: stepFromGraphNode(run, node, graphRun) });
  }

  return stages;
}

function isUnevidencedArtifactNode(
  run: ArchitectureChatRunSummary,
  node: ArchitectureGraphNodeSummary,
): boolean {
  if (node.kind !== 'artifact') {
    return false;
  }
  const hasTypedEvent = node.hasRuntimeEvidence ?? node.eventIds.length > 0;
  const hasTrace = run.trace.some((step) => step.nodeId === node.id || node.eventIds.includes(step.eventId ?? ''));
  const hasFinalArtifact = typeof (run as ArchitectureRunSummaryWithGraph).finalArtifact === 'string'
    && ((run as ArchitectureRunSummaryWithGraph).finalArtifact ?? '').trim().length > 0;
  const isTerminalProjection = node.status === 'completed' || node.status === 'failed' || node.status === 'cancelled';
  return !isTerminalProjection && !hasTypedEvent && !hasTrace && !hasFinalArtifact;
}

export function graphStepCount(run: ArchitectureChatRunSummary): number {
  return (run as ArchitectureRunSummaryWithGraph).graphNodes?.length ?? run.trace.length;
}

export function stageSegment(
  stage: TraceStage,
  resolveLabel?: (step: TraceStep) => string,
): { label: string; tone: string } {
  if (stage.kind === 'parallel') {
    return { label: `Sub-agents ${stage.steps.length}`, tone: 'text-sky-200 bg-sky-400/10 border-sky-400/20' };
  }
  return { label: routeSegmentLabel(stage.step, resolveLabel?.(stage.step)), tone: routeSegmentTone(stage.step) };
}

export function stepFocus(step: TraceStep): { eventId?: string; nodeId?: string } {
  return { eventId: step.eventId, nodeId: step.nodeId };
}

export function statusForStep(step: TraceStep | undefined): TimelineStatus | null {
  if (!step) {
    return 'pending';
  }
  if (step.incompleteReason) {
    return step.stream?.status === 'failed' ? 'failed' : 'waiting';
  }
  const typedStatus = timelineStatusFromTypedStatus(step.status);
  if (typedStatus === 'cancelled' || typedStatus === 'failed' || typedStatus === 'waiting') {
    return typedStatus;
  }
  if (step.stream?.status === 'failed') {
    return 'failed';
  }
  if (step.stream?.status === 'started' || step.stream?.status === 'streaming') {
    return 'running';
  }
  if (step.stream?.status === 'completed') {
    return 'completed';
  }
  if (typedStatus === 'running' || typedStatus === 'completed') {
    return typedStatus;
  }
  if (step.hasRuntimeEvidence) {
    if (step.plannedStatus === 'running') {
      return 'running';
    }
  }
  const plannedStatus = timelineStatusFromPlannedStatus(step.plannedStatus);
  if (plannedStatus) {
    return plannedStatus;
  }
  return step.content ? 'completed' : null;
}

function timelineStatusFromTypedStatus(status: TraceStep['status']): TimelineStatus | null {
  if (status === 'cancelled') return 'cancelled';
  if (status === 'failed' || status === 'blocked') return 'failed';
  if (status === 'running' || status === 'queued') return 'running';
  if (status === 'done') return 'completed';
  if (status === 'waiting_on_orchestrator') return 'waiting';
  return null;
}

function timelineStatusFromPlannedStatus(status: TraceStep['plannedStatus']): TimelineStatus | null {
  if (status === 'cancelled') return 'cancelled';
  if (status === 'failed') return 'failed';
  if (status === 'completed') return 'completed';
  if (status === 'pending') return 'pending';
  return null;
}

function buildTraceStages(trace: TraceStep[]): TraceStage[] {
  const stages: TraceStage[] = [];
  let participantBuffer: TraceStep[] = [];

  const flushParticipants = () => {
    if (participantBuffer.length === 0) return;
    if (participantBuffer.length === 1) {
      const [step] = participantBuffer;
      if (step) stages.push({ kind: 'step', step });
    } else {
      stages.push({ kind: 'parallel', steps: participantBuffer });
    }
    participantBuffer = [];
  };

  trace.forEach((step) => {
    if (step.speaker === 'participant') {
      participantBuffer.push(step);
      return;
    }
    flushParticipants();
    stages.push({ kind: 'step', step });
  });

  flushParticipants();
  return stages;
}

function fanOutBranchNodes(
  nodeId: string,
  run: ArchitectureRunSummaryWithGraph,
  nodeById: Map<string, ArchitectureGraphNodeSummary>,
): ArchitectureGraphNodeSummary[] {
  const outgoingRoleNodes = (run.graphEdges ?? [])
    .filter((edge) => edge.fromNodeId === nodeId)
    .map((edge) => nodeById.get(edge.toNodeId))
    .filter((node): node is ArchitectureGraphNodeSummary => node?.kind === 'role');
  return outgoingRoleNodes.length > 1 ? outgoingRoleNodes : [];
}

function stepFromGraphNode(
  run: ArchitectureChatRunSummary,
  node: ArchitectureGraphNodeSummary,
  graphRun: ArchitectureRunSummaryWithGraph,
): TraceStep {
  const traceStep = traceStepForNode(run, node);
  const nextNodeId = nextNodeIdForGraphNode(node.id, graphRun);
  return {
    speaker: speakerForGraphNode(node),
    content: node.kind === 'artifact' ? graphRun.finalArtifact ?? '' : '',
    ...traceStep,
    eventId: traceStep?.eventId ?? node.eventIds[0],
    sessionId: traceStep?.sessionId ?? node.sessionId,
    nodeId: traceStep?.nodeId ?? node.id,
    nextNodeId: traceStep?.nextNodeId ?? nextNodeId,
    incompleteReason: traceStep?.incompleteReason ?? node.incompleteReason,
    plannedLabel: node.kind === 'parallel' ? undefined : node.label,
    plannedStatus: node.status,
    hasRuntimeEvidence: node.hasRuntimeEvidence ?? Boolean(
      traceStep
      || node.eventIds.length > 0
      || (node.kind === 'artifact' && (graphRun.finalArtifact ?? '').trim().length > 0),
    ),
  };
}

function speakerForGraphNode(node: ArchitectureGraphNodeSummary): TraceStep['speaker'] {
  if (node.kind === 'role') {
    return 'participant';
  }
  if (node.kind === 'artifact') {
    return 'finalizer';
  }
  return 'router';
}

type TraceStepOf = ArchitectureChatRunSummary['trace'][number];
const PAUSE_OVERRIDE: Partial<Record<string, TraceStepOf['status']>> = { completed: 'done', failed: 'failed', cancelled: 'cancelled' };

/**
 * T-18 (docs/spec/workflow-timeline-latest-step.md §3): the node's own steps (or nodeless steps of its events), in trace order.
 * Identity comes from the newest step of the node's own speaker; status comes from the newest step, where a trace-level pause
 * yields to a terminal node or run, or to node events written after the pause (resumed).
 */
function traceStepForNode(run: ArchitectureChatRunSummary, node: ArchitectureGraphNodeSummary): TraceStepOf | undefined {
  const candidates = run.trace.filter((step) => (
    step.nodeId === node.id || (step.nodeId === undefined && step.eventId !== undefined && node.eventIds.includes(step.eventId))
  ));
  const latest = candidates.at(-1);
  if (!latest) return undefined;
  const expectedSpeaker = speakerForGraphNode(node);
  let identity = latest;
  for (let index = candidates.length - 1; index >= 0; index -= 1) {
    if (candidates[index]!.speaker === expectedSpeaker) { identity = candidates[index]!; break; }
  }
  const statusFields = {
    status: pauseAwareStatus(run, node, latest), reasonCode: latest.reasonCode, errorCode: latest.errorCode,
    failure: latest.failure, incompleteReason: latest.incompleteReason,
  };
  return { ...identity, ...statusFields };
}

function pauseAwareStatus(run: ArchitectureChatRunSummary, node: ArchitectureGraphNodeSummary, latest: TraceStepOf): TraceStepOf['status'] {
  if (latest.status !== 'waiting_on_orchestrator') return latest.status;
  const terminal = PAUSE_OVERRIDE[node.status] ?? PAUSE_OVERRIDE[run.status];
  if (terminal) return terminal;
  const index = latest.eventId === undefined ? -1 : node.eventIds.indexOf(latest.eventId);
  return node.status === 'running' && index >= 0 && index < node.eventIds.length - 1 ? 'running' : latest.status;
}

function nextNodeIdForGraphNode(nodeId: string, run: ArchitectureRunSummaryWithGraph): string | undefined {
  const edge = run.graphEdges?.find((candidate) => candidate.fromNodeId === nodeId);
  return edge?.toNodeId;
}

function routeSegmentLabel(step: TraceStep, labelOverride?: string): string {
  if (labelOverride) return labelOverride;
  if (step.speaker === 'participant') return nodeLabel(step);
  if (step.speaker === 'router') return nodeLabel(step);
  if (step.speaker === 'finalizer') return 'Finalizer';
  return nodeLabel(step);
}

function routeSegmentTone(step: TraceStep): string {
  if (step.speaker === 'participant') return 'text-sky-200 bg-sky-400/10 border-sky-400/20';
  if (step.speaker === 'router') return 'text-amber-200 bg-amber-400/10 border-amber-400/20';
  if (step.speaker === 'finalizer') return 'text-emerald-200 bg-emerald-400/10 border-emerald-400/20';
  return 'text-base-content bg-base-100/50 border-base-content/20';
}

function stepSessionCandidates(runId: string, step: TraceStep): string[] {
  const explicitSessionId = step.sessionId;
  if (explicitSessionId) {
    return [explicitSessionId];
  }
  const fromStream = step.stream?.branchSessionId;
  if (fromStream) {
    return [fromStream];
  }
  if (step.speaker !== 'participant' || !step.nodeId) {
    return [];
  }
  const raw = step.nodeId;
  const normalized = new Set([
    raw,
    raw.replace(/-/g, '_'),
    raw.replace(/_/g, '-'),
  ]);
  return [...normalized]
    .map((nodeId) => architectureSessionIdForRunSlot(runId, nodeId))
    .filter((sessionId): sessionId is string => typeof sessionId === 'string');
}

export function resolveBranchSessionId(
  runId: string,
  step: TraceStep,
  canOpenBranchSession: (sessionId: string | undefined) => boolean,
): string | undefined {
  return stepSessionCandidates(runId, step).find((sessionId) => canOpenBranchSession(sessionId));
}

export function normalizeArchitectureKey(value: string | undefined): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const normalized = value.trim().toLowerCase().replace(/_/g, '-');
  return normalized.length > 0 ? normalized : undefined;
}

export function sessionDisplayLabel(session: ChatSession): string | undefined {
  return architectureContextStringField(session, 'displayLabel')
    ?? architectureContextStringField(session, 'roleLabel')
    ?? session.title.split(':').at(-1)?.trim()
    ?? undefined;
}

export function routerSessionForStep(
  step: TraceStep,
  runSessions: ReadonlyArray<ChatSession> | undefined,
): ChatSession | undefined {
  if (!runSessions || step.speaker !== 'router') {
    return undefined;
  }
  const explicitId = step.sessionId ?? step.stream?.branchSessionId;
  if (explicitId) {
    return runSessions.find((session) => session.id === explicitId);
  }
  const stepNodeId = normalizeArchitectureKey(step.nodeId);
  if (stepNodeId && stepNodeId !== 'router' && !stepNodeId.startsWith('router-')) {
    return runSessions.find((session) => normalizeArchitectureKey(session.runtimeContext?.architectureSlotId) === stepNodeId);
  }
  const routerSessions = runSessions.filter((session) => architectureContextStringField(session, 'roleSlotType') === 'router');
  if (routerSessions.length === 0) {
    return undefined;
  }

  const resolvedLabel = normalizeArchitectureKey(nodeLabel(step));
  if (resolvedLabel) {
    const matchingLabelSession = routerSessions.find((session) => normalizeArchitectureKey(sessionDisplayLabel(session)) === resolvedLabel);
    if (matchingLabelSession) {
      return matchingLabelSession;
    }
  }

  if (stepNodeId && stepNodeId !== 'router') {
    const matchingSlotSession = routerSessions.find((session) => normalizeArchitectureKey(session.runtimeContext?.architectureSlotId) === stepNodeId);
    if (matchingSlotSession) {
      return matchingSlotSession;
    }
  }

  const nextNodeId = normalizeArchitectureKey(step.nextNodeId);
  if (nextNodeId === 'final-artifact') {
    const mergeSession = routerSessions.find((session) => normalizeArchitectureKey(session.runtimeContext?.architectureSlotId) !== 'orchestrator');
    if (mergeSession) {
      return mergeSession;
    }
  }

  return routerSessions.find((session) => normalizeArchitectureKey(session.runtimeContext?.architectureSlotId) === 'orchestrator')
    ?? routerSessions[0];
}
