import type { RemoteSupervisionSessionSnapshot } from '@kalio/types';

/** The relay closes the connection on a larger frame, so one long chat would take the whole host offline. */
export const MAX_FRAME_BYTES = 1_048_576;
export const MAX_MESSAGE_CHARS = 16_384;
export const MAX_HISTORY_BYTES = 262_144;

export type RemoteSessionPayload = RemoteSupervisionSessionSnapshot & { omittedMessages?: number };

export function jsonBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value) ?? '', 'utf8');
}

/** Cuts long text without splitting a surrogate pair (the relay drops frames with a lone surrogate). */
function shorten(content: string): string {
  if (content.length <= MAX_MESSAGE_CHARS) return content;
  const kept = content.slice(0, MAX_MESSAGE_CHARS).replace(/[\uD800-\uDBFF]$/, '');
  return `${kept}\n\n[Shortened for Remote: ${content.length - kept.length} more characters in Kalio]`;
}

/** Keeps the newest messages within the history budget; the rest stays readable in Kalio. */
export function fitSession(snapshot: RemoteSupervisionSessionSnapshot): RemoteSessionPayload {
  const kept: RemoteSupervisionSessionSnapshot['messages'] = [];
  let bytes = 0;
  for (let index = snapshot.messages.length - 1; index >= 0; index -= 1) {
    const source = snapshot.messages[index]!;
    const message = { ...source, content: shorten(source.content) };
    bytes += jsonBytes(message);
    if (kept.length > 0 && bytes > MAX_HISTORY_BYTES) break;
    kept.unshift(message);
  }
  const omitted = snapshot.messages.length - kept.length;
  const graph = snapshot.graph.available && jsonBytes(snapshot.graph) > MAX_FRAME_BYTES / 2
    ? { available: false as const, reason: 'projection_unavailable' as const } : snapshot.graph;
  return { ...snapshot, messages: kept, graph, ...(omitted > 0 ? { omittedMessages: omitted } : {}) };
}
