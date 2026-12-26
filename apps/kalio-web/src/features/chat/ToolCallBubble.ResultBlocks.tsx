import { useState, useEffect } from 'react';
import type { CLIAgentSessionSnapshot, RAAppBlock, SubagentToolResult, SubAgentFlowResult } from '@kalio/types';
import { RAAppRenderer } from '../raapp/RAAppRenderer';
import { ImageResultRenderer, type ImageResultData } from './ImageResultRenderer';
import { extractChildToolPreviews, getChildImageIdentity } from './ToolCallBubble.parsers';
import { DEFAULT_CHILD_SESSION_HISTORY_LIMIT, fetchSessionHistoryWindow } from './sessionHistoryApi';

function statusTone(status: SubAgentFlowResult['status']): string {
  if (status === 'done') return 'text-success';
  if (status === 'failed' || status === 'blocked' || status === 'cancelled') return 'text-error';
  if (status === 'waiting_on_orchestrator') return 'text-warning';
  return 'text-info';
}

function statusLabel(status: SubAgentFlowResult['status']): string | null {
  if (status === 'waiting_on_orchestrator') {
    return 'Waiting on orchestrator';
  }
  return null;
}

export function SubAgentFlowResultBlock({ result }: { result: SubAgentFlowResult }) {
  const [detailsOpen, setDetailsOpen] = useState(false);
  const openChatId = result.openChatSessionId ?? result.childSessionId;
  const openGraphId = result.openGraphRunId ?? result.flowRunId;
  const hasDetails = result.decisions.length > 0
    || result.nextActions.length > 0
    || result.artifacts.length > 0
    || (result.tracePreview?.length ?? 0) > 0;

  return (
    <div className="space-y-2" data-testid="sub-agentflow-result">
      <div className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-2xs font-mono text-muted bg-base-200/60 rounded px-2 py-1.5">
        <span className="text-muted">type</span>
        <span className="truncate">
          {result.flowDefinitionId ? `AgentFlow ${result.flowDefinitionId}` : 'AgentFlow'}
        </span>
        <span className="text-muted">flow</span>
        <span className="truncate">{result.flowRunId}</span>
        <span className="text-muted">status</span>
        <span className={statusTone(result.status)}>
          {result.status}
          {statusLabel(result.status) && (
            <span className="ml-2 text-warning">{statusLabel(result.status)}</span>
          )}
        </span>
        <span className="text-muted">chat</span>
        <span className="truncate">{openChatId}</span>
        <span className="text-muted">graph</span>
        <span className="truncate">{openGraphId}</span>
        {result.returnToOrchestratorCount !== undefined && (
          <>
            <span className="text-muted">handoffs</span>
            <span>{result.returnToOrchestratorCount}</span>
          </>
        )}
        {hasDetails && (
          <>
            <span className="text-muted">details</span>
            <button
              type="button"
              className="justify-self-start text-info hover:text-info transition-colors"
              onClick={() => setDetailsOpen((value) => !value)}
              aria-label="Toggle AgentFlow details"
            >
              {detailsOpen ? 'hide' : 'show'}
            </button>
          </>
        )}
      </div>
      <div className="text-xs text-base-content/70 bg-base-200/40 rounded px-2 py-1.5 whitespace-pre-wrap">
        {result.summary}
      </div>
      {detailsOpen && (
        <div className="space-y-2 text-xs text-muted bg-base-200/40 rounded px-2 py-1.5">
          {result.decisions.length > 0 && (
            <div>
              <div className="text-2xs uppercase tracking-[0.14em] text-muted">decisions</div>
              {result.decisions.map((decision) => <div key={decision}>- {decision}</div>)}
            </div>
          )}
          {result.nextActions.length > 0 && (
            <div>
              <div className="text-2xs uppercase tracking-[0.14em] text-muted">next</div>
              {result.nextActions.map((action) => <div key={action}>- {action}</div>)}
            </div>
          )}
          {result.tracePreview && result.tracePreview.length > 0 && (
            <div className="font-mono text-2xs max-h-32 overflow-y-auto">
              {result.tracePreview.map((event) => (
                <div key={event.id} className="truncate">
                  {event.sequence}. {event.type} {event.nodeId ? `(${event.nodeId})` : ''}: {event.message}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

export function SubagentResultBlock({ result }: { result: SubagentToolResult }) {
  const [childRaapp, setChildRaapp] = useState<RAAppBlock | null>(null);
  const [childImages, setChildImages] = useState<ImageResultData[]>([]);
  const [detailsOpen, setDetailsOpen] = useState(false);
  const hasVerboseResult = result.result.trim().length > 0;
  const hasCopiedFiles = result.copiedFiles.length > 0;
  const hasDetails = hasVerboseResult || hasCopiedFiles;

  useEffect(() => {
    let cancelled = false;
    const abortController = new AbortController();

    void fetchSessionHistoryWindow(result.childSessionId, {
      limit: DEFAULT_CHILD_SESSION_HISTORY_LIMIT,
      signal: abortController.signal,
    })
      .then((response) => {
        if (cancelled) return;
        const previews = extractChildToolPreviews(response.messages);
        setChildRaapp(previews.raapp);
        setChildImages(previews.images);
      })
      .catch((err: unknown) => {
        if (abortController.signal.aborted) {
          return;
        }
        console.error('[ToolCallBubble] failed to load subagent messages for child previews', err instanceof Error ? err : new Error(String(err)));
      });

    return () => {
      cancelled = true;
      abortController.abort();
    };
  }, [result.childSessionId]);

  return (
    <div className="space-y-2">
      {childRaapp && <RAAppRenderer block={childRaapp} sessionId={result.childSessionId} />}
      {childImages.length > 0 && (
        <div className="space-y-3">
          {childImages.map((image) => (
            <ImageResultRenderer
              key={getChildImageIdentity(image)}
              data={image}
            />
          ))}
        </div>
      )}
      <div className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-2xs font-mono text-muted bg-base-200/60 rounded px-2 py-1.5">
        <span className="text-muted">session</span>
        <span className="truncate">{result.childSessionId}</span>
        <span className="text-muted">vfs</span>
        <span>{result.vfsMode}</span>
        <span className="text-muted">copied</span>
        <span>{result.copiedFiles.length}</span>
        {hasDetails && (
          <>
            <span className="text-muted">details</span>
            <button
              type="button"
              className="justify-self-start text-info hover:text-info transition-colors"
              onClick={() => setDetailsOpen((value) => !value)}
              aria-label="Toggle sub-agent details"
            >
              {detailsOpen ? 'hide' : 'show'}
            </button>
          </>
        )}
      </div>
      {detailsOpen && hasVerboseResult && (
        <div className="text-xs text-muted bg-base-200/40 rounded px-2 py-1.5 max-h-40 overflow-y-auto whitespace-pre-wrap">
          {result.result}
        </div>
      )}
      {detailsOpen && hasCopiedFiles && (
        <div className="font-mono text-2xs text-muted bg-base-200/40 rounded px-2 py-1.5 max-h-32 overflow-y-auto">
          {result.copiedFiles.map((file) => (
            <div key={file.toPath} className="truncate">{file.toPath}</div>
          ))}
        </div>
      )}
    </div>
  );
}

export function CLIAgentSessionStatusBlock({ snapshot }: { snapshot: CLIAgentSessionSnapshot }) {
  const statusTone = snapshot.status === 'failed'
    ? 'text-error'
    : snapshot.status === 'stopped'
      ? 'text-warning'
      : snapshot.status === 'completed'
        ? 'text-success'
        : snapshot.status === 'running'
          ? 'text-info'
          : 'text-muted';

  return (
    <div className="space-y-2">
      <div className="grid grid-cols-[auto_1fr] gap-x-2 gap-y-1 text-2xs font-mono text-muted bg-base-200/60 rounded px-2 py-1.5">
        <span className="text-muted">session</span>
        <span className="truncate">{snapshot.childSessionId}</span>
        <span className="text-muted">status</span>
        <span className={statusTone}>{snapshot.status}</span>
        <span className="text-muted">agent</span>
        <span>{snapshot.agentId}</span>
        {snapshot.lastExitCode !== undefined && (
          <>
            <span className="text-muted">exit</span>
            <span>{snapshot.lastExitCode}</span>
          </>
        )}
        {snapshot.workdir.trim().length > 0 && (
          <>
            <span className="text-muted">workdir</span>
            <span className="truncate">{snapshot.workdir}</span>
          </>
        )}
      </div>
      {snapshot.lastOutput && (
        <pre className="text-2xs text-base-content/70 bg-neutral/60 rounded px-2 py-1.5 max-h-60 overflow-y-auto whitespace-pre-wrap break-words leading-relaxed">
          {snapshot.lastOutput}
        </pre>
      )}
    </div>
  );
}
