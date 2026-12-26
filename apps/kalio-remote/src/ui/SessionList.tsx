import { CornerDownRight, Folder, MessageSquare, User } from 'lucide-react';
import type { SessionSummary } from '../protocol';
import { formatSessionActivity } from './sessionActivity';

const DAY = 86_400_000;
/** Same groups as the Kalio chat list. The incoming order is kept inside each group. */
export function groupSessions(sessions: SessionSummary[], now: number): Array<{ label: string; items: SessionSummary[] }> {
  const today = new Date(now).setHours(0, 0, 0, 0);
  const labels = ['Active', 'Today', 'This week', 'Earlier'];
  const groups = labels.map(label => ({ label, items: [] as SessionSummary[] }));
  for (const session of sessions) {
    const at = session.updatedAt ? Date.parse(session.updatedAt) : 0;
    groups[session.active ? 0 : at >= today ? 1 : at >= today - 6 * DAY ? 2 : 3]!.items.push(session);
  }
  return groups.filter(group => group.items.length > 0);
}

export function SessionList({ sessions, selectedId, names, now, onOpen }: { sessions: SessionSummary[]; selectedId: string; names: Record<string, string>; now: number; onOpen: (id: string) => void }) {
  const name = (id: string | undefined) => id ? names[id] ?? id : undefined;
  return <>{groupSessions(sessions, now).map(group => <section key={group.label} className="session-group" aria-label={group.label}>
    <h2>{group.label}</h2>
    <div className="session-list">{group.items.map(session => {
      const activity = formatSessionActivity(session.updatedAt, now);
      const project = session.project === 'system:none' ? undefined : name(session.project);
      const persona = name(session.persona);
      const Icon = session.parentSessionId ? CornerDownRight : MessageSquare;
      return <button key={session.id} className={'session-row' + (selectedId === session.id ? ' chosen' : '')} aria-current={selectedId === session.id || undefined} onClick={() => onOpen(session.id)}>
        <Icon size={16} aria-hidden className={session.active ? 'running' : ''}/>
        <span className="session-copy">
          <strong>{session.title}</strong>
          <small>
            {project && <span><Folder size={12} aria-hidden/>{project}</span>}
            {persona && <span><User size={12} aria-hidden/>{persona}</span>}
          </small>
        </span>
        <span className="row-status">
          {session.active && <span className="chip chip-info">Running</span>}
          {activity && <time dateTime={activity.dateTime} title={activity.absolute}>{activity.elapsed}</time>}
        </span>
      </button>;
    })}</div>
  </section>)}</>;
}
