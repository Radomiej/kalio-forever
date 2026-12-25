import { describe, expect, it } from 'vitest';
import { DEFAULT_ZOOM, FIT_PADDING, MIN_ZOOM, fitArchitectGraphViewport } from './ArchitectGraphCanvas.model';
import { NODE_WIDTH, PIN_ANCHOR_DEFAULT_ZOOM, pinHitboxSize, pinOutwardOffset } from './ArchitectGraphGeometry';
import type { ArchitectNode } from './architect.types';

describe('fitArchitectGraphViewport', () => {
  it('reduces zoom when outward connector anchor offsets would otherwise clip in a narrow viewport', () => {
    const node = makeNode({ x: 100, y: 120 });
    const outward = pinOutwardOffset(pinHitboxSize(PIN_ANCHOR_DEFAULT_ZOOM));
    const viewportWidth = Math.floor(NODE_WIDTH * DEFAULT_ZOOM + FIT_PADDING * 2 + outward);
    const viewport = fitArchitectGraphViewport({
      nodes: [node],
      viewportWidth,
      viewportHeight: 400,
    });

    expect(viewport.zoom).toBeLessThan(DEFAULT_ZOOM);
  });

  it('zooms out far enough that a tall graph fits the visible canvas', () => {
    const nodes = Array.from({ length: 8 }, (_, index) => makeNode({ id: `n${index}`, y: 120 + index * 220 }));
    const viewportHeight = 800;
    const viewport = fitArchitectGraphViewport({ nodes, viewportWidth: 820, viewportHeight });
    const top = 120 * viewport.zoom + viewport.pan.y;
    const bottom = (120 + 7 * 220 + 120) * viewport.zoom + viewport.pan.y;

    expect(viewport.zoom).toBeLessThan(0.65);
    expect(viewport.zoom).toBeGreaterThanOrEqual(MIN_ZOOM);
    expect(top).toBeGreaterThanOrEqual(0);
    expect(bottom).toBeLessThanOrEqual(viewportHeight);
  });
});

function makeNode(overrides: Partial<ArchitectNode> = {}): ArchitectNode {
  return {
    id: 'node',
    label: 'Node',
    kind: 'role',
    x: 100,
    y: 120,
    slots: [],
    connections: [],
    ...overrides,
  };
}
