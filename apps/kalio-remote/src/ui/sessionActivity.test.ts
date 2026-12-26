import { describe, expect, it } from 'vitest';
import { formatSessionActivity } from './sessionActivity';

const now = Date.parse('2026-11-15T12:00:00Z');

describe('formatSessionActivity', () => {
  it.each([undefined, '', 'bad', '2026-02-30T12:00:00Z', '12:00', '2026-11-15'])(
    'shows no activity for missing or invalid data (%s)',
    (value) => expect(formatSessionActivity(value, now)).toBeNull(),
  );

  it('formats the durable timestamp in local time and preserves a machine-readable value', () => {
    const local = new Date(2026, 10, 15, 9, 35);
    expect(formatSessionActivity(local.toISOString(), local.getTime())).toEqual({
      dateTime: local.toISOString(),
      absolute: '15 Nov 2026, 09:35',
      elapsed: 'Just now',
    });
  });

  it.each([
    ['2026-11-15T12:00:00Z', 'Just now'],
    ['2026-11-15T11:59:01Z', 'Just now'],
    ['2026-11-15T11:59:00Z', '1 minute ago'],
    ['2026-11-15T11:01:00Z', '59 minutes ago'],
    ['2026-11-15T11:00:00Z', '1 hour ago'],
    ['2026-11-14T12:01:00Z', '23 hours ago'],
    ['2026-11-14T12:00:00Z', '1 day ago'],
    ['2026-11-08T11:59:00Z', '7 days ago'],
    ['2026-11-15T12:00:01Z', 'In the future'],
  ])('formats elapsed time for %s', (timestamp, elapsed) => {
    expect(formatSessionActivity(timestamp, now)?.elapsed).toBe(elapsed);
  });
});
