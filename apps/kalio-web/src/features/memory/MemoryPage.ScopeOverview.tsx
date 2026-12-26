import type { ReactNode } from 'react';
import { Database, Globe2, Users } from 'lucide-react';
import type { MemoryScopeStats, MemoryScopeSummary } from '@kalio/types';

function formatKb(size: number) {
  return `${(size / 1024).toFixed(1)} KB`;
}

function ScopeCard({ stat, icon, selected, onClick, testId }: {
  stat: MemoryScopeStats; icon: ReactNode; selected: boolean; onClick: () => void; testId: string;
}) {
  return (
    <button
      type="button"
      className={`min-h-20 rounded-xl border px-4 py-3 text-left transition ${
        selected
          ? 'border-primary/60 bg-primary/12 text-base-content'
          : 'border-base-300 bg-base-200/40 hover:border-primary/50 hover:bg-base-200/70'
      }`}
      onClick={onClick}
      aria-pressed={selected}
      data-testid={testId}
    >
      <span className="flex items-start justify-between gap-3">
        <span className="flex min-w-0 items-center gap-2">
          <span className="text-primary">{icon}</span>
          <span className="truncate text-sm font-semibold">{stat.label}</span>
        </span>
        <span className="badge badge-sm badge-ghost">{stat.count}</span>
      </span>
      <span className="mt-3 flex items-center gap-3 text-xs text-muted">
        <span>Stored memory</span>
        <span>{formatKb(stat.size)}</span>
      </span>
    </button>
  );
}

function EmptyScopeChip({ stat, selected, onClick, testId }: {
  stat: MemoryScopeStats; selected: boolean; onClick: () => void; testId: string;
}) {
  return (
    <button
      type="button"
      className={`inline-flex items-center gap-1.5 rounded-md border px-2.5 py-1 text-xs transition pointer-coarse:min-h-9 ${
        selected ? 'border-primary/60 bg-primary/12 text-base-content' : 'border-base-300 text-base-content/70 hover:border-primary/50'
      }`}
      onClick={onClick}
      aria-pressed={selected}
      data-testid={testId}
    >
      <Users size={12} aria-hidden="true" />
      {stat.label}
    </button>
  );
}

/** Scope cards for memory that has entries; scopes without entries collapse into one row of chips. */
export function MemoryScopeOverview({ summary, selectedScopeId, onSelect }: {
  summary: MemoryScopeSummary; selectedScopeId: string; onSelect: (scopeId: string) => void;
}) {
  const filled = summary.personas.filter((stat) => stat.count > 0);
  const empty = summary.personas.filter((stat) => stat.count === 0);
  return (
    <div className="mb-4 space-y-3" data-testid="memory-scope-overview">
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4">
        <ScopeCard
          stat={{ id: 'all', label: 'All memory', count: summary.totalCount, size: summary.totalSize }}
          icon={<Database size={16} />} selected={selectedScopeId === 'all'} onClick={() => onSelect('all')} testId="memory-scope-all"
        />
        <ScopeCard
          stat={summary.webSearch} icon={<Globe2 size={16} />} selected={selectedScopeId === 'web_search'}
          onClick={() => onSelect('web_search')} testId="memory-scope-web_search"
        />
        {filled.map((stat) => (
          <ScopeCard key={stat.id} stat={stat} icon={<Users size={16} />} selected={selectedScopeId === stat.id}
            onClick={() => onSelect(stat.id)} testId={`memory-scope-persona-${stat.id}`} />
        ))}
      </div>
      {empty.length > 0 && (
        <details className="group" open={empty.some((stat) => stat.id === selectedScopeId) || undefined} data-testid="memory-scope-empty">
          <summary className="cursor-pointer text-xs font-medium text-muted hover:text-base-content">
            No memory yet · {empty.length} personas <span className="text-primary group-open:hidden">Show</span>
          </summary>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {empty.map((stat) => (
              <EmptyScopeChip key={stat.id} stat={stat} selected={selectedScopeId === stat.id}
                onClick={() => onSelect(stat.id)} testId={`memory-scope-persona-${stat.id}`} />
            ))}
          </div>
        </details>
      )}
    </div>
  );
}
