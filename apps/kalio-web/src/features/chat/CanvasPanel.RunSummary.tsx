import { Loader2 } from 'lucide-react';
import type { LiveTurnState } from './liveTurnState';

interface CanvasRunSummaryProps {
  phase: LiveTurnState['phase'] | 'idle';
  toolBudget?: { usedIterations: number; currentLimit: number };
  childCounts: { subagents: number; cli: number; flows: number };
}

function statusPresentation(phase: CanvasRunSummaryProps['phase']) {
  if (phase === 'idle') return { label: 'Idle', className: 'bg-base-300/60 text-base-content/70', live: false };
  if (phase === 'awaiting_confirmation') return { label: 'Waiting for you', className: 'bg-warning/15 text-warning', live: false };
  if (phase === 'queued_followup') return { label: 'Queued', className: 'bg-info/15 text-info', live: true };
  return { label: 'Running', className: 'bg-info/15 text-info', live: true };
}

function plural(count: number, one: string, many: string): string | null {
  return count > 0 ? `${count} ${count === 1 ? one : many}` : null;
}

export function CanvasRunSummary({ phase, toolBudget, childCounts }: CanvasRunSummaryProps) {
  const status = statusPresentation(phase);
  const agents = [
    plural(childCounts.subagents, 'sub-agent', 'sub-agents'),
    plural(childCounts.cli, 'CLI agent', 'CLI agents'),
    plural(childCounts.flows, 'AgentFlow', 'AgentFlows'),
  ].filter(Boolean).join(' · ');

  return (
    <div className="shrink-0 space-y-3 border-b border-base-300 bg-base-200 px-4 py-3" data-testid="canvas-run-summary">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-semibold">Inspector</span>
        <span className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-2xs font-medium ${status.className}`} data-testid="canvas-run-status">
          {status.live && <Loader2 size={11} className="animate-spin" aria-hidden="true" />}
          {status.label}
        </span>
      </div>
      {toolBudget && toolBudget.currentLimit > 0 && (
        <div className="space-y-1">
          <div className="flex justify-between text-xs text-base-content/70">
            <span>Tool budget</span>
            <span className="font-mono">{toolBudget.usedIterations} / {toolBudget.currentLimit}</span>
          </div>
          <progress
            className="progress progress-primary h-1.5 w-full"
            value={toolBudget.usedIterations}
            max={toolBudget.currentLimit}
            aria-label="Tool budget"
          />
        </div>
      )}
      {agents && <p className="text-xs text-base-content/70" data-testid="canvas-run-agents">{agents}</p>}
    </div>
  );
}
