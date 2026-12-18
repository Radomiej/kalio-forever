/**
 * Reasoning items of stateless /v1/responses calls (store: false), keyed by the first function call they preceded.
 * OpenAI requires every returned reasoning item to be replayed with the following function calls; Kalio rebuilds
 * history from persisted chat messages, which cannot carry them (shared types are frozen), so they live here.
 * Process-local and bounded: after a restart or eviction the call is replayed without reasoning, as before (T-49).
 */
const MAX_ENTRIES = 2000;
const cache = new Map<string, Array<Record<string, unknown>>>();

export function rememberReasoningItems(callId: string, items: Array<Record<string, unknown>>): void {
  if (!callId || items.length === 0) return;
  cache.delete(callId);
  cache.set(callId, items);
  while (cache.size > MAX_ENTRIES) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export function reasoningItemsFor(callId: string): Array<Record<string, unknown>> {
  return cache.get(callId) ?? [];
}
