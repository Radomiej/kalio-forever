import { useState } from 'react';
import { ChevronLeft, ChevronRight, ImageOff } from 'lucide-react';
import { getSessionVfsServeUrl } from '../../../services/apiClient';
import type { StoryCardState, StoryVisit } from './executionGraphStory.types';
import { describeVerdict } from './executionGraphStory.summary';
import { STORY_LAYOUT } from './executionGraphStory.geometry';
import { isRenderOverwrittenLater, resolveStoryKeyOutput, storyRenderPath } from './storyOutputRenderers';


const STATE_CLASS: Record<StoryCardState, string> = {
  queued: 'border-base-content/25 bg-base-200/30 text-base-content/60',
  running: 'border-sky-400/70 bg-sky-500/10 shadow-[0_0_0_3px_rgba(56,189,248,0.18)] animate-pulse',
  waiting: 'border-amber-400/80 bg-amber-500/10 shadow-[0_0_0_3px_rgba(251,191,36,0.2)]',
  done: 'border-emerald-500/35 bg-base-100',
  failed: 'border-rose-500/70 bg-rose-500/10',
  stopped: 'border-base-content/40 bg-base-200/50',
  interrupted: 'border-amber-600/60 border-dashed bg-base-200/40',
  skipped: 'border-dashed border-base-content/20 bg-transparent text-base-content/40',
};

const STATE_BADGE: Record<StoryCardState, string> = {
  queued: 'badge-ghost',
  running: 'badge-info',
  waiting: 'badge-warning',
  done: 'badge-success',
  failed: 'badge-error',
  stopped: 'badge-neutral',
  interrupted: 'badge-warning badge-outline',
  skipped: 'badge-ghost badge-outline',
};

const STATE_LABEL: Record<StoryCardState, string> = {
  queued: 'queued',
  running: 'running',
  waiting: 'waiting for approval',
  done: 'done',
  failed: 'failed',
  stopped: 'stopped',
  interrupted: 'interrupted',
  skipped: 'skipped',
};

