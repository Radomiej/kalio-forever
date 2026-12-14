import { describe, expect, it } from 'vitest';
import { LAB_PRESET_SCHEMAS } from './architecture-seed-schemas.lab-presets';

describe('LAB_PRESET_SCHEMAS', () => {
  it('REGRESSION: Accessibility Sprint runs the designer before the frontend so the mockup can be used', () => {
    const schema = LAB_PRESET_SCHEMAS.find((candidate) => candidate.id === 'lab_a11y');
    const edges = (schema?.edges ?? []).map((edge) => `${edge.fromNodeId}>${edge.toNodeId}`);
    expect(edges).toEqual(expect.arrayContaining(['res_ux-0>designer-1', 'designer-1>frontend-2', 'frontend-2>qa_quality-3']));
    expect(edges).not.toContain('res_ux-0>frontend-2');
  });
});
