import { BrainCircuit, Pause, Play, RefreshCw, Search, ShieldAlert, Trash2, Wrench, X, XCircle, Zap } from 'lucide-react';
import type { AuditLogEntry, AuditRetentionStatus, AuditType } from '@kalio/types';
import { ALL_TYPES, TIME_RANGES, TYPE_CONFIG, type AuditViewMode, type TimeRange } from './ObservabilityPage.config';
import { formatCompactNumber } from './ObservabilityPage.model';
import { TruthBoard, laneForEntry } from './TruthBoard';

const LANE_STATS = [
  { id: 'llm', label: 'LLM', icon: <BrainCircuit size={12} />, cls: 'text-info' },
  { id: 'subagents', label: 'Sub-agents', icon: <Wrench size={12} />, cls: 'text-indigo-300' },
  { id: 'architecture', label: 'Architecture', icon: <Zap size={12} />, cls: 'text-warning' },
  { id: 'hooks', label: 'HITL', icon: <ShieldAlert size={12} />, cls: 'text-purple-300' },
  { id: 'errors', label: 'Errors', icon: <XCircle size={12} />, cls: 'text-error' },
] as const;

function StatsBar({ entries }: { entries: AuditLogEntry[] }) {
  const counts = LANE_STATS.map((lane) => ({
    ...lane,
    count: entries.filter((entry) => laneForEntry(entry) === lane.id).length,
  })).filter((lane) => lane.count > 0);

  if (counts.length === 0) return null;

  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1">
      {counts.map((lane) => {
        return (
          <span key={lane.id} className={`flex items-center gap-1 text-2xs font-mono ${lane.cls}`} title={lane.label}>
            {lane.icon}
            <span>{lane.count}</span>
          </span>
        );
      })}
    </div>
  );
}

function RetentionStrip({ status }: { status: AuditRetentionStatus | null }) {
  if (!status) return null;
  const pressure = status.maxHotRows > 0 ? status.hotRows / status.maxHotRows : 0;
  const pressureClass = pressure >= 0.9
    ? 'text-error border-error/30 bg-error/10'
    : pressure >= 0.7
      ? 'text-warning border-warning/30 bg-warning/10'
      : 'text-muted border-base-300 bg-base-200/35';

  return (
    <div className="flex min-w-0 flex-wrap items-center gap-1.5 rounded border border-base-300 bg-base-200/25 max-sm:hidden px-2.5 py-1 text-2xs text-muted" data-testid="audit-retention-strip">
      <span className="font-semibold uppercase tracking-[0.12em] text-muted">Storage</span>
      <span className={`rounded border px-1.5 py-0.5 font-mono ${pressureClass}`}>
        visible {formatCompactNumber(status.hotRows)}/{formatCompactNumber(status.maxHotRows)}
      </span>
      <span className="rounded border border-base-300 bg-base-300/30 px-1.5 py-0.5 font-mono">
        retention {status.retentionDays}d
      </span>
      <span className={`rounded border px-1.5 py-0.5 font-mono ${status.coldStorageEnabled ? 'border-success/25 bg-success/10 text-success' : 'border-base-300 bg-base-300/30 text-muted'}`}>
        archived {formatCompactNumber(status.archivedRows)}
      </span>
      <span className="rounded border border-base-300 bg-base-300/30 px-1.5 py-0.5 font-mono">
        settings control pruning
      </span>
    </div>
  );
}

interface ObservabilityToolbarProps {
  filtered: AuditLogEntry[];
  totalCount: number;
  workflowCount: number;
  toolCount: number;
  retention: AuditRetentionStatus | null;
  loading: boolean;
  clearing: boolean;
  autoRefresh: boolean;
  viewMode: AuditViewMode;
  timeRange: TimeRange;
  selectedTypes: Set<AuditType>;
  search: string;
  onRefresh: () => void;
  onClear: () => void;
  onAutoRefreshChange: (value: boolean) => void;
  onViewModeChange: (mode: AuditViewMode) => void;
  onTimeRangeChange: (range: TimeRange) => void;
  onToggleType: (type: AuditType) => void;
  onToggleAll: () => void;
  onSearchChange: (value: string) => void;
}

