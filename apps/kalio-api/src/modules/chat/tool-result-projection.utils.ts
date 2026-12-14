import type { ChatMessage } from '@kalio/types';
import { getSafeContextTarget, sanitizeToolResultContentForLLM } from './llm-history.utils';

const STRICT_STRING_CAP = 1_500;
const MAX_ACTIVE_STRING_CAP = 48_000;

/**
 * Per-string cap for tool results of the running turn: a quarter of the safe context target at a dense
 * 2 chars/token. `null` means the window is unusable, so everything stays strict (T-13).
 */
export function activeToolResultCap(contextWindowSize: number): number | null {
  if (!Number.isFinite(contextWindowSize) || contextWindowSize <= 0) return null;
  const cap = Math.floor(getSafeContextTarget(contextWindowSize) / 2);
  return Math.min(MAX_ACTIVE_STRING_CAP, Math.max(STRICT_STRING_CAP, cap));
}

/**
 * Chooses the content the model gets for each tool result of the running turn, from the raw rows.
 * All active rows share one budget (the safe target in chars: half of it at 2 chars/token), newest first;
 * each row takes the widest tier that fits, else today's strict projection. Rows not in the map stay strict.
 */
export function projectActiveToolResults(
  rows: readonly ChatMessage[],
  input: { activeTurnId?: string; contextWindowSize: number; devinAcp?: boolean },
): Map<string, string> {
  const projected = new Map<string, string>();
  const activeCap = activeToolResultCap(input.contextWindowSize);
  if (!input.activeTurnId || input.devinAcp || activeCap === null) return projected;

  let remaining = getSafeContextTarget(input.contextWindowSize);
  for (let index = rows.length - 1; index >= 0; index -= 1) {
    const row = rows[index]!;
    if (row.role !== 'tool_result' || row.turnId !== input.activeTurnId) continue;
    let chosen: string | null = null;
    for (let cap = activeCap; cap > STRICT_STRING_CAP && chosen === null; cap = Math.floor(cap / 2)) {
      const wide = sanitizeToolResultContentForLLM(row.content, { stringCap: cap });
      if (wide.length <= remaining) chosen = wide;
    }
    chosen ??= sanitizeToolResultContentForLLM(row.content);
    remaining = Math.max(0, remaining - chosen.length);
    projected.set(row.id, chosen);
  }
  return projected;
}
