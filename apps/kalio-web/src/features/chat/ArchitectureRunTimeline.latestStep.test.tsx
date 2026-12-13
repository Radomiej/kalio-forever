import { render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import type { ArchitectureChatRunSummary, ArchitectureGraphProjection } from '@kalio/types';
import { ArchitectureRunTimeline } from './ArchitectureRunTimeline';
import { buildTimelineStages } from './ArchitectureRunTimeline.stages';

// T-18 (docs/spec/workflow-timeline-latest-step.md): a graph node's row reflects its latest trace step.
type Run = ArchitectureChatRunSummary & { graphNodes?: ArchitectureGraphProjection['nodes']; graphEdges?: ArchitectureGraphProjection['edges'] };
type Node = ArchitectureGraphProjection['nodes'][number];
type Step = ArchitectureChatRunSummary['trace'][number];

const ev = (n: number) => `r:event:${n}`;
const designer = (status: Node['status'], last: number): Node => ({
  id: 'designer-1', sessionId: 'arch-r-designer_1', label: 'Designer', kind: 'role', status,
  eventIds: Array.from({ length: last - 8 }, (_, i) => ev(9 + i)),
});
// Real shape (F7): the pause message has no route, so the step has no nodeId and matches by eventId only.
const pauseAt = (n: number): Step => ({ speaker: 'router', content: 'Designer paused for human input.', eventId: ev(n),
  status: 'waiting_on_orchestrator', reasonCode: 'runtime_pause' });
const pause = pauseAt(14);
const output: Step = { speaker: 'participant', content: 'Mockup ready.', eventId: ev(18), nodeId: 'designer-1', nextNodeId: 'frontend-2',
  stream: { streamGroupId: 'r', branchSessionId: 'arch-r-designer_1', status: 'completed', chunkCount: 1, text: 'Mockup ready.' } };
const run = (status: Run['status'], nodes: Node[], trace: Step[]): Run => (
  { runId: 'r', schemaId: 'lab_a11y', status, routeHops: [], graphNodes: nodes, graphEdges: [], trace });

function row(r: Run, label = 'Designer') {
  render(<ArchitectureRunTimeline run={r} onOpenCanvas={vi.fn()} onOpenBranch={vi.fn()} onOpenStep={vi.fn()} />);
  const element = screen.getAllByText(label).at(-1)?.closest('[data-status]') as HTMLElement;
  const step = buildTimelineStages(r).flatMap((stage) => (stage.kind === 'step' ? [stage.step] : stage.steps))
    .find((candidate) => candidate.plannedLabel === label);
  return { status: element.getAttribute('data-status'), step };
}

describe('T-18: timeline row uses the latest step of its node', () => {
  afterEach(cleanup);

  it('C: output after the pause in a completed run → completed, participant identity, focus on the output', () => {
    const { status, step } = row(run('completed', [designer('completed', 19)], [pause, output]));
    expect(document.querySelector('[data-status="waiting"]')).toBeNull();
    expect(status).toBe('completed');
    expect(step).toMatchObject({ speaker: 'participant', eventId: ev(18), nextNodeId: 'frontend-2', content: 'Mockup ready.' });
    expect(step?.stream?.branchSessionId).toBe('arch-r-designer_1');
  });

  it('B: still paused, no node event after the pause → waiting', () => {
    expect(row(run('running', [designer('running', 14)], [pause])).status).toBe('waiting');
  });

  it('D: resumed and still streaming (node events after the pause, no output yet) → running', () => {
    expect(row(run('running', [designer('running', 17)], [pause])).status).toBe('running');
  });

  it('B2: pause, resume, second pause → waiting', () => {
    expect(row(run('running', [designer('running', 22)], [pause, pauseAt(22)])).status).toBe('waiting');
  });

  it('G: run stopped while paused (graph node cancelled) → cancelled, the row keeps the pause text', () => {
    const { status, step } = row(run('cancelled', [designer('cancelled', 15)], [pause]));
    expect(status).toBe('cancelled');
    expect(step?.content).toBe('Designer paused for human input.');
  });

  it('G2: stopped run whose paused node stayed running (no run-failure event) → cancelled', () => {
    expect(row(run('cancelled', [designer('running', 14)], [pause])).status).toBe('cancelled');
  });

  it('H: a later router step carrying the role nodeId keeps the participant identity', () => {
    const routed: Step = { speaker: 'router', content: 'Route to frontend.', eventId: ev(19), nodeId: 'designer-1', nextNodeId: 'frontend-2', status: 'done' };
    const { status, step } = row(run('completed', [designer('completed', 19)], [pause, output, routed]));
    expect(status).toBe('completed');
    expect(step).toMatchObject({ speaker: 'participant', eventId: ev(18), content: 'Mockup ready.' });
  });

  it('H2: a later failed router step on the role node shows failed', () => {
    const failed: Step = { speaker: 'router', content: 'Route failed.', eventId: ev(19), nodeId: 'designer-1', status: 'failed' };
    expect(row(run('failed', [designer('completed', 19)], [pause, output, failed])).status).toBe('failed');
  });

  it('I: a step of another node with a matching eventId is never picked over the node\'s own steps', () => {
    const foreign: Step = { speaker: 'router', content: 'Frontend paused.', eventId: ev(18), nodeId: 'frontend-2',
      status: 'waiting_on_orchestrator', reasonCode: 'runtime_pause' };
    const { status, step } = row(run('completed', [designer('completed', 19)], [output, foreign]));
    expect(status).toBe('completed');
    expect(step).toMatchObject({ speaker: 'participant', nodeId: 'designer-1' });
  });

  it('F: a router node shows its newest decision', () => {
    const router: Node = { id: 'router-1', label: 'Router', kind: 'router', status: 'completed', eventIds: [ev(5), ev(6)] };
    const first: Step = { speaker: 'router', content: 'First decision.', eventId: ev(5), nodeId: 'router-1', nextNodeId: 'a', status: 'done' };
    const second: Step = { speaker: 'router', content: 'Second decision.', eventId: ev(6), nodeId: 'router-1', nextNodeId: 'b', status: 'done' };
    const { step } = row(run('completed', [router], [first, second]), 'Router');
    expect(step).toMatchObject({ content: 'Second decision.', nextNodeId: 'b' });
  });
});
