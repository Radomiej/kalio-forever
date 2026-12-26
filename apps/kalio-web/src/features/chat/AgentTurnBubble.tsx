import { finalAnswerForArchitectureRun } from './finalAnswerReport';
import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { ThinkingBlock } from './ThinkingBlock';
import { NativeToolAuditPanel } from './NativeToolAuditPanel';
import { useShallow } from 'zustand/react/shallow';
import { useSessionStore } from '../../store/sessionStore';
import { useAgentStore } from '../../store/agentStore';
import { MarkdownViewer } from '../../components/markdown/MarkdownViewer';
import { FinalAnswerCard } from './FinalAnswerCard';
import { ResponseModelBadges } from '../../components/ResponseModelBadge';
import { collectResponseAttributions } from '../../components/responseAttribution';
import { readWorkflowTrace, WorkflowTraceCard } from './WorkflowTraceCard';
import type { AgentTurn } from '../../store/sessionStore';
import type { ToolActivity } from '../../store/agentStore';
import { ArchitectureRunTimeline } from './ArchitectureRunTimeline';
import { LiveToolCallBubble, HistoryToolCallBubble } from './ToolCallBubble';
import { extractCLIAgentResult, extractCLIAgentSessionSnapshot, extractPersistedToolResultMeta, extractSubAgentFlowResult } from './ToolCallBubble.parsers';
import {
  isCliChildToolName,
  resolveCLIChildProjectionStatus,
  selectCLIChildProjectionFromSources,
  shouldRenderLiveCliChildStatus,
} from './cliChildProjection.model';
import { deriveVisibleTurnItems } from './agentTurnVisibleItems';
import { isMessageLiveStreaming } from './agentTurnStreaming';
import { eventBus } from '../../services/eventBus';
import { filterRenderableSessions } from '../sessions/sessionRenderableFilter';
import { architectureRunIdForSession, sameArchitectureRunId } from '../sessions/sessionTreeDisplay';
import { resolveWorkflowTurnProjection } from './workflowTurnProjection';
import type { ChatMessage } from '@kalio/types';
import {
  mergeRuntimeQueuedDepthBySession,
  mergeRuntimeSessionStatusSnapshots,
  selectLiveSessionIds,
  selectRuntimeContinuationActions,
} from '../../store/agentRuntimeSelectors';
import { AgentFlowResumeAction } from '../agent-flow/AgentFlowResumeAction';
import {
  areAgentTurnBubblePropsEqual,
  collectTurnMessageIds,
  pickChunkSubset,
  pickRelevantTurnMessages,
  pickSessionMessagesSubset,
} from './AgentTurnBubble.selectors';

interface Props {
  turn: AgentTurn;
  toolActivities: ToolActivity[];
  answeredCallIds?: Set<string>;
  renderedMessages?: ChatMessage[];
}

