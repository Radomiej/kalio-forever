import { describe, expect, it } from 'vitest';
import type { ArchitectureRoleSlot } from '@kalio/types';
import { structuredOutputForArchitectureSlot } from './architecture-structured-output-contracts';

function slot(slotType: ArchitectureRoleSlot['slotType']): ArchitectureRoleSlot {
  return { id: slotType, label: slotType, description: slotType, slotType,
    defaultPersonaId: 'default', allowedPersonaTags: [], required: true, canOverrideAtRunStart: false };
}

function assertStrictSchema(schema: unknown): void {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return;
  const record = schema as Record<string, unknown>;
  if (record['type'] === 'object') {
    const properties = record['properties'] as Record<string, unknown>;
    expect(record['additionalProperties']).toBe(false);
    expect([...(record['required'] as string[])].sort()).toEqual(Object.keys(properties).sort());
  }
  expect(record).not.toHaveProperty('nullable');
  Object.values(record).forEach(value => {
    if (Array.isArray(value)) value.forEach(assertStrictSchema);
    else assertStrictSchema(value);
  });
}

describe('architecture provider-native strict schemas', () => {
  it.each(['router', 'judge', 'finalizer'] as const)('supplies a strict schema with every nested property required for %s', type => {
    const output = structuredOutputForArchitectureSlot(slot(type));
    expect(output?.strict).toBe(true);
    expect(output?.schema.type).toBe('object');
    assertStrictSchema(output?.schema);
  });

  it('expresses nullable router fields using type arrays', () => {
    const properties = structuredOutputForArchitectureSlot(slot('router'))?.schema.properties as Record<string, unknown>;
    expect(properties['targetNodeId']).toEqual({ type: ['string', 'null'] });
    expect(properties['response']).toEqual({ type: ['string', 'null'] });
  });

  it.each(['participant', 'critic', 'tool_executor'] as const)('does not constrain %s slots', type => {
    expect(structuredOutputForArchitectureSlot(slot(type))).toBeUndefined();
  });
});
