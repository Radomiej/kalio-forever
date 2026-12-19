import type { ArchitectureExecutionEvent, ToolConfirmationRequest } from '@kalio/types';
import { computeStoryLanes } from './executionGraphStory.lanes';
import { applyVisitEvent, createVisitWork, finishVisitWork, type StoryVisitWork } from './executionGraphStory.visits';
import type {
  StoryCardState,
  StoryEdge,
  StoryInput,
  StoryModel,
  StoryRound,
  StoryRunInfo,
  StoryVisit,
} from './executionGraphStory.types';

/**
 * Pure projection of an architecture run into the Story view (docs/spec/execution-graph-run-story-view.md).
 * Visits are keyed by the backend `node_started` sequence (C2); every node-scoped event between a node's
 * start and its completion belongs to that visit (C3, sequence order only). Rounds close on a route-back
 * to the outer loop target (C1); inner loops stack in one cell.
 */
const STATE_PRECEDENCE: StoryCardState[] = ['failed', 'waiting', 'interrupted', 'running', 'stopped', 'done', 'queued', 'skipped'];

export function resolveStoryCardState(flags: ReadonlySet<StoryCardState>): StoryCardState {
  return STATE_PRECEDENCE.find((state) => flags.has(state)) ?? 'skipped';
}

export function isStoryRunLive(run: StoryRunInfo | null): boolean {
  return Boolean(run && (run.status === 'running' || run.status === 'queued') && run.reasonCode !== 'runtime_missing');
}

interface PendingRoute {
  fromKey: string;
  fromNodeId: string;
  target: string;
  kind: StoryEdge['kind'];
}

function normalizeEvents(events: ArchitectureExecutionEvent[]): ArchitectureExecutionEvent[] {
  const bySequence = new Map<number, ArchitectureExecutionEvent>();
  events.forEach((event) => {
    if (!bySequence.has(event.sequence)) bySequence.set(event.sequence, event);
  });
  return [...bySequence.values()].sort((left, right) => left.sequence - right.sequence);
}

function routeFrom(event: ArchitectureExecutionEvent): { from: string; targets: string[] } | null {
  const targets = event.route?.selectedNodeIds ?? [];
  const from = event.route?.fromNodeId || event.nodeId;
  return from && targets.length > 0 ? { from, targets } : null;
}

function createVisit(runId: string, event: ArchitectureExecutionEvent, nodeId: string, ordinal: number, round: number): StoryVisit {
  return {
    key: `${runId}:${nodeId}:${event.sequence}`,
    nodeId,
    ordinal,
    round,
    startSequence: event.sequence,
    lastSequence: event.sequence,
    state: 'running',
    startedAt: event.createdAt,
    turnIds: [],
    contractRetries: 0,
    tools: [],
    humanGateRequestIds: [],
    routedTo: [],
  };
}

function placeholder(runId: string, nodeId: string, round: number, state: StoryCardState): StoryVisit {
  return {
    key: `${runId}:${nodeId}:pending:${round}`,
    nodeId,
    ordinal: 0,
    round,
    startSequence: 0,
    lastSequence: 0,
    state,
    placeholder: true,
    turnIds: [],
    contractRetries: 0,
    tools: [],
    humanGateRequestIds: [],
    routedTo: [],
  };
}

function matchApprovals(works: StoryVisitWork[], approvals: ToolConfirmationRequest[], laneSession: (nodeId: string) => string | undefined): Set<string> {
  const waiting = new Set<string>();
  const open = works.filter((work) => work.visit.endSequence === undefined).map((work) => work.visit);
  approvals.forEach((approval) => {
    const byTurn = approval.turnId ? open.find((visit) => visit.turnIds.includes(approval.turnId as string)) : undefined;
    const bySession = byTurn ?? [...open].reverse().find((visit) => (visit.sessionId ?? laneSession(visit.nodeId)) === approval.sessionId);
    if (bySession) waiting.add(bySession.key);
  });
  return waiting;
}