export const AgentTurnBubble = memo(function AgentTurnBubble({ turn, toolActivities, answeredCallIds, renderedMessages }: Props) {
  const sessions = useSessionStore((state) => state.sessions);
  const turnMessageIds = useMemo(() => collectTurnMessageIds(turn.items), [turn.items]);
  const fallbackTurnMessages = useSessionStore(
    useShallow(useCallback((state) => pickRelevantTurnMessages(state.messages, turn), [turn])),
  );
  const streamingChunks = useSessionStore(
    useShallow(useCallback((state) => pickChunkSubset(state.streamingChunks, turnMessageIds), [turnMessageIds])),
  );
  const thinkingChunks = useSessionStore(
    useShallow(useCallback((state) => pickChunkSubset(state.thinkingChunks, turnMessageIds), [turnMessageIds])),
  );
  const turnMessages = renderedMessages ?? fallbackTurnMessages;
  const [submittedBudgetRequestId, setSubmittedBudgetRequestId] = useState<string | null>(null);
  const {
    callIdToName: persistentCallIdToName,
    toolArgProgress,
    setCanvasFocus,
    cliChildProjections,
    pendingBudgetApprovals,
    removePendingBudgetApproval,
    pendingConfirmations,
    queuedDepthBySession,
    sessionStatusSnapshots,
    runtimeActivitySnapshots,
  } = useAgentStore(useShallow((state) => ({
    callIdToName: state.callIdToName,
    toolArgProgress: turn.done ? null : state.toolArgProgress,
    setCanvasFocus: state.setCanvasFocus,
    cliChildProjections: state.cliChildProjections,
    pendingBudgetApprovals: state.pendingBudgetApprovals,
    removePendingBudgetApproval: state.removePendingBudgetApproval,
    pendingConfirmations: state.pendingConfirmations,
    queuedDepthBySession: state.queuedDepthBySession,
    sessionStatusSnapshots: state.sessionStatusSnapshots,
    runtimeActivitySnapshots: state.runtimeActivitySnapshots,
  })));
  const pendingBudgetApprovalsForTurn = pendingBudgetApprovals[turn.sessionId] ?? [];

  useEffect(() => {
    // The `?? []` above is a new array on every render, so without the null check this set state after every commit,
    // and a burst of socket events hit React's nested update limit (error 185) and blanked the app.
    if (submittedBudgetRequestId !== null && !pendingBudgetApprovalsForTurn.some((request) => request.requestId === submittedBudgetRequestId)) {
      setSubmittedBudgetRequestId(null);
    }
  }, [pendingBudgetApprovalsForTurn, submittedBudgetRequestId]);

  // Build callId → toolName from all available sources
  const toolCallIdToName = new Map<string, string>(Object.entries(persistentCallIdToName));
  for (const msg of turnMessages) {
    if (msg.role === 'assistant' && msg.toolCalls) {
      for (const tc of msg.toolCalls) toolCallIdToName.set(tc.id, tc.name);
    }
  }
  for (const a of toolActivities) toolCallIdToName.set(a.callId, a.toolName);

  // Build callId → args from assistant messages (for HistoryToolCallBubble)
  const toolArgsByCallId = new Map<string, Record<string, unknown>>();
  for (const msg of turnMessages) {
    if (msg.role === 'assistant' && msg.toolCalls) {
      for (const tc of msg.toolCalls) toolArgsByCallId.set(tc.id, tc.args);
    }
  }
  // Also pick up args from current-turn toolActivities (may not be persisted yet)
  for (const a of toolActivities) toolArgsByCallId.set(a.callId, a.args);

  // Build tool result lookup by callId
  const toolResultByCallId = new Map<string, { content: string; status: 'success' | 'error' | 'cancelled'; parsed: unknown }>();
  for (const msg of turnMessages) {
    if (msg.role === 'tool_result' && msg.toolCallId) {
      const parsed = (() => {
        try {
          return JSON.parse(msg.content) as unknown;
        } catch {
          return msg.content;
        }
      })();
      toolResultByCallId.set(msg.toolCallId, {
        content: msg.content,
        status: extractPersistedToolResultMeta(parsed)?.status ?? 'success',
        parsed,
      });
    }
  }
  const toolResultAgentFlowRunIds = new Set(
    [...toolResultByCallId.values()]
      .map((toolResult) => extractSubAgentFlowResult(toolResult.parsed)?.flowRunId)
      .filter((flowRunId): flowRunId is string => typeof flowRunId === 'string'),
  );
  const turnContinuationActions = selectRuntimeContinuationActions({
    runtimeActivitySnapshots,
    sessions,
  }).filter((action) => (
    !toolResultAgentFlowRunIds.has(action.flowRunId)
    && (action.parentSessionId === turn.sessionId || action.sessionId === turn.sessionId)
  ));

  const workflowTurnProjection = resolveWorkflowTurnProjection(turn, turnMessages, toolArgsByCallId);
  const architectureRun = workflowTurnProjection.architectureRun;
  const turnArchitectureRun = architectureRun && turn.items.some((item) => {
    if (item.kind === 'text') {
      return turnMessages.some((message) => message.id === item.messageId && message.architectureRun);
    }
    if (item.kind === 'tool') {
      return toolCallIdToName.get(item.callId) === 'run_subagent';
    }
    return false;
  })
    ? workflowTurnProjection.persistedArchitectureMessage?.architectureRun || turn.done
      ? architectureRun
      : { ...architectureRun, status: 'running' as const }
    : null;
  const architectureFinalAnswer = turnArchitectureRun
    ? finalAnswerForArchitectureRun(turnArchitectureRun, workflowTurnProjection.turnMessages)
    : null;
  const visibleItems = deriveVisibleTurnItems(turn.items, turnMessages, streamingChunks, turn.done);
  const turnBranchSessionIds = workflowTurnProjection.branchSessionIds;
  const relevantSessionIds = useMemo(() => {
    if (!turnArchitectureRun) {
      return [];
    }

    return sessions
      .filter((session) => (
        turnBranchSessionIds.has(session.id)
        || sameArchitectureRunId(architectureRunIdForSession(session), turnArchitectureRun.runId)
      ))
      .map((session) => session.id);
  }, [sessions, turnArchitectureRun, turnBranchSessionIds]);
  const sessionMessages = useSessionStore(
    useShallow(useCallback((state) => pickSessionMessagesSubset(state.sessionMessages, relevantSessionIds), [relevantSessionIds])),
  );
  const knownBranchSessionIds = useMemo(() => {
    const effectiveQueuedDepthBySession = mergeRuntimeQueuedDepthBySession(
      queuedDepthBySession,
      runtimeActivitySnapshots,
    );
    const effectiveSessionStatusSnapshots = mergeRuntimeSessionStatusSnapshots(
      sessionStatusSnapshots,
      runtimeActivitySnapshots,
    );
    const liveSessionIds = selectLiveSessionIds({
      sessionStatusSnapshots,
      runtimeActivitySnapshots,
    });
    const { renderableSessions } = filterRenderableSessions(
      sessions,
      sessionMessages ?? {},
      {
        pendingConfirmations,
        pendingBudgetApprovals,
        activeLoopSessionIds: liveSessionIds,
        queuedDepthBySession: effectiveQueuedDepthBySession,
        sessionStatusSnapshots: effectiveSessionStatusSnapshots,
      },
    );
    return new Set(
      renderableSessions
        .filter((session) => (
          turnBranchSessionIds.has(session.id)
          || (turnArchitectureRun && sameArchitectureRunId(architectureRunIdForSession(session), turnArchitectureRun.runId))
          || (
          liveSessionIds.has(session.id)
          || (sessionMessages?.[session.id]?.length ?? 0) > 0
          )
        ))
        .map((session) => session.id),
    );
  }, [
    pendingBudgetApprovals,
    pendingConfirmations,
    queuedDepthBySession,
    runtimeActivitySnapshots,
    sessionMessages,
    sessionStatusSnapshots,
    sessions,
    turnArchitectureRun,
    turnBranchSessionIds,
  ]);
  const architectureRunSessions = useMemo(() => (
    turnArchitectureRun
      ? sessions.filter((session) => sameArchitectureRunId(architectureRunIdForSession(session), turnArchitectureRun.runId))
      : []
  ), [sessions, turnArchitectureRun]);

  // The conversation owns pending feedback; retain only material turn content here.
  const hasContent = visibleItems.some((item) => {
    if (item.kind === 'tool') return true;
    const message = turnMessages.find((entry) => entry.id === item.messageId);
    if (!message && item.kind === 'text') return false;
    if (item.kind === 'thinking') return Boolean(thinkingChunks[item.messageId] || message?.thinking);
    return Boolean(message && isMessageLiveStreaming(item.messageId, message, streamingChunks, turn.done)
      ? streamingChunks[item.messageId] : message?.content);
  });
  if (!hasContent && !turnArchitectureRun && !turn.error && !toolArgProgress
    && turnContinuationActions.length === 0 && pendingBudgetApprovalsForTurn.length === 0) {
    return <NativeToolAuditPanel key={`${turn.sessionId}:${turn.id}`} sessionId={turn.sessionId} turnId={turn.id} />;
  }

  return (
    <div data-testid="agent-turn-bubble" className="flex justify-start mb-2 w-full">
      <div className="min-w-0 w-full max-w-none">
        <div className="mb-1 ml-1 flex min-w-0 flex-wrap items-center gap-1.5">
          <p className="text-xs text-muted">
            {turn.agentRun?.agentType === 'subagent' ? (turn.agentRun.label ?? 'Sub-agent') : 'Kalio'}
          </p>
          <ResponseModelBadges attributions={collectResponseAttributions(turnMessages)} />
        </div>

        <div className={`group relative rounded-xl text-base-content text-sm px-2.5 py-1.5 flex flex-col gap-1 w-full ${turn.agentRun?.agentType === 'subagent' ? 'bg-sky-500/10 border border-sky-500/20' : 'bg-base-300'}`}>
          <NativeToolAuditPanel key={`${turn.sessionId}:${turn.id}`} sessionId={turn.sessionId} turnId={turn.id} />
          {turnArchitectureRun && (
            <ArchitectureRunTimeline
              run={turnArchitectureRun}
              knownBranchSessionIds={knownBranchSessionIds}
              runSessions={architectureRunSessions}
              onOpenCanvas={() => {
                setCanvasFocus({ kind: 'architecture-run', runId: turnArchitectureRun.runId });
              }}
              onOpenBranch={(sessionId) => {
                setCanvasFocus({ kind: 'architecture-branch', sessionId });
              }}
              onOpenStep={(focus) => {
                setCanvasFocus({ kind: 'architecture-run', runId: turnArchitectureRun.runId, ...focus });
              }}
            />
          )}
          {/* Loading indicator while turn is active but no items have arrived yet */}
          {!turn.done && turn.items.length === 0 && toolArgProgress && (
              <span data-testid="turn-loading-indicator" className="text-xs text-muted font-mono tabular-nums">
                {toolArgProgress.totalChars > 0 ? (
                  <>
                    Writing <span className="text-base-content/80">{toolArgProgress.toolName}</span>…{' '}
                    {toolArgProgress.totalChars.toLocaleString()} chars · {toolArgProgress.charsPerSec.toLocaleString()}/s
                  </>
                ) : (
                  <>
                    Preparing <span className="text-base-content/80">{toolArgProgress.toolName}</span>…
                  </>
                )}
              </span>
          )}
          {visibleItems.map((item, idx) => {
            if (item.kind === 'tool') {
              const callId = item.callId;
              const toolName = toolCallIdToName.get(callId) ?? callId;
              const toolResult = toolResultByCallId.get(callId);
              const isAnswered = answeredCallIds?.has(callId) ?? false;
              const isArchitectureSubagentCall = turnArchitectureRun && toolName === 'run_subagent';
              if (isArchitectureSubagentCall) {
                return null;
              }
              
              const liveActivity = toolActivities.find((a) => a.callId === callId);
              const parsedToolResult = toolResult?.parsed;
              const cliSnapshot = parsedToolResult !== undefined ? extractCLIAgentSessionSnapshot(parsedToolResult) : null;
              const cliResult = parsedToolResult !== undefined ? extractCLIAgentResult(parsedToolResult) : null;
              const cliProjection = selectCLIChildProjectionFromSources({
                runtimeActivitySnapshots,
                cliChildProjections,
                parentCallId: callId,
              });
              const cliStatus = isCliChildToolName(toolName)
                ? resolveCLIChildProjectionStatus({
                    snapshotStatus: cliSnapshot?.status,
                    liveProjectionStatus: cliProjection?.status,
                    activityStatus: liveActivity?.status,
                    resultStatus: toolResult?.status,
                    cliResult,
                  })
                : null;
              const shouldRenderCliAsLive = cliStatus ? shouldRenderLiveCliChildStatus(cliStatus) : false;
              
              if (shouldRenderCliAsLive || (liveActivity && !toolResult)) {
                // Live tool call (still running)
                const syntheticLiveActivity = liveActivity ?? {
                  callId,
                  toolName,
                  args: toolArgsByCallId.get(callId) ?? {},
                  sessionId: turn.sessionId,
                  status: 'running' as const,
                  startedAt: 0,
                  ...(parsedToolResult !== undefined
                    ? {
                        result: {
                          callId,
                          status: 'success' as const,
                          data: parsedToolResult,
                        },
                      }
                    : {}),
                };
                return <LiveToolCallBubble key={`${callId}-${idx}`} activity={syntheticLiveActivity} />;
              }
              
              return (
                <HistoryToolCallBubble
                  key={`${callId}-${idx}`}
                  toolName={toolName}
                  content={toolResult?.content ?? ''}
                  isAnswered={isAnswered}
                  args={toolArgsByCallId.get(callId)}
                  callId={callId}
                  parentSessionId={turn.sessionId}
                />
              );
            }

            if (item.kind === 'thinking') {
              const messageId = item.messageId;
              const msg = turnMessages.find((m) => m.id === messageId);
              const thinkingContent = thinkingChunks[messageId] ?? msg?.thinking ?? '';
              if (!thinkingContent) return null;
              const isThinkingStreaming = !turn.done && thinkingChunks[messageId] !== undefined
                && !(streamingChunks[messageId] || msg?.content)
                && visibleItems.at(-1)?.kind === 'thinking';
              return <ThinkingBlock key={`think-${messageId}`} content={thinkingContent} isStreaming={isThinkingStreaming} />;
            }

            const messageId = item.messageId;
            const msg = turnMessages.find((m) => m.id === messageId);
            if (!msg) return null;
            if (turnArchitectureRun && isArchitectureTextOutput(msg.content, msg.architectureRun != null)) {
              return null;
            }
            
            const isStreaming = isMessageLiveStreaming(messageId, msg, streamingChunks, turn.done);
            const displayContent = isStreaming ? (streamingChunks[messageId] ?? '') : msg.content;
            if (!displayContent) return null;
            const trace = turnArchitectureRun ? readWorkflowTrace(displayContent) : null;
            if (trace) {
              if (trace.kind === 'finalizer' && architectureFinalAnswer
                && (trace.body.trim() === architectureFinalAnswer.trim() || displayContent.trim() === architectureFinalAnswer.trim())) return null;
              const traceStep = turnArchitectureRun?.trace.find(step =>
                step.eventId && messageId === `architecture:${turnArchitectureRun.runId}:text:${step.eventId}`);
              return <WorkflowTraceCard key={messageId} trace={trace} output={traceStep?.routerOutput} attributionSessionId={traceStep?.sessionId} />;
            }

            return (
              <div key={`text-${messageId}`} className="flex flex-col gap-2">
                {displayContent ? (
                  <div className="max-w-[78ch]">
                    <MarkdownViewer content={displayContent} />
                    {isStreaming && <span className="ml-0.5 inline-block h-3.5 w-0.5 animate-pulse bg-current" />}
                  </div>
                ) : null}
              </div>
            );
          })}
          {/* T-14: the final answer comes after every turn item, so earlier router cards read as history. */}
          {turnArchitectureRun && architectureFinalAnswer && (
            <FinalAnswerCard content={architectureFinalAnswer} sessionId={turn.sessionId} attributionSessionId={turnArchitectureRun.trace.filter((step) => step.speaker === 'finalizer' && step.sessionId).at(-1)?.sessionId} />
          )}
          {turn.error && (
            <div data-testid="turn-error-indicator" className="flex items-center gap-1.5 text-xs text-warning pt-1 border-t border-base-content/10">
              <span>⚠</span>
              <span>
                {turn.error.code === 'INTERRUPTED'
                  ? 'Interrupted'
                  : turn.error.code === 'MAX_ITERATIONS_REACHED'
                    ? 'Reached iteration limit'
                    : turn.error.message}
              </span>
            </div>
          )}
          {turnContinuationActions.length > 0 && (
            <div className="space-y-2">
              {turnContinuationActions.map((action) => (
                <div
                  key={action.id}
                  className="rounded-lg border border-warning/25 bg-warning/10 px-3 py-2"
                  data-testid={`turn-agentflow-continuation-${action.flowRunId}`}
                >
                  <div className="mb-2">
                    <div className="text-xs font-medium text-base-content/85">{action.label}</div>
                    <p className="text-2xs text-muted">{action.detail}</p>
                  </div>
                  <AgentFlowResumeAction flowRunId={action.flowRunId} />
                </div>
              ))}
            </div>
          )}
          {pendingBudgetApprovalsForTurn.length > 0 && (
            <div className="space-y-2">
              {pendingBudgetApprovalsForTurn.map((pendingBudgetApproval) => (
                <div
                  key={pendingBudgetApproval.requestId}
                  className="rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-xs text-warning"
                  data-testid="turn-budget-approval"
                >
                  <div className="font-medium">
                    Agent reached tool loop limit {pendingBudgetApproval.usedIterations}/{pendingBudgetApproval.currentLimit}
                  </div>
                  <div className="mt-1 text-warning">
                    Continue with more tool requests for this run.
                  </div>
                  <div className="mt-2 flex flex-wrap gap-2">
                    {[
                      ['block', 'Block'],
                      ['allow_one', '+1'],
                      ['allow_ten', '+10'],
                      ['allow_unlimited', 'Unlimited'],
                    ].map(([decision, label]) => (
                      <button
                        key={decision}
                        className={`btn btn-xs ${decision === 'block' ? 'btn-ghost' : 'btn-warning'}`}
                        onClick={() => {
                          if (submittedBudgetRequestId === pendingBudgetApproval.requestId) {
                            return;
                          }
                          setSubmittedBudgetRequestId(pendingBudgetApproval.requestId);
                          eventBus.approveAgentBudget({
                            requestId: pendingBudgetApproval.requestId,
                            sessionId: pendingBudgetApproval.sessionId,
                            decision: decision as 'block' | 'allow_one' | 'allow_ten' | 'allow_unlimited',
                          });
                          removePendingBudgetApproval(pendingBudgetApproval.sessionId, pendingBudgetApproval.requestId);
                        }}
                        disabled={submittedBudgetRequestId === pendingBudgetApproval.requestId}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}, areAgentTurnBubblePropsEqual);

function isArchitectureTextOutput(_content: string, hasRunMetadata: boolean): boolean {
  return hasRunMetadata;
}
