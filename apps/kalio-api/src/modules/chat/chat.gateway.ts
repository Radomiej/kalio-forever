import {
  WebSocketGateway,
  SubscribeMessage,
  MessageBody,
  ConnectedSocket,
  OnGatewayConnection,
  OnGatewayDisconnect,
} from '@nestjs/websockets';
import { Inject, Logger, Optional, UseFilters, type OnModuleDestroy } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { Socket } from 'socket.io';
import type { SocketEvents } from '@kalio/types';
import { ToolDispatchService } from './tool-dispatch.service';
import { SessionPipelineService } from './session-pipeline.service';
import { SessionsService } from './sessions.service';
import { SessionEventsService } from './session-events.service';
import { AgentBudgetApprovalService } from './agent-budget-approval.service';
import { ChatService } from './chat.service';
import type { EmitFn } from './interfaces/stream-context.interface';
import { WsExceptionFilter } from '../../common/filters/ws-exception.filter';
import { RAAppHITLService } from '../raapp/raapp-hitl.service';
import { HitlRequestService } from '../hitl/hitl-request.service';
import { AGENT_FLOW_RUNTIME, type AgentFlowRuntimePort } from '../agent-flow/agent-flow-runtime.port';
import {
  CLI_AGENT_SESSION_RUNTIME,
  type CLIAgentSessionRuntimePort,
} from '../cli-agent/cli-agent-session-runtime.port';
import { SUBAGENT_RUNTIME, type SubagentRuntimePort } from '../tool/subagent-runtime.port';
import { ChatGatewayRuntime, nextApprovedBudgetLimit } from './chat.gateway.runtime';
import { SessionRuntimeStopService } from './session-runtime-stop.service';
import { rejectWorkflowChildSend } from './workflow-child-send-guard';
import { getSocketEventSessionId, isActionableSessionEvent } from './chat.gateway.event-routing';
import { emitSessionLifecycleEventToSubscribers } from './chat.gateway.lifecycle';
import { SessionIdentifyReplay } from './chat.gateway.identify';
import { emitRuntimeEventToSubscribers, enqueueSessionEvent } from './chat.gateway.runtime-events';
import {
  buildRuntimeActivitySnapshot,
  buildRuntimeActivitySnapshotBatch,
  collectRuntimeSnapshotSessionTree,
  type RuntimeSnapshotSessionTree,
} from './chat.runtime-snapshot';
import {
  cancelToolConfirmation,
  replayPendingToolConfirmations,
  resolveToolConfirmation,
} from './chat.runtime-hitl';

@UseFilters(WsExceptionFilter)
// Allowed origins are decided in SocketIoAdapter.
@WebSocketGateway()
export class ChatGateway implements OnGatewayConnection, OnGatewayDisconnect, OnModuleDestroy {
  private readonly logger = new Logger(ChatGateway.name);

  // Track per-socket sessions for disconnect cleanup
  private readonly socketSessions = new Map<string, Set<string>>();
  private readonly clients = new Map<string, Socket>();
  private readonly sessionSubscribers = new Map<string, Set<string>>();
  private sessionLifecycleBroadcastQueue: Promise<void> = Promise.resolve();
  private readonly runtime: ChatGatewayRuntime;
  private readonly unsubscribeSessionEvents: (() => void)[];
  private readonly disposal = new AbortController();
  private readonly identifyReplay = new SessionIdentifyReplay();

