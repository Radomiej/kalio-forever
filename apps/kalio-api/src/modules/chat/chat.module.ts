import { Module, OnModuleInit } from '@nestjs/common';
import { CHAT_DURABLE_EVIDENCE_READER, CHAT_REMOTE_SUPERVISION_PORT, REMOTE_LAUNCH_CHAT_PORT } from '@kalio/types';
import { TextDeltaHandler } from './handlers/text-delta.handler';
import { ThinkingDeltaHandler } from './handlers/thinking-delta.handler';
import { ToolCallHandler } from './handlers/tool-call.handler';
import { DoneHandler } from './handlers/done.handler';
import { ToolArgProgressHandler } from './handlers/tool-arg-progress.handler';
import { abortCheckMiddleware } from './middleware/abort-check.middleware';
import { errorBoundaryMiddleware } from './middleware/error-boundary.middleware';
import { metricsMiddleware } from './middleware/metrics.middleware';
import { StreamProcessorService } from './stream-processor.service';
import { ToolConfirmationService } from './tool-confirmation.service';
import { NativeApprovalPolicyService } from './native-approval-policy.service';
import { ToolDispatchService } from './tool-dispatch.service';
import { SessionManagerService } from './session-manager.service';
import { ContextAssemblyService } from './context-assembly.service';
import { ContextPreviewService } from './context-preview.service';
import { ContextController } from './context.controller';
import { LLMTurnRuntimeService } from './llm-turn-runtime.service';
import { ChatService } from './chat.service';
import { ChatGateway } from './chat.gateway';
import { ApprovalAfterRestartService } from './approval-after-restart.service';
import { SessionPipelineService } from './session-pipeline.service';
import { SessionProfileAdmissionService } from './session-profile-admission.service';
import { SessionsService } from './sessions.service';
import { SessionsController } from './sessions.controller';
import { ProjectsController } from './projects.controller';
import { ProjectsService } from './projects.service';
import { ChatTestSupportAgentBudgetController } from './chat-test-support-agent-budget.controller';
import { ChatTestSupportController } from './chat-test-support.controller';
import { ChatTestSupportRaAppController } from './chat-test-support-raapp.controller';
import { AuditModule } from './audit.module';
import { AuditLogController } from './audit-log.controller';
import { DrizzleMessageRepository } from './drizzle-message.repository';
import { PersistedGoalSourceReader } from './persisted-goal-source-reader';
import { PersistedRuntimeEvidenceReader } from './persisted-runtime-evidence-reader';
import { HostDispatchReceiptService } from './host-dispatch-receipt.service';
import { LLMServiceAdapter } from './llm-service.adapter';
import { ImageHydratorService } from './image-hydrator.service';
import { ToolImageInputService } from './tool-image-input.service';
import { SubagentRuntimeService } from './subagent-runtime.service';
import { SubagentResultReplayService } from './subagent-result-replay.service';
import { ChildExecutionContinuationService } from './child-execution-continuation.service';
import { StaleApprovalReconciler } from './stale-approval-reconciler';
import { ToolPolicyService } from './tool-policy.service';
import { ChatTestSupportService } from './chat-test-support.service';
import { RunJournalService } from './run-journal.service';
import { RuntimeAuditLogger } from './runtime-audit-logger.service';
import { SessionEventsService } from './session-events.service';
import { AgentBudgetApprovalService } from './agent-budget-approval.service';
import { SessionRuntimeWatchlistService } from './session-runtime-watchlist.service';
import { SessionRuntimeStopService } from './session-runtime-stop.service';
import { ActiveSessionRegistry } from './active-session-registry.service';
import { RemoteSupervisionChatAdapter } from './remote-supervision.chat-adapter';
import { RemoteLaunchChatAdapter } from './remote-launch.chat-adapter';
import { LLMModule } from '../llm/llm.module';
import { PersonaModule } from '../persona/persona.module';
import { ToolModule } from '../tool/tool.module';
import { VFSModule } from '../vfs/vfs.module';
import { RAAppModule } from '../raapp/raapp.module';
import { MCPModule } from '../mcp/mcp.module';
import { SkillsModule } from '../skills/skills.module';
import { CredentialsModule } from '../credentials/credentials.module';
import { AllowedPathsModule } from '../allowed-paths/allowed-paths.module';
import { RelayModule } from '../relay/relay.module';
import { HitlModule } from '../hitl/hitl.module';
import { HitlNotificationService } from '../hitl/hitl-notification.service';
import { RuntimeExecutionScheduler } from '../agent-runtime/runtime-execution.scheduler';
import { AgentRuntimeModule } from '../agent-runtime/agent-runtime.module';
import { ProfiledLLMSource } from '../agent-runtime/profiled-llm-source';
import { TelegramRelayService } from '../relay/telegram/telegram-relay.service';
import { TOOL_DISPATCH_REGISTRY, type ToolDispatchRegistryPort } from '../tool/tool-dispatch-registry.port';
import { SUBAGENT_RUNTIME } from '../tool/subagent-runtime.port';
import {
  CHUNK_HANDLERS,
  STREAM_MIDDLEWARES,
  TOOL_REGISTRY,
  LLM_SOURCE,
  MESSAGE_REPOSITORY,
} from './chat.tokens';

