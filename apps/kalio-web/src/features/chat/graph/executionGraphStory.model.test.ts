import { describe, expect, it } from 'vitest';
import type { ArchitectureExecutionEvent, ArchitectureGraphProjection, ToolConfirmationRequest } from '@kalio/types';
import stoolFixture from './__fixtures__/story-stool-reject-accept.json';
import elfFixture from './__fixtures__/story-elf-failed-fanout.json';
import rocketFixture from './__fixtures__/story-rocket-three-rounds.json';
import { buildExecutionGraphStory, resolveStoryCardState } from './executionGraphStory.model';
import type { StoryModel, StoryRunInfo } from './executionGraphStory.types';

interface Fixture { run: StoryRunInfo; graph: ArchitectureGraphProjection | null; events: ArchitectureExecutionEvent[] }

const stool = stoolFixture as unknown as Fixture;
const elf = elfFixture as unknown as Fixture;
const rocket = rocketFixture as unknown as Fixture;

function build(fixture: Fixture, overrides: { run?: Partial<StoryRunInfo>; events?: ArchitectureExecutionEvent[]; pendingApprovals?: ToolConfirmationRequest[] } = {}): StoryModel {
  return buildExecutionGraphStory({
    runId: fixture.run.id,
    run: { ...fixture.run, ...overrides.run },
    graph: fixture.graph,
    events: overrides.events ?? fixture.events,
    pendingApprovals: overrides.pendingApprovals ?? [],
  });
}

function cell(model: StoryModel, round: number, nodeId: string) {
  return model.rounds[round - 1]?.cells[nodeId] ?? [];
}

describe('buildExecutionGraphStory: stool run (2 rounds, reject then accept, no graph)', () => {
  const model = build(stool);

  it('derives lanes from events when the run graph is unavailable', () => {
    expect(model.lanes.map((lane) => lane.nodeId)).toEqual(['modeler', 'judge', 'final']);
  });

  it('closes round 1 with the judge route-back and opens round 2', () => {
    expect(model.rounds).toHaveLength(2);
    expect(cell(model, 1, 'modeler')).toHaveLength(1);
    expect(cell(model, 1, 'judge')).toHaveLength(1);
    expect(cell(model, 1, 'final')).toHaveLength(0);
    expect(model.rounds[0].closedByVisitKey).toBe(`${stool.run.id}:judge:21`);
    expect(cell(model, 2, 'final')).toHaveLength(1);
  });

  it('keys visits by the backend node_started sequence', () => {
    expect(model.visits.map((visit) => visit.key)).toEqual([
      `${stool.run.id}:modeler:2`,
      `${stool.run.id}:judge:21`,
      `${stool.run.id}:modeler:34`,
      `${stool.run.id}:judge:53`,
      `${stool.run.id}:final:70`,
    ]);
    expect(model.visits.map((visit) => visit.ordinal)).toEqual([1, 1, 2, 2, 1]);
  });

  it('parses judge verdicts per round', () => {
    const r1 = cell(model, 1, 'judge')[0];
    const r2 = cell(model, 2, 'judge')[0];
    expect(r1.verdict?.state).toBe('sent_back');
    expect(r1.verdict?.lowestScore).toEqual({ label: 'silhouette', value: 7, scale: 10 });
    expect(r1.verdict?.blockingCount).toBe(1);
    expect(r2.verdict?.state).toBe('accepted');
    expect(r2.verdict?.lowestScore?.value).toBe(9);
  });

  it('counts tools per visit and keeps render names from the hand-over', () => {
    const modeler = cell(model, 1, 'modeler')[0];
    expect(modeler.tools).toEqual([
      { name: 'image_view', count: 3, failed: 0, running: 0 },
      { name: 'blender_render', count: 2, failed: 0, running: 0 },
    ]);
    expect(modeler.renderName).toBe('stool_v2');
    expect(cell(model, 1, 'judge')[0].renderName).toBe('stool_v2');
    expect(cell(model, 2, 'modeler')[0].renderName).toBe('stool_v4');
  });

  it('draws only hand-over and route-back edges between cards', () => {
    expect(model.edges.map((edge) => [edge.fromKey.split(':').slice(1).join(':'), edge.toKey.split(':').slice(1).join(':'), edge.kind, edge.label])).toEqual([
      ['modeler:2', 'judge:21', 'handover', undefined],
      ['judge:21', 'modeler:34', 'route-back', 'sent back: 1 blocking'],
      ['modeler:34', 'judge:53', 'handover', undefined],
      ['judge:53', 'final:70', 'handover', undefined],
    ]);
  });

  it('carries the judge fixes over to the next modeler card', () => {
    const carry = cell(model, 2, 'modeler')[0].carryOver;
    expect(carry).toMatchObject({ fromNodeId: 'judge', fromRound: 1 });
    expect(carry?.fixes).toHaveLength(1);
  });

  it('marks every visit done for a completed run and exposes the final artifact', () => {
    expect(model.live).toBe(false);
    expect(model.visits.every((visit) => visit.state === 'done')).toBe(true);
    expect(cell(model, 2, 'final')[0].finalArtifact).toMatch(/^The stool passed review/);
  });

  it('is idempotent for replayed events', () => {
    const replay = build(stool, { events: [...stool.events, ...stool.events.slice(10, 40)].reverse() });
    expect(replay).toEqual(model);
  });
});

