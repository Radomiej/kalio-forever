import { describe, expect, it } from 'vitest';
import { MAX_RANGE_BYTES, countLines, selectLineRange } from './line-range.utils';

describe('line ranges: a trailing newline is not a line (T-24)', () => {
  it.each([
    ['a\nb\n', 2], ['a\nb', 2], ['\n', 1], ['', 1], ['a\r\nb\r\n', 2], ['a\n\n', 2],
  ])('countLines(%j) = %i', (raw, expected) => {
    expect(countLines(raw)).toBe(expected);
  });

  it.each([
    { raw: 'a\nb\n', start: 2, end: 2, content: 'b\n', range: [2, 2], note: undefined },
    { raw: 'a\nb\n', start: 1, end: 1, content: 'a', range: [1, 1], note: undefined },
    { raw: 'a\nb\n', start: 3, end: 9, content: 'b\n', range: [2, 2],
      note: 'File has 2 lines; startLine 3 is past the end of the file; returned the last line; endLine 9 clamped to file length.' },
    { raw: 'a\nb', start: 2, end: 5, content: 'b', range: [2, 2], note: 'File has 2 lines; endLine 5 clamped to file length.' },
    { raw: '\n', start: 1, end: 1, content: '\n', range: [1, 1], note: undefined },
    { raw: '', start: 1, end: 1, content: '', range: [1, 1], note: undefined },
    { raw: 'a\nb\n\n', start: 3, end: 3, content: '\n', range: [3, 3], note: undefined },
    { raw: '\n\n', start: 2, end: 2, content: '\n', range: [2, 2], note: undefined },
    { raw: 'a\nb\n', start: 9, end: 1, content: 'a\nb\n', range: [1, 2],
      note: 'File has 2 lines; startLine and endLine were swapped; endLine 9 clamped to file length.' },
  ])('selectLineRange($raw, $start, $end)', ({ raw, start, end, content, range, note }) => {
    const result = selectLineRange(raw, start, end);
    expect(result).toMatchObject({ content, lines: countLines(raw), startLine: range[0], endLine: range[1] });
    expect(result.note).toBe(note);
  });

  it.each(['l1\r\nl2\nl3\nl4\nl5\n', 'a\nb', 'a\n\n', '\n\n\n', 'x'])('pages join back to %j at every split point', (raw) => {
    const total = countLines(raw);
    for (let split = 1; split < total; split += 1) {
      const head = selectLineRange(raw, 1, split).content;
      const tail = selectLineRange(raw, split + 1, undefined).content;
      expect(`${head}\n${tail}`).toBe(raw);
    }
    expect(selectLineRange(raw, 1, undefined).content).toBe(raw);
  });

  it('defaults a missing bound to the logical line count, with no clamp note', () => {
    expect(selectLineRange('a\nb\n', 2, undefined)).toEqual({ content: 'b\n', lines: 2, startLine: 2, endLine: 2 });
    expect(selectLineRange('a\nb\n', undefined, 1)).toEqual({ content: 'a', lines: 2, startLine: 1, endLine: 1 });
  });

  it('checks the byte limit on the final page, trailing newline included', () => {
    const exact = `${'x'.repeat(MAX_RANGE_BYTES - 1)}\n`;
    expect(selectLineRange(exact, 1, 1).content).toHaveLength(MAX_RANGE_BYTES);
    expect(() => selectLineRange(`${'x'.repeat(MAX_RANGE_BYTES)}\n`, 1, 5))
      .toThrow('RANGE_TOO_LARGE: lines 1-1 exceed 512KB; request a smaller range');
  });
});
