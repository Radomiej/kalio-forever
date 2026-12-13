import { describe, expect, it } from 'vitest';
import Ajv from 'ajv';
import { sanitizeSchemaForAnthropic } from './anthropic-schema-sanitizer';

describe('sanitizeSchemaForAnthropic', () => {
  it('moves number min/max into the description and keeps the type', () => {
    const out = sanitizeSchemaForAnthropic({ type: 'number', minimum: 0, maximum: 1, description: 'Confidence' });
    expect(out['type']).toBe('number');
    expect(out).not.toHaveProperty('minimum');
    expect(out).not.toHaveProperty('maximum');
    expect(out['description']).toContain('Confidence');
    expect(out['description']).toContain('minimum: 0');
    expect(out['description']).toContain('maximum: 1');
  });

  it('removes all numeric, string and array bound keywords recursively and forces additionalProperties:false', () => {
    const original = {
      type: 'object',
      properties: {
        score: { type: 'integer', exclusiveMinimum: 0, exclusiveMaximum: 10, multipleOf: 2 },
        name: { type: 'string', minLength: 1, maxLength: 5, pattern: '^a' },
        tags: { type: 'array', minItems: 2, maxItems: 3, uniqueItems: true, items: { type: 'number', maximum: 9 } },
        nested: { type: 'object', properties: { x: { type: 'number', minimum: 1 } }, required: ['x'] },
      },
      required: ['score'],
    };
    const snapshot = structuredClone(original);
    const out = sanitizeSchemaForAnthropic(original);
    const json = JSON.stringify(out);
    for (const key of ['"minimum"', '"maximum"', '"exclusiveMinimum"', '"exclusiveMaximum"', '"multipleOf"', '"minLength"', '"maxLength"', '"pattern"', '"maxItems"', '"minItems"', '"uniqueItems"']) {
      expect(json).not.toContain(key);
    }
    expect(out['additionalProperties']).toBe(false);
    const props = out['properties'] as Record<string, Record<string, unknown>>;
    expect(props['nested']!['additionalProperties']).toBe(false);
    expect(props['tags']!['description']).toContain('maxItems: 3');
    expect((props['tags']!['items'] as Record<string, unknown>)['description']).toContain('maximum: 9');
    expect(out['required']).toEqual(['score']);
    expect(original).toEqual(snapshot);
  });

  it('keeps minItems 0/1 and supported string formats, drops unsupported formats', () => {
    const out = sanitizeSchemaForAnthropic({
      type: 'object',
      properties: {
        a: { type: 'array', minItems: 1, items: { type: 'string', format: 'email' } },
        b: { type: 'string', format: 'phone' },
      },
    });
    const props = out['properties'] as Record<string, Record<string, unknown>>;
    expect(props['a']!['minItems']).toBe(1);
    expect((props['a']!['items'] as Record<string, unknown>)['format']).toBe('email');
    expect(props['b']).not.toHaveProperty('format');
    expect(props['b']!['description']).toContain('format: "phone"');
  });

  it('handles $defs, anyOf, oneOf, allOf and leaves enum/const/default values untouched', () => {
    const out = sanitizeSchemaForAnthropic({
      $defs: { pct: { type: 'number', minimum: 0, maximum: 100 } },
      type: 'object',
      properties: {
        p: { $ref: '#/$defs/pct' },
        u: { oneOf: [{ type: 'number', minimum: 1 }, { type: 'null' }] },
        v: { anyOf: [{ type: 'string', maxLength: 3 }], allOf: [{ type: 'string', pattern: 'x' }] },
        e: { enum: ['minimum', 'maximum'], default: 'minimum' },
      },
    });
    const defs = out['$defs'] as Record<string, Record<string, unknown>>;
    expect(defs['pct']).not.toHaveProperty('maximum');
    const props = out['properties'] as Record<string, Record<string, unknown>>;
    expect(props['p']).toEqual({ $ref: '#/$defs/pct' });
    expect(props['u']).not.toHaveProperty('oneOf');
    expect(JSON.stringify(props['u'])).not.toContain('"minimum"');
    expect(JSON.stringify(props['v'])).not.toContain('"maxLength"');
    expect(props['e']).toEqual({ enum: ['minimum', 'maximum'], default: 'minimum' });
  });

  it('sanitized schema accepts values the original rejects; original AJV still rejects them', () => {
    const original = { type: 'object', properties: { n: { type: 'number', minimum: 0, maximum: 1 } }, required: ['n'] };
    const sanitized = sanitizeSchemaForAnthropic(original);
    const ajv = new Ajv({ strict: false });
    expect(ajv.compile(sanitized)({ n: 5 })).toBe(true);
    expect(ajv.compile(original)({ n: 5 })).toBe(false);
  });
});
