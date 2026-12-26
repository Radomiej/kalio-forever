import { AlertTriangle, CheckCircle2, Circle, GitBranch, Loader2, Route, ShieldCheck, XCircle } from 'lucide-react';
import { type ArchitectureChatRunSummary, type ChatSession } from '@kalio/types';
import { architectureTraceActivitySummary, compactArchitectureTraceContent } from './architectureChatSummary';
import {
  buildTimelineStages,
  graphStepCount,
  nodeLabel,
  normalizeArchitectureKey,
  resolveBranchSessionId,
  routerSessionForStep,
  sessionDisplayLabel,
  stageSegment,
  statusForStep,
  stepFocus,
  type TimelineStatus,
  type TraceStage,
  type TraceStep,
} from './ArchitectureRunTimeline.stages';

function compact(step: TraceStep): string {
  return compactArchitectureTraceContent(step.content, step.speaker).replace(/\s+/g, ' ').trim();
}

function shortSummary(step: TraceStep, maxLength = 120): string {
  const fullText = compactArchitectureTraceContent(step.content, step.speaker);
  const summary = fullText
    .split(/\n+/)
    .map((line) => line.trim())
    .find((line) => (
      line.length > 0
      && !/^#{1,6}\s/.test(line)
      && !/^\|/.test(line)
      && !/^[-|:\s]+$/.test(line)
    ))
    ?.replace(/^[-*]\s*/, '')
    .replace(/\*\*/g, '')
    .trim() ?? compact(step);
  if (summary.length <= maxLength) {
    return summary;
  }
  return `${summary.slice(0, Math.max(0, maxLength - 1)).trimEnd()}...`;
}

function activitySummary(step: TraceStep, maxLength = 120): string {
  const status = step.stream?.status;
  const lifecycleStatus = statusForStep(step) ?? undefined;
  // Planned steps can carry the "completed" wording before they have run.
  const claimsCompletion = !step.actionSummary || step.actionSummary === architectureTraceActivitySummary(step.speaker);
  const summary = lifecycleStatus === 'pending' || (lifecycleStatus === 'running' && claimsCompletion) || lifecycleStatus === 'cancelled' || lifecycleStatus === 'failed' || status === 'started' || status === 'streaming' || status === 'failed'
    ? architectureTraceActivitySummary(step.speaker, status, lifecycleStatus)
    : step.actionSummary ?? shortSummary(step, maxLength);
  if (summary.length <= maxLength) {
    return summary;
  }
  return `${summary.slice(0, Math.max(0, maxLength - 1)).trimEnd()}...`;
}

function StatusBadge({ status }: { status: TimelineStatus | null }) {
  if (!status) {
    return null;
  }
  return (
    <span className="ml-auto inline-flex shrink-0 items-center gap-1 rounded bg-base-100/80 px-1 text-2xs font-mono text-base-content/80">
      <TimelineStatusIcon status={status} />
      {status}
    </span>
  );
}

