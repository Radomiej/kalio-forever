import type { ReactNode } from 'react';
import { BellRing, Crosshair } from 'lucide-react';
import type { TalkView } from '../../../App.types';
import { getSessionVfsServeUrl } from '../../../services/apiClient';
import { TalkViewSwitcher } from '../TalkViewSwitcher';
import type { StoryScore } from './storyVerdict';
import type { StoryFilmFrame } from './executionGraphStory.summary';

function ScoreSparkline({ series }: { series: Array<{ round: number; score?: StoryScore }> }) {
  const points = series.filter((point): point is { round: number; score: StoryScore } => point.score !== undefined);
  if (points.length === 0) return null;
  const width = 18 * Math.max(points.length, 2);
  const coords = points.map((point, index) => {
    const x = points.length === 1 ? width / 2 : (index / (points.length - 1)) * (width - 4) + 2;
    const y = 18 - (point.score.value / point.score.scale) * 16;
    return { x, y, point };
  });
  const title = points.map((point) => `R${point.round}: ${point.score.value}/${point.score.scale} (${point.score.label})`).join(', ');
  return (
    <span className="inline-flex items-center gap-1 text-[11px] text-base-content/60" title={title} data-testid="story-score-sparkline">
      <svg width={width} height={20} aria-label={`Lowest judge score per round: ${title}`}>
        <polyline points={coords.map((c) => `${c.x},${c.y}`).join(' ')} fill="none" stroke="currentColor" strokeWidth={1.5} className="text-emerald-300" />
        {coords.map((c) => <circle key={c.point.round} cx={c.x} cy={c.y} r={2} className="fill-emerald-300" />)}
      </svg>
      {points[points.length - 1].score.value}/{points[points.length - 1].score.scale}
    </span>
  );
}

function Filmstrip({ frames, rootSessionId }: { frames: StoryFilmFrame[]; rootSessionId?: string }) {
  if (!rootSessionId || frames.length === 0) return null;
  return (
    <div className="flex gap-2 overflow-x-auto px-3 pb-2" data-testid="story-filmstrip">
      {frames.map((frame) => {
        const url = getSessionVfsServeUrl(rootSessionId, frame.path);
        return (
          <a key={`${frame.label}:${frame.path}`} href={url} target="_blank" rel="noreferrer" className="shrink-0 text-center text-[10px] text-base-content/60" title={frame.path}>
            <img src={url} alt={frame.label} loading="lazy" className="h-14 w-20 rounded border border-base-300 bg-base-300/40 object-contain" />
            <span className="block max-w-20 truncate">{frame.label}</span>
          </a>
        );
      })}
    </div>
  );
}

export interface ExecutionGraphStoryHeaderProps {
  title: string;
  nowLine: string;
  attention: { count: number; reasons: string[] };
  live: boolean;
  followLive: boolean;
  onFollowLiveChange: (value: boolean) => void;
  scoreSeries: Array<{ round: number; score?: StoryScore }>;
  filmstrip: StoryFilmFrame[];
  rootSessionId?: string;
  modeSwitch: ReactNode;
  talkView: TalkView;
  onTalkViewChange: (view: TalkView) => void;
  sidebarExpand?: ReactNode;
  error: string | null;
}

export function ExecutionGraphStoryHeader({
  title, nowLine, attention, live, followLive, onFollowLiveChange, scoreSeries, filmstrip, rootSessionId,
  modeSwitch, talkView, onTalkViewChange, sidebarExpand, error,
}: ExecutionGraphStoryHeaderProps) {
  return (
    <div className="shrink-0 border-b border-base-300 bg-base-100">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2">
        {sidebarExpand}
        <h2 className="truncate text-base font-semibold tracking-tight sm:text-lg" title={title}>{title}</h2>
        <TalkViewSwitcher value={talkView} onChange={onTalkViewChange} />
        {modeSwitch}
        <div className="ml-auto flex items-center gap-2">
          <ScoreSparkline series={scoreSeries} />
          {attention.count > 0 && (
            <span className="badge badge-warning gap-1" title={attention.reasons.join('\n')} data-testid="story-attention">
              <BellRing size={12} /> needs you: {attention.count}
            </span>
          )}
          {live && (
            <button
              type="button"
              className={`btn btn-xs gap-1 ${followLive ? 'btn-info' : 'btn-ghost'}`}
              aria-pressed={followLive}
              onClick={() => onFollowLiveChange(!followLive)}
              data-testid="story-follow-live"
            >
              <Crosshair size={12} /> Follow live
            </button>
          )}
        </div>
      </div>
      <p className="px-3 pb-2 text-xs text-base-content/75" data-testid="story-now-line">{nowLine}</p>
      {error && <p role="alert" className="px-3 pb-2 text-xs text-warning">Run data: {error}</p>}
      <Filmstrip frames={filmstrip} rootSessionId={rootSessionId} />
    </div>
  );
}
