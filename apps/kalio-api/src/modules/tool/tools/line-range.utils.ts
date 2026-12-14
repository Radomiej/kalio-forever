import type { ToolCallRequest } from '@kalio/types';

/** Largest slice a ranged read may return (fs_read, vfs_read). */
export const MAX_RANGE_BYTES = 512 * 1024;

const LINE_ARG_ALIASES = {
  startLine: ['startLine', 'start_line', 'start', 'fromLine', 'from'],
  endLine: ['endLine', 'end_line', 'end', 'toLine', 'to'],
} as const;

/**
 * Line bounds are hints, not contracts: accept numeric strings, common aliases and
 * fractional values, and clamp later against the real file length. Only a value that
 * is not a number at all is rejected, because guessing it would read the wrong range.
 */
export function getLineArg(args: ToolCallRequest['args'], key: 'startLine' | 'endLine'): number | undefined {
  const alias = LINE_ARG_ALIASES[key].find((name) => args[name] !== undefined && args[name] !== null && args[name] !== '');
  if (alias === undefined) {
    return undefined;
  }
  const rawValue = args[alias];
  const value = typeof rawValue === 'string' ? Number(rawValue.trim()) : rawValue;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error(`INVALID_LINE: ${key} must be a number`);
  }
  return Math.max(1, Math.floor(value));
}

export interface LineRange {
  content: string;
  /** Total number of lines in the file. */
  lines: number;
  /** 1-based inclusive range actually returned. */
  startLine: number;
  endLine: number;
  /** Explains any clamping or swapping applied to the requested range. */
  note?: string;
}

/** A trailing newline ends the last line; it does not start a new one (T-24). */
function hasTrailingNewline(raw: string): boolean {
  return raw.length > 0 && raw.endsWith('\n');
}

/** Number of lines as both read tools report it: `"a\nb\n"` and `"a\nb"` are 2; `""` and `"\n"` are 1. */
export function countLines(raw: string): number {
  return Math.max(1, raw.split('\n').length - (hasTrailingNewline(raw) ? 1 : 0));
}

/** Call only when at least one bound was given; an unranged read returns the raw file. */
export function selectLineRange(raw: string, startLine: number | undefined, endLine: number | undefined): LineRange {
  const segments = raw.split('\n');
  const total = countLines(raw);

  // Clamp instead of failing, but say so: a silent truncation (BUG-7) must stay visible.
  let requestedStart = startLine ?? 1;
  let requestedEnd = endLine ?? total;
  const notes: string[] = [];
  if (startLine !== undefined && endLine !== undefined && requestedEnd < requestedStart) {
    [requestedStart, requestedEnd] = [requestedEnd, requestedStart];
    notes.push('startLine and endLine were swapped');
  }
  if (requestedStart > total) {
    notes.push(`startLine ${requestedStart} is past the end of the file; returned the last line`);
    requestedStart = total;
  }
  if (requestedEnd > total) {
    notes.push(`endLine ${requestedEnd} clamped to file length`);
    requestedEnd = total;
  }
  // The last page keeps the trailing newline, so pages joined with '\n' reproduce the file.
  const sliceEnd = requestedEnd + (requestedEnd === total && hasTrailingNewline(raw) ? 1 : 0);
  const content = segments.slice(requestedStart - 1, sliceEnd).join('\n');
  if (Buffer.byteLength(content, 'utf8') > MAX_RANGE_BYTES) {
    throw new Error(`RANGE_TOO_LARGE: lines ${requestedStart}-${requestedEnd} exceed 512KB; request a smaller range`);
  }
  const range: LineRange = { content, lines: total, startLine: requestedStart, endLine: requestedEnd };
  if (notes.length > 0) {
    range.note = `File has ${total} lines; ${notes.join('; ')}.`;
  }
  return range;
}
