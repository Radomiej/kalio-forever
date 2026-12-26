import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { AppNavRail } from './AppNavRail';

describe('AppNavRail', () => {
  it('names every icon for touch screens without changing the accessible names', () => {
    render(<AppNavRail activeSection="talk" talkAttentionCount={0} talkAttentionTitle="" recentTalkCount={0}
      onGoHome={vi.fn()} onOpenSettings={vi.fn()} onSelectSection={vi.fn()} />);
    const nav = screen.getByRole('navigation', { name: 'Main' });
    for (const [name, label] of [['Home', 'Home'], ['Talk', 'Talk'], ['Architect', 'Architect'], ['Observability', 'Observe'], ['Settings', 'Settings']]) {
      expect(within(within(nav).getByRole('button', { name })).getByText(label!)).toHaveClass('max-sm:block');
    }
  });
});