  constructor(
    private readonly toolDispatch: ToolDispatchService,
    private readonly pipeline: SessionPipelineService,
    private readonly raappHITL: RAAppHITLService,
    private readonly sessionsService: SessionsService,
    private readonly sessionEvents: SessionEventsService,
    private readonly agentBudgetApprovals: AgentBudgetApprovalService,
    @Optional() @Inject(AGENT_FLOW_RUNTIME) private readonly agentFlowRuntime?: AgentFlowRuntimePort,
    @Optional() @Inject(CLI_AGENT_SESSION_RUNTIME) private readonly cliAgentSessionRuntime?: CLIAgentSessionRuntimePort,
    @Optional() private readonly moduleRef?: ModuleRef,
    @Optional() @Inject(SUBAGENT_RUNTIME) private readonly subagentRuntime?: SubagentRuntimePort,
    @Optional() @Inject(HitlRequestService) private readonly hitlRequests?: Pick<HitlRequestService, 'listPendingToolConfirmations'>,
    @Optional() @Inject(ChatService) private readonly chatService?: Pick<ChatService, 'approveAndResumeTool' | 'cancelPendingTool'> & Partial<Pick<ChatService, 'hasPendingToolConfirmation' | 'getStaleApprovalCode'>>,
    @Inject(SessionRuntimeStopService) private readonly runtimeStop?: SessionRuntimeStopService,
  ) {
    this.runtime = new ChatGatewayRuntime({
      logger: this.logger, moduleRef: this.moduleRef,
      agentFlowRuntime: this.agentFlowRuntime, cliAgentSessionRuntime: this.cliAgentSessionRuntime,
      subagentRuntime: this.subagentRuntime,
      emit: (initiator, sessionId, event, data) => this.emitToInitiatorAndSessionSubscribers(initiator, sessionId, event, data),
    });
    this.unsubscribeSessionEvents = [this.sessionEvents.onSessionCreated(({ session }) => {
      this.emitSessionLifecycleEvent('session:created', session);
    }),
    this.sessionEvents.onSessionUpdated(({ session }) => {
      this.emitSessionLifecycleEvent('session:updated', session);
    }), this.sessionEvents.onRuntimeEvent((event, payload) => {
      this.sessionLifecycleBroadcastQueue = enqueueSessionEvent(this.sessionLifecycleBroadcastQueue, () =>
        emitRuntimeEventToSubscribers({ event, payload, clients: this.clients,
          sessionSubscribers: this.sessionSubscribers, sessionsService: this.sessionsService,
          logger: this.logger, signal: this.disposal.signal }), this.logger);
    })];
  }

  onModuleDestroy(): void {
    this.disposal.abort();
    this.unsubscribeSessionEvents.forEach((unsubscribe) => unsubscribe());
  }

  handleConnection(client: Socket): void {
    this.logger.log(`Client connected: ${client.id}`);
    this.clients.set(client.id, client);
    this.socketSessions.set(client.id, new Set());
  }

  handleDisconnect(client: Socket): void {
    this.logger.log(`Client disconnected: ${client.id}`);
    this.clients.delete(client.id);
    this.socketSessions.delete(client.id);
    Array.from(this.sessionSubscribers.keys()).forEach((sessionId) => {
      this.unsubscribeSocketFromSession(client.id, sessionId);
    });
  }

  emitSessionEvent<K extends keyof SocketEvents>(sessionId: string, event: K, data: SocketEvents[K]): void {
    const targetSessionId = getSocketEventSessionId(data) ?? sessionId;
    const subscribers = this.sessionSubscribers.get(targetSessionId);
    if (!subscribers) return;

    subscribers.forEach((socketId) => {
      this.clients.get(socketId)?.emit(event, data);
    });
  }

  @SubscribeMessage('session:identify')
  async handleSessionIdentify(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: SocketEvents['session:identify'],
  ): Promise<void> {
    return this.identifyReplay.run(client, payload.sessionId, () => this.replaySessionIdentity(client, payload));
  }

  private async replaySessionIdentity(client: Socket, payload: SocketEvents['session:identify']): Promise<void> {
    this.subscribeSocketToSession(client.id, payload.sessionId);

    const replayedRequestIds = new Set<string>();
    const replayPendingConfirmations = async (sessionId: string): Promise<void> => {
      await replayPendingToolConfirmations({
        sessionId,
        replayedRequestIds,
        toolDispatch: this.toolDispatch,
        hitlRequests: this.hitlRequests,
        replay: (request) => {
          this.subscribeSocketToSession(client.id, request.sessionId);
          client.emit('tool:confirmation_required', request);
        },
      });
      this.agentBudgetApprovals.getPendingApprovals(sessionId).forEach((request) => {
        replayedRequestIds.add(request.requestId);
        client.emit('agent:budget_required', request);
      });
    };

    const sessionTree = await this.collectRuntimeSnapshotSessionTree(payload.sessionId);
    const statusesBySessionId: Record<string, SocketEvents['session:status']> = {};
    for (const sessionId of sessionTree.sessionIds) {
      if (sessionId === payload.sessionId) {
        continue;
      }
      const descendantSession = sessionTree.childSessionsById[sessionId];
      if (descendantSession) {
        client.emit('session:updated', descendantSession);
      }
    }

    for (const sessionId of sessionTree.sessionIds) {
      if (sessionId !== payload.sessionId) {
        this.subscribeSocketToSession(client.id, sessionId);
      }
      await replayPendingConfirmations(sessionId);
      const status = await this.pipeline.getSessionStatusWithRun(sessionId);
      statusesBySessionId[sessionId] = status;
      client.emit('session:status', status);
    }

    const snapshotBatch = await this.buildRuntimeActivitySnapshots(payload.sessionId, sessionTree, statusesBySessionId);
    for (const sessionId of snapshotBatch.sessionIds) {
      client.emit('session:runtime_snapshot', snapshotBatch.snapshotsBySessionId[sessionId]);
    }

    const emit: EmitFn = (event, data) => {
      this.emitToInitiatorAndSessionSubscribers(client.id, payload.sessionId, event, data);
    };
    await this.pipeline.resumeQueuedSession(payload.sessionId, emit);

    this.logger.log(`Session re-identified: ${payload.sessionId} for socket ${client.id}`);
  }