/**
 * Fully wired chat module.
 *
 * Middleware execution order (outermost → innermost):
 *   abortCheck → errorBoundary → metrics → handler
 *
 * Integration points:
 *   LLM_SOURCE        → LLMServiceAdapter (wraps LLMModule)
 *   MESSAGE_REPOSITORY → DrizzleMessageRepository (uses global DrizzleService)
 *   TOOL_REGISTRY     → Tool dispatch registry port exported by ToolModule
 */
@Module({
  imports: [AuditModule, AgentRuntimeModule, LLMModule, PersonaModule, ToolModule, VFSModule, RAAppModule, MCPModule, SkillsModule, CredentialsModule, AllowedPathsModule, HitlModule, RelayModule],
  controllers: [
    SessionsController,
    ProjectsController,
    ContextController,
    AuditLogController,
    ChatTestSupportController,
    ChatTestSupportAgentBudgetController,
    ChatTestSupportRaAppController,
  ],
  providers: [
    // Handlers
    TextDeltaHandler,
    ThinkingDeltaHandler,
    ToolCallHandler,
    DoneHandler,
    ToolArgProgressHandler,

    // Services
    StreamProcessorService,
    ToolConfirmationService,
    NativeApprovalPolicyService,
    ToolDispatchService,
    SessionManagerService,
    ContextAssemblyService,
    ContextPreviewService,
    ToolPolicyService,
    LLMTurnRuntimeService,
    SessionEventsService,
    AgentBudgetApprovalService,
    SessionRuntimeWatchlistService,
    SessionRuntimeStopService,
    ActiveSessionRegistry,
    RemoteSupervisionChatAdapter,
    { provide: CHAT_REMOTE_SUPERVISION_PORT, useExisting: RemoteSupervisionChatAdapter },
    RemoteLaunchChatAdapter,
    { provide: REMOTE_LAUNCH_CHAT_PORT, useExisting: RemoteLaunchChatAdapter },
    RuntimeExecutionScheduler,
    ProfiledLLMSource,
    SessionsService,
    PersistedGoalSourceReader,
    PersistedRuntimeEvidenceReader,
    HostDispatchReceiptService,
    { provide: CHAT_DURABLE_EVIDENCE_READER, useExisting: PersistedRuntimeEvidenceReader },
    ProjectsService,
    ChatTestSupportService,
    RunJournalService,
    RuntimeAuditLogger,
    ChatService,
    SessionPipelineService,
    SessionProfileAdmissionService,
    ChatGateway,
    DrizzleMessageRepository,
    LLMServiceAdapter,
    ImageHydratorService,
    ToolImageInputService,
    SubagentRuntimeService,
    SubagentResultReplayService,
    ChildExecutionContinuationService,
    ApprovalAfterRestartService,
    StaleApprovalReconciler,

    // CHUNK_HANDLERS: ordered array injected into StreamProcessorService
    {
      provide: CHUNK_HANDLERS,
      useFactory: (
        textDelta: TextDeltaHandler,
        thinkingDelta: ThinkingDeltaHandler,
        toolCall: ToolCallHandler,
        done: DoneHandler,
        toolArgProgress: ToolArgProgressHandler,
      ) => [textDelta, thinkingDelta, toolCall, done, toolArgProgress],
      inject: [TextDeltaHandler, ThinkingDeltaHandler, ToolCallHandler, DoneHandler, ToolArgProgressHandler],
    },

    // STREAM_MIDDLEWARES: ordered pipeline (outermost first)
    {
      provide: STREAM_MIDDLEWARES,
      useFactory: () => [abortCheckMiddleware, errorBoundaryMiddleware, metricsMiddleware],
    },

    // TOOL_REGISTRY: built from the executable tool registry port exported by ToolModule
    {
      provide: TOOL_REGISTRY,
      useFactory: (registry: ToolDispatchRegistryPort) => registry.getEntries(),
      inject: [TOOL_DISPATCH_REGISTRY],
    },

    // LLM_SOURCE: async iterable adapter over LLMService callback API
    {
      provide: LLM_SOURCE,
      useExisting: ProfiledLLMSource,
    },

    {
      provide: SUBAGENT_RUNTIME,
      useExisting: SubagentRuntimeService,
    },

    // MESSAGE_REPOSITORY: Drizzle-backed implementation
    {
      provide: MESSAGE_REPOSITORY,
      useExisting: DrizzleMessageRepository,
    },
  ],
  exports: [CHAT_REMOTE_SUPERVISION_PORT, REMOTE_LAUNCH_CHAT_PORT, AuditModule, ChatService, ChatGateway, SessionEventsService, ToolDispatchService, SessionManagerService, ContextAssemblyService, ContextPreviewService, LLMTurnRuntimeService, SessionsService, PersistedGoalSourceReader, CHAT_DURABLE_EVIDENCE_READER, ProjectsService, RunJournalService, RuntimeAuditLogger, SubagentRuntimeService, SessionRuntimeStopService, SUBAGENT_RUNTIME],
})
export class ChatModule implements OnModuleInit {
  constructor(
    private readonly telegramRelay: TelegramRelayService,
    private readonly pipeline: SessionPipelineService,
    private readonly toolDispatch: ToolDispatchService,
    private readonly hitlNotifications: HitlNotificationService,
    private readonly runtimeStop: SessionRuntimeStopService,
    private readonly afterRestart: ApprovalAfterRestartService,
  ) {}