describe('buildExecutionGraphStory: elf run (fan-out, contract retries, failed)', () => {
  const model = build(elf);

  it('orders lanes topologically from the schema graph', () => {
    expect(model.lanes.map((lane) => lane.nodeId)).toEqual(['lead', 'parts', 'body', 'head', 'outfit', 'assembler', 'judge', 'final']);
    expect(model.outerLoopTarget).toBe('parts');
  });

  it('starts a round at each judge route-back to parts', () => {
    expect(model.rounds).toHaveLength(3);
    expect(cell(model, 1, 'lead')).toHaveLength(1);
    expect(cell(model, 2, 'lead')).toHaveLength(0);
    expect(cell(model, 2, 'parts')[0].fanOutTo).toEqual(['body', 'head']);
  });

  it('attributes branch turns to visits and counts contract retries', () => {
    const head2 = cell(model, 2, 'head')[0];
    expect(head2.turnIds).toHaveLength(2);
    expect(head2.contractRetries).toBe(1);
    expect(cell(model, 1, 'head')[0].tools).toEqual([
      { name: 'image_view', count: 3, failed: 0, running: 0 },
      { name: 'vfs_list', count: 1, failed: 0, running: 0 },
      { name: 'blender_render', count: 2, failed: 0, running: 0 },
    ]);
  });

  it('draws converge hand-overs from both parallel branches', () => {
    const intoOutfit = model.edges.filter((edge) => edge.toKey === cell(model, 1, 'outfit')[0].key);
    expect(intoOutfit.map((edge) => edge.fromKey).sort()).toEqual([cell(model, 1, 'body')[0].key, cell(model, 1, 'head')[0].key].sort());
  });

  it('shows the failed node and skips downstream lanes in the last round', () => {
    const outfit3 = cell(model, 3, 'outfit')[0];
    expect(outfit3.state).toBe('failed');
    expect(outfit3.failureMessage).toMatch(/without required tool evidence/);
    expect(cell(model, 3, 'assembler')[0]).toMatchObject({ state: 'skipped', placeholder: true });
    expect(cell(model, 3, 'judge')[0]).toMatchObject({ state: 'skipped', placeholder: true });
    expect(cell(model, 3, 'final')[0]).toMatchObject({ state: 'skipped', placeholder: true });
    expect(cell(model, 3, 'lead')).toHaveLength(0);
  });

  it('parses both judge rejections', () => {
    expect(cell(model, 1, 'judge')[0].verdict).toMatchObject({ state: 'sent_back', renderName: 'character_v1' });
    expect(cell(model, 2, 'judge')[0].verdict?.state).toBe('sent_back');
  });
});