  @SubscribeMessage('chat:send')
  async handleChatSend(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: SocketEvents['chat:send'],
  ): Promise<void> {
    if (await rejectWorkflowChildSend(this.sessionsService, payload.sessionId, (data) => client.emit('chat:error', data), this.logger)) return;
    const emit: EmitFn = (event, data) => {
      this.emitToInitiatorAndSessionSubscribers(client.id, payload.sessionId, event, data);
    };
    this.subscribeSocketToSession(client.id, payload.sessionId);
    await this.pipeline.submit(payload, emit);
  }

  @SubscribeMessage('chat:stop')
  async handleChatStop(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: SocketEvents['chat:stop'],
  ): Promise<void> {
    const socketSessions = this.socketSessions.get(client.id);
    const isSubscribedToSession = this.sessionSubscribers.get(payload.sessionId)?.has(client.id) ?? false;
    if (!socketSessions?.has(payload.sessionId) && !isSubscribedToSession) {
      this.logger.warn(`chat:stop rejected — sessionId=${payload.sessionId} not owned by socket ${client.id}`);
      return;
    }

    if (!this.runtimeStop) throw new Error('Session runtime stop coordinator is required');
    const sessionTree = await this.runtimeStop.stopSessionTree(payload.sessionId,
      (id, parent) => this.runtime.cliStopEmitter(client.id, id, parent));
    const snapshotBatch = await this.buildRuntimeActivitySnapshots(payload.sessionId, sessionTree);
    this.emitRuntimeActivitySnapshotBatch(client.id, snapshotBatch);
  }
  @SubscribeMessage('tool:confirm')
  async handleToolConfirm(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: SocketEvents['tool:confirm'],
  ): Promise<void> {
    const socketSessions = this.socketSessions.get(client.id);
    if (!socketSessions?.has(payload.sessionId)) {
      this.logger.warn(`tool:confirm rejected — sessionId=${payload.sessionId} not owned by socket ${client.id}`);
      return;
    }
    await resolveToolConfirmation({
      payload,
      gatewaySocketId: client.id,
      toolDispatch: this.toolDispatch,
      chatService: this.chatService,
      emit: ((event, data) => this.emitToInitiatorAndSessionSubscribers(client.id, payload.sessionId, event, data)) as EmitFn,
    });
  }

  @SubscribeMessage('tool:cancel')
  async handleToolCancel(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: SocketEvents['tool:cancel'],
  ): Promise<void> {
    const socketSessions = this.socketSessions.get(client.id);
    if (!socketSessions?.has(payload.sessionId)) {
      this.logger.warn(`tool:cancel rejected — sessionId=${payload.sessionId} not owned by socket ${client.id}`);
      return;
    }
    await cancelToolConfirmation({
      payload,
      toolDispatch: this.toolDispatch,
      chatService: this.chatService,
      emit: ((event, data) => client.emit(event, data)) as EmitFn,
    });
  }

