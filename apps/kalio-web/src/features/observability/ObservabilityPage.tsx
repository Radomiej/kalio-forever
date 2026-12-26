import { useState, useEffect, useRef, useCallback, type UIEvent } from 'react';
import { Zap } from 'lucide-react';
import type { AuditType, AuditLogEntry, AuditRetentionStatus } from '@kalio/types';
import { useSessionStore } from '../../store/sessionStore';
import { decisionSettingsRequest } from '../settings/decision-settings.transport';
import { ALL_TYPES, TIME_RANGES, WORKFLOW_LANES, type AuditViewMode, type TimeRange } from './ObservabilityPage.config';
import { architectureRunId, buildWorkflowRows, formatDate, isSameDay, isToolNoise, searchableAuditText } from './ObservabilityPage.model';
import { ArchitectureRunGroup, EntryRow, SessionWorkflowGroup } from './ObservabilityPage.Rows';
import { ObservabilityToolbar } from './ObservabilityPage.Toolbar';
import { laneForEntry } from './TruthBoard';

export function ObservabilityPage() {
  const sessions = useSessionStore((s) => s.sessions);
  const sessionTitles = Object.fromEntries(
    sessions.filter((s) => s.title).map((s) => [s.id, s.title]),
  ) as Record<string, string>;

  const [entries, setEntries] = useState<AuditLogEntry[]>([]);
  const [retention, setRetention] = useState<AuditRetentionStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [clearing, setClearing] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [selectedTypes, setSelectedTypes] = useState<Set<AuditType>>(new Set(ALL_TYPES));
  const [timeRange, setTimeRange] = useState<TimeRange>('all');
  const [viewMode, setViewMode] = useState<AuditViewMode>('workflow');
  const [search, setSearch] = useState('');
  const bottomRef = useRef<HTMLDivElement>(null);
  const [atBottom, setAtBottom] = useState(false);

  const load = useCallback(async () => {
    try {
      const range = TIME_RANGES.find((r) => r.id === timeRange);
      const params = new URLSearchParams({ limit: '1000', source: 'all' });
      if (range?.ms) {
        params.set('since', String(Date.now() - range.ms));
      }
      if (selectedTypes.size < ALL_TYPES.length) {
        params.set('type', [...selectedTypes].join(','));
      }
      const res = await fetch(`/api/audit-log?${params}`);
      if (res.ok) {
        const data = await res.json() as AuditLogEntry[];
        setEntries(data);
      }
      const retentionRes = await fetch('/api/audit-log/retention');
      if (retentionRes.ok) {
        setRetention(await retentionRes.json() as AuditRetentionStatus);
      }
    } catch (err) {
      console.warn('[ObservabilityPage] Failed to load audit events', err);
    } finally {
      setLoading(false);
    }
  }, [timeRange, selectedTypes]);

  const refresh = useCallback(async () => {
    setLoading(true);
    await load();
  }, [load]);

  const clearLogs = async () => {
    if (!window.confirm('Clear all audit log entries? This cannot be undone.')) return;
    setClearing(true);
    try {
      await decisionSettingsRequest('/api/audit-log/clear', { method: 'PUT', body: JSON.stringify({ confirm: true }) });
      await load();
    } catch (err) {
      console.warn('[ObservabilityPage] Failed to clear audit log', err);
    } finally {
      setClearing(false);
    }
  };

  // Initial load + on filter change
  useEffect(() => { void load(); }, [load]);

  // Auto-refresh (only for live/short ranges)
  useEffect(() => {
    if (!autoRefresh || timeRange === 'all' || timeRange === '7d') return;
    const id = setInterval(() => { void load(); }, 3000);
    return () => clearInterval(id);
  }, [autoRefresh, timeRange, load]);

  // Auto-scroll to bottom when new entries arrive and user is already at bottom
  useEffect(() => {
    if (atBottom) {
      bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
    }
  }, [entries.length, atBottom]);

  // The page scrolls on phones, the event list on wider screens; scroll events do not bubble, so both report here.
  const handleScroll = (event: UIEvent<HTMLDivElement>) => {
    const el = event.currentTarget;
    const threshold = 40;
    setAtBottom(el.scrollHeight - el.scrollTop - el.clientHeight < threshold);
  };

  // Filtering
  const filtered = entries.filter((e) => {
    if (!selectedTypes.has(e.type)) return false;
    const lane = laneForEntry(e);
    const toolNoise = isToolNoise(e);
    if (viewMode === 'workflow' && !WORKFLOW_LANES.has(lane) && !(toolNoise && architectureRunId(e))) return false;
    if (viewMode === 'tools' && lane !== 'tools' && !toolNoise) return false;
    if (search && !searchableAuditText(e).includes(search.toLowerCase())) return false;
    return true;
  }).sort((left, right) => right.createdAt - left.createdAt || right.id.localeCompare(left.id));
  const workflowCount = entries.filter((entry) => selectedTypes.has(entry.type) && WORKFLOW_LANES.has(laneForEntry(entry)) && !isToolNoise(entry)).length;
  const toolCount = entries.filter((entry) => selectedTypes.has(entry.type) && (laneForEntry(entry) === 'tools' || isToolNoise(entry))).length;

  // Group by day for date separators
  const rows: Array<
    | { kind: 'date'; date: string }
    | { kind: 'entry'; entry: AuditLogEntry }
    | { kind: 'architecture-run'; runId: string; entries: AuditLogEntry[]; createdAt: number }
    | { kind: 'session-group'; sessionId: string; entries: AuditLogEntry[]; createdAt: number }
  > = [];
  let lastDay: number | null = null;
  const grouped = viewMode === 'workflow'
    ? buildWorkflowRows(filtered)
    : filtered.map((entry) => ({ kind: 'entry' as const, entry, createdAt: entry.createdAt }));
  for (const e of grouped) {
    const createdAt = e.kind === 'entry' ? e.entry.createdAt : e.createdAt;
    if (lastDay === null || !isSameDay(lastDay, createdAt)) {
      rows.push({ kind: 'date', date: formatDate(createdAt) });
      lastDay = createdAt;
    }
    rows.push(e);
  }

  const toggleType = (t: AuditType) => {
    setSelectedTypes((prev) => {
      const next = new Set(prev);
      if (next.has(t)) { next.delete(t); } else { next.add(t); }
      return next;
    });
  };

  const allSelected = selectedTypes.size === ALL_TYPES.length;
  const toggleAll = () => {
    setSelectedTypes(allSelected ? new Set() : new Set(ALL_TYPES));
  };

  return (
    <div className="flex h-full min-w-0 flex-col overflow-x-hidden bg-base-100 max-sm:overflow-y-auto" onScroll={handleScroll} data-testid="audit-page">
      <ObservabilityToolbar
        filtered={filtered}
        totalCount={entries.length}
        workflowCount={workflowCount}
        toolCount={toolCount}
        retention={retention}
        loading={loading}
        clearing={clearing}
        autoRefresh={autoRefresh}
        viewMode={viewMode}
        timeRange={timeRange}
        selectedTypes={selectedTypes}
        search={search}
        onRefresh={() => { void refresh(); }}
        onClear={() => { void clearLogs(); }}
        onAutoRefreshChange={setAutoRefresh}
        onViewModeChange={setViewMode}
        onTimeRangeChange={setTimeRange}
        onToggleType={toggleType}
        onToggleAll={toggleAll}
        onSearchChange={setSearch}
      />

      {/* ── Timeline ── On phones the whole page scrolls: the filters above would leave the events no room. */}
      <div
        onScroll={handleScroll}
        data-testid="audit-events"
        className="min-w-0 flex-1 space-y-1 overflow-y-auto overflow-x-hidden px-4 py-3 max-sm:flex-none max-sm:overflow-visible"
      >
        {rows.length === 0 && !loading && (
          <div className="flex flex-col items-center justify-center h-48 gap-2 text-muted">
            <Zap size={32} className="opacity-20" />
            <p className="text-sm">No events match your filters.</p>
            <p className="text-xs">Send a message to generate activity.</p>
          </div>
        )}

        {rows.map((row, i) => {
          if (row.kind === 'date') {
            return (
              <div key={`date-${i}`} className="flex items-center gap-2 py-1">
                <div className="flex-1 h-px bg-base-300" />
                <span className="text-2xs text-muted font-mono">{row.date}</span>
                <div className="flex-1 h-px bg-base-300" />
              </div>
            );
          }
          if (row.kind === 'architecture-run') {
            return <ArchitectureRunGroup key={`arch-${row.runId}-${row.createdAt}`} runId={row.runId} entries={row.entries} sessionTitles={sessionTitles} />;
          }
          if (row.kind === 'session-group') {
            return <SessionWorkflowGroup key={`session-${row.sessionId}-${row.createdAt}`} sessionId={row.sessionId} entries={row.entries} sessionTitles={sessionTitles} />;
          }
          return <EntryRow key={row.entry.id} entry={row.entry} sessionTitles={sessionTitles} />;
        })}

        <div ref={bottomRef} />
      </div>
    </div>
  );
}