  onModuleInit(): void {
    this.telegramRelay.setCommandHandlers({
      stopAll: async () => {
        await this.runtimeStop.stopSessionTrees([...this.pipeline.getActiveSessionIds()]);
      },
      getStatus: async () => {
        const ids = this.pipeline.getActiveSessionIds();
        return ids.size === 0
          ? 'No active sessions.'
          : `Active sessions:\n${[...ids].join('\n')}`;
      },
      approveToolConfirmation: async (requestId) => this.resolveTelegramConfirmation(requestId, 'approve'),
      cancelToolConfirmation: async (requestId) => this.resolveTelegramConfirmation(requestId, 'cancel'),
      handleApprovalReply: async (text) => {
        const parsed = this.hitlNotifications.parseApprovalReply(text);
        if (parsed.decision === 'unknown' || !parsed.requestId) {
          return null;
        }
        return parsed.decision === 'approve'
          ? this.resolveTelegramConfirmation(parsed.requestId, 'approve', parsed.reason)
          : this.resolveTelegramConfirmation(parsed.requestId, 'cancel', parsed.reason);
      },
    });
  }

  private async resolveTelegramConfirmation(requestId: string, decision: 'approve' | 'cancel', message?: string): Promise<string> {
    const status = decision === 'approve'
      ? await this.toolDispatch.resolveConfirmation(requestId, undefined, message)
      : await this.toolDispatch.cancelConfirmation(requestId, undefined, message);

    if (status === 'resolved') {
      return `Approved HITL request ${requestId}.`;
    }
    if (status === 'rejected') {
      return `Cancelled HITL request ${requestId}.`;
    }
    if (status === 'session_mismatch') {
      return `HITL request ${requestId} belongs to another session.`;
    }
    if (await this.afterRestart.decide(requestId, decision, message)) {
      return `${decision === 'approve' ? 'Approved' : 'Cancelled'} HITL request ${requestId}.`;
    }
    return `HITL request ${requestId} is no longer pending.`;
  }
}
