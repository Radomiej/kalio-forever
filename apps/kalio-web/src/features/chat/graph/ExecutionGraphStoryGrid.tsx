import { forwardRef, useState, type UIEventHandler } from 'react';
import type { StoryModel, StoryVisit } from './executionGraphStory.types';
import { buildStoryEdgeGeometry, storyBoardSize, storyCellOrigin, STORY_LAYOUT } from './executionGraphStory.geometry';
import { ExecutionGraphStoryCard } from './ExecutionGraphStoryCard';

export interface ExecutionGraphStoryGridProps {
  model: StoryModel;
  rootSessionId?: string;
  fileUpdatedAt: Record<string, number>;
  now: number;
  selectedKey: string | null;
  onSelect: (visitKey: string) => void;
  onOpenSession?: (sessionId: string) => void;
  /** Fired only by user gestures (wheel, touch, keyboard, pointer), never by programmatic scrolling. */
  onUserScroll: () => void;
}

const LANE_HEADER_HEIGHT = 40;
const SCROLL_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown', 'Home', 'End', ' ']);

function laneKindLabel(kind: string | undefined): string | null {
  if (!kind || kind === 'role') return null;
  return kind;
}

export const ExecutionGraphStoryGrid = forwardRef<HTMLDivElement, ExecutionGraphStoryGridProps>(function ExecutionGraphStoryGrid(
  { model, rootSessionId, fileUpdatedAt, now, selectedKey, onSelect, onOpenSession, onUserScroll },
  scrollRef,
) {
  const [stackPick, setStackPick] = useState<Record<string, number>>({});
  const size = storyBoardSize(model.lanes.length, model.rounds.length);
  const edges = buildStoryEdgeGeometry(model);
  const laneSession = new Map(model.lanes.map((lane) => [lane.nodeId, lane.sessionId]));
  const handleKeyDown = (event: { key: string }) => {
    if (SCROLL_KEYS.has(event.key)) onUserScroll();
  };
  const handleScrollbarPointer: UIEventHandler<HTMLDivElement> = (event) => {
    if (event.target === event.currentTarget) onUserScroll();
  };

  const visibleVisit = (cellId: string, visits: StoryVisit[]): { visit: StoryVisit; position: number } => {
    const picked = stackPick[cellId];
    const index = picked === undefined ? visits.length - 1 : Math.min(Math.max(picked, 0), visits.length - 1);
    return { visit: visits[index], position: index + 1 };
  };

  return (
    <div
      ref={scrollRef}
      data-testid="story-grid-scroll"
      className="relative min-h-0 flex-1 overflow-auto bg-[#0a1220]"
      onWheel={onUserScroll}
      onTouchMove={onUserScroll}
      onKeyDown={handleKeyDown}
      onMouseDown={handleScrollbarPointer}
      tabIndex={-1}
    >
      <div className="sticky top-0 z-20 border-b border-base-300/60 bg-base-100/95 backdrop-blur" style={{ width: size.width, height: LANE_HEADER_HEIGHT }}>
        {model.lanes.map((lane, index) => (
          <div
            key={lane.nodeId}
            data-testid="story-lane-header"
            className="absolute top-0 flex h-full items-center gap-1.5 text-xs"
            style={{ left: storyCellOrigin({ lane: index, round: 1 }).x, width: STORY_LAYOUT.cardWidth }}
          >
            <span className="truncate font-semibold">{lane.label}</span>
            {laneKindLabel(lane.kind) && <span className="badge badge-xs badge-ghost">{laneKindLabel(lane.kind)}</span>}
          </div>
        ))}
      </div>
      <div className="relative" style={{ width: size.width, height: size.height + 16, marginTop: 16 }}>
        <svg className="pointer-events-none absolute inset-0 z-0" width={size.width} height={size.height} aria-hidden="true">
          <defs>
            <marker id="story-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M 0 0 L 10 5 L 0 10 z" fill="currentColor" />
            </marker>
          </defs>
          {edges.map((edge) => (
            <g key={edge.id} data-testid={`story-edge-${edge.kind}`} className={edge.kind === 'route-back' ? 'text-amber-300/80' : 'text-sky-300/60'}>
              <path d={edge.d} fill="none" stroke="currentColor" strokeWidth={1.6} strokeDasharray={edge.kind === 'route-back' ? '6 5' : undefined} markerEnd="url(#story-arrow)" />
              {edge.label && (
                <text x={edge.labelX} y={edge.labelY - 4} textAnchor="middle" paintOrder="stroke" stroke="#0a1220" strokeWidth={4} className="fill-amber-200 text-[11px]">{edge.label}</text>
              )}
            </g>
          ))}
        </svg>
        {model.rounds.map((round) => (
          <div
            key={round.index}
            data-testid="story-round-label"
            className="absolute left-2 text-xs font-semibold text-base-content/60"
            style={{ top: storyCellOrigin({ lane: 0, round: round.index }).y + 4 }}
          >
            Round {round.index}
          </div>
        ))}
        {model.rounds.flatMap((round) => model.lanes.map((lane, laneIndex) => {
          const visits = round.cells[lane.nodeId] ?? [];
          if (visits.length === 0) return null;
          const cellId = `${round.index}:${lane.nodeId}`;
          const { visit, position } = visibleVisit(cellId, visits);
          const origin = storyCellOrigin({ lane: laneIndex, round: round.index });
          return (
            <div key={cellId} className="absolute z-10" style={{ left: origin.x, top: origin.y }} data-testid="story-cell" data-round={round.index} data-node-id={lane.nodeId}>
              {visits.length > 1 && <div className="absolute -right-1.5 -top-1.5 -z-10 h-full w-full rounded-xl border border-base-content/15 bg-base-200/60" />}
              <ExecutionGraphStoryCard
                visit={visit}
                laneLabel={lane.label}
                stackSize={visits.length}
                stackPosition={position}
                rootSessionId={rootSessionId}
                sessionId={visit.sessionId ?? laneSession.get(lane.nodeId)}
                fileUpdatedAt={fileUpdatedAt}
                now={now}
                selected={visit.key === selectedKey}
                onSelect={onSelect}
                onCycleStack={(direction) => setStackPick((current) => ({ ...current, [cellId]: Math.min(Math.max(position - 1 + direction, 0), visits.length - 1) }))}
                onOpenSession={onOpenSession}
              />
            </div>
          );
        }))}
      </div>
    </div>
  );
});
