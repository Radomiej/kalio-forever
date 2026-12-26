import { useState } from 'react';
import { BrainCircuit, ChevronDown, Zap } from 'lucide-react';
import type { AuditLogEntry } from '@kalio/types';
import { FriendlyId } from '../../components/ui/FriendlyId';
import { LANE_ROW_CONFIG, TYPE_CONFIG } from './ObservabilityPage.config';
import {
  auditData, evidenceChips, formatMs, formatTime, formatTokenUsage, incompleteReason,
  isRawId, isToolNoise, stringField, toolEvidenceLabel, totalTokenUsage,
} from './ObservabilityPage.model';
import { laneForEntry } from './TruthBoard';

export function EntryRow({ entry, sessionTitles }: { entry: AuditLogEntry; sessionTitles: Record<string, string> }) {
  const [open, setOpen] = useState(false);
  const lane = laneForEntry(entry);
  const cfg = isToolNoise(entry) ? TYPE_CONFIG[entry.type] : LANE_ROW_CONFIG[lane] ?? TYPE_CONFIG[entry.type] ?? TYPE_CONFIG.error;
  const sessionTitle = entry.sessionId ? sessionTitles[entry.sessionId] : undefined;
  const chips = evidenceChips(entry);

  return (
    <div className={`min-w-0 rounded-lg border border-base-300 px-3 py-2 ${cfg.bg} transition-all`} data-testid={`audit-entry-row:${entry.id}`}>
      <div className="flex items-center gap-2 flex-wrap min-w-0">
        {/* type badge */}
        <span className={`shrink-0 flex items-center gap-1 text-2xs font-mono font-semibold px-1.5 py-0.5 rounded ${cfg.cls} bg-base-300`}>
          {cfg.icon}
          {cfg.short}
        </span>

        {/* label — auto-convert bare IDs to FriendlyId */}
        {isRawId(entry.label) ? (
          <FriendlyId id={entry.label} context="Msg" className="flex-1" />
        ) : (
          <span className="text-xs text-base-content/90 flex-1 truncate min-w-0">{entry.label}</span>
        )}

        {/* chunkCount badge for llm_response */}
        {entry.type === 'llm_response' && entry.chunkCount != null && (
          <span className="text-2xs font-mono text-info shrink-0">{entry.chunkCount}c</span>
        )}

        {/* duration */}
        {entry.durationMs != null && (
          <span className={`text-2xs font-mono shrink-0 ${entry.durationMs > 5000 ? 'text-warning' : 'text-muted'}`}>
            {formatMs(entry.durationMs)}
          </span>
        )}

        {/* session */}
        {entry.sessionId && (
          <FriendlyId
            id={entry.sessionId}
            context="Session"
            resolvedTitle={sessionTitle}
            className="shrink-0"
          />
        )}

        {/* time */}
        <span className="text-2xs font-mono text-muted shrink-0">{formatTime(entry.createdAt)}</span>

        {/* expand */}
        {entry.data && (
          <button
            className="shrink-0 grid h-7 w-7 place-items-center rounded text-muted hover:bg-base-300/60 hover:text-base-content/80 ml-0.5"
            onClick={() => setOpen((v) => !v)}
            aria-label="Toggle developer payload"
            title={open ? 'Hide developer payload' : 'Show developer payload'}
          >
            <ChevronDown size={11} className={`transition-transform ${open ? 'rotate-180' : ''}`} />
          </button>
        )}
      </div>

      {chips.length > 0 && (
        <div className="mt-1.5 flex flex-wrap gap-1.5">
          {chips.map((chip) => (
            <span key={chip} className="max-w-full truncate rounded border border-base-300 bg-base-300/35 px-1.5 py-0.5 text-2xs font-mono text-muted" title={chip}>
              {chip}
            </span>
          ))}
        </div>
      )}

      {open && entry.data && (
        <div className="mt-2 rounded border border-base-300/70 bg-base-300/35 p-2">
          <div className="mb-1 flex items-center justify-between gap-2 text-2xs uppercase tracking-[0.14em] text-muted">
            <span>Developer payload</span>
            <span>raw json</span>
          </div>
          <pre className="max-h-40 overflow-x-auto rounded bg-base-100/80 px-2 py-1.5 text-2xs font-mono text-muted whitespace-pre-wrap break-words">
            {JSON.stringify(entry.data, null, 2)}
          </pre>
        </div>
      )}
    </div>
  );
}

