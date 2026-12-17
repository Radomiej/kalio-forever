import { beforeEach, describe, expect, it } from 'vitest';
import type { ChatMessage, ChatRunSnapshot, ChatSession } from '@kalio/types';
import { useSessionStore } from '../../store/sessionStore';
import { hydrateSessionHistoryIntoStore } from '../chat/historyHydration';
import { sessionRuntimeState } from './sessionRowRuntimeState';
import { buildArchitectureSessionRuntimeStates } from './sessionTreeDisplay';

// Backend shapes of an architecture run started via POST /api/architecture-runs/async (no host chat):
// the root carries projected run_subagent tool calls but no message with `architectureRun`.
const RUN_ID = 'RYEOUKkAT-ylUyFQG5xVQ';
const ROOT_ID = `arch-${RUN_ID}-root`;
const MODELER_ID = `arch-${RUN_ID}-modeler`;
const ROOT_TURN_ID = `architecture-turn-${RUN_ID}`;
const MODELER_TURN_ID = 'modeler-turn-1';

function branchSession(id: string, slotId: string): ChatSession {
  return {
    id,
    personaId: 'default',
    title: `Blender Modeler and Judge: ${slotId}`,
    kind: 'subagent',
    parentSessionId: ROOT_ID,
    runtimeContext: {
      runtimeKind: 'agent-flow-branch',
      parentSessionId: ROOT_ID,
      architectureContext: {
        architectureRunId: RUN_ID,
        roleSlotId: slotId,
        sessionSurface: 'conversation-branch',
      },
    },
    createdAt: 1,
    updatedAt: 3,
  };
}

const rootSession: ChatSession = {
  id: ROOT_ID,
  personaId: 'default',
  title: 'Architecture: rocket',
  kind: 'chat',
  runtimeContext: {
    runtimeKind: 'agent-flow-root',
    architectureContext: {
      architectureRunId: RUN_ID,
      schemaName: 'Blender Modeler and Judge',
      sessionSurface: 'technical-node',
      conversationVisibility: 'hidden',
    },
  },
  createdAt: 1,
  updatedAt: 3,
};
const modelerSession = branchSession(MODELER_ID, 'modeler');

const rootMessages: ChatMessage[] = [
  {
    id: `architecture:${RUN_ID}:user`, sessionId: ROOT_ID, role: 'user', content: 'Model a rocket',
    turnId: ROOT_TURN_ID, promptMessageId: `architecture:${RUN_ID}:user`, createdAt: 1,
  },
  {
    id: `architecture:${RUN_ID}:tool-calls`, sessionId: ROOT_ID, role: 'assistant', content: '',
    turnId: ROOT_TURN_ID, promptMessageId: `architecture:${RUN_ID}:user`, createdAt: 2,
    toolCalls: [{
      id: `architecture:${RUN_ID}:${RUN_ID}:event:13`,
      name: 'run_subagent',
      args: {
        objective: 'Modeler branch', architectureRunId: RUN_ID, schemaName: 'Blender Modeler and Judge',
        nodeId: 'modeler', roleSlotId: 'modeler', childSessionId: MODELER_ID,
      },
    }],
  },
];

const modelerMessages: ChatMessage[] = [
  {
    id: 'modeler-user', sessionId: MODELER_ID, role: 'user', content: 'Slot: Blender Modeler',
    turnId: MODELER_TURN_ID, createdAt: 2,
  },
  {
    id: 'modeler-answer', sessionId: MODELER_ID, role: 'assistant', content: 'Rendered rocket_v1.',
    turnId: MODELER_TURN_ID, promptMessageId: 'modeler-user', createdAt: 3,
  },
];

const completedModelerRun: ChatRunSnapshot = {
  id: 'modeler-run', sessionId: MODELER_ID, turnId: MODELER_TURN_ID, phase: 'completed', status: 'completed',
  runtimeKind: 'agent-flow-branch', retryCount: 0, safeResume: false, startedAt: 2, updatedAt: 3, lastHeartbeatAt: 3,
};

async function hydrateLikeBackgroundPreload(sessionId: string, messages: ChatMessage[], runs: ChatRunSnapshot[]) {
  const store = useSessionStore.getState();
  await hydrateSessionHistoryIntoStore({
    sessionId,
    getSessions: () => [],
    getSessionMessages: store.getSessionMessages,
    setMessages: store.setMessages,
    setAgentTurns: store.setAgentTurns,
    getSessionAgentTurns: store.getSessionAgentTurns,
    getSessionActiveTurnId: store.getSessionActiveTurnId,
    hasActiveLoopForSession: () => false,
    fetchMessages: async () => messages,
    // runtimeWatchHistoryBootstrap skips the architecture projection fetch during background preload.
    fetchArchitectureRunProjection: async () => { throw new Error('skipped'); },
    fetchRunOutcomes: async () => runs,
  });
}

describe('sessionRuntimeState after F5 rehydration of an async architecture run', () => {
  beforeEach(() => {
    useSessionStore.setState({
      sessions: [rootSession, modelerSession],
      activeSessionId: null,
      sessionMessages: {},
      hydratedSessionIds: {},
      sessionAgentTurns: {},
      sessionActiveTurnIds: {},
    });
  });

  it('shows a completed branch as done instead of the run-level pending fallback', async () => {
    await hydrateLikeBackgroundPreload(ROOT_ID, rootMessages, []);
    await hydrateLikeBackgroundPreload(MODELER_ID, modelerMessages, [completedModelerRun]);

    const state = useSessionStore.getState();
    const sessions = [rootSession, modelerSession];
    const sessionMessages = Object.fromEntries(sessions.map((session) => [session.id, state.getSessionMessages(session.id)]));
    const sessionAgentTurns = Object.fromEntries(sessions.map((session) => [session.id, state.getSessionAgentTurns(session.id)]));

    expect(sessionRuntimeState(
      modelerSession,
      MODELER_ID,
      {},
      {},
      new Set(),
      {},
      {},
      sessionAgentTurns,
      sessionMessages,
      buildArchitectureSessionRuntimeStates(sessions, sessionMessages),
    )).toBe('done');
  });
});
