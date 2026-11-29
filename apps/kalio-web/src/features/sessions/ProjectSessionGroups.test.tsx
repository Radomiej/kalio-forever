import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ProjectSessionGroups } from './ProjectSessionGroups';
import type { ProjectSessionGroup } from './projectSessionListModel';

describe('ProjectSessionGroups accessibility', () => {
  it('keeps the count readable while preserving expansion and children', () => {
    const group: ProjectSessionGroup = {
      project: { id: 'system:none', name: 'Bez projektu', path: null, kind: 'none', isSystem: true, createdAt: 1, updatedAt: 1 },
      entries: [{ type: 'session', depth: 0, session: { id: 's', title: 'Chat', personaId: 'default', createdAt: 1, updatedAt: 1 } }],
      latestActivityAt: 1, isExpanded: false,
    };
    const { rerender } = render(<ProjectSessionGroups groups={[group]}>{() => <p>Conversation child</p>}</ProjectSessionGroups>);
    const toggle = screen.getByRole('button', { name: 'Bez projektu 1' });
    expect(within(toggle).getByText('1')).toHaveClass('text-base-content/60');
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByText('Conversation child')).not.toBeInTheDocument();
    rerender(<ProjectSessionGroups groups={[{ ...group }]}>{() => <p>Conversation child</p>}</ProjectSessionGroups>);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(screen.getByText('Conversation child')).toBeInTheDocument();
  });

  it('offers a per-project quick new chat that does not toggle the group', () => {
    const project = { id: 'p1', name: 'imperium-map-engine', path: 'E:/x', kind: 'workspace', isSystem: false, createdAt: 1, updatedAt: 1 } as const;
    const group: ProjectSessionGroup = { project, entries: [], latestActivityAt: 1, isExpanded: true };
    const onNewChat = vi.fn();
    render(<ProjectSessionGroups groups={[group]} onNewChat={onNewChat}>{() => <p>Child</p>}</ProjectSessionGroups>);
    const quick = screen.getByRole('button', { name: 'New chat in imperium-map-engine' });
    expect(quick.className).toMatch(/group-hover|focus-visible/);
    expect(quick.className).toMatch(/max-lg:opacity-100/);
    fireEvent.click(quick);
    expect(onNewChat).toHaveBeenCalledWith(project);
    expect(screen.getByText('Child')).toBeInTheDocument();
    expect(screen.getByTestId('project-group-p1')).toHaveAttribute('aria-expanded', 'true');
  });

  it('renders no quick button without a handler', () => {
    const project = { id: 'p1', name: 'P', path: null, kind: 'workspace', isSystem: false, createdAt: 1, updatedAt: 1 } as const;
    render(<ProjectSessionGroups groups={[{ project, entries: [], latestActivityAt: 1, isExpanded: true }]}>{() => null}</ProjectSessionGroups>);
    expect(screen.queryByRole('button', { name: /New chat in/ })).toBeNull();
  });
});