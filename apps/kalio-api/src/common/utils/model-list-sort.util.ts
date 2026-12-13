function modelCreatedSeconds(item: unknown): number | undefined {
  if (typeof item !== 'object' || item === null) return undefined;
  const { created, created_at: createdAt } = item as { created?: unknown; created_at?: unknown };
  if (typeof created === 'number' && Number.isFinite(created)) return created;
  if (typeof createdAt === 'string') {
    const ms = Date.parse(createdAt);
    if (Number.isFinite(ms)) return Math.floor(ms / 1000);
  }
  return undefined;
}

function sortItems(items: unknown[]): unknown[] {
  return items
    .map((item, index) => ({ item, index, created: modelCreatedSeconds(item) ?? Number.NEGATIVE_INFINITY }))
    .sort((a, b) => (a.created === b.created ? a.index - b.index : b.created - a.created))
    .map(({ item }) => item);
}

/**
 * Orders provider model listings newest-first by `created` (unix seconds, OpenAI/OpenRouter) or
 * `created_at` (ISO, Anthropic). Undated models keep their relative order after dated ones.
 * Accepts a bare array or an object with a `data`/`models` array; anything else is returned untouched.
 * Only the array order changes; no fields are added, dropped or renamed.
 */
export function sortModelsNewestFirst<T>(payload: T): T {
  if (Array.isArray(payload)) return sortItems(payload) as T;
  if (typeof payload !== 'object' || payload === null) return payload;
  const record = payload as Record<string, unknown>;
  const key = Array.isArray(record.data) ? 'data' : Array.isArray(record.models) ? 'models' : undefined;
  if (!key) return payload;
  return { ...record, [key]: sortItems(record[key] as unknown[]) } as T;
}
