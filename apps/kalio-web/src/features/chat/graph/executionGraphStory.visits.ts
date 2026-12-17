import type { ArchitectureExecutionEvent } from '@kalio/types';
import { parseStoryVerdict } from './storyVerdict';
import type { StoryVisit } from './executionGraphStory.types';

/** Per-visit working state collected while folding events; discarded after projection. */
export interface StoryVisitWork {
  visit: StoryVisit;
  toolOrder: string[];
  toolCounts: Map<string, { count: number; failed: number }>;
  startedCalls: Map<string, string>;
  resultCalls: Set<string>;
  responseTexts: string[];
  decision?: string;
  hasVerdictSource: boolean;
  targetPaths: string[];
  failed: boolean;
}

export function createVisitWork(visit: StoryVisit): StoryVisitWork {
  return {
    visit,
    toolOrder: [],
    toolCounts: new Map(),
    startedCalls: new Map(),
    resultCalls: new Set(),
    responseTexts: [],
    hasVerdictSource: false,
    targetPaths: [],
    failed: false,
  };
}

function str(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function noteTool(work: StoryVisitWork, name: string) {
  if (!work.toolCounts.has(name)) {
    work.toolOrder.push(name);
    work.toolCounts.set(name, { count: 0, failed: 0 });
  }
}

function applyToolEvent(work: StoryVisitWork, data: Record<string, unknown>) {
  const callId = str(data.callId);
  const phase = str(data.event);
  if (phase === 'tool:start') {
    const name = str(data.toolName);
    if (callId && name) {
      noteTool(work, name);
      work.startedCalls.set(callId, name);
    }
    return;
  }
  if (phase !== 'tool:result') return;
  const name = str(data.toolName) ?? (callId ? work.startedCalls.get(callId) : undefined);
  if (!name) return;
  noteTool(work, name);
  const counts = work.toolCounts.get(name);
  if (!counts) return;
  counts.count += 1;
  const status = str(data.status) ?? str(data.toolStatus);
  if (status !== 'success') counts.failed += 1;
  if (callId) work.resultCalls.add(callId);
}

/** Folds one node-scoped (non-lifecycle) event into the visit it belongs to (C3: sequence order). */
export function applyVisitEvent(work: StoryVisitWork, event: ArchitectureExecutionEvent) {
  const data = record(event.data) ?? {};
  const visit = work.visit;
  visit.lastSequence = Math.max(visit.lastSequence, event.sequence);
  if (typeof data.durationMs === 'number') visit.durationMs = data.durationMs;

  if (event.type === 'agent_started' && data.kind === 'branch_stream') {
    const turnId = str(data.turnId);
    if (turnId && !visit.turnIds.includes(turnId)) visit.turnIds.push(turnId);
    visit.sessionId = str(data.sessionId) ?? visit.sessionId;
  } else if (event.type === 'tool_call') {
    applyToolEvent(work, data);
    visit.sessionId = str(data.sessionId) ?? visit.sessionId;
  } else if (event.type === 'human_gate') {
    const requestId = str(data.requestId);
    if (requestId && !visit.humanGateRequestIds.includes(requestId)) visit.humanGateRequestIds.push(requestId);
  } else if (event.type === 'participant_output') {
    visit.outputText = event.message;
  } else if (event.type === 'final_artifact') {
    visit.finalArtifact = event.message;
  }

  const evidence = record(data.toolEvidence);
  if (evidence && Array.isArray(evidence.targetPaths)) {
    work.targetPaths = evidence.targetPaths.filter((path): path is string => typeof path === 'string');
  }

  if (event.type === 'router_output' || event.routerOutput) {
    work.hasVerdictSource = true;
    const structured = record(data.structuredOutput);
    work.decision = event.routerOutput?.mergedDecision ?? str(structured?.mergedDecision) ?? work.decision;
    [event.route?.response, event.routerOutput?.response].forEach((text) => {
      if (text && !work.responseTexts.includes(text)) work.responseTexts.push(text);
    });
  }
}

const RENDER_LINE = /^(RENDER|PART):\s*([A-Za-z0-9][\w.-]*)\s*$/gm;
const RENDER_PATH = /^renders\/([^/]+)\/views\.png$/;

function renderNameFromOutput(text: string | undefined): string | undefined {
  if (!text) return undefined;
  const matches = [...text.matchAll(RENDER_LINE)];
  const render = matches.filter((match) => match[1] === 'RENDER').pop();
  return (render ?? matches.pop())?.[2];
}

/** Completes tool counts, verdict and render identity once all events are folded. */
export function finishVisitWork(work: StoryVisitWork) {
  const visit = work.visit;
  const unresolved = [...work.startedCalls.entries()].filter(([callId]) => !work.resultCalls.has(callId));
  visit.tools = work.toolOrder.map((name) => {
    const counts = work.toolCounts.get(name) ?? { count: 0, failed: 0 };
    const running = unresolved.filter(([, toolName]) => toolName === name).length;
    return { name, count: counts.count + running, failed: counts.failed, running: visit.endSequence === undefined ? running : 0 };
  });
  visit.contractRetries = Math.max(0, visit.turnIds.length - 1);
  if (work.hasVerdictSource) {
    visit.verdict = parseStoryVerdict({ responseTexts: work.responseTexts, decision: work.decision, routedTo: visit.routedTo });
  }
  const fromPaths = work.targetPaths.map((path) => RENDER_PATH.exec(path)?.[1]).filter((name): name is string => Boolean(name)).pop();
  visit.renderName = renderNameFromOutput(visit.outputText) ?? visit.verdict?.renderName ?? fromPaths;
  if (visit.durationMs === undefined && visit.startedAt !== undefined && visit.endedAt !== undefined) {
    visit.durationMs = Math.max(0, visit.endedAt - visit.startedAt);
  }
}
