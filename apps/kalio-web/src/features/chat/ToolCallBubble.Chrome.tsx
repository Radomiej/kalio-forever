import { useState, type ReactNode } from 'react';
import { AlertTriangle, ChevronDown } from 'lucide-react';
import { ToolIcon } from '../../components/ui/ToolIcon';
import type { ToolActivity } from '../../store/agentStore';
import { useAgentStore } from '../../store/agentStore';
import { selectPendingConfirmationByToolCallId } from '../../store/agentRuntimeSelectors';
import { eventBus } from '../../services/eventBus';
import { getToolTargetLabel } from './toolTargetLabel';

function formatMs(ms: number): string {
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(1)}s`;
}

function KalioToolOrigin() {
  return (
    <span
      data-testid="tool-execution-origin"
      className="rounded bg-info/10 px-1 text-2xs font-mono text-info"
      title="Handled by Kalio's tool dispatcher, not the provider's native tool runtime."
    >
      Kalio
    </span>
  );
}

export function formatArgValue(value: unknown): string {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'string') return value.length > 100 ? value.slice(0, 100) + '…' : value;
  const str = JSON.stringify(value);
  return str.length > 100 ? str.slice(0, 100) + '…' : str;
}

export function FullToolArguments({ args }: { args: Record<string, unknown> }) {
  return (
    <div role="region" aria-label="Full tool arguments" tabIndex={0} data-testid="args-expanded"
      className="min-w-0 max-h-40 overflow-y-auto whitespace-pre-wrap [overflow-wrap:anywhere] font-mono bg-base-200/60 rounded px-2 py-1 text-xs text-base-content/70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-info">
      {Object.entries(args).map(([key, value]) => (
        <div key={key}>
          <span className="text-muted">{key}:</span>{' '}
          {typeof value === 'string' ? value : JSON.stringify(value ?? null, null, 2)}
        </div>
      ))}
    </div>
  );
}

export function Chip({
  icon,
  toolName,
  targetLabel,
  badge,
  elapsed,
  expandable,
  open,
  onToggle,
  children,
}: {
  icon: ReactNode;
  toolName: string;
  targetLabel?: string | null;
  badge?: ReactNode;
  elapsed?: number | null;
  expandable: boolean;
  open: boolean;
  onToggle: () => void;
  children?: ReactNode;
}) {
  return (
    <div
      data-testid="tool-call-bubble"
      data-tool-name={toolName}
      className="border-l-[3px] border-l-emerald-500/40 pl-3 py-1 my-1"
    >
      <div data-testid="tool-call-chip" className="flex items-center gap-1.5 flex-wrap">
        {icon}
        <ToolIcon toolName={toolName} />
        <span className="font-mono text-xs text-info">{toolName}</span>
        <KalioToolOrigin />
        {targetLabel && (
          <span
            data-testid="tool-call-target"
            className="min-w-0 max-w-[16rem] truncate font-mono text-2xs text-muted"
            title={targetLabel}
          >
            {targetLabel}
          </span>
        )}
        {badge}
        {elapsed != null && (
          <span className="text-2xs font-mono text-muted">{formatMs(elapsed)}</span>
        )}
        {expandable && (
          <button
            className="ml-auto text-muted hover:text-base-content/85 transition-colors"
            onClick={onToggle}
            aria-label="Toggle details"
          >
            <ChevronDown
              size={11}
              className={`transition-transform duration-150 ${open ? 'rotate-180' : ''}`}
            />
          </button>
        )}
      </div>
      {open && children && (
        <div className="mt-2 space-y-1">{children}</div>
      )}
    </div>
  );
}

/** What a tool does beyond this computer, said where the user decides. */
const CONFIRMATION_NOTICES: Readonly<Record<string, string>> = {
  video_watch: 'Sends the whole video to OpenAI and uses your paid API key. The uploaded copy is deleted afterwards.',
};

export function ConfirmationInlineBubble({ activity }: { activity: ToolActivity }) {
  const [argsOpen, setArgsOpen] = useState(true);
  const [submittedRequestId, setSubmittedRequestId] = useState<string | null>(null);
  const pendingConfirmations = useAgentStore((s) => s.pendingConfirmations);
  const toolArgProgress = useAgentStore((s) => s.toolArgProgress);
  const removePendingConfirmation = useAgentStore((s) => s.removePendingConfirmation);
  const updateToolActivity = useAgentStore((s) => s.updateToolActivity);
  const confirmation = selectPendingConfirmationByToolCallId({
    toolCallId: activity.callId,
    pendingConfirmations,
  });
  const matchingToolProgress = toolArgProgress?.toolName === activity.toolName ? toolArgProgress : null;

  const isMatch = confirmation != null && confirmation.requestId !== submittedRequestId;

  const argEntries = Object.entries(activity.args);
  const argPreview = argEntries.length === 0
    ? null
    : `${argEntries[0][0]}: ${formatArgValue(argEntries[0][1])}${argEntries.length > 1 ? ' …' : ''}`;
  const targetLabel = getToolTargetLabel(activity.toolName, activity.args);

  const handleConfirm = () => {
    if (!confirmation) return;
    eventBus.confirmTool({ requestId: confirmation.requestId, sessionId: confirmation.sessionId });
  };

  const handleCancel = () => {
    if (!confirmation) return;
    setSubmittedRequestId(confirmation.requestId);
    updateToolActivity(activity.callId, { status: 'cancelled', finishedAt: Date.now() });
    eventBus.cancelTool({ requestId: confirmation.requestId, sessionId: confirmation.sessionId });
    removePendingConfirmation(confirmation.sessionId, confirmation.requestId);
  };

  return (
    <div
      data-testid="tool-call-bubble"
      className="border-l-[3px] border-l-warning/70 pl-3 py-1.5 my-1"
    >
      <div data-testid="tool-call-chip" className="flex items-center gap-1.5 flex-wrap">
        <AlertTriangle size={12} className="text-warning animate-pulse shrink-0" data-testid="awaiting-confirmation-icon" />
        <span className="font-mono text-xs text-warning">{activity.toolName}</span>
        <KalioToolOrigin />
        {targetLabel && (
          <span
            data-testid="tool-call-target"
            className="min-w-0 max-w-[16rem] truncate font-mono text-2xs text-muted"
            title={targetLabel}
          >
            {targetLabel}
          </span>
        )}
        <span className="text-2xs font-mono text-warning bg-warning/10 rounded px-1">awaiting confirmation</span>
        {argPreview && (
          <button
            className="ml-auto text-muted hover:text-base-content/85 transition-colors"
            onClick={() => setArgsOpen((v) => !v)}
            aria-label="Toggle args"
            data-testid="confirmation-args-toggle"
          >
            <ChevronDown size={11} className={`transition-transform duration-150 ${argsOpen ? 'rotate-180' : ''}`} />
          </button>
        )}
      </div>

      {argPreview && !argsOpen && (
        <div className="mt-1 font-mono text-2xs text-muted truncate" data-testid="args-preview">
          {argPreview}
        </div>
      )}

      {matchingToolProgress && (
        <div data-testid="tool-arg-progress-indicator" className="mt-1 font-mono text-2xs text-muted">
          {matchingToolProgress.totalChars > 0 ? (
            <>
              Writing <span className="text-muted">{activity.toolName}</span>…{' '}
              {matchingToolProgress.totalChars.toLocaleString()} chars · {matchingToolProgress.charsPerSec.toLocaleString()}/s
            </>
          ) : (
            <>
              Preparing <span className="text-muted">{activity.toolName}</span>…
            </>
          )}
        </div>
      )}

      {argsOpen && argEntries.length > 0 && (
        <div className="mt-1.5">
          <FullToolArguments args={activity.args} />
        </div>
      )}

      {isMatch && CONFIRMATION_NOTICES[activity.toolName] && (
        <p className="mt-2 text-xs text-warning" data-testid="tool-confirmation-notice">{CONFIRMATION_NOTICES[activity.toolName]}</p>
      )}
      {isMatch && (
        <div className="flex gap-2 mt-2" data-testid="confirmation-actions">
          <button
            data-testid="confirmation-confirm-btn"
            className="btn btn-success btn-xs"
            onClick={handleConfirm}
          >
            Confirm
          </button>
          <button
            data-testid="confirmation-cancel-btn"
            className="btn btn-ghost btn-xs"
            onClick={handleCancel}
          >
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}
