import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { ChatMessage, ChatSession } from '@kalio/types';
import type { AgentTurn } from '../../../store/sessionStore';
import type { ArchitectRunResult, ArchitectSchema } from '../../architect/architect.types';
import { createAndActivateHostSession, launchSingleChatPrompt, launchWorkflowPrompt } from './sessionLaunchShared';

const getSessionVfsFilesMock = vi.hoisted(() => vi.fn());
const apiPatchMock = vi.hoisted(() => vi.fn());
const apiPostMock = vi.hoisted(() => vi.fn());
const startArchitectureRunMock = vi.hoisted(() => vi.fn());
const startGoalGuardAgentFlowRunMock = vi.hoisted(() => vi.fn());

vi.mock('../../../services/apiClient', () => ({
  apiClient: {
    patch: apiPatchMock,
    post: apiPostMock,
  },
  getSessionVfsFiles: getSessionVfsFilesMock,
}));

vi.mock('../../architect/architect.api', () => ({
  startArchitectureRun: startArchitectureRunMock,
  startGoalGuardAgentFlowRun: startGoalGuardAgentFlowRunMock,
}));

describe('createAndActivateHostSession', () => {
  beforeEach(() => vi.clearAllMocks());

  it('includes an explicit profile in the persisted create request before activation', async () => {
    const session = { id: 'host', executionProfileId: 'chosen' } as ChatSession;
    const deps = { addSession: vi.fn(), setActiveSession: vi.fn(), setMessages: vi.fn(), setAgentTurns: vi.fn() };
    apiPostMock.mockImplementationOnce(async () => {
      expect(deps.setActiveSession).not.toHaveBeenCalled();
      return { data: session };
    });
    expect(await createAndActivateHostSession({ personaId: 'ra-apps', executionProfileId: 'chosen', ...deps })).toBe(session);
    expect(apiPostMock).toHaveBeenCalledWith('/api/sessions', { personaId: 'ra-apps', title: 'New Chat', executionProfileId: 'chosen' });
    expect(deps.addSession).toHaveBeenCalledWith(session);
    expect(deps.setActiveSession).toHaveBeenCalledWith(session.id);
    expect(deps.setMessages).toHaveBeenCalledWith([], session.id);
    expect(deps.setAgentTurns).toHaveBeenCalledWith([], session.id);
  });

  it('omits an unspecified profile and propagates failed creation without activation', async () => {
    apiPostMock.mockRejectedValueOnce(new Error('Unavailable'));
    const deps = { addSession: vi.fn(), setActiveSession: vi.fn(), setMessages: vi.fn(), setAgentTurns: vi.fn() };
    await expect(createAndActivateHostSession({ personaId: 'ra-apps', ...deps })).rejects.toThrow('Unavailable');
    expect(apiPostMock).toHaveBeenCalledWith('/api/sessions', { personaId: 'ra-apps', title: 'New Chat' });
    expect(deps.addSession).not.toHaveBeenCalled();
    expect(deps.setActiveSession).not.toHaveBeenCalled();
  });
});

function makeSchema(): ArchitectSchema {
  return {
    id: 'strategic-decision-council',
    name: 'Strategic Decision Council',
    version: '0.1.0',
    description: '',
    nodes: [],
    edges: [],
    roleSlots: [],
    routerPolicy: {
      mode: 'rank_then_merge',
      mustAddressCriticFindings: false,
      canReturnNeedsMoreResearch: false,
    },
    contextPolicy: {
      includeUserTask: true,
      includeProjectMemory: false,
      includeBrowserSession: false,
      includePriorDecisions: false,
    },
    memoryPolicy: {
      persistFinalArtifact: false,
      persistRouterDecision: false,
    },
    outputArtifactSchema: '',
  };
}