export function buildExecutionGraphStory(input: StoryInput): StoryModel {
  const events = normalizeEvents(input.events);
  const layout = computeStoryLanes(input.graph, events, input.run);
  const laneIndex = (nodeId: string) => layout.laneIndex.get(nodeId) ?? Number.MAX_SAFE_INTEGER;
  const isBack = (from: string, to: string) => layout.laneIndex.has(from) && layout.laneIndex.has(to) && laneIndex(to) <= laneIndex(from);
  const laneSession = (nodeId: string) => layout.lanes.find((lane) => lane.nodeId === nodeId)?.sessionId;

  const loopTargets = layout.backEdgeTargets ?? events.flatMap((event) => {
    const route = routeFrom(event);
    return route ? route.targets.filter((target) => isBack(route.from, target)) : [];
  });
  const outerLoopTarget = [...loopTargets].sort((left, right) => laneIndex(left) - laneIndex(right))[0];

  const live = isStoryRunLive(input.run);
  const rounds: StoryRound[] = [{ index: 1, cells: {} }];
  const works: StoryVisitWork[] = [];
  const openByNode = new Map<string, StoryVisitWork>();
  const lastByNode = new Map<string, StoryVisitWork>();
  const ordinals = new Map<string, number>();
  const edges: StoryEdge[] = [];
  let pending: PendingRoute[] = [];
  let closePending = false;
  let stopped = false;
  let runFailureMessage = input.run?.failure?.message;
  let lastEventAt: number | undefined;

  const pushCell = (round: number, visit: StoryVisit) => {
    const cells = rounds[round - 1].cells;
    cells[visit.nodeId] = [...(cells[visit.nodeId] ?? []), visit];
  };
  const addEdge = (route: PendingRoute, toKey: string) => {
    const id = `${route.fromKey}->${toKey}`;
    if (!edges.some((edge) => edge.id === id)) edges.push({ id, fromKey: route.fromKey, toKey, kind: route.kind });
  };

  events.forEach((event) => {
    lastEventAt = Math.max(lastEventAt ?? 0, event.createdAt);
    const nodeId = event.nodeId;
    if (event.type === 'run_stopped') stopped = true;
    if (!nodeId) {
      if (event.failure?.message) runFailureMessage = event.failure.message;
      return;
    }
    if (event.type === 'node_started') {
      if (closePending) {
        rounds.push({ index: rounds.length + 1, cells: {} });
        closePending = false;
      }
      const ordinal = (ordinals.get(nodeId) ?? 0) + 1;
      ordinals.set(nodeId, ordinal);
      const work = createVisitWork(createVisit(input.runId, event, nodeId, ordinal, rounds.length));
      works.push(work);
      openByNode.set(nodeId, work);
      lastByNode.set(nodeId, work);
      pushCell(rounds.length, work.visit);
      pending.filter((route) => route.target === nodeId).forEach((route) => addEdge(route, work.visit.key));
      pending = pending.filter((route) => route.target !== nodeId);
      return;
    }
    const work = openByNode.get(nodeId) ?? lastByNode.get(nodeId);
    if (!work) return;
    if (event.type === 'node_completed' || event.type === 'node_failed') {
      work.visit.endSequence = event.sequence;
      work.visit.endedAt = event.createdAt;
      work.visit.lastSequence = Math.max(work.visit.lastSequence, event.sequence);
      if (event.type === 'node_failed') {
        work.failed = true;
        work.visit.failureMessage = event.failure?.message ?? event.detail ?? event.message;
      }
      openByNode.delete(nodeId);
      return;
    }
    applyVisitEvent(work, event);
    const route = routeFrom(event);
    if (!route || route.from !== nodeId) return;
    const visit = work.visit;
    const sameTargets = visit.routedTo.length === route.targets.length && route.targets.every((target) => visit.routedTo.includes(target));
    if (sameTargets) return;
    visit.routedTo = [...route.targets];
    if (event.route?.source === 'parallel' || event.data?.kind === 'parallel') visit.fanOutTo = [...route.targets];
    route.targets.forEach((target) => {
      const kind = isBack(nodeId, target) ? 'route-back' : 'handover';
      pending.push({ fromKey: visit.key, fromNodeId: nodeId, target, kind });
      if (kind === 'route-back' && target === outerLoopTarget) {
        closePending = true;
        rounds[visit.round - 1].closedByVisitKey = visit.key;
      }
    });
  });

  const runStatus = input.run?.status ?? input.graph?.status ?? 'unknown';
  const waiting = matchApprovals(works, input.pendingApprovals, laneSession);
  works.forEach((work) => {
    finishVisitWork(work);
    const visit = work.visit;
    const flags = new Set<StoryCardState>();
    if (visit.endSequence !== undefined) flags.add(work.failed ? 'failed' : 'done');
    else if (runStatus === 'failed') {
      flags.add('failed');
      visit.failureMessage ??= runFailureMessage;
    } else if (stopped || runStatus === 'cancelled') flags.add('stopped');
    else flags.add(live ? 'running' : 'interrupted');
    if (waiting.has(visit.key)) flags.add('waiting');
    visit.state = resolveStoryCardState(flags);
  });

  const terminal = !live || stopped;
  const placeholderRound = closePending ? rounds.length + 1 : rounds.length;
  if (pending.length > 0 && closePending) rounds.push({ index: placeholderRound, cells: {} });
  const placeholders: StoryVisit[] = [];
  pending.forEach((route) => {
    const cell = rounds[placeholderRound - 1].cells[route.target] ?? [];
    const existing = cell.find((visit) => visit.placeholder);
    const visit = existing ?? placeholder(input.runId, route.target, placeholderRound, terminal ? 'skipped' : 'queued');
    if (!existing) {
      pushCell(placeholderRound, visit);
      placeholders.push(visit);
    }
    addEdge(route, visit.key);
  });

  if (runStatus === 'failed' || runStatus === 'cancelled' || stopped) {
    const last = rounds[rounds.length - 1];
    const breakIndex = Math.max(-1, ...Object.values(last.cells).flat()
      .filter((visit) => visit.state === 'failed' || visit.state === 'stopped' || visit.state === 'interrupted')
      .map((visit) => laneIndex(visit.nodeId)));
    if (breakIndex >= 0) {
      layout.lanes.filter((lane, index) => index > breakIndex && !(last.cells[lane.nodeId]?.length)).forEach((lane) => {
        const visit = placeholder(input.runId, lane.nodeId, last.index, 'skipped');
        pushCell(last.index, visit);
        placeholders.push(visit);
      });
    }
  }

  const visits = [...works.map((work) => work.visit), ...placeholders];
  const byKey = new Map(visits.map((visit) => [visit.key, visit]));
  edges.forEach((edge) => {
    if (edge.kind !== 'route-back') return;
    const from = byKey.get(edge.fromKey);
    const to = byKey.get(edge.toKey);
    const blocking = from?.verdict?.blockingCount ?? 0;
    edge.label = blocking > 0 ? `sent back: ${blocking} blocking` : 'sent back';
    const fixes = from?.verdict?.fixes ?? [];
    if (from && to && !to.placeholder && fixes.length > 0) {
      const blockingFixes = fixes.filter((fix) => fix.severity === 'blocking');
      to.carryOver = {
        fromVisitKey: from.key,
        fromNodeId: from.nodeId,
        fromLabel: layout.lanes.find((lane) => lane.nodeId === from.nodeId)?.label ?? from.nodeId,
        fromRound: from.round,
        fixes: blockingFixes.length > 0 ? blockingFixes : fixes,
      };
    }
  });

  const active = [...works].reverse().find((work) => work.visit.state === 'running' || work.visit.state === 'waiting');
  return {
    runId: input.runId,
    lanes: layout.lanes,
    rounds,
    visits,
    edges,
    runStatus,
    live,
    runFailureMessage,
    outerLoopTarget,
    activeVisitKey: active?.visit.key,
    lastEventAt,
  };
}
