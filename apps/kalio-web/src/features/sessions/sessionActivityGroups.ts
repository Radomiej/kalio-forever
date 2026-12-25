export type SessionActivityGroupId = 'active' | 'today' | 'week' | 'earlier';

const GROUP_ORDER: SessionActivityGroupId[] = ['active', 'today', 'week', 'earlier'];

export const SESSION_ACTIVITY_GROUP_LABELS: Record<SessionActivityGroupId, string> = {
  active: 'Active',
  today: 'Today',
  week: 'This week',
  earlier: 'Earlier',
};

const DAY_MS = 24 * 60 * 60 * 1000;

export function sessionActivityGroupId(updatedAt: number, isLive: boolean, now: Date = new Date()): SessionActivityGroupId {
  if (isLive) return 'active';
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (updatedAt >= startOfToday) return 'today';
  if (updatedAt >= startOfToday - 6 * DAY_MS) return 'week';
  return 'earlier';
}

export function groupByActivity<T>(
  items: T[],
  groupOf: (item: T) => SessionActivityGroupId,
): Array<{ id: SessionActivityGroupId; label: string; items: T[] }> {
  const buckets = new Map<SessionActivityGroupId, T[]>();
  for (const item of items) {
    const id = groupOf(item);
    buckets.set(id, [...(buckets.get(id) ?? []), item]);
  }
  return GROUP_ORDER
    .filter((id) => buckets.has(id))
    .map((id) => ({ id, label: SESSION_ACTIVITY_GROUP_LABELS[id], items: buckets.get(id) ?? [] }));
}
