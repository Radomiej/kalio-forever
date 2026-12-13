import { describe, expect, it } from 'vitest';
import type { SessionRuntimeContext } from '@kalio/types';
import { isWorkflowChildRuntimeContext } from './workflow-child-session.util';

describe('isWorkflowChildRuntimeContext (T-17 §12.1, judge condition 1)', () => {
  it.each<[string, SessionRuntimeContext | undefined, boolean]>([
    ['no context (plain chat)', undefined, false],
    ['host chat that launched a workflow', { runtimeKind: 'chat', architectureContext: { schemaId: 'lab_a11y', schemaName: 'Lab', displayLabel: 'Lab' } }, false],
    ['host context without runtimeKind', { architectureContext: { schemaId: 'lab_a11y', schemaName: 'Lab' } } as SessionRuntimeContext, false],
    ['workflow branch', { runtimeKind: 'agent-flow-branch', architectureContext: { architectureRunId: 'r', schemaId: 'lab_a11y' } }, true],
    ['workflow root', { runtimeKind: 'agent-flow-root', architectureContext: { architectureRunId: 'r', schemaId: 'lab_a11y' } }, true],
    ['subagent with inherited workflow fields', { runtimeKind: 'subagent', architectureSlotId: 'designer', architectureContext: { architectureRunId: 'r', sessionSurface: 'conversation-branch' } }, false],
    ['cli-agent', { runtimeKind: 'cli-agent' }, false],
    ['legacy child with only architectureSlotId', { architectureSlotId: 'frontend' } as SessionRuntimeContext, true],
    ['legacy child with only a run id', { architectureContext: { architectureRunId: 'r' } } as SessionRuntimeContext, true],
    ['legacy child with only a role slot', { architectureContext: { roleSlotId: 'designer' } } as SessionRuntimeContext, true],
    ['legacy technical node', { architectureContext: { sessionSurface: 'technical-node' } } as SessionRuntimeContext, true],
    ['host envelope surface', { architectureContext: { sessionSurface: 'host-envelope', schemaId: 'x' } } as SessionRuntimeContext, false],
    ['blank legacy fields', { architectureSlotId: ' ', architectureContext: { architectureRunId: '' } } as SessionRuntimeContext, false],
  ])('%s → %s', (_label, context, expected) => {
    expect(isWorkflowChildRuntimeContext(context)).toBe(expected);
  });
});