function RouterStep({
  step,
  label,
  routeLabel,
  openableSessionId,
  onOpenBranch,
  onOpenStep,
}: {
  step: TraceStep | undefined;
  label: string;
  routeLabel?: string;
  openableSessionId?: string;
  onOpenBranch: (sessionId: string) => void;
  onOpenStep: (step: TraceStep) => void;
}) {
  const routerOutput = step?.routerOutput;
  const status = statusForStep(step);
  const contractIsFallback = routerOutput
    ? routerOutput.acceptedInputs.every((input) => /^Input from\s/i.test(input.insight))
    : false;

  return (
    <button
      type="button"
      className="w-full rounded-lg border border-warning/20 bg-warning/5 px-2.5 py-2 text-left transition-colors hover:border-warning/40 hover:bg-warning/10 disabled:cursor-default disabled:hover:border-warning/20 disabled:hover:bg-warning/5"
      data-testid="architecture-route-router"
      data-session-id={openableSessionId}
      data-status={status ?? undefined}
      onClick={() => {
        if (openableSessionId) {
          onOpenBranch(openableSessionId);
          return;
        }
        if (step) {
          onOpenStep(step);
        }
      }}
      disabled={!step}
    >
      <div className="flex items-center gap-2">
        <Route size={12} className="text-warning" />
        <span className="text-xs font-medium text-base-content">{label}</span>
        <span className="rounded bg-warning/10 px-1.5 py-0.5 text-2xs font-mono text-warning">router</span>
        {routeLabel && (
          <span className="text-2xs font-mono text-muted">{routeLabel}</span>
        )}
        {step?.nextNodeId && (
          <span className="text-2xs font-mono text-base-content/70">to {step.nextNodeId}</span>
        )}
        <StatusBadge status={status} />
      </div>
      {step && (
        <p className="mt-1 line-clamp-2 text-2xs leading-relaxed text-muted" title={compact(step)}>
          {activitySummary(step)}
        </p>
      )}
      {routerOutput && (
        <div className="mt-2 grid gap-1.5 rounded-md border border-warning/15 bg-base-100/40 p-2" data-testid="architecture-router-contract">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="rounded bg-warning/10 px-1.5 py-0.5 text-2xs font-mono text-warning">
              confidence {Math.round(routerOutput.confidence * 100)}%
            </span>
            <span className="rounded bg-base-300/70 px-1.5 py-0.5 text-2xs font-mono text-base-content/70">
              {routerOutput.nextAction}
            </span>
            <span className="rounded bg-success/10 px-1.5 py-0.5 text-2xs font-mono text-success">
              +{routerOutput.acceptedInputs.length}
            </span>
            {routerOutput.rejectedInputs.length > 0 && (
              <span className="rounded bg-error/10 px-1.5 py-0.5 text-2xs font-mono text-error">
                -{routerOutput.rejectedInputs.length}
              </span>
            )}
            {contractIsFallback && (
              <span className="rounded border border-warning/30 bg-warning/10 px-1.5 py-0.5 text-2xs font-medium text-warning">
                fallback contract
              </span>
            )}
          </div>
          <p className="line-clamp-2 text-2xs leading-relaxed text-muted">
            {routerOutput.selectedStrategy}: {routerOutput.mergedDecision}
          </p>
        </div>
      )}
    </button>
  );
}

function AgentStep({
  runId,
  step,
  label,
  canOpenBranchSession,
  onOpenBranch,
  onOpenStep,
}: {
  runId: string;
  step: TraceStep;
  label: string;
  canOpenBranchSession: (sessionId: string | undefined) => boolean;
  onOpenBranch: (sessionId: string) => void;
  onOpenStep: (step: TraceStep) => void;
}) {
  const openableBranchSessionId = resolveBranchSessionId(runId, step, canOpenBranchSession);
  const status = statusForStep(step);

  return (
    <button
      type="button"
      className="min-w-0 rounded-lg border border-info/20 bg-info/5 px-2.5 py-2 text-left transition-colors hover:border-info/40 hover:bg-info/10 disabled:cursor-default disabled:hover:border-info/20 disabled:hover:bg-info/5"
      data-testid="architecture-route-agent"
      data-session-id={openableBranchSessionId}
      data-status={status ?? undefined}
      onClick={() => {
        if (openableBranchSessionId) {
          onOpenBranch(openableBranchSessionId);
          return;
        }
        onOpenStep(step);
      }}
    >
      <div className="flex items-center gap-2">
        <GitBranch size={12} className="text-info" />
        <span className="truncate text-xs font-medium text-base-content">{label}</span>
        <StatusBadge status={status} />
      </div>
      {step && (
        <p className="mt-1 line-clamp-2 text-2xs leading-relaxed text-muted" title={compact(step)}>
          {activitySummary(step)}
        </p>
      )}
    </button>
  );
}