describe('buildExecutionGraphStory: rocket run (3 rounds)', () => {
  it('produces one round per judge pass with a final accept', () => {
    const model = build(rocket);
    expect(model.rounds).toHaveLength(3);
    expect(model.rounds.map((round) => round.cells.judge?.[0]?.verdict?.state)).toEqual(['sent_back', 'sent_back', 'accepted']);
  });
});

function ev(sequence: number, type: ArchitectureExecutionEvent['type'], nodeId: string | undefined, extra: Partial<ArchitectureExecutionEvent> = {}): ArchitectureExecutionEvent {
  return { id: `syn:event:${sequence}`, runId: 'syn', sequence, type, message: `${type} ${nodeId ?? ''}`, nodeId, createdAt: 1_000 + sequence * 1_000, ...extra };
}

function pass(start: number, nodeId: string, to: string): ArchitectureExecutionEvent[] {
  return [
    ev(start, 'node_started', nodeId),
    ev(start + 1, 'participant_output', nodeId, { route: { source: 'agent', fromNodeId: nodeId, selectedNodeIds: [to] } }),
    ev(start + 2, 'node_completed', nodeId),
  ];
}

const C1_GRAPH: ArchitectureGraphProjection = {
  runId: 'syn',
  nodes: ['A', 'B', 'C', 'F'].map((id) => ({ id, label: id, kind: 'role' as const, status: 'completed' as const, eventIds: [] })),
  edges: [
    { id: 'a-b', fromNodeId: 'A', toNodeId: 'B' },
    { id: 'b-c', fromNodeId: 'B', toNodeId: 'C' },
    { id: 'c-b', fromNodeId: 'C', toNodeId: 'B', selection: 'continuation' },
    { id: 'c-a', fromNodeId: 'C', toNodeId: 'A', selection: 'continuation' },
    { id: 'c-f', fromNodeId: 'C', toNodeId: 'F' },
  ],
};

const C1_EVENTS: ArchitectureExecutionEvent[] = [
  ev(1, 'run_created', undefined),
  ...pass(2, 'A', 'B'), ...pass(5, 'B', 'C'), ...pass(8, 'C', 'B'),
  ...pass(11, 'B', 'C'), ...pass(14, 'C', 'B'),
  ...pass(17, 'B', 'C'), ...pass(20, 'C', 'A'),
  ...pass(23, 'A', 'B'), ...pass(26, 'B', 'C'), ...pass(29, 'C', 'F'),
  ev(32, 'node_started', 'F'), ev(33, 'final_artifact', 'F', { message: 'Final report.' }), ev(34, 'node_completed', 'F'),
];
const upTo = (sequence: number) => C1_EVENTS.filter((event) => event.sequence <= sequence);

function synthetic(events: ArchitectureExecutionEvent[], run: Partial<StoryRunInfo> = {}, pendingApprovals: ToolConfirmationRequest[] = []): StoryModel {
  return buildExecutionGraphStory({
    runId: 'syn',
    run: { id: 'syn', status: 'running', rootSessionId: 'arch-syn-root', branchSessionIds: { A: 'arch-syn-A', B: 'arch-syn-B', C: 'arch-syn-C' }, ...run },
    graph: C1_GRAPH,
    events,
    pendingApprovals,
  });
}

