import { describe, expect, it } from 'vitest';
import { STORY_LAYOUT, storyCellOrigin, storyEdgePath } from './executionGraphStory.geometry';

describe('story geometry', () => {
  it('keeps existing cells fixed when rounds append', () => {
    expect(storyCellOrigin({ lane: 1, round: 2 })).toEqual({
      x: STORY_LAYOUT.labelWidth + STORY_LAYOUT.cardWidth + STORY_LAYOUT.columnGap,
      y: STORY_LAYOUT.cardHeight + STORY_LAYOUT.rowGap,
    });
  });

  it('draws a straight hand-over between neighbours and a curve to the next round', () => {
    expect(storyEdgePath({ lane: 0, round: 1 }, { lane: 1, round: 1 })?.d).toMatch(/^M [\d.]+ [\d.]+ L /);
    expect(storyEdgePath({ lane: 1, round: 1 }, { lane: 0, round: 2 })?.d).toMatch(/ C /);
    expect(storyEdgePath({ lane: 2, round: 1 }, { lane: 1, round: 1 })?.d).toMatch(/ C /);
    expect(storyEdgePath({ lane: 1, round: 1 }, { lane: 1, round: 1 })).toBeNull();
  });
});