function ParallelBranches({
  steps,
  labelForStep,
  sessionIdForStep,
  onOpenBranch,
  onOpenStep,
}: {
  steps: TraceStep[];
  labelForStep: (step: TraceStep) => string;
  sessionIdForStep: (step: TraceStep) => string | undefined;
  onOpenBranch: (sessionId: string) => void;
  onOpenStep: (step: TraceStep) => void;
}) {
  return (
    <div className="rounded-lg border border-info/20 bg-info/5 px-2.5 py-2" data-testid="architecture-route-parallel-agents">
      <div className="mb-2 flex items-center gap-2">
        <GitBranch size={12} className="text-info" />
        <span className="text-xs font-medium text-base-content">Parallel sub-agents</span>
        <span className="ml-auto rounded bg-info/10 px-1.5 py-0.5 text-2xs font-mono text-info">
          {steps.length}
        </span>
      </div>
      <div className="grid gap-1.5 sm:grid-cols-2">
        {steps.map((step) => {
          const openableBranchSessionId = sessionIdForStep(step);
          const status = statusForStep(step);
          return (
          <button
            type="button"
            key={step.eventId ?? `${step.nodeId}-${step.visitIndex ?? 0}`}
            className="min-w-0 rounded-md border border-base-content/10 bg-base-300/45 px-2 py-1.5 text-left transition-colors hover:border-info/40 hover:bg-info/10 disabled:cursor-default disabled:hover:border-base-content/10 disabled:hover:bg-base-300/45"
            data-testid="architecture-route-agent"
            data-session-id={openableBranchSessionId}
            data-status={status ?? undefined}
            onClick={() => {
              if (openableBranchSessionId) {
                onOpenBranch(openableBranchSessionId);
                return;
              }
              onOpenStep(step);
            }}
          >
            <div className="flex min-w-0 items-center gap-1.5">
              <span className="truncate text-2xs font-medium text-base-content">{labelForStep(step)}</span>
              <StatusBadge status={status} />
            </div>
            {step && (
              <p className="mt-1 line-clamp-2 text-2xs leading-relaxed text-muted" title={compact(step)}>
                {activitySummary(step, 92)}
              </p>
            )}
          </button>
          );
        })}
      </div>
    </div>
  );
}

function TimelineStatusIcon({
  status,
}: {
  status: TimelineStatus;
}) {
  if (status === 'pending') {
    return <Circle size={10} className="text-muted" />;
  }
  if (status === 'waiting') {
    return <AlertTriangle size={10} className="text-warning" />;
  }
  if (status === 'running') {
    return <Loader2 size={10} className="animate-spin text-info" />;
  }
  if (status === 'completed') {
    return <CheckCircle2 size={10} className="text-success" />;
  }
  return <XCircle size={10} className="text-error" />;
}

function FinalizerStep({
  step,
  openableSessionId,
  onOpenBranch,
  onOpenStep,
}: {
  step: TraceStep | undefined;
  openableSessionId?: string;
  onOpenBranch: (sessionId: string) => void;
  onOpenStep: (step: TraceStep) => void;
}) {
  const status = statusForStep(step);
  return (
    <button
      type="button"
      className="w-full rounded-lg border border-success/20 bg-success/5 px-2.5 py-2 text-left transition-colors hover:border-success/40 hover:bg-success/10 disabled:cursor-default disabled:hover:border-success/20 disabled:hover:bg-success/5"
      data-testid="architecture-route-finalizer"
      data-session-id={openableSessionId}
      data-status={status ?? undefined}
      onClick={() => {
        if (openableSessionId) {
          onOpenBranch(openableSessionId);
          return;
        }
        if (step) {
          onOpenStep(step);
        }
      }}
      disabled={!step}
    >
      <div className="flex items-center gap-2">
        <ShieldCheck size={12} className="text-success" />
        <span className="text-xs font-medium text-base-content">Finalizer</span>
        <StatusBadge status={status} />
      </div>
      {step && (
        <p className="mt-1 line-clamp-2 text-2xs leading-relaxed text-muted" title={compact(step)}>
          {activitySummary(step)}
        </p>
      )}
    </button>
  );
}

function RouteShell({
  segments,
}: {
  segments: Array<{ label: string; tone: string }>;
}) {
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5" data-testid="architecture-route-shell">
      {segments.map((segment, index) => (
        <div key={`${segment.label}-${index}`} className="flex items-center gap-1.5">
          {index > 0 && <span className="text-2xs text-base-content/70"> -&gt; </span>}
          <span className={`rounded border px-1.5 py-0.5 text-2xs font-medium ${segment.tone}`}>
            {segment.label}
          </span>
        </div>
      ))}
    </div>
  );
}