export function formatStoryDuration(ms: number | undefined): string | null {
  if (ms === undefined || !Number.isFinite(ms)) return null;
  if (ms < 1_000) return `${ms} ms`;
  const seconds = Math.round(ms / 1_000);
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

function KeyOutput({ visit }: { visit: StoryVisit }) {
  const output = resolveStoryKeyOutput(visit);
  if (output.kind === 'failure') return <p className="line-clamp-2 text-rose-200">{output.message}</p>;
  if (output.kind === 'verdict') {
    const tone = output.verdict.state === 'accepted' ? 'badge-success' : output.verdict.state === 'sent_back' ? 'badge-error' : 'badge-ghost';
    return (
      <div className="space-y-0.5">
        <div className="flex flex-wrap items-center gap-1">
          <span className={`badge badge-sm ${tone}`} data-testid="story-verdict-badge">{describeVerdict(output.verdict, false)}</span>
          {output.verdict.blockingCount > 0 && <span className="text-rose-300">{output.verdict.blockingCount} blocking</span>}
          {output.verdict.state === 'not_parsed' && <span className="text-base-content/50">verdict not parsed</span>}
        </div>
        {output.firstFix && (
          <p className="line-clamp-2 text-base-content/75">
            {output.firstFix.part ? <span className="font-medium">{output.firstFix.part}: </span> : null}
            {output.firstFix.text}
            {output.moreFixes > 0 && <span className="text-base-content/45"> +{output.moreFixes} more</span>}
          </p>
        )}
      </div>
    );
  }
  if (output.kind === 'final') return <p className="line-clamp-2"><span className="font-medium">Final: </span>{output.firstLine}</p>;
  if (output.kind === 'fan-out') return <p className="text-base-content/70">Fan-out to {output.targets.join(', ')}</p>;
  if (output.kind === 'text') return <p className="line-clamp-2 text-base-content/75">{output.text}</p>;
  return null;
}

function Thumbnail({ visit, rootSessionId, fileUpdatedAt }: { visit: StoryVisit; rootSessionId: string | undefined; fileUpdatedAt: Record<string, number> }) {
  const [failed, setFailed] = useState(false);
  const path = storyRenderPath(visit);
  if (!path || !rootSessionId) return null;
  const overwritten = isRenderOverwrittenLater(visit, fileUpdatedAt[path]);
  return (
    <div className="relative h-20 w-full overflow-hidden rounded-md border border-base-300 bg-base-300/40">
      {overwritten ? (
        <div className="flex h-full items-center justify-center text-[11px] text-amber-200" data-testid="story-render-overwritten">
          {visit.renderName}: overwritten later
        </div>
      ) : failed ? (
        <div className="flex h-full items-center justify-center gap-1 text-[11px] text-base-content/50">
          <ImageOff size={12} /> {visit.renderName} not available
        </div>
      ) : (
        <img
          src={getSessionVfsServeUrl(rootSessionId, path)}
          alt={`Render ${visit.renderName}`}
          loading="lazy"
          className="h-full w-full object-contain"
          onError={() => setFailed(true)}
          data-testid="story-card-thumbnail"
        />
      )}
      <span className="absolute bottom-0.5 left-1 rounded bg-base-100/80 px-1 text-[10px]">{visit.renderName}</span>
    </div>
  );
}

export interface ExecutionGraphStoryCardProps {
  visit: StoryVisit;
  laneLabel: string;
  stackSize: number;
  stackPosition: number;
  rootSessionId?: string;
  /** Branch session of this visit (from its turns, else the lane). */
  sessionId?: string;
  fileUpdatedAt: Record<string, number>;
  now: number;
  selected: boolean;
  onSelect: (visitKey: string) => void;
  onCycleStack: (direction: -1 | 1) => void;
  onOpenSession?: (sessionId: string) => void;
}

export function ExecutionGraphStoryCard({
  visit, laneLabel, stackSize, stackPosition, rootSessionId, sessionId, fileUpdatedAt, now, selected, onSelect, onCycleStack, onOpenSession,
}: ExecutionGraphStoryCardProps) {
  const duration = visit.state === 'running' && visit.startedAt !== undefined
    ? formatStoryDuration(now - visit.startedAt)
    : formatStoryDuration(visit.durationMs);
  const carry = visit.carryOver;
  return (
    <div
      role="button"
      tabIndex={0}
      aria-pressed={selected}
      data-testid="story-card"
      data-visit-key={visit.key}
      data-state={visit.state}
      onClick={() => onSelect(visit.key)}
      onKeyDown={(event) => {
        if (event.key === 'Enter' || event.key === ' ') {
          event.preventDefault();
          onSelect(visit.key);
        }
      }}
      style={{ width: STORY_LAYOUT.cardWidth, height: STORY_LAYOUT.cardHeight }}
      className={`relative flex flex-col gap-1.5 overflow-hidden rounded-xl border p-2.5 text-xs transition-colors ${STATE_CLASS[visit.state]} ${selected ? 'ring-2 ring-primary' : ''}`}
    >
      {stackSize > 1 && (
        <div className="absolute right-1.5 top-1.5 flex items-center gap-0.5 rounded bg-base-100/90 px-1 text-[10px]" data-testid="story-card-stack">
          <button type="button" className="btn btn-ghost btn-xs h-4 min-h-0 px-0" aria-label="Older visit" onClick={(event) => { event.stopPropagation(); onCycleStack(-1); }}>
            <ChevronLeft size={11} />
          </button>
          <span>{stackPosition}/{stackSize} ×{stackSize}</span>
          <button type="button" className="btn btn-ghost btn-xs h-4 min-h-0 px-0" aria-label="Newer visit" onClick={(event) => { event.stopPropagation(); onCycleStack(1); }}>
            <ChevronRight size={11} />
          </button>
        </div>
      )}
      <div className="flex items-center gap-1.5 pr-16">
        <span className="truncate font-semibold">{laneLabel}</span>
        {!visit.placeholder && <span className="text-base-content/45">#{visit.ordinal}</span>}
      </div>
      <div className="flex flex-wrap items-center gap-1">
        <span className={`badge badge-sm ${STATE_BADGE[visit.state]}`} data-testid="story-card-state">{STATE_LABEL[visit.state]}</span>
        {duration && <span className="text-base-content/50">{duration}</span>}
        {visit.contractRetries > 0 && <span className="badge badge-sm badge-outline badge-warning">retry ×{visit.contractRetries}</span>}
      </div>
      <Thumbnail visit={visit} rootSessionId={rootSessionId} fileUpdatedAt={fileUpdatedAt} />
      <div className="min-h-0 flex-1 overflow-hidden"><KeyOutput visit={visit} /></div>
      {carry && (
        <p className="truncate text-sky-200/80" title={carry.fixes.map((fix) => fix.text).join('\n')}>
          addressing {carry.fixes.length} fix{carry.fixes.length === 1 ? '' : 'es'} from {carry.fromLabel} r{carry.fromRound}
        </p>
      )}
      {visit.state === 'waiting' && sessionId && onOpenSession && (
        <button type="button" className="btn btn-warning btn-xs" data-testid="story-card-open-approval" onClick={(event) => { event.stopPropagation(); onOpenSession(sessionId); }}>
          Review approval
        </button>
      )}
      {visit.tools.length > 0 && (
        <div className="flex flex-wrap gap-1" data-testid="story-card-tools">
          {visit.tools.map((tool) => (
            <span key={tool.name} className={`rounded border px-1 text-[10px] ${tool.failed > 0 ? 'border-rose-500/60 text-rose-200' : 'border-base-300 text-base-content/70'}`}>
              {tool.name} ×{tool.count}{tool.failed > 0 ? ` (${tool.failed} failed)` : ''}{tool.running > 0 ? ' …' : ''}
            </span>
          ))}
        </div>
      )}
    </div>
  );
}