function makeRunResult(): ArchitectRunResult {
  return {
    run: {
      id: 'run-1',
      schemaId: 'strategic-decision-council',
      prompt: 'Assess project.',
      executionMode: 'subagent_execution',
      status: 'completed',
      context: {},
      createdAt: 1,
      updatedAt: 2,
      completedAt: 2,
    },
    events: [],
    graph: {
      runId: 'run-1',
      status: 'completed',
      nodes: [],
      edges: [],
      routeHops: [],
      childAgents: [],
    },
    chat: {
      runId: 'run-1',
      messages: [],
    },
  };
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

describe('launchWorkflowPrompt', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    apiPatchMock.mockResolvedValue({ data: {} });
    getSessionVfsFilesMock.mockResolvedValue({ files: [] });
    startArchitectureRunMock.mockResolvedValue(makeRunResult());
    startGoalGuardAgentFlowRunMock.mockResolvedValue(makeRunResult());
  });

  it('does not let host session runtime-context persistence block workflow start', async () => {
    apiPatchMock.mockReturnValue(new Promise(() => undefined));

    const session: ChatSession = {
      id: 'session-1',
      title: 'New Chat',
      personaId: 'default',
      createdAt: 1,
      updatedAt: 1,
    };
    const messages: ChatMessage[] = [];
    const turns: AgentTurn[] = [];

    void launchWorkflowPrompt({
      session,
      content: 'Assess project.',
      schemaId: 'strategic-decision-council',
      architectures: [makeSchema()],
      projectPath: 'C:\\Projekty\\kalio-forever',
      activeToolNames: [],
      clearToolActivities: vi.fn(),
      setStreaming: vi.fn(),
      setAwaitingFirstChunk: vi.fn(),
      addMessage: (message) => {
        messages.push(message);
      },
      setMessages: (nextMessages) => {
        messages.splice(0, messages.length, ...nextMessages);
      },
      setAgentTurns: (nextTurns) => {
        turns.splice(0, turns.length, ...nextTurns);
      },
      getSessionMessages: () => messages,
      getSessionAgentTurns: () => turns,
      updateSession: vi.fn(),
      setError: vi.fn(),
      setRetryError: vi.fn(),
    });

    await wait(100);

    expect(startArchitectureRunMock).toHaveBeenCalledWith(
      'strategic-decision-council',
      'Assess project.',
      {},
      'subagent_execution',
      undefined,
      expect.objectContaining({
        parentSessionId: 'session-1',
        projectPath: 'C:\\Projekty\\kalio-forever',
      }),
      expect.any(Function),
    );
  });

  it('does not let optional VFS source-file discovery block workflow start', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    getSessionVfsFilesMock.mockReturnValue(new Promise(() => undefined));

    const session: ChatSession = {
      id: 'session-1',
      title: 'New Chat',
      personaId: 'default',
      createdAt: 1,
      updatedAt: 1,
    };
    const messages: ChatMessage[] = [];
    const turns: AgentTurn[] = [];

    void launchWorkflowPrompt({
      session,
      content: 'Assess project.',
      schemaId: 'strategic-decision-council',
      architectures: [makeSchema()],
      projectPath: 'C:\\Projekty\\kalio-forever',
      activeToolNames: [],
      clearToolActivities: vi.fn(),
      setStreaming: vi.fn(),
      setAwaitingFirstChunk: vi.fn(),
      addMessage: (message) => {
        messages.push(message);
      },
      setMessages: (nextMessages) => {
        messages.splice(0, messages.length, ...nextMessages);
      },
      setAgentTurns: (nextTurns) => {
        turns.splice(0, turns.length, ...nextTurns);
      },
      getSessionMessages: () => messages,
      getSessionAgentTurns: () => turns,
      updateSession: vi.fn(),
      setError: vi.fn(),
      setRetryError: vi.fn(),
    });

    await wait(1200);

    expect(startArchitectureRunMock).toHaveBeenCalledWith(
      'strategic-decision-council',
      'Assess project.',
      {},
      'subagent_execution',
      undefined,
      expect.objectContaining({
        parentSessionId: 'session-1',
        projectPath: 'C:\\Projekty\\kalio-forever',
      }),
      expect.any(Function),
    );
    expect(warnSpy).toHaveBeenCalledWith(
      '[sessionLaunchShared] workflow VFS context check timed out; launching without attached source files',
    );
    warnSpy.mockRestore();
  });
});

describe('T-17: launch helpers refuse workflow children', () => {
  const child: ChatSession = { id: 'child', title: 'Designer', personaId: 'default', createdAt: 1, updatedAt: 1,
    runtimeContext: { runtimeKind: 'agent-flow-branch', architectureContext: { architectureRunId: 'run-1' } } };
  const subagent: ChatSession = { ...child, id: 'sub', runtimeContext: { runtimeKind: 'subagent' } };
  const workflowDeps = () => ({
    content: 'x', schemaId: 'strategic-decision-council', architectures: [makeSchema()], projectPath: '', activeToolNames: [],
    clearToolActivities: vi.fn(), setStreaming: vi.fn(), setAwaitingFirstChunk: vi.fn(), addMessage: vi.fn(), setMessages: vi.fn(),
    setAgentTurns: vi.fn(), getSessionMessages: () => [], getSessionAgentTurns: () => [], updateSession: vi.fn(),
    setError: vi.fn(), setRetryError: vi.fn(),
  });
  beforeEach(() => vi.clearAllMocks());

  it.each([
    ['a workflow child', child, 'This is a workflow step. Send messages in the host chat.'],
    ['a subagent session', subagent, 'Workflows cannot start from a subagent session.'],
  ])('launchWorkflowPrompt refuses %s before any request', async (_label, session, message) => {
    const deps = workflowDeps();
    await expect(launchWorkflowPrompt({ session, ...deps })).resolves.toBe(false);
    expect(deps.setError).toHaveBeenCalledWith(message);
    expect(startArchitectureRunMock).not.toHaveBeenCalled();
    expect(startGoalGuardAgentFlowRunMock).not.toHaveBeenCalled();
    expect(apiPatchMock).not.toHaveBeenCalled();
    expect(deps.addMessage).not.toHaveBeenCalled();
  });

  it('launchSingleChatPrompt refuses a workflow child before any send', async () => {
    const deps = { setError: vi.fn(), addMessage: vi.fn(), clearToolActivities: vi.fn(), setStreaming: vi.fn() };
    await expect(launchSingleChatPrompt({
      session: child, content: 'x', personaId: 'default', projectPath: '', isStreaming: false, hasActiveLoop: false,
      setAwaitingFirstChunk: vi.fn(), updateSession: vi.fn(), ...deps,
    })).resolves.toBe(false);
    expect(deps.setError).toHaveBeenCalledWith('This is a workflow step. Send messages in the host chat.');
    expect(deps.addMessage).not.toHaveBeenCalled();
    expect(deps.clearToolActivities).not.toHaveBeenCalled();
  });
});