export function ArchitectureRunTimeline({
  run,
  onOpenCanvas,
  onOpenBranch,
  onOpenStep,
  knownBranchSessionIds,
  runSessions,
}: {
  run: ArchitectureChatRunSummary;
  onOpenCanvas: () => void;
  onOpenBranch: (sessionId: string) => void;
  onOpenStep?: (focus: { eventId?: string; nodeId?: string }) => void;
  knownBranchSessionIds?: ReadonlySet<string>;
  runSessions?: ReadonlyArray<ChatSession>;
}) {
  const stages = buildTimelineStages(run);
  const routers = stages
    .filter((stage): stage is Extract<TraceStage, { kind: 'step' }> => stage.kind === 'step' && stage.step.speaker === 'router')
    .map((stage) => stage.step);
  const firstRouter = routers[0];
  const finalRouter = routers.at(-1);
  const hasParallelStage = stages.some((stage) => stage.kind === 'parallel');
  const hasMerge = hasParallelStage && Boolean(finalRouter && finalRouter !== firstRouter);
  const stepCount = graphStepCount(run);
  const canOpenBranchSession = (sessionId: string | undefined) => (
    typeof sessionId === 'string'
    && sessionId.trim().length > 0
    && (knownBranchSessionIds === undefined || knownBranchSessionIds.has(sessionId))
  );
  const displayLabelForStep = (step: TraceStep): string => {
    if (step.speaker === 'finalizer') {
      return 'Finalizer';
    }
    if (step.speaker !== 'router') {
      return nodeLabel(step);
    }
    const routerSession = routerSessionForStep(step, runSessions);
    const routerSessionLabel = routerSession ? sessionDisplayLabel(routerSession) : undefined;
    if (routerSessionLabel) {
      return routerSessionLabel;
    }
    const routerNodeId = normalizeArchitectureKey(step.nodeId);
    if (!routerNodeId || routerNodeId === 'router') {
      return nodeLabel(step);
    }
    return routerNodeId.startsWith('router-') ? 'Router' : nodeLabel(step);
  };
  const openableSessionIdForStep = (step: TraceStep): string | undefined => (
    resolveBranchSessionId(run.runId, step, canOpenBranchSession)
    ?? ((): string | undefined => {
      const routerSession = routerSessionForStep(step, runSessions);
      return canOpenBranchSession(routerSession?.id) ? routerSession?.id : undefined;
    })()
  );
  const openStep = (step: TraceStep) => {
    onOpenStep?.(stepFocus(step));
  };
  const shellSegments = stages.map((stage) => stageSegment(stage, displayLabelForStep));

  return (
    <div
      className="space-y-2 rounded-xl border border-info/20 bg-base-200/45 p-2.5 shadow-sm shadow-sky-950/20"
      data-testid="architecture-run-timeline"
      data-status={run.status}
    >
      <div className="flex items-start gap-2">
        <GitBranch size={13} className="text-info" />
        <div className="min-w-0 flex-1">
          <p className="truncate text-xs font-semibold text-base-content">{run.schemaId}</p>
          <p className="text-2xs font-mono text-base-content/75">{run.status} / {stepCount} graph steps</p>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-xs"
          onClick={onOpenCanvas}
          data-testid="open-architecture-run-canvas"
        >
          Details
        </button>
      </div>

      <RouteShell segments={shellSegments} />

      <div className="grid gap-2 border-l border-info/20 pl-2">
        {stages.map((stage, index) => {
          if (stage.kind === 'parallel') {
            return (
              <ParallelBranches
                key={`parallel-${index}`}
                steps={stage.steps}
                labelForStep={displayLabelForStep}
                sessionIdForStep={openableSessionIdForStep}
                onOpenBranch={onOpenBranch}
                onOpenStep={openStep}
              />
            );
          }

          const { step } = stage;
            if (step.speaker === 'participant') {
              return (
                <AgentStep
                  key={step.eventId ?? `${step.nodeId}-${index}`}
                  runId={run.runId}
                  step={step}
                  label={displayLabelForStep(step)}
                  canOpenBranchSession={canOpenBranchSession}
                  onOpenBranch={onOpenBranch}
                  onOpenStep={openStep}
                />
              );
            }
            if (step.speaker === 'router') {
              const label = displayLabelForStep(step);
              const routeLabel = hasParallelStage && step === firstRouter
                ? 'dispatch'
                : step === finalRouter && hasMerge
                  ? 'merge'
                  : 'route';
              return (
                <RouterStep
                  key={step.eventId ?? `${step.nodeId}-${index}`}
                  step={step}
                  label={label}
                  routeLabel={routeLabel}
                  openableSessionId={openableSessionIdForStep(step)}
                  onOpenBranch={onOpenBranch}
                  onOpenStep={openStep}
                />
              );
            }
            if (step.speaker === 'finalizer') {
              return (
                <FinalizerStep
                  key={step.eventId ?? `${step.nodeId}-${index}`}
                  step={step}
                  openableSessionId={openableSessionIdForStep(step)}
                  onOpenBranch={onOpenBranch}
                  onOpenStep={openStep}
                />
              );
            }
            return null;
        })}
      </div>
    </div>
  );
}
