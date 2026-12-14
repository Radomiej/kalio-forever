import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChatGateway } from '../chat.gateway';
import type { ToolDispatchService } from '../tool-dispatch.service';
import type { SessionPipelineService } from '../session-pipeline.service';
import type { SessionsService } from '../sessions.service';
import type { RAAppHITLService, SavedApproval } from '../../raapp/raapp-hitl.service';
import type { AgentBudgetApprovalRequest, AgentFlowRunSnapshot, ChatSession, ToolConfirmationRequest } from '@kalio/types';
import type { AgentFlowRuntimePort } from '../../agent-flow/agent-flow-runtime.port';
import { CLI_AGENT_SESSION_RUNTIME } from '../../cli-agent/cli-agent-session-runtime.port';
import type { CLIAgentSessionRuntimePort } from '../../cli-agent/cli-agent-session-runtime.port';
import { SessionEventsService } from '../session-events.service';
import type { EventEmitter } from 'node:events';
import type { AgentBudgetApprovalService } from '../agent-budget-approval.service';
import type { ModuleRef } from '@nestjs/core';
import { ARCHITECTURE_RUNTIME_STOP, type ArchitectureRuntimeStopPort } from '../architecture-runtime-stop.port';
import { SUBAGENT_RUNTIME } from '../../tool/subagent-runtime.port';
import { SessionRuntimeStopService } from '../session-runtime-stop.service';
import type { ChatService } from '../chat.service';
import type { EmitFn } from '../interfaces/stream-context.interface';

type GatewayArgs = ConstructorParameters<typeof ChatGateway>;
type GatewayTestArgs = [GatewayArgs[0], GatewayArgs[1], GatewayArgs[2], GatewayArgs[3], GatewayArgs[4], GatewayArgs[5],
  GatewayArgs[6]?, GatewayArgs[7]?, ArchitectureRuntimeStopPort?, GatewayArgs[8]?, GatewayArgs[9]?, GatewayArgs[10]?, GatewayArgs[11]?];

function makeGateway(...args: GatewayTestArgs) {
  const pipeline = args[1];
  Object.assign(args[3], { claimTreeStop: vi.fn(() => ({ release: vi.fn() })) });
  Object.assign(pipeline, { assertStopLeasesAvailable: () => undefined, acquireStopLease: (id: string, owners: Promise<void>) => ({
    ready: pipeline.stopAndDrain(id).then(async () => { await owners; return { errors: [] }; },
      async error => { await owners; return { errors: [error] }; }),
    completion: Promise.resolve(), release: () => undefined,
  }) });
  const stop = new SessionRuntimeStopService(args[3], pipeline, args[6], args[7], args[8], args[10], args[9]);
  return new ChatGateway(args[0], pipeline, args[2], args[3], args[4], args[5], args[6], args[7],
    args[9], args[10], args[11], args[12], stop);
}

type ConfirmHandler = (client: never, payload: { requestId: string; sessionId: string; message?: string }) => void;
type SessionCreatedHandler = (event: { session: ChatSession }) => void;
type SessionUpdatedHandler = (event: { session: ChatSession }) => void;

