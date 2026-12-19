import { describe, expect, it } from 'vitest';
import type { ArchitectureExecutionEvent, ArchitectureRouterOutput, ArchitectureSchema } from '@kalio/types';
import { routeDecisionResumeCursor, routerHumanDecision, routerHumanDecisionFromEvent } from './architecture-route-decision.utils';

const schema = {
  roleSlots: [{ id: 'fin', slotType: 'finalizer' }, { id: 'r', slotType: 'router' }],
  nodes: [
    { id: 'router', label: 'Router', kind: 'router', roleSlotId: 'r' },
    { id: 'build', label: 'Builder', kind: 'role' },
    { id: 'final', label: 'Finalizer', kind: 'role', roleSlotId: 'fin' },
  ],
  edges: [],
} as unknown as ArchitectureSchema;
const output = { mergedDecision: 'Conflicting reviews.', response: ' Build again or stop? ' } as ArchitectureRouterOutput;

describe('router human decision (T-74)', () => {
  it('offers each outgoing node plus finish when a finalizer exists outside the edges', () => {
    const decision = routerHumanDecision(schema, schema.nodes[0]!,
      { source: 'router', fromNodeId: 'router', selectedNodeIds: [], rejectedNodeIds: ['build', 'build'] }, output);
    expect(decision).toEqual({ routerLabel: 'Router', question: 'Build again or stop?',
      options: [{ id: 'build', label: 'Builder' }, { id: '__finalize', label: 'Finish with current results' }], finalizeNodeId: 'final' });
  });
  it('reads the decision only from a runtime_pause human gate with options', () => {
    const event = { type: 'human_gate', nodeId: 'router', data: { reasonCode: 'runtime_pause',
      humanDecision: { routerLabel: 'Router', question: 'q', options: [{ id: 'build', label: 'Builder' }, { id: 3 }] } } } as unknown as ArchitectureExecutionEvent;
    expect(routerHumanDecisionFromEvent(event)).toEqual({ routerLabel: 'Router', question: 'q', options: [{ id: 'build', label: 'Builder' }] });
    expect(routerHumanDecisionFromEvent({ ...event, type: 'router_output' })).toBeUndefined();
    expect(routerHumanDecisionFromEvent({ ...event, data: { reasonCode: 'max_steps', humanDecision: event.data?.['humanDecision'] } })).toBeUndefined();
  });
  it('resumes at the chosen node with completed visit counts', () => {
    const events = [{ type: 'node_completed', nodeId: 'build' }, { type: 'node_completed', nodeId: 'router' },
      { type: 'node_completed', nodeId: 'build' }] as ArchitectureExecutionEvent[];
    expect(routeDecisionResumeCursor(events, 'router', 'final')).toEqual({ reason: 'runtime_pause', waitingNodeId: 'final',
      pendingNodeIds: ['final'], visitCounts: { build: 2, router: 1 }, lastCompletedNodeId: 'router' });
  });
});
