import { GitBranch, MessageSquare } from 'lucide-react';
import { ROUTE_DECISION_FINALIZE_OPTION_ID } from '@kalio/types';
import type { ChatSession, RouteDecisionRequest } from '@kalio/types';

interface HomeHitlRouteDecisionCardProps {
  decision: RouteDecisionRequest;
  session?: ChatSession;
  submitting: boolean;
  onAnswer: (id: string, revision: number, optionId: string) => void;
  onOpenSession: () => void;
}

export function HomeHitlRouteDecisionCard({ decision, session, submitting, onAnswer,
  onOpenSession }: HomeHitlRouteDecisionCardProps) {
  const sessionLabel = session?.title?.trim() || `Session ${decision.sessionId.slice(0, 8)}`;

  return (
    <article
      className="min-w-0 rounded-xl border border-warning/55 border-l-4 border-l-warning bg-warning/10 p-3 shadow-sm"
      data-testid="route-decision-card"
      aria-busy={submitting}
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-1.5">
            <GitBranch size={12} className="text-amber-300" aria-hidden="true" />
            <span className="font-mono text-xs font-bold text-amber-300">Route decision</span>
            <span className="max-w-[14rem] truncate font-mono text-[10px] text-base-content/45" title={decision.routerLabel}>
              {decision.routerLabel}
            </span>
          </div>
          <p className="mt-1 text-xs font-semibold text-base-content/80">{sessionLabel}</p>
          <p className="mt-1 whitespace-pre-wrap break-words text-xs text-base-content/80">{decision.question}</p>
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-xs h-7 min-h-0 gap-1 px-2"
          onClick={onOpenSession}
          data-testid={`route-decision-open-${decision.id}`}
        >
          <MessageSquare size={12} />
          Open
        </button>
      </div>

      <div className="mt-2 flex flex-wrap gap-2">
        {decision.options.map((option) => (
          <button
            key={option.id}
            type="button"
            className={`btn btn-xs min-h-0 flex-1 ${option.id === ROUTE_DECISION_FINALIZE_OPTION_ID ? 'btn-ghost' : 'btn-warning'}`}
            disabled={submitting}
            onClick={() => onAnswer(decision.id, decision.revision, option.id)}
            data-testid={`route-decision-option-${option.id}`}
          >
            {option.label}
          </button>
        ))}
      </div>
    </article>
  );
}