describe('buildExecutionGraphStory: C1 inner loop (A->B->C, C->B twice, then C->A)', () => {
  const model = synthetic(C1_EVENTS);

  it('stacks inner-loop visits in one cell and closes the round only on the outer route-back', () => {
    expect(model.outerLoopTarget).toBe('A');
    expect(model.rounds).toHaveLength(2);
    expect(cell(model, 1, 'A')).toHaveLength(1);
    expect(cell(model, 1, 'B')).toHaveLength(3);
    expect(cell(model, 1, 'C')).toHaveLength(3);
    expect(cell(model, 2, 'A')).toHaveLength(1);
    expect(cell(model, 2, 'C')).toHaveLength(1);
  });

  it('keeps inner route-backs as edges inside the round', () => {
    const inner = model.edges.filter((edge) => edge.kind === 'route-back' && edge.toKey.includes(':B:'));
    expect(inner).toHaveLength(2);
  });

  it('shows the running card only while the run is live, and the queued hand-over target', () => {
    expect(cell(model, 2, 'C')[0].state).toBe('done');
    expect(cell(model, 2, 'F')[0].finalArtifact).toBe('Final report.');
    const open = synthetic(upTo(29));
    expect(cell(open, 2, 'C')[0].state).toBe('running');
    expect(open.activeVisitKey).toBe(cell(open, 2, 'C')[0].key);
    expect(cell(open, 2, 'F')).toHaveLength(0);

    const queued = synthetic(upTo(31));
    expect(cell(queued, 2, 'F')[0]).toMatchObject({ state: 'queued', placeholder: true });
    expect(cell(synthetic(upTo(31), { status: 'cancelled' }), 2, 'F')[0]).toMatchObject({ state: 'skipped', placeholder: true });
  });

  it('marks an open card interrupted, stopped or failed when the run is no longer live (C6)', () => {
    const open = upTo(29);
    expect(cell(synthetic(open, { status: 'completed' }), 2, 'C')[0].state).toBe('interrupted');
    expect(cell(synthetic(open, { status: 'running', reasonCode: 'runtime_missing' }), 2, 'C')[0].state).toBe('interrupted');
    expect(cell(synthetic(open, { status: 'cancelled' }), 2, 'C')[0].state).toBe('stopped');
    expect(cell(synthetic([...open, ev(40, 'run_stopped', undefined)], { status: 'running' }), 2, 'C')[0].state).toBe('stopped');
    expect(cell(synthetic(open, { status: 'failed' }), 2, 'C')[0].state).toBe('failed');
  });

  it('shows waiting for a pending approval of the visit turn, even after the run stopped being live', () => {
    const open = [...upTo(29), ev(29.5, 'agent_started', 'C', { data: { kind: 'branch_stream', event: 'agent:start', sessionId: 'arch-syn-C', turnId: 'turn-c' } })];
    const approval: ToolConfirmationRequest = { requestId: 'req-1', toolCallId: 'call-1', sessionId: 'arch-syn-C', turnId: 'turn-c', toolName: 'blender_render', args: {}, timeoutMs: 0 };
    expect(cell(synthetic(open, {}, [approval]), 2, 'C')[0].state).toBe('waiting');
    expect(cell(synthetic(open, { status: 'completed' }, [approval]), 2, 'C')[0].state).toBe('waiting');
    const otherSession = { ...approval, sessionId: 'unrelated', turnId: 'other' };
    expect(cell(synthetic(open, {}, [otherSession]), 2, 'C')[0].state).toBe('running');
  });
});

describe('resolveStoryCardState precedence (C6)', () => {
  it('orders failed > waiting > interrupted > running > stopped > done > queued > skipped', () => {
    expect(resolveStoryCardState(new Set(['done', 'failed', 'waiting']))).toBe('failed');
    expect(resolveStoryCardState(new Set(['running', 'waiting']))).toBe('waiting');
    expect(resolveStoryCardState(new Set(['running', 'interrupted']))).toBe('interrupted');
    expect(resolveStoryCardState(new Set(['stopped', 'running']))).toBe('running');
    expect(resolveStoryCardState(new Set(['done', 'stopped']))).toBe('stopped');
    expect(resolveStoryCardState(new Set(['queued', 'done']))).toBe('done');
    expect(resolveStoryCardState(new Set(['skipped', 'queued']))).toBe('queued');
    expect(resolveStoryCardState(new Set())).toBe('skipped');
  });
});