  @SubscribeMessage('raapp:approve')
  async handleRaAppApprove(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: SocketEvents['raapp:approve'],
  ): Promise<void> {
    // Guard: only allow approval for sessions owned by this socket
    const socketSessions = this.socketSessions.get(client.id);
    if (!socketSessions?.has(payload.sessionId)) {
      this.logger.warn(`raapp:approve rejected — sessionId=${payload.sessionId} not owned by socket ${client.id}`);
      return;
    }

    try {
      const results = await this.raappHITL.executeApproved(payload.requestIds, payload.sessionId);
      // toolCallId comes directly from the approval rows — no separate DB query needed
      const toolCallId = results[0]?.toolCallId ?? payload.requestIds[0];

      client.emit('raapp:native_result', {
        toolCallId,
        sessionId: payload.sessionId,
        results: results.map((r) => ({
          id: r.id,
          system: r.system,
          status: r.status,
          result: r.result,
          error: r.error,
        })),
      } satisfies SocketEvents['raapp:native_result']);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`raapp:approve failed session=${payload.sessionId} — ${message}`, err);
      client.emit('chat:error', {
        sessionId: payload.sessionId,
        code: 'TOOL_ERROR',
        message: `Native approval failed: ${message}`,
        hadContent: true,
      } satisfies SocketEvents['chat:error']);
    }
  }

  @SubscribeMessage('raapp:cancel')
  async handleRaAppCancel(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: SocketEvents['raapp:cancel'],
  ): Promise<void> {
    const socketSessions = this.socketSessions.get(client.id);
    if (!socketSessions?.has(payload.sessionId)) {
      this.logger.warn(`raapp:cancel rejected — sessionId=${payload.sessionId} not owned by socket ${client.id}`);
      return;
    }

    try {
      const pending = await this.raappHITL.getPendingForSession(payload.sessionId);
      const pendingById = new Map(
        pending
          .filter((item) => payload.requestIds.includes(item.id))
          .map((item) => [item.id, item]),
      );
      const cancelled = await this.raappHITL.cancelApprovals(payload.requestIds, payload.sessionId);
      client.emit('raapp:native_result', {
        toolCallId: cancelled.toolCallId,
        sessionId: payload.sessionId,
        results: payload.requestIds.map((id) => ({
          id,
          system: pendingById.get(id)?.system ?? 'unknown',
          status: 'cancelled' as const,
        })),
      } satisfies SocketEvents['raapp:native_result']);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.logger.error(`raapp:cancel failed session=${payload.sessionId} — ${message}`, err);
      client.emit('chat:error', {
        sessionId: payload.sessionId,
        code: 'TOOL_ERROR',
        message: `Native cancel failed: ${message}`,
        hadContent: true,
      } satisfies SocketEvents['chat:error']);
    }
  }

  private subscribeSocketToSession(socketId: string, sessionId: string, options?: { ownSession?: boolean }): void {
    if (!this.clients.has(socketId)) {
      return;
    }

    if (options?.ownSession !== false) {
      let sessions = this.socketSessions.get(socketId);
      if (!sessions) {
        sessions = new Set();
        this.socketSessions.set(socketId, sessions);
      }
      sessions.add(sessionId);
    }

    const subscribers = this.sessionSubscribers.get(sessionId) ?? new Set<string>();
    subscribers.add(socketId);
    this.sessionSubscribers.set(sessionId, subscribers);
  }

  private unsubscribeSocketFromSession(socketId: string, sessionId: string): void {
    const subscribers = this.sessionSubscribers.get(sessionId);
    if (!subscribers) return;
    subscribers.delete(socketId);
    if (subscribers.size === 0) {
      this.sessionSubscribers.delete(sessionId);
      return;
    }
    this.sessionSubscribers.set(sessionId, subscribers);
  }

  private emitToInitiatorAndSessionSubscribers<K extends keyof SocketEvents>(
    initiatorSocketId: string,
    fallbackSessionId: string,
    event: K,
    data: SocketEvents[K],
  ): void {
    const targetSessionId = getSocketEventSessionId(data) ?? fallbackSessionId;
    this.subscribeSocketToSession(initiatorSocketId, targetSessionId, {
      ownSession: isActionableSessionEvent(event),
    });

    const initiator = this.clients.get(initiatorSocketId);
    initiator?.emit(event, data);

    const subscribers = this.sessionSubscribers.get(targetSessionId);
    if (!subscribers) return;

    subscribers.forEach((socketId) => {
      if (socketId === initiatorSocketId) return;
      this.clients.get(socketId)?.emit(event, data);
    });
  }

  private collectRuntimeSnapshotSessionTree(rootSessionId: string): Promise<RuntimeSnapshotSessionTree> {
    return collectRuntimeSnapshotSessionTree(rootSessionId, this.sessionsService);
  }

  private buildRuntimeActivitySnapshot(
    sessionId: string,
    status?: SocketEvents['session:status'],
  ): Promise<SocketEvents['session:runtime_snapshot']> {
    return buildRuntimeActivitySnapshot({
      sessionId,
      status,
      pipeline: this.pipeline,
      toolDispatch: this.toolDispatch,
      hitlRequests: this.hitlRequests,
      agentBudgetApprovals: this.agentBudgetApprovals,
      sessionsService: this.sessionsService,
      agentFlowRuntime: this.runtime.getAgentFlowRuntime(),
      cliAgentSessionRuntime: this.runtime.getCliAgentSessionRuntime(),
      subagentRuntime: this.runtime.getSubagentRuntime(),
      logger: this.logger,
    });
  }

  private buildRuntimeActivitySnapshots(
    rootSessionId: string,
    sessionTree?: RuntimeSnapshotSessionTree,
    statusesBySessionId?: Record<string, SocketEvents['session:status']>,
  ) {
    return buildRuntimeActivitySnapshotBatch({
      rootSessionId,
      sessionTree,
      statusesBySessionId,
      pipeline: this.pipeline,
      toolDispatch: this.toolDispatch,
      hitlRequests: this.hitlRequests,
      agentBudgetApprovals: this.agentBudgetApprovals,
      sessionsService: this.sessionsService,
      agentFlowRuntime: this.runtime.getAgentFlowRuntime(),
      cliAgentSessionRuntime: this.runtime.getCliAgentSessionRuntime(),
      subagentRuntime: this.runtime.getSubagentRuntime(),
      logger: this.logger,
    });
  }

  private emitRuntimeActivitySnapshotBatch(
    initiatorSocketId: string,
    snapshotBatch: Awaited<ReturnType<ChatGateway['buildRuntimeActivitySnapshots']>>,
  ): void {
    for (const sessionId of snapshotBatch.sessionIds) {
      this.emitToInitiatorAndSessionSubscribers(
        initiatorSocketId,
        sessionId,
        'session:runtime_snapshot',
        snapshotBatch.snapshotsBySessionId[sessionId],
      );
    }
  }

  private emitSessionLifecycleEvent<K extends 'session:created' | 'session:updated'>(
    event: K,
    payload: SocketEvents[K],
  ): void {
    this.sessionLifecycleBroadcastQueue = enqueueSessionEvent(this.sessionLifecycleBroadcastQueue,
      () => emitSessionLifecycleEventToSubscribers({
        event,
        payload,
        clients: this.clients,
        sessionSubscribers: this.sessionSubscribers,
        sessionsService: this.sessionsService,
        logger: this.logger,
      }), this.logger);
  }

  @SubscribeMessage('agent:budget_approve')
  handleAgentBudgetApprove(
    @ConnectedSocket() client: Socket,
    @MessageBody() payload: SocketEvents['agent:budget_approve'],
  ): void {
    const socketSessions = this.socketSessions.get(client.id);
    if (!socketSessions?.has(payload.sessionId)) {
      this.logger.warn(`agent:budget_approve rejected — sessionId=${payload.sessionId} not owned by socket ${client.id}`);
      return;
    }
    const pending = this.agentBudgetApprovals
      .getPendingApprovals(payload.sessionId)
      .find((request) => request.requestId === payload.requestId);
    const isSynthetic = this.agentBudgetApprovals.isSyntheticPendingApproval(payload.requestId, payload.sessionId);
    const status = this.agentBudgetApprovals.resolveApproval(payload.requestId, payload.sessionId, payload.decision);
    if (status === 'not_found') {
      client.emit('agent:budget_invalidated', {
        requestId: payload.requestId,
        sessionId: payload.sessionId,
        reason: 'not_found',
      } satisfies SocketEvents['agent:budget_invalidated']);
      return;
    }
    if (status === 'resolved' && isSynthetic && pending) {
      client.emit('agent:budget_invalidated', {
        requestId: pending.requestId,
        sessionId: pending.sessionId,
        agentRun: pending.agentRun,
        reason: payload.decision === 'block' ? 'cancelled' : 'approved',
        decision: payload.decision,
        approvedLimit: nextApprovedBudgetLimit(pending.currentLimit, payload.decision) ?? undefined,
      } satisfies SocketEvents['agent:budget_invalidated']);
    }
  }
}
