import { describe, expect, it, vi } from 'vitest';
import type { ArchitectureRoleSlot, ExecutionProfile } from '@kalio/types';
import { CodexAppServerLLMSource } from '../agent-runtime/codex-app-server.llm-source';
import type { CodexAppServerConnection, CodexServerNotification } from '../agent-runtime/codex-app-server.host';
import { completedItem, completedTurn, finalMessageItem } from '../agent-runtime/codex-app-server.structured-output.fixtures';
import { LLMTurnRuntimeService } from '../chat/llm-turn-runtime.service';
import { structuredOutputForArchitectureSlot } from './architecture-structured-output-contracts';

vi.mock('../agent-runtime/codex-model-catalog', () => ({ readCodexModels: vi.fn().mockResolvedValue(['gpt-5.4']) }));

describe('architecture schema through Codex app-server to loop result', () => {
  it.each(['router', 'judge', 'finalizer'] as const)('returns native structuredOutput for %s', async slotType => {
    const slot: ArchitectureRoleSlot = { id: slotType, label: slotType, description: slotType, slotType,
      defaultPersonaId: 'default', allowedPersonaTags: [], required: true, canOverrideAtRunStart: false };
    const structuredOutput = structuredOutputForArchitectureSlot(slot)!;
    const value = slotType === 'finalizer'
      ? { status: 'accepted', blockingReason: null, evidence: ['Fixture check passed'], answer: 'Complete' }
      : { selectedStrategy: 'accept', mergedDecision: 'Complete', acceptedInputs: [], rejectedInputs: [],
        unresolvedConflicts: [], risks: [], confidence: 1, nextAction: 'route_to', targetNodeId: 'final-artifact', response: null };
    const listeners = new Set<(event: CodexServerNotification) => void>();
    let turnParams: unknown;
    const connection: CodexAppServerConnection = {
      processEpoch: 'fixture-epoch',
      request: async (method, input) => {
        if (method === 'thread/start') return {
          thread: { id: 'thread-1' }, activePermissionProfile: { id: (input as Record<string, unknown>)['permissions'] },
        };
        if (method !== 'turn/start') throw new Error(`Unexpected request ${method}`);
        turnParams = input;
        queueMicrotask(() => {
          for (const event of [completedItem({ ...finalMessageItem, text: JSON.stringify(value) }), completedTurn()]) {
            listeners.forEach(listener => listener(event));
          }
        });
        return { turn: { id: 'turn-1', status: 'inProgress', error: null } };
      },
      onNotification: listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
      onRequest: () => () => undefined, notify: () => undefined, respond: () => undefined, close: async () => undefined,
    };
    const source = new CodexAppServerLLMSource({ getConnection: vi.fn().mockResolvedValue(connection) } as never);
    const runtime = new LLMTurnRuntimeService(source,
      { process: vi.fn() } as never,
      { loadHistoryForLLM: vi.fn().mockResolvedValue({ history: [{ role: 'system', content: 'Fixture' }], unboundedHistoryCount: 1 }) } as never,
      { dispatch: vi.fn() } as never);
    const executionProfile: ExecutionProfile = { id: 'codex', name: 'Codex', kind: 'codex-app-server',
      model: 'gpt-5.4', enabled: true, approvalMode: 'kalio_strict', capabilitiesVersion: '1', createdAt: 1, updatedAt: 1 };
    const result = await runtime.runAgentLoop({
      runtimeKind: 'agent-flow-branch', sessionId: 'branch', personaId: 'default',
      effectiveSystemPrompt: 'Fixture', toolMetas: [], structuredOutput, executionProfile,
      abortSignal: new AbortController().signal, emit: vi.fn(), maxIterations: 1,
    });
    expect(turnParams).toMatchObject({ outputSchema: structuredOutput.schema });
    expect(result.structuredOutput).toEqual(value);
    expect(listeners.size).toBe(0);
  });
});