export function ObservabilityToolbar({
  filtered, totalCount, workflowCount, toolCount, retention, loading, clearing, autoRefresh, viewMode, timeRange, selectedTypes, search,
  onRefresh, onClear, onAutoRefreshChange, onViewModeChange, onTimeRangeChange, onToggleType, onToggleAll, onSearchChange,
}: ObservabilityToolbarProps) {
  const allSelected = selectedTypes.size === ALL_TYPES.length;

  return (
    <div className="min-w-0 shrink-0 space-y-3 overflow-x-hidden border-b border-base-300/70 bg-base-100 px-4 py-3">
      {/* Row 1: title + stats + refresh */}
      <div className="flex min-w-0 flex-wrap items-center gap-2 sm:gap-3">
        <span className="text-sm font-semibold text-base-content">Audit Truth Board</span>
        <div className="flex-1 min-w-0">
          <StatsBar entries={filtered} />
        </div>
        <button
          className={`btn btn-ghost btn-xs gap-1 ${loading ? 'opacity-60' : ''}`}
          onClick={onRefresh}
          title="Refresh now"
          disabled={loading}
        >
          <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
          <span className="hidden text-xs sm:inline">Refresh</span>
        </button>
        <button
          className={`btn btn-ghost btn-xs gap-1 text-error hover:text-error ${clearing ? 'opacity-60' : ''}`}
          onClick={onClear}
          title="Clear all audit log entries"
          disabled={clearing}
        >
          <Trash2 size={12} />
          <span className="hidden text-xs sm:inline">Clear</span>
        </button>
        <button
          className={`btn btn-ghost btn-xs gap-1 ${autoRefresh ? 'text-info' : 'text-muted'}`}
          onClick={() => onAutoRefreshChange(!autoRefresh)}
          title={autoRefresh ? 'Pause auto-refresh' : 'Resume auto-refresh'}
        >
          {autoRefresh ? <Pause size={12} /> : <Play size={12} />}
          <span className="hidden text-xs sm:inline">{autoRefresh ? 'Live' : 'Paused'}</span>
        </button>
      </div>

      <TruthBoard entries={filtered} />
      <RetentionStrip status={retention} />

      {/* Row 2: view mode + time range pills */}
      <div className="flex items-center gap-1.5 flex-wrap max-sm:-mx-4 max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:px-4 max-sm:*:shrink-0">
        <button
          type="button"
          data-testid="audit-view-workflow"
          onClick={() => onViewModeChange('workflow')}
          className={`min-h-8 pointer-coarse:min-h-9 rounded-md border px-3 py-1 text-xs font-semibold transition-colors ${
            viewMode === 'workflow'
              ? 'bg-sky-500/20 text-info border-sky-500/40'
              : 'border-base-300 text-muted hover:border-base-content/50 hover:text-base-content/80'
          }`}
          title="Show workflow events: LLM, sub-agents, architecture, HITL, and errors"
        >
          Workflow <span className="font-mono text-2xs">{workflowCount}</span>
        </button>
        <button
          type="button"
          data-testid="audit-view-tools"
          onClick={() => onViewModeChange('tools')}
          className={`min-h-8 pointer-coarse:min-h-9 rounded-md border px-3 py-1 text-xs font-semibold transition-colors ${
            viewMode === 'tools'
              ? 'bg-emerald-500/15 text-success border-emerald-500/35'
              : 'border-base-300 text-muted hover:border-base-content/50 hover:text-base-content/80'
          }`}
          title="Show tool and VFS rows"
        >
          Tools <span className="font-mono text-2xs">{toolCount}</span>
        </button>
        <button
          type="button"
          data-testid="audit-view-all"
          onClick={() => onViewModeChange('all')}
          className={`min-h-8 pointer-coarse:min-h-9 rounded-md border px-3 py-1 text-xs font-semibold transition-colors ${
            viewMode === 'all'
              ? 'bg-base-300 text-base-content/75 border-base-300'
              : 'border-base-300 text-muted hover:border-base-content/50 hover:text-base-content/80'
          }`}
          title="Show every audit row"
        >
          All <span className="font-mono text-2xs">{totalCount}</span>
        </button>
        <span className="text-base-content/20 text-xs mx-1">|</span>
        {TIME_RANGES.map((r) => (
          <button
            key={r.id}
            onClick={() => onTimeRangeChange(r.id)}
            className={`min-h-8 pointer-coarse:min-h-9 rounded-full border px-3 py-1 text-xs font-medium transition-colors ${
              timeRange === r.id
                ? 'bg-sky-500/20 text-info border-sky-500/40'
                : 'border-base-300 text-muted hover:border-base-content/30 hover:text-base-content/85'
            }`}
          >
            {r.label}
          </button>
        ))}
        <span className="text-base-content/20 text-xs ml-1">|</span>
        <span className="font-mono text-xs text-muted">{filtered.length} events</span>
      </div>

      {/* Row 3: type filter chips */}
      <div className="flex items-center gap-1 flex-wrap max-sm:-mx-4 max-sm:flex-nowrap max-sm:overflow-x-auto max-sm:px-4 max-sm:*:shrink-0">
        <button
          className={`min-h-8 pointer-coarse:min-h-9 rounded border px-2.5 py-1 text-2xs font-medium transition-colors ${
            allSelected
              ? 'bg-base-300 text-base-content/70 border-base-300'
              : 'border-dashed border-base-300 text-muted'
          }`}
          onClick={onToggleAll}
        >
          {allSelected ? 'All' : 'None'}
        </button>
        {ALL_TYPES.map((t) => {
          const cfg = TYPE_CONFIG[t];
          const active = selectedTypes.has(t);
          return (
            <button
              key={t}
              onClick={() => onToggleType(t)}
              className={`flex min-h-8 pointer-coarse:min-h-9 items-center gap-1 rounded border px-2.5 py-1 text-2xs font-medium transition-colors ${
                active
                  ? `${cfg.bg} ${cfg.cls} border-current/30`
                  : 'border-base-300 text-muted opacity-80'
              }`}
            >
              {cfg.icon}
              {cfg.short}
            </button>
          );
        })}
      </div>

      {/* Row 4: search */}
      <div className="flex items-center gap-1.5">
        <div className="relative min-w-0 flex-1">
          <Search size={12} className="pointer-events-none absolute left-2.5 top-1/2 z-10 -translate-y-1/2 text-muted" />
          <input
            type="text"
            data-testid="audit-search-input"
            aria-label="Filter audit events"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Filter by run id, label, session, node, file path, or audit data..."
            className="input input-bordered input-xs w-full pl-7 text-xs pointer-coarse:min-h-9"
          />
        </div>
        {search && (
          <button
            type="button"
            aria-label="Clear audit search"
            className="grid h-6 w-6 pointer-coarse:h-9 pointer-coarse:w-9 shrink-0 place-items-center rounded text-muted hover:bg-base-300/70 hover:text-base-content/80"
            onClick={() => onSearchChange('')}
          >
            <X size={12} />
          </button>
        )}
      </div>
    </div>
  );
}