export function ArchitectureRunGroup({ entries, runId, sessionTitles }: { entries: AuditLogEntry[]; runId: string; sessionTitles: Record<string, string> }) {
  const [open, setOpen] = useState(false);
  const sorted = [...entries].sort((left, right) => left.createdAt - right.createdAt);
  const latest = sorted.at(-1);
  const eventTypes = new Set(sorted.map((entry) => stringField(auditData(entry), 'eventType')).filter(Boolean));
  const nodes = new Set(sorted.map((entry) => stringField(auditData(entry), 'nodeId')).filter(Boolean));
  const proofTools = new Set(sorted.map((entry) => toolEvidenceLabel(entry)).filter(Boolean));
  const incompleteCount = sorted.filter((entry) => incompleteReason(entry)).length;
  const hasFinal = sorted.some((entry) => stringField(auditData(entry), 'eventType') === 'final_artifact' || entry.label.includes('final_artifact'));
  const tokenUsage = totalTokenUsage(sorted);

  return (
    <div className="min-w-0 rounded-lg border border-warning/25 bg-warning/10 px-3 py-2" data-testid="architecture-run-group">
      <button
        type="button"
        className="flex min-h-[32px] w-full min-w-0 items-center gap-2 text-left"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        <span className="shrink-0 flex items-center gap-1 rounded bg-base-300 px-1.5 py-0.5 text-2xs font-mono font-semibold text-warning">
          <Zap size={12} />
          Run
        </span>
        <span className="min-w-0 flex-1 truncate text-xs font-semibold text-base-content/90">
          Architecture run {runId.length > 12 ? `${runId.slice(0, 10)}...` : runId}
        </span>
        <span className="shrink-0 rounded border border-warning/25 bg-base-300/40 px-1.5 py-0.5 text-2xs font-mono text-muted">
          {sorted.length} events
        </span>
        <span className="hidden shrink-0 rounded border border-base-300 bg-base-300/35 px-1.5 py-0.5 text-2xs font-mono text-muted sm:inline">
          {nodes.size} nodes
        </span>
        {hasFinal && (
          <span className="hidden shrink-0 rounded border border-success/25 bg-success/10 px-1.5 py-0.5 text-2xs font-mono text-success sm:inline">
            final
          </span>
        )}
        {proofTools.size > 0 && (
          <span className="shrink-0 rounded border border-success/25 bg-success/10 px-1.5 py-0.5 text-2xs font-mono text-success">
            proof {proofTools.size}
          </span>
        )}
        {tokenUsage && (
          <span className="shrink-0 rounded border border-info/25 bg-info/10 px-1.5 py-0.5 text-2xs font-mono text-info" title={formatTokenUsage(tokenUsage)}>
            {formatTokenUsage(tokenUsage)}
          </span>
        )}
        {incompleteCount > 0 && (
          <span className="shrink-0 rounded border border-warning/30 bg-warning/10 px-1.5 py-0.5 text-2xs font-mono text-warning">
            incomplete {incompleteCount}
          </span>
        )}
        <span className="shrink-0 text-2xs font-mono text-muted">{latest ? formatTime(latest.createdAt) : ''}</span>
        <ChevronDown size={12} className={`shrink-0 text-muted transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {[...eventTypes].slice(0, 6).map((eventType) => (
          <span key={eventType} className="rounded border border-base-300 bg-base-300/35 px-1.5 py-0.5 text-2xs font-mono text-muted">
            {eventType}
          </span>
        ))}
        {[...proofTools].slice(0, 4).map((toolName) => (
          <span key={toolName} className="rounded border border-success/25 bg-success/10 px-1.5 py-0.5 text-2xs font-mono text-success">
            {toolName}
          </span>
        ))}
        {incompleteCount > 0 && (
          <span className="rounded border border-warning/30 bg-warning/10 px-1.5 py-0.5 text-2xs font-mono text-warning">
            incomplete output
          </span>
        )}
        {tokenUsage && (
          <span className="rounded border border-info/25 bg-info/10 px-1.5 py-0.5 text-2xs font-mono text-info">
            {formatTokenUsage(tokenUsage)}
          </span>
        )}
      </div>
      {open && (
        <div className="mt-2 space-y-1.5">
          {sorted.map((entry) => (
            <EntryRow key={entry.id} entry={entry} sessionTitles={sessionTitles} />
          ))}
        </div>
      )}
    </div>
  );
}

export function SessionWorkflowGroup({ entries, sessionId, sessionTitles }: { entries: AuditLogEntry[]; sessionId: string; sessionTitles: Record<string, string> }) {
  const [open, setOpen] = useState(false);
  const sorted = [...entries].sort((left, right) => left.createdAt - right.createdAt);
  const latest = sorted.at(-1);
  const tokenUsage = totalTokenUsage(sorted);
  const lanes = new Set(sorted.map(laneForEntry));
  const proofTools = new Set(sorted.map((entry) => toolEvidenceLabel(entry)).filter(Boolean));
  const incompleteCount = sorted.filter((entry) => incompleteReason(entry)).length;
  const title = sessionTitles[sessionId] ?? sessionId;

  return (
    <div className="min-w-0 rounded-lg border border-base-300 bg-base-200/35 px-3 py-2" data-testid="session-workflow-group">
      <button
        type="button"
        className="flex min-h-[32px] w-full min-w-0 items-center gap-2 text-left"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
      >
        <span className="shrink-0 flex items-center gap-1 rounded bg-base-300 px-1.5 py-0.5 text-2xs font-mono font-semibold text-info">
          <BrainCircuit size={12} />
          Chat
        </span>
        <span className="min-w-0 flex-1 truncate text-xs font-semibold text-base-content/90">
          {title}
        </span>
        <span className="shrink-0 rounded border border-base-300 bg-base-300/35 px-1.5 py-0.5 text-2xs font-mono text-muted">
          {sorted.length} events
        </span>
        {tokenUsage && (
          <span className="hidden shrink-0 rounded border border-info/25 bg-info/10 px-1.5 py-0.5 text-2xs font-mono text-info sm:inline" title={formatTokenUsage(tokenUsage)}>
            {formatTokenUsage(tokenUsage)}
          </span>
        )}
        <span className="shrink-0 text-2xs font-mono text-muted">{latest ? formatTime(latest.createdAt) : ''}</span>
        <ChevronDown size={12} className={`shrink-0 text-muted transition-transform ${open ? 'rotate-180' : ''}`} />
      </button>
      <div className="mt-1.5 flex flex-wrap gap-1.5">
        {[...lanes].slice(0, 5).map((lane) => (
          <span key={lane} className="rounded border border-base-300 bg-base-300/35 px-1.5 py-0.5 text-2xs font-mono text-muted">
            {lane}
          </span>
        ))}
        {[...proofTools].slice(0, 3).map((toolName) => (
          <span key={toolName} className="rounded border border-success/25 bg-success/10 px-1.5 py-0.5 text-2xs font-mono text-success">
            {toolName}
          </span>
        ))}
        {incompleteCount > 0 && (
          <span className="rounded border border-warning/30 bg-warning/10 px-1.5 py-0.5 text-2xs font-mono text-warning">
            incomplete output
          </span>
        )}
      </div>
      {open && (
        <div className="mt-2 space-y-1.5">
          {sorted.map((entry) => (
            <EntryRow key={entry.id} entry={entry} sessionTitles={sessionTitles} />
          ))}
        </div>
      )}
    </div>
  );
}
