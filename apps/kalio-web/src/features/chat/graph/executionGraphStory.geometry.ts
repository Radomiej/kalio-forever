import type { StoryEdge, StoryModel } from './executionGraphStory.types';

/** Fixed-size grid: cards never move when rounds append (spec §2 "existing cards never move"). */
export const STORY_LAYOUT = {
  cardWidth: 260,
  cardHeight: 240,
  columnGap: 56,
  rowGap: 64,
  labelWidth: 72,
  headerHeight: 0,
} as const;

export interface StoryCellRef {
  lane: number;
  round: number;
}

export function storyCellOrigin(cell: StoryCellRef): { x: number; y: number } {
  return {
    x: STORY_LAYOUT.labelWidth + cell.lane * (STORY_LAYOUT.cardWidth + STORY_LAYOUT.columnGap),
    y: STORY_LAYOUT.headerHeight + (cell.round - 1) * (STORY_LAYOUT.cardHeight + STORY_LAYOUT.rowGap),
  };
}

export function storyBoardSize(laneCount: number, roundCount: number): { width: number; height: number } {
  return {
    width: STORY_LAYOUT.labelWidth + laneCount * (STORY_LAYOUT.cardWidth + STORY_LAYOUT.columnGap),
    height: STORY_LAYOUT.headerHeight + roundCount * (STORY_LAYOUT.cardHeight + STORY_LAYOUT.rowGap),
  };
}

export interface StoryEdgeGeometry {
  id: string;
  kind: StoryEdge['kind'];
  label?: string;
  d: string;
  labelX: number;
  labelY: number;
}

/** Path between two cells; null for a self-loop inside one stacked cell (the stack count shows it). */
export function storyEdgePath(from: StoryCellRef, to: StoryCellRef): Omit<StoryEdgeGeometry, 'id' | 'kind' | 'label'> | null {
  if (from.lane === to.lane && from.round === to.round) return null;
  const { cardWidth: w, cardHeight: h } = STORY_LAYOUT;
  const a = storyCellOrigin(from);
  const b = storyCellOrigin(to);
  if (from.round === to.round && to.lane === from.lane + 1) {
    const y = a.y + h / 2;
    return { d: `M ${a.x + w} ${y} L ${b.x} ${y}`, labelX: (a.x + w + b.x) / 2, labelY: y - 6 };
  }
  if (from.round === to.round) {
    const below = to.lane > from.lane;
    const ay = below ? a.y + h : a.y;
    const bend = below ? 34 : -34;
    const ax = a.x + w / 2;
    const bx = b.x + w / 2;
    return { d: `M ${ax} ${ay} C ${ax} ${ay + bend} ${bx} ${ay + bend} ${bx} ${ay}`, labelX: (ax + bx) / 2, labelY: ay + bend * 0.75 };
  }
  const ax = a.x + w / 2;
  const ay = to.round > from.round ? a.y + h : a.y;
  const bx = b.x + w / 2;
  const by = to.round > from.round ? b.y : b.y + h;
  const mid = (ay + by) / 2;
  return { d: `M ${ax} ${ay} C ${ax} ${mid} ${bx} ${mid} ${bx} ${by}`, labelX: (ax + bx) / 2, labelY: mid };
}

export function buildStoryEdgeGeometry(model: StoryModel): StoryEdgeGeometry[] {
  const laneIndex = new Map(model.lanes.map((lane, index) => [lane.nodeId, index]));
  const cellOf = new Map(model.visits.map((visit) => [visit.key, { lane: laneIndex.get(visit.nodeId) ?? 0, round: visit.round }]));
  const grouped = new Map<string, { edge: StoryEdge; count: number; from: StoryCellRef; to: StoryCellRef }>();
  model.edges.forEach((edge) => {
    const from = cellOf.get(edge.fromKey);
    const to = cellOf.get(edge.toKey);
    if (!from || !to) return;
    const id = `${from.lane}:${from.round}->${to.lane}:${to.round}:${edge.kind}`;
    const existing = grouped.get(id);
    if (existing) existing.count += 1;
    else grouped.set(id, { edge, count: 1, from, to });
  });
  return [...grouped.entries()].flatMap(([id, group]) => {
    const path = storyEdgePath(group.from, group.to);
    if (!path) return [];
    const label = group.edge.label && group.count > 1 ? `${group.edge.label} ×${group.count}` : group.edge.label;
    return [{ id, kind: group.edge.kind, label, ...path }];
  });
}
