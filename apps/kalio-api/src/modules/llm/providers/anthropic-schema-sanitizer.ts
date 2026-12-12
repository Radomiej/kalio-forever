/**
 * Pure JSON-schema sanitizer for Anthropic `output_config.format` (structured outputs).
 *
 * Anthropic rejects numeric bounds, string length/pattern bounds, array size bounds beyond
 * minItems 0/1, and any `additionalProperties` other than `false`. Dropped constraints are
 * moved into the node `description` so the model still sees them. The ORIGINAL schema stays
 * the source of truth: callers must validate the response against it (AJV) after parsing.
 */

type SchemaRecord = Record<string, unknown>;

const NUMERIC_KEYWORDS = ['minimum', 'maximum', 'exclusiveMinimum', 'exclusiveMaximum', 'multipleOf'] as const;
const STRING_KEYWORDS = ['minLength', 'maxLength', 'pattern'] as const;
const ARRAY_KEYWORDS = ['maxItems', 'uniqueItems', 'minContains', 'maxContains'] as const;
const UNSUPPORTED_COMBINATORS = ['patternProperties', 'propertyNames', 'if', 'then', 'else', 'not', 'dependentSchemas', 'dependentRequired', 'unevaluatedProperties', 'unevaluatedItems', 'minProperties', 'maxProperties', 'contains'] as const;
const SUPPORTED_STRING_FORMATS = new Set([
  'date-time', 'time', 'date', 'duration', 'email', 'hostname', 'uri', 'ipv4', 'ipv6', 'uuid',
]);
/** Keywords whose value is a map of name -> schema. */
const SCHEMA_MAP_KEYWORDS = ['properties', '$defs', 'definitions'] as const;
/** Keywords whose value is an array of schemas. */
const SCHEMA_ARRAY_KEYWORDS = ['anyOf', 'allOf', 'prefixItems'] as const;

export function sanitizeSchemaForAnthropic(schema: Record<string, unknown>): Record<string, unknown> {
  return sanitizeNode(schema);
}

function sanitizeNode(node: SchemaRecord): SchemaRecord {
  const out: SchemaRecord = {};
  const notes: string[] = [];

  for (const [key, value] of Object.entries(node)) {
    if (key === 'description') {
      continue;
    }
    if (isDroppedKeyword(key, value)) {
      notes.push(`${key}: ${formatValue(value)}`);
      continue;
    }
    if ((SCHEMA_MAP_KEYWORDS as readonly string[]).includes(key) && isRecord(value)) {
      out[key] = Object.fromEntries(
        Object.entries(value).map(([name, child]) => [name, isRecord(child) ? sanitizeNode(child) : child]),
      );
      continue;
    }
    if ((SCHEMA_ARRAY_KEYWORDS as readonly string[]).includes(key) && Array.isArray(value)) {
      out[key] = value.map((child) => (isRecord(child) ? sanitizeNode(child) : child));
      continue;
    }
    if (key === 'oneOf' && Array.isArray(value)) {
      // Anthropic documents anyOf only; the original schema still enforces exclusivity afterwards.
      out['anyOf'] = value.map((child) => (isRecord(child) ? sanitizeNode(child) : child));
      continue;
    }
    if (key === 'items' && isRecord(value)) {
      out[key] = sanitizeNode(value);
      continue;
    }
    if (key === 'additionalProperties') {
      continue; // re-set below for objects
    }
    out[key] = deepClone(value);
  }

  if (isObjectSchema(node) || node['additionalProperties'] === false) {
    out['additionalProperties'] = false;
  }

  const description = mergeDescription(node['description'], notes);
  if (description) {
    out['description'] = description;
  }
  return out;
}

function isDroppedKeyword(key: string, value: unknown): boolean {
  if ((NUMERIC_KEYWORDS as readonly string[]).includes(key)) return true;
  if ((STRING_KEYWORDS as readonly string[]).includes(key)) return true;
  if ((ARRAY_KEYWORDS as readonly string[]).includes(key)) return true;
  if ((UNSUPPORTED_COMBINATORS as readonly string[]).includes(key)) return true;
  if (key === 'minItems') return typeof value === 'number' && value > 1;
  if (key === 'format') return typeof value === 'string' && !SUPPORTED_STRING_FORMATS.has(value);
  return false;
}

function isObjectSchema(node: SchemaRecord): boolean {
  const type = node['type'];
  if (type === 'object') return true;
  if (Array.isArray(type) && type.includes('object')) return true;
  return type === undefined && isRecord(node['properties']);
}

function mergeDescription(existing: unknown, notes: string[]): string | undefined {
  const base = typeof existing === 'string' && existing.trim().length > 0 ? existing.trim() : undefined;
  if (notes.length === 0) {
    return base;
  }
  const constraint = `Constraints (not enforced by the API, still required): ${notes.join('; ')}.`;
  return base ? `${base} ${constraint}` : constraint;
}

function formatValue(value: unknown): string {
  return typeof value === 'string' ? JSON.stringify(value) : JSON.stringify(value) ?? String(value);
}

function deepClone<T>(value: T): T {
  return structuredClone(value);
}

function isRecord(value: unknown): value is SchemaRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
