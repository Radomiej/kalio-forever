import { Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy, Optional } from '@nestjs/common';
import type { ChatMessage, ChatRunSnapshot, ToolResult } from '@kalio/types';
import { CredentialsService } from '../credentials/credentials.service';
import { ContextAssemblyService } from './context-assembly.service';
import type { EmitFn } from './interfaces/stream-context.interface';
import { LLMTurnRuntimeService, serializeToolResultContent } from './llm-turn-runtime.service';
import { RunJournalService } from './run-journal.service';
import { SessionManagerService } from './session-manager.service';
import { SessionPipelineService } from './session-pipeline.service';
import { SessionsService } from './sessions.service';
import { ExecutionProfileService } from '../agent-runtime/execution-profile.service';
import { bindExternalRuntime } from './runtime-external-binding';

const discardEmit: EmitFn = () => undefined;

@Injectable()
export class ChildExecutionContinuationService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly logger = new Logger(ChildExecutionContinuationService.name);
  private unsubscribe?: () => void;
  private stopped = false;
  /** The boot replay; it can take as long as a model reply, so nothing waits for it at startup. */
  private replay: Promise<void> = Promise.resolve();

  constructor(
    private readonly runs: RunJournalService,
    private readonly sessions: SessionsService,
    private readonly messages: SessionManagerService,
    private readonly context: ContextAssemblyService,
    private readonly llm: LLMTurnRuntimeService,
    private readonly credentials: CredentialsService,
    @Optional() private readonly executionProfiles?: ExecutionProfileService,
    @Optional() private readonly pipeline?: SessionPipelineService,
  ) {}

  onApplicationBootstrap(): void {
    this.unsubscribe = this.runs.subscribeCompleted(async (run) => {
      await this.continueParent(run);
    });
    this.replay = this.replayMissedCompletions().catch((error: unknown) => {
      this.logger.error(`Replay of completed child runs failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  }

  waitForReplay(): Promise<void> {
    return this.replay;
  }

  onModuleDestroy(): void {
    this.stopped = true;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  async continueParent(childRun: ChatRunSnapshot): Promise<boolean> {
    if (!childRun.outcome?.finalText) return false;
    const child = await this.sessions.get(childRun.sessionId);
    if (child.kind !== 'subagent' || !child.parentSessionId || !child.parentTurnId || !child.parentToolCallId) {
      return false;
    }
    const parentRun = await this.runs.getTurn(child.parentSessionId, child.parentTurnId);
    if (parentRun?.status !== 'interrupted_needs_retry' || !parentRun.safeResume || parentRun.revision === undefined) return false;
    const history = await this.sessions.getMessages(child.parentSessionId);
    const prompt = this.parentPrompt(history, child.parentTurnId);
    if (!prompt) return false;
    const ownsToolCall = history.some((message) =>
      message.role === 'assistant'
      && message.turnId === child.parentTurnId
      && message.toolCalls?.some((toolCall) => toolCall.id === child.parentToolCallId));
    if (!ownsToolCall) return false;

    const parent = await this.sessions.get(child.parentSessionId);
    const executionProfile = this.executionProfiles
      ? await this.executionProfiles.assertEnabled(parent.executionProfileId ?? '')
      : undefined;
    const runtimeContext = parent.runtimeContext ?? {
      runtimeKind: 'subagent' as const,
      systemPromptProfile: 'subagent' as const,
    };
    if (
      runtimeContext.runtimeKind !== 'chat'
      && runtimeContext.runtimeKind !== 'subagent'
      && runtimeContext.runtimeKind !== 'agent-flow-branch'
    ) return false;
    const runtimeKind = runtimeContext.runtimeKind;
    const assembled = await this.context.assembleForSessionRuntime(parent.personaId, runtimeContext);
    const maxIterations = assembled.personaConfig?.maxToolAttempts ?? await this.credentials.getMaxToolAttempts();
    const { finalText, structuredOutput } = childRun.outcome;
    const { parentSessionId, parentTurnId, parentToolCallId } = child;
    const parentRevision = parentRun.revision;
    const worker = async (controller: AbortController): Promise<boolean> => {
      if (!await this.runs.claimChildContinuation(parentRun.id, parentRevision)) return false;

      try {
        const childResult: ToolResult = {
          callId: parentToolCallId,
          status: 'success',
          data: {
            result: finalText,
            structuredOutput,
            childSessionId: child.id,
            parentSessionId,
            status: 'completed',
          },
        };
        const hasToolResult = history.some((message) =>
          message.role === 'tool_result' && message.toolCallId === parentToolCallId);
        if (!hasToolResult) {
          await this.messages.saveToolResult(
            parentSessionId,
            parentToolCallId,
            serializeToolResultContent('run_subagent', childResult),
            { turnId: parentTurnId, promptMessageId: prompt.id },
          );
        }

        const result = await this.llm.runAgentLoop({
          runtimeKind,
          sessionId: parent.id,
          runId: parentRun.id,
          vfsSessionId: runtimeContext.vfsSessionId,
          turnId: parentTurnId,
          promptMessageId: prompt.id,
          personaId: parent.personaId,
          effectiveSystemPrompt: assembled.effectiveSystemPrompt,
          toolMetas: assembled.toolMetas,
          model: assembled.model,
          providerToolNames: assembled.personaConfig?.providerToolNames,
          executionProfile,
          externalThreadId: parent.externalThreadId,
           providerCompletesTurn: executionProfile?.kind === 'codex-app-server' || executionProfile?.kind === 'claude-agent-sdk' || executionProfile?.kind === 'devin-api' || executionProfile?.kind === 'devin-cli-acp' || executionProfile?.kind === 'devin-cli-print',
           onExternalRuntimeLost: () => controller.abort(),
           onExternalThreadBound: async (externalThreadId, binding) => bindExternalRuntime({
            sessions: this.sessions,
            runJournal: this.runs,
            sessionId: parent.id,
            runId: parentRun.id,
            externalThreadId,
            binding,
          }),
          abortSignal: controller.signal,
          emit: discardEmit,
          maxIterations,
          auditDomain: 'subagent',
        });
        if (controller.signal.aborted) {
          await this.runs.interrupt(parentRun.id, 'Turn interrupted by user');
          return false;
        }
        if (result.maxIterationsReached || result.emptyNoToolRetriesExhausted) {
          await this.runs.fail(parentRun.id, 'LLM_ERROR', 'Parent child-execution continuation did not reach a terminal answer');
          return false;
        }
        await this.runs.complete(parentRun.id, {
          finalText: result.finalText,
          structuredOutput: result.structuredOutput,
          messageId: result.lastMessageId,
        });
        return true;
      } catch (error) {
        if (controller.signal.aborted) {
          await this.runs.interrupt(parentRun.id, 'Turn interrupted by user');
          return false;
        }
        const message = error instanceof Error ? error.message : String(error);
        await this.runs.fail(parentRun.id, 'LLM_ERROR', message);
        this.logger.error(`Failed to continue parent turn ${parentRun.id}: ${message}`);
        return false;
      }
    };
    // The parent chat is open to new messages meanwhile, so this turn needs the chat's only slot.
    return this.pipeline
      ? this.pipeline.runContinuation(parentSessionId, parentTurnId, worker)
      : worker(new AbortController());
  }

  private parentPrompt(history: ChatMessage[], turnId: string): ChatMessage | undefined {
    return history.find((message) => message.role === 'user' && message.turnId === turnId);
  }

  private async replayMissedCompletions(): Promise<void> {
    const parents = await this.runs.listSafeRecoverableRuns();
    for (const parentRun of parents) {
      if (this.stopped) return;
      try {
        await this.replayParent(parentRun);
      } catch (error: unknown) {
        // One broken run must not keep the others, or the next start, from working.
        this.logger.error(`Unable to continue parent turn ${parentRun.id} after restart: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  private async replayParent(parentRun: ChatRunSnapshot): Promise<void> {
    const children = await this.sessions.listChildren(parentRun.sessionId);
    const ownedChildren = children.filter((child) =>
      child.kind === 'subagent'
      && child.parentSessionId === parentRun.sessionId
      && child.parentTurnId === parentRun.turnId
      && Boolean(child.parentToolCallId));
    for (const child of ownedChildren) {
      const completed = await this.runs.getLatestCompletedForSession(child.id);
      if (completed?.outcome?.finalText) await this.continueParent(completed);
    }
  }
}
