import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { SessionSummary } from '../protocol';
import { groupSessions, SessionList } from './SessionList';

const now = new Date(2026, 10, 15, 12).getTime();
const at = (days: number) => new Date(now - days * 86_400_000).toISOString();
const session = (id: string, days: number, extra: Partial<SessionSummary> = {}): SessionSummary => ({ id, title: id, active: false, updatedAt: at(days), ...extra });

describe('Remote chat list', () => {
  it('groups like the Kalio chat list and keeps the incoming order', () => {
    const groups = groupSessions([session('old', 30), session('b', 0), session('run', 30, { active: true }), session('a', 0), session('week', 3), session('undated', 0, { updatedAt: undefined })], now);
    expect(groups.map(group => [group.label, group.items.map(item => item.id)])).toEqual([
      ['Active', ['run']], ['Today', ['b', 'a']], ['This week', ['week']], ['Earlier', ['old', 'undated']],
    ]);
  });
  it('shows display names, falls back to ids and hides the "no project" id', () => {
    const html = renderToStaticMarkup(<SessionList now={now} selectedId="" onOpen={vi.fn()} names={{ p1: 'Website', dev: 'Developer' }} sessions={[
      session('one', 0, { project: 'p1', persona: 'dev' }), session('two', 0, { project: 'system:none', persona: 'unlisted' })]}/>);
    expect(html).toContain('Website'); expect(html).toContain('Developer'); expect(html).toContain('unlisted');
    expect(html).not.toContain('system:none');
  });
});
