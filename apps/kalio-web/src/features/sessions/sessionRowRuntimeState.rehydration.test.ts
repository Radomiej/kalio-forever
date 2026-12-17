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
const FINALIZER_ID = `arch-${RUN_ID}-finalizer`;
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
const finalizerSession = branchSession(FINALIZER_ID, 'finalizer');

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
      sessions: [rootSession, modelerSession, finalizerSession],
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

  function rowState(sessionId: string): ReturnType<typeof sessionRuntimeState> {
    const state = useSessionStore.getState();
    const sessions = [rootSession, modelerSession, finalizerSession];
    const sessionMessages = Object.fromEntries(sessions.map((session) => [session.id, state.getSessionMessages(session.id)]));
    const sessionAgentTurns = Object.fromEntries(sessions.map((session) => [session.id, state.getSessionAgentTurns(session.id)]));
    return sessionRuntimeState(
      sessions.find((session) => session.id === sessionId) ?? null,
      sessionId,
      {},
      {},
      new Set(),
      {},
      {},
      sessionAgentTurns,
      sessionMessages,
      buildArchitectureSessionRuntimeStates(sessions, sessionMessages),
    );
  }

  it('does not show a never-started branch as pending from the tool-call-inferred run summary', async () => {
    // Live shape of failed run k8YCwkqwyRhBs0Q_y735u: the finalizer session exists with zero messages and the
    // root history carries no persisted run status, so the client cannot know the run is still live.
    await hydrateLikeBackgroundPreload(ROOT_ID, rootMessages, []);
    await hydrateLikeBackgroundPreload(FINALIZER_ID, [], []);

    expect(rowState(FINALIZER_ID)).toBeNull();
    // The hidden root keeps its history-turn evidence; it must just not be driven live by the inferred summary.
    expect(['running', 'pending']).not.toContain(rowState(ROOT_ID));
  });

  it('shows a completed branch whose only stored message is the prompt as done', async () => {
    const finalizerTurnId = 'finalizer-turn-1';
    const finalizerPrompt: ChatMessage = {
      id: 'finalizer-user', sessionId: FINALIZER_ID, role: 'user', content: 'Slot: Finalizer',
      turnId: finalizerTurnId, promptMessageId: 'finalizer-user', createdAt: 4,
    };
    const completedFinalizerRun: ChatRunSnapshot = {
      ...completedModelerRun, id: 'finalizer-run', sessionId: FINALIZER_ID, turnId: finalizerTurnId,
      outcome: { finalText: 'The stool passed review.' },
    };
    await hydrateLikeBackgroundPreload(ROOT_ID, rootMessages, []);
    await hydrateLikeBackgroundPreload(FINALIZER_ID, [finalizerPrompt], [completedFinalizerRun]);

    expect(rowState(FINALIZER_ID)).toBe('done');
  });
});