describe('ChatGateway', () => {
  let gateway: ChatGateway;
  let toolDispatch: ToolDispatchService;
  let pipeline: SessionPipelineService;
  let sessions: SessionsService;
  let raappHITL: RAAppHITLService;
  let agentFlowRuntime: AgentFlowRuntimePort;
  let cliAgentSessionRuntime: CLIAgentSessionRuntimePort;
  let sessionEvents: SessionEventsService;
  let agentBudgetApprovals: AgentBudgetApprovalService;
  let architectureRuntimeStop: ArchitectureRuntimeStopPort;
  let moduleRef: ModuleRef;
  let stopSubagents: ReturnType<typeof vi.fn>;
  let client: { id: string; emit: ReturnType<typeof vi.fn> };
  let observer: { id: string; emit: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    toolDispatch = {
      resolveConfirmation: vi.fn(),
      cancelConfirmation: vi.fn(),
      getPendingConfirmations: vi.fn().mockReturnValue([]),
    } as unknown as ToolDispatchService;

    pipeline = {
      submit: vi.fn().mockResolvedValue(undefined),
      resumeQueuedSession: vi.fn().mockResolvedValue(undefined),
      stop: vi.fn(),
      stopAndDrain: vi.fn().mockResolvedValue(undefined),
      abortAll: vi.fn(),
      getSessionStatus: vi.fn().mockReturnValue({ sessionId: 'session-1', active: false, queueLength: 0 }),
      getSessionStatusWithRun: vi.fn().mockResolvedValue({ sessionId: 'session-1', active: false, queueLength: 0 }),
    } as unknown as SessionPipelineService;

    sessions = {
      listChildren: vi.fn().mockResolvedValue([]),
      get: vi.fn().mockResolvedValue({
        id: 'child-session',
        personaId: 'default',
        title: 'Child',
        createdAt: 1,
        updatedAt: 1,
      }),
    } as unknown as SessionsService;

    raappHITL = {
      executeApproved: vi.fn(),
      cancelApprovals: vi.fn(),
      getPendingForSession: vi.fn(),
    } as unknown as RAAppHITLService;

    agentFlowRuntime = {
      findAll: vi.fn().mockResolvedValue([]),
      stop: vi.fn().mockResolvedValue(null),
      run: vi.fn(),
    } as unknown as AgentFlowRuntimePort;

    cliAgentSessionRuntime = {
      stopSession: vi.fn().mockResolvedValue({
        childSessionId: 'cli-child-1',
        parentSessionId: 'session-1',
        agentId: 'codex',
        workdir: 'C:/repo',
        status: 'stopped',
        lastPrompt: 'task',
        updatedAt: Date.now(),
      }),
    } as unknown as CLIAgentSessionRuntimePort;

    sessionEvents = {
      onSessionCreated: vi.fn().mockReturnValue(() => undefined),
      onRuntimeEvent: vi.fn().mockReturnValue(vi.fn()), onSessionUpdated: vi.fn().mockReturnValue(() => undefined),
      emitSessionCreated: vi.fn(),
      emitSessionUpdated: vi.fn(),
      emitRuntimeEvent: vi.fn(),
    } as unknown as SessionEventsService;
    agentBudgetApprovals = {
      getPendingApprovals: vi.fn().mockReturnValue([]),
      isSyntheticPendingApproval: vi.fn().mockReturnValue(false),
      resolveApproval: vi.fn().mockReturnValue('resolved'),
    } as unknown as AgentBudgetApprovalService;
    architectureRuntimeStop = {
      stopRunsForSessions: vi.fn().mockResolvedValue([]),
    };
    stopSubagents = vi.fn().mockResolvedValue(undefined);
    moduleRef = {
      get: vi.fn((token: symbol) => token === SUBAGENT_RUNTIME
        ? { stopAndDrainSessions: stopSubagents }
        : token === ARCHITECTURE_RUNTIME_STOP ? architectureRuntimeStop : undefined),
    } as unknown as ModuleRef;

    client = {
      id: 'socket-1',
      emit: vi.fn(),
    };
    observer = {
      id: 'socket-2',
      emit: vi.fn(),
    };

    gateway = makeGateway(
      toolDispatch,
      pipeline,
      raappHITL,
      sessions,
      sessionEvents,
      agentBudgetApprovals,
      agentFlowRuntime,
      cliAgentSessionRuntime,
      architectureRuntimeStop,
      moduleRef,
    );
    gateway.handleConnection(client as never);
    gateway.handleConnection(observer as never);
    (gateway as unknown as { socketSessions: Map<string, Set<string>> }).socketSessions
      .get(client.id)
      ?.add('session-1');
  });

  function createdHandler(): SessionCreatedHandler {
    return vi.mocked(sessionEvents.onSessionCreated).mock.calls[0]?.[0] as SessionCreatedHandler;
  }

  function updatedHandler(): SessionUpdatedHandler {
    return vi.mocked(sessionEvents.onSessionUpdated).mock.calls[0]?.[0] as SessionUpdatedHandler;
  }

  function sessionFixture(overrides: Partial<ChatSession>): ChatSession {
    return {
      id: 'session-fixture',
      personaId: 'default',
      title: 'Session fixture',
      createdAt: 1,
      updatedAt: 1,
      ...overrides,
    };
  }

  async function flushLifecycleBroadcast(): Promise<void> {
    await (gateway as unknown as { sessionLifecycleBroadcastQueue?: Promise<void> }).sessionLifecycleBroadcastQueue;
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  }

  it.each(['destroy', 'disconnect'] as const)('does not deliver an in-flight runtime event after %s', async (boundary) => {
    gateway.onModuleDestroy();
    const bus = new SessionEventsService();
    gateway = makeGateway(toolDispatch, pipeline, raappHITL, sessions, bus, agentBudgetApprovals);
    gateway.handleConnection(observer as never);
    const host = sessionFixture({ id: 'session-1' });
    const child = sessionFixture({ id: 'held-child', parentSessionId: host.id });
    await gateway.handleSessionIdentify(observer as never, { sessionId: host.id });
    observer.emit.mockClear();
    let release!: () => void;
    let entered!: () => void;
    const lookupStarted = new Promise<void>((resolve) => { entered = resolve; });
    const held = new Promise<void>((resolve) => { release = resolve; });
    vi.mocked(sessions.get).mockImplementation(async (id) => {
      if (id === child.id) { entered(); await held; return child; }
      if (id === host.id) return host;
      throw new Error('unknown session');
    });
    const request: ToolConfirmationRequest = { sessionId: child.id, requestId: 'held-request',
      toolCallId: 'held-call', toolName: 'fs_write', args: { path: 'index.html' }, timeoutMs: 0 };
    bus.emitRuntimeEvent('tool:confirmation_required', request);
    await lookupStarted;
    if (boundary === 'destroy') gateway.onModuleDestroy();
    else gateway.handleDisconnect(observer as never);
    const replacement = makeGateway(toolDispatch, pipeline, raappHITL, sessions, bus, agentBudgetApprovals);
    const nextClient = { id: 'replacement-socket', emit: vi.fn() };
    replacement.handleConnection(nextClient as never);
    await replacement.handleSessionIdentify(nextClient as never, { sessionId: host.id });
    nextClient.emit.mockClear();
    release();
    await flushLifecycleBroadcast();
    expect(observer.emit).not.toHaveBeenCalledWith('tool:confirmation_required', request);
    expect(nextClient.emit).not.toHaveBeenCalledWith('tool:confirmation_required', request);
    if (boundary === 'disconnect') gateway.onModuleDestroy();
    expect((bus as unknown as { emitter: EventEmitter }).emitter.listenerCount('runtime')).toBe(1);
    bus.emitRuntimeEvent('tool:confirmation_required', request);
    await (replacement as unknown as { sessionLifecycleBroadcastQueue: Promise<void> }).sessionLifecycleBroadcastQueue;
    expect(nextClient.emit).toHaveBeenCalledExactlyOnceWith('tool:confirmation_required', request);
    replacement.onModuleDestroy();
  });

  it('shares lifecycle/runtime FIFO for a newly created child without granting child ownership', async () => {
    const host = sessionFixture({ id: 'session-1' });
    const child = sessionFixture({ id: 'new-child', parentSessionId: host.id });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    await gateway.handleSessionIdentify(observer as never, { sessionId: host.id });
    observer.emit.mockClear();
    vi.mocked(sessions.get).mockImplementation(async (id) => {
      if (id === host.id) { await gate; return host; }
      if (id === child.id) return child;
      throw new Error('unknown session');
    });
    createdHandler()({ session: child });
    const publish = vi.mocked(sessionEvents.onRuntimeEvent).mock.calls[0][0];
    const request: ToolConfirmationRequest = { sessionId: child.id, requestId: 'req-new', toolCallId: 'call-new',
      toolName: 'fs_write', args: { path: 'index.html' }, timeoutMs: 0 };
    publish('tool:confirmation_required', request);
    publish('tool:confirmation_invalidated', { sessionId: child.id, requestId: request.requestId, reason: 'cancelled' });
    await Promise.resolve();
    expect(observer.emit).not.toHaveBeenCalled();
    release();
    await flushLifecycleBroadcast();
    expect(observer.emit.mock.calls.map(([event]) => event)).toEqual([
      'session:created', 'tool:confirmation_required', 'tool:confirmation_invalidated',
    ]);
    expect(client.emit).not.toHaveBeenCalledWith('tool:confirmation_required', request);
    const owned = (gateway as unknown as { socketSessions: Map<string, Set<string>> }).socketSessions;
    expect(owned.get(observer.id)?.has(child.id)).toBe(false);
    expect(vi.mocked(sessionEvents.onRuntimeEvent)).toHaveBeenCalledOnce();
    gateway.onModuleDestroy();
    const off = vi.mocked(sessionEvents.onRuntimeEvent).mock.results[0].value;
    // The real bus unsubscribe is separately exercised; this seam proves teardown invokes it.
    expect(off).toHaveBeenCalledOnce();
  });

  it('broadcasts child-session stream events to sockets that identified that child session', async () => {
    await gateway.handleSessionIdentify(observer as never, { sessionId: 'child-session' });
    (pipeline.submit as ReturnType<typeof vi.fn>).mockImplementation(async (_payload, emit) => {
      emit('chat:chunk', {
        sessionId: 'child-session',
        messageId: 'msg-child-1',
        delta: 'child says hello',
        done: false,
      });
    });

    await gateway.handleChatSend(client as never, {
      sessionId: 'session-1',
      content: 'delegate this task',
      personaId: 'default',
    });

    expect(client.emit).toHaveBeenCalledWith('chat:chunk', expect.objectContaining({ sessionId: 'child-session' }));
    expect(observer.emit).toHaveBeenCalledWith('chat:chunk', expect.objectContaining({ sessionId: 'child-session' }));
  });

  it('T-17: rejects chat:send to a workflow child before the pipeline and replies only to the sender', async () => {
    await gateway.handleSessionIdentify(observer as never, { sessionId: 'arch-r-frontend_2' });
    (sessions.get as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ id: 'arch-r-frontend_2', personaId: 'lab-frontend', title: 'Frontend', createdAt: 1, updatedAt: 1,
      runtimeContext: { runtimeKind: 'agent-flow-branch', architectureContext: { architectureRunId: 'r', schemaId: 'lab_a11y' } } });

    await gateway.handleChatSend(client as never, { sessionId: 'arch-r-frontend_2', content: 'follow-up', personaId: 'default' });

    expect(pipeline.submit).not.toHaveBeenCalled();
    expect(client.emit).toHaveBeenCalledWith('chat:error', expect.objectContaining({ sessionId: 'arch-r-frontend_2', code: 'QUEUE_DROPPED', hadContent: false }));
    expect(observer.emit).not.toHaveBeenCalledWith('chat:error', expect.anything());
  });

  it('T-17: a subagent session with inherited workflow fields still reaches the pipeline', async () => {
    (sessions.get as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ id: 'sub-1', personaId: 'default', title: 'Sub', createdAt: 1, updatedAt: 1,
      runtimeContext: { runtimeKind: 'subagent', architectureContext: { architectureRunId: 'r', sessionSurface: 'conversation-branch' } } });

    await gateway.handleChatSend(client as never, { sessionId: 'sub-1', content: 'hi', personaId: 'default' });

    expect(pipeline.submit).toHaveBeenCalledTimes(1);
  });

  it('broadcasts external MCP confirmation requests to sockets subscribed to the session', async () => {
    await gateway.handleSessionIdentify(observer as never, { sessionId: 'session-1' });
    const request = {
      requestId: 'approval-1',
      toolCallId: 'mcp-call-1',
      sessionId: 'session-1',
      toolName: 'fs_write',
      args: { path: 'new-file.txt', content: 'safe test' },
      timeoutMs: 0,
    } as ToolConfirmationRequest;

    gateway.emitSessionEvent('session-1', 'tool:confirmation_required', request);

    expect(observer.emit).toHaveBeenCalledWith('tool:confirmation_required', request);
    expect(client.emit).not.toHaveBeenCalledWith('tool:confirmation_required', request);
    expect(sessionEvents.emitRuntimeEvent).not.toHaveBeenCalled();
  });

  it('REGRESSION: allows the initiator to stop a child session after child events were streamed to that socket', async () => {
    (pipeline.submit as ReturnType<typeof vi.fn>).mockImplementation(async (_payload, emit) => {
      emit('chat:chunk', {
        sessionId: 'child-session',
        messageId: 'msg-child-1',
        delta: 'child says hello',
        done: false,
      });
    });

    await gateway.handleChatSend(client as never, {
      sessionId: 'session-1',
      content: 'delegate this task',
      personaId: 'default',
    });

    await gateway.handleChatStop(client as never, { sessionId: 'child-session' });

    expect((pipeline.stopAndDrain as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith('child-session');
  });

  it('REGRESSION: chat:stop drains the root and descendant sessions before reporting terminal status', async () => {
    (sessions.listChildren as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([{ id: 'child-session' }])
      .mockResolvedValueOnce([]);

    await gateway.handleChatStop(client as never, { sessionId: 'session-1' });

    expect(pipeline.stopAndDrain).toHaveBeenCalledWith('session-1');
    expect(pipeline.stopAndDrain).toHaveBeenCalledWith('child-session');
    expect(pipeline.stop).not.toHaveBeenCalled();
    expect(client.emit).toHaveBeenCalledWith(
      'session:runtime_snapshot',
      expect.objectContaining({
        sessionId: 'session-1',
        active: false,
      }),
    );
  });

  it('REGRESSION: pipeline cancellation starts while architecture drain is pending', async () => {
    let releaseArchitecture!: () => void;
    let enterArchitecture!: () => void;
    const entered = new Promise<void>((resolve) => { enterArchitecture = resolve; });
    const drain = new Promise<readonly string[]>((resolve) => {
      releaseArchitecture = () => resolve(['architecture-run']);
    });
    vi.mocked(architectureRuntimeStop.stopRunsForSessions).mockImplementation(() => {
      enterArchitecture();
      return drain;
    });
    const stopping = gateway.handleChatStop(client as never, { sessionId: 'session-1' });
    try {
      await entered;
      await expect.poll(() => vi.mocked(pipeline.stopAndDrain).mock.calls.length, { timeout: 200 }).toBeGreaterThan(0);
      await expect.poll(() => stopSubagents.mock.calls.length, { timeout: 200 }).toBe(1);
      expect(stopSubagents).toHaveBeenCalledWith(['session-1']);
    } finally {
      releaseArchitecture();
      await stopping;
    }
  });

  it('REGRESSION: chat:stop emits authoritative snapshots only after slow turn drain settles', async () => {
    let resolveDrain!: () => void;
    let entered!: () => void;
    const draining = new Promise<void>((resolve) => { entered = resolve; });
    vi.mocked(pipeline.stopAndDrain).mockImplementation(() => {
      entered();
      return new Promise<void>((resolve) => { resolveDrain = resolve; });
    });
    (pipeline.getSessionStatusWithRun as ReturnType<typeof vi.fn>).mockResolvedValue({
      sessionId: 'session-1',
      active: true,
      turnId: 'turn-1',
      queueLength: 1,
      run: {
        id: 'run-1',
        sessionId: 'session-1',
        turnId: 'turn-1',
        phase: 'llm_streaming',
        status: 'active',
        retryCount: 0,
        safeResume: true,
        startedAt: 1,
        updatedAt: 2,
        lastHeartbeatAt: 2,
      },
    });

    const stopPromise = gateway.handleChatStop(client as never, { sessionId: 'session-1' });
    await draining;

    expect(client.emit).not.toHaveBeenCalledWith('session:runtime_snapshot', expect.anything());
    expect(pipeline.getSessionStatusWithRun).not.toHaveBeenCalled();
    vi.mocked(pipeline.getSessionStatusWithRun).mockResolvedValue({
      sessionId: 'session-1', active: false, queueLength: 0,
      run: {
        id: 'run-1', sessionId: 'session-1', turnId: 'turn-1', phase: 'interrupted', status: 'interrupted',
        errorCode: 'INTERRUPTED', retryCount: 0, safeResume: false, startedAt: 1, updatedAt: 3, lastHeartbeatAt: 3,
      },
    });
    resolveDrain();
    await stopPromise;

    expect(client.emit).toHaveBeenCalledWith(
      'session:runtime_snapshot',
      expect.objectContaining({
        sessionId: 'session-1',
        active: false,
        queueLength: 0,
        run: expect.objectContaining({
          phase: 'interrupted',
          status: 'interrupted',
          errorCode: 'INTERRUPTED',
        }),
      }),
    );

    expect(client.emit.mock.calls.filter(([event]) => event === 'session:runtime_snapshot')).toHaveLength(1);
  });

  it('starts descendant cleanup while the root drain is blocked and waits for both before projecting', async () => {
    vi.mocked(sessions.listChildren).mockImplementation(async (id) => id === 'session-1' ? [sessionFixture({ id: 'child-session' })] : []);
    let childStarted!: () => void;
    const child = new Promise<void>((resolve) => { childStarted = resolve; });
    let releaseRoot!: () => void;
    vi.mocked(pipeline.stopAndDrain).mockImplementation(async (id) => {
      if (id === 'child-session') { childStarted(); return; }
      await new Promise<void>((resolve) => { releaseRoot = resolve; });
    });
    const stopping = gateway.handleChatStop(client as never, { sessionId: 'session-1' });
    await child;
    expect(architectureRuntimeStop.stopRunsForSessions).toHaveBeenCalled();
    expect(pipeline.stopAndDrain).toHaveBeenCalledWith('session-1');
    expect(client.emit).not.toHaveBeenCalledWith('session:runtime_snapshot', expect.anything());
    releaseRoot();
    await stopping;
  });

  it('does not fabricate interrupted state if durable pending state still exists after drain', async () => {
    vi.mocked(pipeline.getSessionStatusWithRun).mockResolvedValue({
      sessionId: 'session-1', active: false, queueLength: 0,
      run: { id: 'waiting', sessionId: 'session-1', turnId: 'turn-1', phase: 'tool_pending', status: 'waiting_for_human',
        retryCount: 0, safeResume: false, startedAt: 1, updatedAt: 2, lastHeartbeatAt: 2 },
    });
    await gateway.handleChatStop(client as never, { sessionId: 'session-1' });
    const snapshots = client.emit.mock.calls.filter(([event]) => event === 'session:runtime_snapshot');
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0][1]).toMatchObject({ run: { status: 'waiting_for_human', phase: 'tool_pending' } });
  });

  it('REGRESSION: chat:stop stops active architecture runs for the root and descendant session tree', async () => {
    (sessions.listChildren as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([{ id: 'arch-run-root' }])
      .mockResolvedValueOnce([{ id: 'arch-run-analyst' }])
      .mockResolvedValueOnce([]);

    await gateway.handleChatStop(client as never, { sessionId: 'session-1' });

    expect(architectureRuntimeStop.stopRunsForSessions).toHaveBeenCalledWith([
      'session-1',
      'arch-run-root',
      'arch-run-analyst',
    ]);
  });

  it('REGRESSION: chat:stop broadcasts terminal runtime snapshots to session subscribers', async () => {
    await gateway.handleSessionIdentify(observer as never, { sessionId: 'session-1' });
    vi.mocked(observer.emit).mockClear();

    await gateway.handleChatStop(client as never, { sessionId: 'session-1' });

    expect(observer.emit).toHaveBeenCalledWith(
      'session:runtime_snapshot',
      expect.objectContaining({
        sessionId: 'session-1',
        active: false,
      }),
    );
  });

  it('uses one collected session tree during chat:stop instead of rebuilding descendants per snapshot', async () => {
    (sessions.listChildren as ReturnType<typeof vi.fn>)
      .mockImplementation(async (sessionId: string) => (
        sessionId === 'session-1' ? [{ id: 'child-session' }] : []
      ));
    (pipeline.getSessionStatusWithRun as ReturnType<typeof vi.fn>).mockImplementation(async (sessionId: string) => ({
      sessionId,
      active: false,
      queueLength: 0,
    }));

    await gateway.handleChatStop(client as never, { sessionId: 'session-1' });

    expect(sessions.listChildren).toHaveBeenCalledTimes(2);
    expect(pipeline.getSessionStatusWithRun).toHaveBeenCalledTimes(2);
  });

  it('does not delegate chat:stop to CLI runtime for non-cli-agent sessions', async () => {
    vi.mocked(sessions.get).mockResolvedValue({
      id: 'session-1',
      personaId: 'default',
      title: 'Parent chat',
      createdAt: 1,
      updatedAt: 1,
    });

    await gateway.handleChatStop(client as never, { sessionId: 'session-1' });

    expect(cliAgentSessionRuntime.stopSession).not.toHaveBeenCalled();
  });

  it('forwards terminal tool:result from cli stopSession emit to the initiating socket', async () => {
    vi.mocked(sessions.get).mockResolvedValue({
      id: 'cli-child-1',
      personaId: 'default',
      title: 'codex CLI',
      kind: 'cli-agent',
      parentSessionId: 'session-1',
      parentToolCallId: 'call-cli-1',
      createdAt: 1,
      updatedAt: 1,
    });
    vi.mocked(cliAgentSessionRuntime.stopSession).mockImplementation(async (_parent, _child, emit) => {
      emit?.('tool:result', {
        callId: 'call-cli-1',
        toolName: 'run_cli_agent',
        sessionId: 'cli-child-1',
        status: 'cancelled',
      });
      emit?.('agent:done', { sessionId: 'cli-child-1', turnId: 'cli-turn-call-cli-1' });
      return {
        childSessionId: 'cli-child-1',
        parentSessionId: 'session-1',
        agentId: 'codex',
        workdir: 'C:/repo',
        status: 'stopped',
        lastPrompt: 'task',
        updatedAt: Date.now(),
      };
    });
    (gateway as unknown as { socketSessions: Map<string, Set<string>> }).socketSessions
      .get(client.id)
      ?.add('cli-child-1');

    await gateway.handleChatStop(client as never, { sessionId: 'cli-child-1' });

    expect(client.emit).toHaveBeenCalledWith(
      'tool:result',
      expect.objectContaining({
        sessionId: 'cli-child-1',
        status: 'cancelled',
      }),
    );
    expect(client.emit).toHaveBeenCalledWith(
      'agent:done',
      expect.objectContaining({ sessionId: 'cli-child-1' }),
    );
    expect(client.emit.mock.calls.filter(([event]) => event === 'tool:result').length).toBe(1);
    expect(client.emit.mock.calls.filter(([event]) => event === 'agent:done').length).toBe(1);
  });

  it('delegates chat:stop on cli-agent child sessions to CLIAgentSessionRuntimeService', async () => {
    vi.mocked(sessions.get).mockResolvedValue({
      id: 'cli-child-1',
      personaId: 'default',
      title: 'codex CLI',
      kind: 'cli-agent',
      parentSessionId: 'session-1',
      parentToolCallId: 'call-cli-1',
      createdAt: 1,
      updatedAt: 1,
    });
    (gateway as unknown as { socketSessions: Map<string, Set<string>> }).socketSessions
      .get(client.id)
      ?.add('cli-child-1');

    await gateway.handleChatStop(client as never, { sessionId: 'cli-child-1' });

    expect(cliAgentSessionRuntime.stopSession).toHaveBeenCalledWith(
      'session-1',
      'cli-child-1',
      expect.any(Function),
    );
    expect((pipeline.stopAndDrain as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith('cli-child-1');
  });

  it('falls back to ModuleRef for CLI runtime lookup when the constructor token is absent', async () => {
    const moduleRef = {
      get: vi.fn().mockImplementation((token: unknown) => {
        if (token === CLI_AGENT_SESSION_RUNTIME) {
          return cliAgentSessionRuntime;
        }
        return undefined;
      }),
    } as unknown as ModuleRef;
    gateway = makeGateway(
      toolDispatch,
      pipeline,
      raappHITL,
      sessions,
      sessionEvents,
      agentBudgetApprovals,
      agentFlowRuntime,
      undefined,
      undefined,
      moduleRef,
    );
    gateway.handleConnection(client as never);
    (gateway as unknown as { socketSessions: Map<string, Set<string>> }).socketSessions
      .get(client.id)
      ?.add('session-1');
      (gateway as unknown as { socketSessions: Map<string, Set<string>> }).socketSessions
      .get(client.id)
      ?.add('cli-child-1');
    vi.mocked(sessions.get).mockResolvedValue({
      id: 'cli-child-1',
      personaId: 'default',
      title: 'codex CLI',
      kind: 'cli-agent',
      parentSessionId: 'session-1',
      parentToolCallId: 'call-cli-1',
      createdAt: 1,
      updatedAt: 1,
    });

    await gateway.handleChatStop(client as never, { sessionId: 'cli-child-1' });

    expect(moduleRef.get).toHaveBeenCalledWith(CLI_AGENT_SESSION_RUNTIME, { strict: false });
    expect(cliAgentSessionRuntime.stopSession).toHaveBeenCalledWith(
      'session-1',
      'cli-child-1',
      expect.any(Function),
    );
  });

  it('REGRESSION: child-session stream events do not grant tool confirmation rights to the initiator', async () => {
    (pipeline.submit as ReturnType<typeof vi.fn>).mockImplementation(async (_payload, emit) => {
      emit('chat:chunk', {
        sessionId: 'child-session',
        messageId: 'msg-child-1',
        delta: 'child says hello',
        done: false,
      });
    });

    await gateway.handleChatSend(client as never, {
      sessionId: 'session-1',
      content: 'delegate this task',
      personaId: 'default',
    });

    const handleToolConfirm = (gateway as unknown as { handleToolConfirm: ConfirmHandler }).handleToolConfirm.bind(gateway);
    handleToolConfirm(client as never, { requestId: 'req-child', sessionId: 'child-session' });

    expect(toolDispatch.resolveConfirmation).not.toHaveBeenCalled();
  });

  it('REGRESSION: child-session stream events do not grant budget approval rights to the initiator', async () => {
    (pipeline.submit as ReturnType<typeof vi.fn>).mockImplementation(async (_payload, emit) => {
      emit('chat:chunk', {
        sessionId: 'child-session',
        messageId: 'msg-child-1',
        delta: 'child says hello',
        done: false,
      });
    });

    await gateway.handleChatSend(client as never, {
      sessionId: 'session-1',
      content: 'delegate this task',
      personaId: 'default',
    });

    gateway.handleAgentBudgetApprove(client as never, {
      requestId: 'budget-child-stream',
      sessionId: 'child-session',
      decision: 'allow_ten',
    });

    expect(agentBudgetApprovals.resolveApproval).not.toHaveBeenCalled();
  });

  it('REGRESSION: child HITL events grant immediate confirm rights to the initiating socket', async () => {
    const pending: ToolConfirmationRequest = {
      requestId: 'req-child-live',
      toolCallId: 'call-child-live',
      sessionId: 'child-session',
      toolName: 'terminal_spawn',
      args: { command: 'npm run build' },
      timeoutMs: 0,
    };
    (pipeline.submit as ReturnType<typeof vi.fn>).mockImplementation(async (_payload, emit) => {
      emit('tool:confirmation_required', pending);
    });

    await gateway.handleChatSend(client as never, {
      sessionId: 'session-1',
      content: 'delegate this task',
      personaId: 'default',
    });

    expect(client.emit.mock.calls).toContainEqual(['tool:confirmation_required', pending]);

    const handleToolConfirm = (gateway as unknown as { handleToolConfirm: ConfirmHandler }).handleToolConfirm.bind(gateway);
    handleToolConfirm(client as never, { requestId: 'req-child-live', sessionId: 'child-session' });

    expect(toolDispatch.resolveConfirmation).toHaveBeenCalledWith('req-child-live', 'child-session');
  });

  it('REGRESSION: child HITL events grant immediate cancel rights to the initiating socket', async () => {
    const pending: ToolConfirmationRequest = {
      requestId: 'req-child-cancel-live',
      toolCallId: 'call-child-cancel-live',
      sessionId: 'child-session',
      toolName: 'terminal_spawn',
      args: { command: 'npm run test' },
      timeoutMs: 0,
    };
    (pipeline.submit as ReturnType<typeof vi.fn>).mockImplementation(async (_payload, emit) => {
      emit('tool:confirmation_required', pending);
    });

    await gateway.handleChatSend(client as never, {
      sessionId: 'session-1',
      content: 'delegate this task',
      personaId: 'default',
    });

    expect(client.emit.mock.calls).toContainEqual(['tool:confirmation_required', pending]);

    const handleToolCancel = (gateway as unknown as { handleToolCancel: ConfirmHandler }).handleToolCancel.bind(gateway);
    handleToolCancel(client as never, { requestId: 'req-child-cancel-live', sessionId: 'child-session' });

    expect(toolDispatch.cancelConfirmation).toHaveBeenCalledWith('req-child-cancel-live', 'child-session');
  });

  it('REGRESSION: child budget approval events grant immediate approval rights to the initiating socket', async () => {
    const pending: AgentBudgetApprovalRequest = {
      requestId: 'budget-child-live',
      sessionId: 'child-session',
      scope: 'chat',
      usedIterations: 60,
      currentLimit: 60,
      suggestedNextLimit: 70,
      requestedBy: 'subagent',
    };
    vi.mocked(agentBudgetApprovals.getPendingApprovals).mockReturnValue([pending]);
    (pipeline.submit as ReturnType<typeof vi.fn>).mockImplementation(async (_payload, emit) => {
      emit('agent:budget_required', pending);
    });

    await gateway.handleChatSend(client as never, {
      sessionId: 'session-1',
      content: 'delegate this task',
      personaId: 'default',
    });

    expect(client.emit.mock.calls).toContainEqual(['agent:budget_required', pending]);

    gateway.handleAgentBudgetApprove(client as never, {
      requestId: 'budget-child-live',
      sessionId: 'child-session',
      decision: 'allow_ten',
    });

    expect(agentBudgetApprovals.resolveApproval).toHaveBeenCalledWith('budget-child-live', 'child-session', 'allow_ten');
  });

  it('REGRESSION: emitToInitiatorAndSessionSubscribers does not re-subscribe a disconnected socket', () => {
    gateway.handleDisconnect(client as never);

    const emitToInitiatorAndSessionSubscribers = (gateway as unknown as {
      emitToInitiatorAndSessionSubscribers: <K extends keyof import('@kalio/types').SocketEvents>(
        initiatorSocketId: string,
        fallbackSessionId: string,
        event: K,
        data: import('@kalio/types').SocketEvents[K],
      ) => void;
    }).emitToInitiatorAndSessionSubscribers.bind(gateway);

    emitToInitiatorAndSessionSubscribers('socket-1', 'session-1', 'chat:chunk', {
      sessionId: 'child-session',
      messageId: 'msg-child-1',
      delta: 'child says hello',
      done: false,
    });

    const socketSessions = (gateway as unknown as { socketSessions: Map<string, Set<string>> }).socketSessions;
    const sessionSubscribers = (gateway as unknown as { sessionSubscribers: Map<string, Set<string>> }).sessionSubscribers;

    expect(socketSessions.has('socket-1')).toBe(false);
    expect(sessionSubscribers.get('child-session')?.has('socket-1')).not.toBe(true);
  });

  it('REGRESSION: emits grandchild session lifecycle events to ancestor session subscribers', async () => {
    const host = sessionFixture({ id: 'host-session', title: 'Host' });
    const root = sessionFixture({ id: 'arch-run-root', title: 'Architecture root', parentSessionId: host.id });
    const branch = sessionFixture({
      id: 'arch-run-pragmatist',
      title: 'Architecture: Pragmatist',
      kind: 'subagent',
      parentSessionId: root.id,
    });
    vi.mocked(sessions.get).mockImplementation(async (sessionId: string) => {
      if (sessionId === host.id) return host;
      if (sessionId === root.id) return root;
      if (sessionId === branch.id) return branch;
      throw new Error(`Unknown session ${sessionId}`);
    });

    await gateway.handleSessionIdentify(client as never, { sessionId: host.id });
    client.emit.mockClear();

    createdHandler()({ session: root });
    createdHandler()({ session: branch });
    updatedHandler()({ session: { ...branch, title: 'Architecture: Pragmatist updated', updatedAt: 2 } });
    await flushLifecycleBroadcast();

    expect(client.emit).toHaveBeenCalledWith('session:created', expect.objectContaining({ id: root.id }));
    expect(client.emit).toHaveBeenCalledWith('session:created', expect.objectContaining({ id: branch.id }));
    expect(client.emit).toHaveBeenCalledWith('session:updated', expect.objectContaining({ id: branch.id }));
  });

  it('REGRESSION: preserves session lifecycle ordering for a grandchild branch when ancestor lookup is slow', async () => {
    const host = sessionFixture({ id: 'host-session', title: 'Host' });
    const root = sessionFixture({ id: 'arch-run-root', title: 'Architecture root', parentSessionId: host.id });
    const branch = sessionFixture({
      id: 'arch-run-pragmatist',
      title: 'Architecture: Pragmatist',
      kind: 'subagent',
      parentSessionId: root.id,
    });
    let rootLookupCount = 0;
    let releaseFirstRootLookup: (() => void) | undefined;
    vi.mocked(sessions.get).mockImplementation(async (sessionId: string) => {
      if (sessionId === root.id) {
        rootLookupCount += 1;
        if (rootLookupCount === 1) {
          await new Promise<void>((resolve) => {
            releaseFirstRootLookup = resolve;
          });
        }
        return root;
      }
      if (sessionId === host.id) return host;
      if (sessionId === branch.id) return branch;
      throw new Error(`Unknown session ${sessionId}`);
    });

    await gateway.handleSessionIdentify(client as never, { sessionId: host.id });
    client.emit.mockClear();

    createdHandler()({ session: branch });
    updatedHandler()({ session: { ...branch, title: 'Architecture: Pragmatist updated', updatedAt: 2 } });
    for (let attempt = 0; attempt < 10 && !releaseFirstRootLookup; attempt += 1) {
      await Promise.resolve();
    }
    expect(releaseFirstRootLookup).toBeTypeOf('function');
    releaseFirstRootLookup?.();
    await flushLifecycleBroadcast();

    const branchLifecycleEvents = client.emit.mock.calls
      .filter(([event, payload]) =>
        (event === 'session:created' || event === 'session:updated')
        && typeof payload === 'object'
        && payload !== null
        && (payload as ChatSession).id === branch.id)
      .map(([event]) => event);

    expect(branchLifecycleEvents).toEqual(['session:created', 'session:updated']);
  });

  it('REGRESSION: logs lifecycle queue recovery and keeps later events flowing', async () => {
    const host = sessionFixture({ id: 'host-session', title: 'Host' });
    const branch = sessionFixture({
      id: 'arch-run-pragmatist',
      title: 'Architecture: Pragmatist',
      kind: 'subagent',
      parentSessionId: host.id,
    });
    const logger = (gateway as unknown as { logger: { warn: ReturnType<typeof vi.fn> } }).logger;
    logger.warn = vi.fn();
    vi.mocked(sessions.get).mockImplementation(async (sessionId: string) => {
      if (sessionId === host.id) return host;
      if (sessionId === branch.id) return branch;
      throw new Error(`Unknown session ${sessionId}`);
    });

    await gateway.handleSessionIdentify(client as never, { sessionId: host.id });
    client.emit.mockClear();
    (gateway as unknown as { sessionLifecycleBroadcastQueue: Promise<void> }).sessionLifecycleBroadcastQueue =
      Promise.reject(new Error('transient ancestor lookup failure'));

    updatedHandler()({ session: { ...branch, title: 'Architecture: Pragmatist updated', updatedAt: 2 } });
    await flushLifecycleBroadcast();

    expect(logger.warn).toHaveBeenCalledWith(
      'Session lifecycle queue recovered after previous failure: transient ancestor lookup failure',
    );
    expect(client.emit).toHaveBeenCalledWith('session:updated', expect.objectContaining({ id: branch.id }));
  });

  it('REGRESSION: emits a lifecycle event once when a socket subscribes to both parent and child root', async () => {
    const host = sessionFixture({ id: 'host-session', title: 'Host' });
    const root = sessionFixture({ id: 'arch-run-root', title: 'Architecture root', parentSessionId: host.id });
    const branch = sessionFixture({
      id: 'arch-run-pragmatist',
      title: 'Architecture: Pragmatist',
      kind: 'subagent',
      parentSessionId: root.id,
    });
    vi.mocked(sessions.get).mockImplementation(async (sessionId: string) => {
      if (sessionId === host.id) return host;
      if (sessionId === root.id) return root;
      if (sessionId === branch.id) return branch;
      throw new Error(`Unknown session ${sessionId}`);
    });

    await gateway.handleSessionIdentify(client as never, { sessionId: host.id });
    await gateway.handleSessionIdentify(client as never, { sessionId: root.id });
    client.emit.mockClear();

    createdHandler()({ session: branch });
    updatedHandler()({ session: { ...branch, title: 'Architecture: Pragmatist updated', updatedAt: 2 } });
    await flushLifecycleBroadcast();

    expect(client.emit.mock.calls.filter(([event, payload]) => (
      event === 'session:created'
      && typeof payload === 'object'
      && payload !== null
      && (payload as ChatSession).id === branch.id
    ))).toHaveLength(1);
    expect(client.emit.mock.calls.filter(([event, payload]) => (
      event === 'session:updated'
      && typeof payload === 'object'
      && payload !== null
      && (payload as ChatSession).id === branch.id
    ))).toHaveLength(1);
  });

  it('REGRESSION: stopping a parent session also stops its child subagent sessions', async () => {
    (sessions.listChildren as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([{ id: 'child-session' }])
      .mockResolvedValueOnce([]);

    await gateway.handleChatStop(client as never, { sessionId: 'session-1' });

    expect((pipeline.stopAndDrain as ReturnType<typeof vi.fn>)).toHaveBeenNthCalledWith(1, 'session-1');
    expect((pipeline.stopAndDrain as ReturnType<typeof vi.fn>)).toHaveBeenNthCalledWith(2, 'child-session');
  });

  it('REGRESSION: stopping a parent session delegates descendant cli-agent children through the CLI runtime', async () => {
    (sessions.listChildren as ReturnType<typeof vi.fn>)
      .mockResolvedValueOnce([sessionFixture({ id: 'cli-child-1', kind: 'cli-agent', parentSessionId: 'session-1' })])
      .mockResolvedValueOnce([]);
    vi.mocked(sessions.get).mockImplementation(async (sessionId: string) => {
      if (sessionId === 'cli-child-1') {
        return {
          id: 'cli-child-1',
          personaId: 'default',
          title: 'codex CLI',
          kind: 'cli-agent',
          parentSessionId: 'session-1',
          parentToolCallId: 'call-cli-1',
          createdAt: 1,
          updatedAt: 1,
        };
      }

      return {
        id: 'session-1',
        personaId: 'default',
        title: 'Parent chat',
        createdAt: 1,
        updatedAt: 1,
      };
    });
    vi.mocked(cliAgentSessionRuntime.stopSession).mockImplementation(async (_parent, _child, emit) => {
      emit?.('tool:result', {
        callId: 'call-cli-1',
        toolName: 'run_cli_agent',
        sessionId: 'cli-child-1',
        status: 'cancelled',
      });
      emit?.('agent:done', { sessionId: 'cli-child-1', turnId: 'cli-turn-call-cli-1' });
      return {
        childSessionId: 'cli-child-1',
        parentSessionId: 'session-1',
        agentId: 'codex',
        workdir: 'C:/repo',
        status: 'stopped',
        lastPrompt: 'task',
        updatedAt: Date.now(),
      };
    });
    (gateway as unknown as { socketSessions: Map<string, Set<string>> }).socketSessions
      .get(client.id)
      ?.add('cli-child-1');

    await gateway.handleChatStop(client as never, { sessionId: 'session-1' });

    expect(cliAgentSessionRuntime.stopSession).toHaveBeenCalledWith(
      'session-1',
      'cli-child-1',
      expect.any(Function),
    );
    expect((pipeline.stopAndDrain as ReturnType<typeof vi.fn>)).toHaveBeenNthCalledWith(1, 'session-1');
    expect((pipeline.stopAndDrain as ReturnType<typeof vi.fn>)).toHaveBeenNthCalledWith(2, 'cli-child-1');
    expect(client.emit).toHaveBeenCalledWith(
      'tool:result',
      expect.objectContaining({
        sessionId: 'cli-child-1',
        status: 'cancelled',
      }),
    );
    expect(client.emit).toHaveBeenCalledWith(
      'agent:done',
      expect.objectContaining({ sessionId: 'cli-child-1' }),
    );
    expect(client.emit.mock.calls.filter(([event]) => event === 'tool:result').length).toBe(1);
    expect(client.emit.mock.calls.filter(([event]) => event === 'agent:done').length).toBe(1);
  });

  it('REGRESSION: allows subscriber-only stop on cli-agent child after child events were streamed', async () => {
    vi.mocked(sessions.get).mockResolvedValue({
      id: 'cli-child-1',
      personaId: 'default',
      title: 'codex CLI',
      kind: 'cli-agent',
      parentSessionId: 'session-1',
      parentToolCallId: 'call-cli-1',
      createdAt: 1,
      updatedAt: 1,
    });
    (pipeline.submit as ReturnType<typeof vi.fn>).mockImplementation(async (_payload, emit) => {
      emit('chat:chunk', {
        sessionId: 'cli-child-1',
        messageId: 'msg-cli-1',
        delta: 'cli child output',
        done: false,
      });
    });

    await gateway.handleChatSend(client as never, {
      sessionId: 'session-1',
      content: 'spawn cli child',
      personaId: 'default',
    });

    const socketSessions = (gateway as unknown as { socketSessions: Map<string, Set<string>> }).socketSessions;
    expect(socketSessions.get(client.id)?.has('cli-child-1')).toBe(false);

    await gateway.handleChatStop(client as never, { sessionId: 'cli-child-1' });

    expect(cliAgentSessionRuntime.stopSession).toHaveBeenCalledWith(
      'session-1',
      'cli-child-1',
      expect.any(Function),
    );
    expect((pipeline.stopAndDrain as ReturnType<typeof vi.fn>)).toHaveBeenCalledWith('cli-child-1');
  });

  it('REGRESSION: stopping a parent session cascades to active AgentFlow runs', async () => {
    const snapshot: AgentFlowRunSnapshot = {
      run: {
        id: 'flow-run-1',
        parentSessionId: 'session-1',
        childSessionId: 'arch-flow-run-1-root',
        openChatSessionId: 'arch-flow-run-1-root',
        flowDefinitionId: 'goal_guard_delivery_loop',
        status: 'running',
        startMode: 'durable',
        returnMode: 'summary',
        createdAt: 1,
        updatedAt: 2,
      },
      events: [],
    };
    (agentFlowRuntime.findAll as ReturnType<typeof vi.fn>).mockResolvedValue([snapshot]);

    await gateway.handleChatStop(client as never, { sessionId: 'session-1' });

    expect(agentFlowRuntime.stop).toHaveBeenCalledWith('flow-run-1');
  });

  it('REGRESSION: stopping AgentFlow runs uses scoped parent-session lookup instead of findAll', async () => {
    const snapshot: AgentFlowRunSnapshot = {
      run: {
        id: 'flow-run-1',
        parentSessionId: 'session-1',
        childSessionId: 'arch-flow-run-1-root',
        openChatSessionId: 'arch-flow-run-1-root',
        flowDefinitionId: 'goal_guard_delivery_loop',
        status: 'running',
        startMode: 'durable',
        returnMode: 'summary',
        createdAt: 1,
        updatedAt: 2,
      },
      events: [],
    };
    const findByParentSessionId = vi.fn().mockResolvedValueOnce([snapshot]);
    agentFlowRuntime = {
      ...agentFlowRuntime,
      findAll: vi.fn().mockResolvedValue([]),
      findByParentSessionId,
      stop: vi.fn().mockResolvedValue(null),
    } as unknown as AgentFlowRuntimePort;
    gateway = makeGateway(
      toolDispatch,
      pipeline,
      raappHITL,
      sessions,
      sessionEvents,
      agentBudgetApprovals,
      agentFlowRuntime,
      cliAgentSessionRuntime,
      undefined,
      moduleRef,
    );
    gateway.handleConnection(client as never);
    (gateway as unknown as { socketSessions: Map<string, Set<string>> }).socketSessions
      .get(client.id)
      ?.add('session-1');

    await gateway.handleChatStop(client as never, { sessionId: 'session-1' });

    expect(findByParentSessionId).toHaveBeenCalledWith('session-1');
    expect(agentFlowRuntime.findAll).not.toHaveBeenCalled();
    expect(agentFlowRuntime.stop).toHaveBeenCalledWith('flow-run-1');
  });

  it('REGRESSION: stopping an AgentFlow child session cascades to the matching AgentFlow run', async () => {
    const snapshot: AgentFlowRunSnapshot = {
      run: {
        id: 'flow-run-child',
        parentSessionId: 'parent-session',
        childSessionId: 'arch-flow-run-child-root',
        openChatSessionId: 'arch-flow-run-child-root',
        flowDefinitionId: 'goal_guard_delivery_loop',
        status: 'waiting_on_orchestrator',
        startMode: 'durable',
        returnMode: 'summary',
        createdAt: 1,
        updatedAt: 2,
      },
      events: [],
    };
    (agentFlowRuntime.findAll as ReturnType<typeof vi.fn>).mockResolvedValue([snapshot]);
    (gateway as unknown as { socketSessions: Map<string, Set<string>> }).socketSessions
      .get(client.id)
      ?.add('arch-flow-run-child-root');

    await gateway.handleChatStop(client as never, { sessionId: 'arch-flow-run-child-root' });

    expect(agentFlowRuntime.stop).toHaveBeenCalledWith('flow-run-child');
  });


  it('emits cancelled RA-App results with the original toolCallId and system metadata', async () => {
    const pending: SavedApproval[] = [
      {
        id: 'req-1',
        sessionId: 'session-1',
        toolCallId: 'tool-123',
        system: 'vfs_write',
        args: { path: 'out.txt' },
        displayLabel: 'Write file',
        status: 'pending',
        createdAt: new Date(),
      },
      {
        id: 'req-2',
        sessionId: 'session-1',
        toolCallId: 'tool-123',
        system: 'vfs_delete',
        args: { path: 'tmp.txt' },
        displayLabel: 'Delete file',
        status: 'pending',
        createdAt: new Date(),
      },
    ];

    (raappHITL.getPendingForSession as ReturnType<typeof vi.fn>).mockResolvedValue(pending);
    (raappHITL.cancelApprovals as ReturnType<typeof vi.fn>).mockResolvedValue({ toolCallId: 'tool-123' });

    await gateway.handleRaAppCancel(client as never, {
      requestIds: ['req-1', 'req-2'],
      sessionId: 'session-1',
    });

    expect(client.emit).toHaveBeenCalledWith('raapp:native_result', {
      toolCallId: 'tool-123',
      sessionId: 'session-1',
      results: [
        { id: 'req-1', system: 'vfs_write', status: 'cancelled' },
        { id: 'req-2', system: 'vfs_delete', status: 'cancelled' },
      ],
    });
  });

  describe('handleSessionIdentify', () => {
    it('adds session to existing socket set', async () => {
      await gateway.handleSessionIdentify(client as never, { sessionId: 'session-2' });
      const sessions = (gateway as unknown as { socketSessions: Map<string, Set<string>> }).socketSessions;
      expect(sessions.get(client.id)?.has('session-2')).toBe(true);
    });

    it('REGRESSION: creates Set and registers session when socket entry is missing', async () => {
      // Simulate edge case: socketSessions entry was removed (e.g. race with handleDisconnect)
      const sessions = (gateway as unknown as { socketSessions: Map<string, Set<string>> }).socketSessions;
      sessions.delete(client.id);

      // Must not silently fail — should create Set and register the session
      await gateway.handleSessionIdentify(client as never, { sessionId: 'session-reconnect' });

      const registered = sessions.get(client.id);
      expect(registered).toBeTruthy();
      expect(registered?.has('session-reconnect')).toBe(true);
    });

    it('REGRESSION: replays pending tool confirmations for the re-identified session', async () => {
      const pending: ToolConfirmationRequest = {
        requestId: 'req-1',
        toolCallId: 'call-1',
        sessionId: 'session-2',
        toolName: 'image_generate',
        args: { filename: 'coffee-hero.png' },
        timeoutMs: 600000,
      };
      (toolDispatch.getPendingConfirmations as ReturnType<typeof vi.fn>).mockReturnValue([pending]);

      await gateway.handleSessionIdentify(client as never, { sessionId: 'session-2' });

      expect(client.emit).toHaveBeenCalledWith('tool:confirmation_required', pending);
    });

    it('REGRESSION: replays a durable confirmation after the in-memory runtime is gone', async () => {
      const pending: ToolConfirmationRequest = {
        requestId: 'req-durable', toolCallId: 'call-durable', sessionId: 'session-2',
        toolName: 'fs_write', args: { path: 'report.md' }, timeoutMs: 0,
      };
      const hitlRequests = { listPendingToolConfirmations: vi.fn().mockResolvedValue([pending]) };
      gateway = makeGateway(
        toolDispatch, pipeline, raappHITL, sessions, sessionEvents, agentBudgetApprovals,
        agentFlowRuntime, cliAgentSessionRuntime, architectureRuntimeStop, moduleRef, undefined,
        hitlRequests,
      );
      gateway.handleConnection(client as never);

      await gateway.handleSessionIdentify(client as never, { sessionId: 'session-2' });

      expect(client.emit.mock.calls.filter(([event]) => event === 'tool:confirmation_required'))
        .toEqual([['tool:confirmation_required', pending]]);
      expect(client.emit).toHaveBeenCalledWith(
        'session:runtime_snapshot',
        expect.objectContaining({ pendingConfirmations: [pending] }),
      );
    });

    it('REGRESSION: replays active runtime status for the re-identified session', async () => {
      (pipeline.getSessionStatusWithRun as ReturnType<typeof vi.fn>).mockResolvedValue({
        sessionId: 'session-2',
        active: true,
        turnId: 'turn-live',
        queueLength: 2,
      });

      await gateway.handleSessionIdentify(client as never, { sessionId: 'session-2' });

      expect(client.emit).toHaveBeenCalledWith('session:status', {
        sessionId: 'session-2',
        active: true,
        turnId: 'turn-live',
        queueLength: 2,
      });
    });

    it('REGRESSION: emits a rebuildable runtime snapshot for a re-identified session', async () => {
      const pending: ToolConfirmationRequest = {
        requestId: 'req-1',
        toolCallId: 'call-1',
        sessionId: 'session-2',
        toolName: 'image_generate',
        args: { filename: 'coffee-hero.png' },
        timeoutMs: 600000,
      };
      (pipeline.getSessionStatusWithRun as ReturnType<typeof vi.fn>).mockResolvedValue({
        sessionId: 'session-2',
        active: true,
        turnId: 'turn-live',
        queueLength: 2,
      });
      (toolDispatch.getPendingConfirmations as ReturnType<typeof vi.fn>).mockReturnValue([pending]);

      await gateway.handleSessionIdentify(client as never, { sessionId: 'session-2' });

      expect(client.emit).toHaveBeenCalledWith(
        'session:runtime_snapshot',
        expect.objectContaining({
          sessionId: 'session-2',
          active: true,
          turnId: 'turn-live',
          queueLength: 2,
          pendingConfirmations: [pending],
          pendingBudgetApprovals: [],
          toolActivities: [
            expect.objectContaining({
              callId: 'call-1',
              sessionId: 'session-2',
              toolName: 'image_generate',
              status: 'pending_confirmation',
            }),
          ],
          childExecutions: [],
        }),
      );
    });

    it('re-identify uses one descendant traversal for status and snapshot replay', async () => {
      (sessions.listChildren as ReturnType<typeof vi.fn>).mockImplementation(async (sessionId: string) => (
        sessionId === 'session-1' ? [{ id: 'child-session' }] : []
      ));
      (pipeline.getSessionStatusWithRun as ReturnType<typeof vi.fn>).mockImplementation(async (sessionId: string) => ({
        sessionId,
        active: sessionId === 'session-1',
        queueLength: 0,
      }));

      await Promise.all([
        gateway.handleSessionIdentify(client as never, { sessionId: 'session-1' }),
        gateway.handleSessionIdentify(client as never, { sessionId: 'session-1' }),
      ]);

      expect(sessions.listChildren).toHaveBeenCalledTimes(2);
      expect(pipeline.getSessionStatusWithRun).toHaveBeenCalledTimes(2);
      await gateway.handleSessionIdentify(client as never, { sessionId: 'session-1' });
      expect(sessions.listChildren).toHaveBeenCalledTimes(4);
    });

    it('REGRESSION: re-identifying the root session replays descendant session metadata for hydration', async () => {
      const childSession = {
        id: 'child-session',
        personaId: 'default',
        title: 'Router',
        kind: 'subagent',
        parentSessionId: 'session-1',
        createdAt: 10,
        updatedAt: 11,
      };
      const grandchildSession = {
        id: 'grandchild-session',
        personaId: 'default',
        title: 'Analyst',
        kind: 'subagent',
        parentSessionId: 'child-session',
        createdAt: 12,
        updatedAt: 13,
      };
      (sessions.listChildren as ReturnType<typeof vi.fn>).mockImplementation(async (sessionId: string) => {
        if (sessionId === 'session-1') {
          return [childSession];
        }
        if (sessionId === 'child-session') {
          return [grandchildSession];
        }
        return [];
      });

      await gateway.handleSessionIdentify(client as never, { sessionId: 'session-1' });

      expect(client.emit.mock.calls).toContainEqual(['session:updated', childSession]);
      expect(client.emit.mock.calls).toContainEqual(['session:updated', grandchildSession]);
    });

    it('REGRESSION: re-identifying the master session replays child confirmations and lets the socket confirm them', async () => {
      const pending: ToolConfirmationRequest = {
        requestId: 'req-child',
        toolCallId: 'call-child',
        sessionId: 'child-session',
        toolName: 'image_generate',
        args: { filename: 'coffee-hero.png' },
        timeoutMs: 600000,
      };
      (sessions.listChildren as ReturnType<typeof vi.fn>).mockImplementation(async (sessionId: string) => (
        sessionId === 'session-1' ? [{ id: 'child-session' }] : []
      ));
      (toolDispatch.getPendingConfirmations as ReturnType<typeof vi.fn>).mockImplementation((sessionId: string) => {
        if (sessionId === 'child-session') {
          return [pending];
        }
        return [];
      });

      await gateway.handleSessionIdentify(client as never, { sessionId: 'session-1' });

      expect(client.emit.mock.calls).toContainEqual(['tool:confirmation_required', pending]);

      const handleToolConfirm = (gateway as unknown as { handleToolConfirm: ConfirmHandler }).handleToolConfirm.bind(gateway);
      handleToolConfirm(client as never, { requestId: 'req-child', sessionId: 'child-session' });

      expect(toolDispatch.resolveConfirmation).toHaveBeenCalledWith('req-child', 'child-session');
    });
  });

  describe('tool confirmations', () => {
    it('passes only the server socket identity after membership, ignoring client origin claims', async () => {
      const resolve = vi.fn().mockResolvedValue('resolved');
      toolDispatch.resolveConfirmationFromGateway = resolve;
      const payload = { requestId: 'request', sessionId: 'session-1', socketId: 'forged',
        approvalOrigin: { kind: 'gateway_tool_confirm' }, message: 'ok' };
      await gateway.handleToolConfirm(observer as never, payload);
      expect(resolve).not.toHaveBeenCalled();
      await gateway.handleToolConfirm(client as never, payload);
      expect(resolve).toHaveBeenCalledExactlyOnceWith('request', 'session-1', client.id, 'ok');
      expect(toolDispatch.resolveConfirmation).not.toHaveBeenCalled();
    });

    it('rejects tool confirm when socket does not own the session', () => {
      const handleToolConfirm = (gateway as unknown as { handleToolConfirm: ConfirmHandler }).handleToolConfirm.bind(gateway);

      handleToolConfirm(observer as never, { requestId: 'req-1', sessionId: 'session-1' });

      expect(toolDispatch.resolveConfirmation).not.toHaveBeenCalled();
    });

    it('passes tool confirm through for an owned session', () => {
      const handleToolConfirm = (gateway as unknown as { handleToolConfirm: ConfirmHandler }).handleToolConfirm.bind(gateway);

      handleToolConfirm(client as never, { requestId: 'req-1', sessionId: 'session-1' });

      expect(toolDispatch.resolveConfirmation).toHaveBeenCalledWith('req-1', 'session-1');
    });

    it('passes optional confirmation message through for an owned session', () => {
      const handleToolConfirm = (gateway as unknown as { handleToolConfirm: ConfirmHandler }).handleToolConfirm.bind(gateway);

      handleToolConfirm(client as never, {
        requestId: 'req-1',
        sessionId: 'session-1',
        message: 'Looks safe, continue.',
      });

      expect(toolDispatch.resolveConfirmation).toHaveBeenCalledWith('req-1', 'session-1', 'Looks safe, continue.');
    });

    it('atomically approves and resumes a durable tool when the in-memory confirmation was lost', async () => {
      const approveAndResumeTool: ChatService['approveAndResumeTool'] = async (
        _requestId,
        sessionId,
        _message,
        emit: EmitFn,
      ) => {
        emit('tool:result', {
          callId: 'call-durable',
          sessionId,
          status: 'success',
          toolName: 'fs_write',
        });
        return true;
      };
      const chatService = {
        approveAndResumeTool: vi.fn(approveAndResumeTool),
        cancelPendingTool: vi.fn().mockResolvedValue(false),
      };
      (toolDispatch.resolveConfirmation as ReturnType<typeof vi.fn>).mockResolvedValue('not_found');
      gateway = makeGateway(
        toolDispatch, pipeline, raappHITL, sessions, sessionEvents, agentBudgetApprovals,
        agentFlowRuntime, cliAgentSessionRuntime, architectureRuntimeStop, moduleRef, undefined,
        undefined, chatService,
      );
      gateway.handleConnection(client as never);
      gateway.handleConnection(observer as never);
      await gateway.handleSessionIdentify(client as never, { sessionId: 'session-1' });
      await gateway.handleSessionIdentify(observer as never, { sessionId: 'session-1' });
      client.emit.mockClear();
      observer.emit.mockClear();

      await gateway.handleToolConfirm(client as never, { requestId: 'durable-request', sessionId: 'session-1' });

      expect(chatService.approveAndResumeTool).toHaveBeenCalledWith(
        'durable-request',
        'session-1',
        undefined,
        expect.any(Function),
      );
      expect(client.emit).toHaveBeenCalledWith(
        'tool:result',
        expect.objectContaining({ callId: 'call-durable', sessionId: 'session-1', status: 'success' }),
      );
      expect(observer.emit).toHaveBeenCalledWith(
        'tool:result',
        expect.objectContaining({ callId: 'call-durable', sessionId: 'session-1', status: 'success' }),
      );
    });

    it('rejects tool cancel when socket does not own the session', () => {
      const handleToolCancel = (gateway as unknown as { handleToolCancel: ConfirmHandler }).handleToolCancel.bind(gateway);

      handleToolCancel(observer as never, { requestId: 'req-1', sessionId: 'session-1' });

      expect(toolDispatch.cancelConfirmation).not.toHaveBeenCalled();
    });

    it('passes tool cancel through for an owned session', () => {
      const handleToolCancel = (gateway as unknown as { handleToolCancel: ConfirmHandler }).handleToolCancel.bind(gateway);

      handleToolCancel(client as never, { requestId: 'req-1', sessionId: 'session-1' });

      expect(toolDispatch.cancelConfirmation).toHaveBeenCalledWith('req-1', 'session-1');
    });

    it('passes optional rejection message through for an owned session', () => {
      const handleToolCancel = (gateway as unknown as { handleToolCancel: ConfirmHandler }).handleToolCancel.bind(gateway);

      handleToolCancel(client as never, {
        requestId: 'req-1',
        sessionId: 'session-1',
        message: 'Do not write files; explain the plan instead.',
      });

      expect(toolDispatch.cancelConfirmation).toHaveBeenCalledWith(
        'req-1',
        'session-1',
        'Do not write files; explain the plan instead.',
      );
    });

    it('atomically cancels a durable tool when the in-memory confirmation was lost', async () => {
      const chatService = {
        approveAndResumeTool: vi.fn().mockResolvedValue(false),
        cancelPendingTool: vi.fn().mockResolvedValue(true),
      };
      (toolDispatch.cancelConfirmation as ReturnType<typeof vi.fn>).mockResolvedValue('not_found');
      gateway = makeGateway(
        toolDispatch, pipeline, raappHITL, sessions, sessionEvents, agentBudgetApprovals,
        agentFlowRuntime, cliAgentSessionRuntime, architectureRuntimeStop, moduleRef, undefined,
        undefined, chatService,
      );
      gateway.handleConnection(client as never);
      (gateway as unknown as { socketSessions: Map<string, Set<string>> }).socketSessions
        .get(client.id)
        ?.add('session-1');

      await gateway.handleToolCancel(client as never, {
        requestId: 'durable-request',
        sessionId: 'session-1',
        message: 'Do not continue.',
      });

      expect(chatService.cancelPendingTool).toHaveBeenCalledWith(
        'durable-request',
        'session-1',
        'Do not continue.',
      );
      expect(client.emit).toHaveBeenCalledWith(
        'tool:confirmation_invalidated',
        expect.objectContaining({ requestId: 'durable-request', reason: 'cancelled' }),
      );
    });
  });

  describe('budget approvals', () => {
    it('replays invalidation to the approving socket for synthetic seeded approvals', () => {
      vi.mocked(agentBudgetApprovals.getPendingApprovals).mockReturnValue([
        {
          requestId: 'budget-1',
          sessionId: 'session-1',
          scope: 'chat',
          usedIterations: 60,
          currentLimit: 60,
          suggestedNextLimit: 70,
          requestedBy: 'chat-agent',
        },
      ]);
      vi.mocked(agentBudgetApprovals.isSyntheticPendingApproval).mockReturnValue(true);

      gateway.handleAgentBudgetApprove(client as never, {
        requestId: 'budget-1',
        sessionId: 'session-1',
        decision: 'allow_ten',
      });

      expect(agentBudgetApprovals.resolveApproval).toHaveBeenCalledWith('budget-1', 'session-1', 'allow_ten');
      expect(client.emit).toHaveBeenCalledWith('agent:budget_invalidated', {
        requestId: 'budget-1',
        sessionId: 'session-1',
        agentRun: undefined,
        reason: 'approved',
        decision: 'allow_ten',
        approvedLimit: 70,
      });
    });
  });
});
