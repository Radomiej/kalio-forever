import { describe, expect, it } from 'vitest';
import { groupByActivity, sessionActivityGroupId } from './sessionActivityGroups';

const NOW = new Date(2026, 11, 25, 15, 0, 0);
const at = (days: number, hours = 0) => new Date(2026, 11, 25 - days, 12 - hours).getTime();

describe('sessionActivityGroupId', () => {
  it('puts live and waiting sessions in Active regardless of age', () => {
    expect(sessionActivityGroupId(at(30), true, NOW)).toBe('active');
  });

  it('buckets idle sessions by calendar day', () => {
    expect(sessionActivityGroupId(at(0), false, NOW)).toBe('today');
    expect(sessionActivityGroupId(at(1), false, NOW)).toBe('week');
    expect(sessionActivityGroupId(at(6), false, NOW)).toBe('week');
    expect(sessionActivityGroupId(at(7), false, NOW)).toBe('earlier');
  });
});

describe('groupByActivity', () => {
  it('orders groups Running, Today, This week, Earlier and keeps item order inside a group', () => {
    const items = [
      { id: 'a', group: 'today' as const },
      { id: 'b', group: 'active' as const },
      { id: 'c', group: 'earlier' as const },
      { id: 'd', group: 'today' as const },
    ];
    const groups = groupByActivity(items, (item) => item.group);
    expect(groups.map((group) => group.label)).toEqual(['Active', 'Today', 'Earlier']);
    expect(groups[1]?.items.map((item) => item.id)).toEqual(['a', 'd']);
  });

  it('returns no groups for an empty list', () => {
    expect(groupByActivity([], () => 'today')).toEqual([]);
  });
});
