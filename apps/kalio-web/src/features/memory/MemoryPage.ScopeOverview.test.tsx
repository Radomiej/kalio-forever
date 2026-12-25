import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { MemoryScopeSummary } from '@kalio/types';
import { MemoryScopeOverview } from './MemoryPage.ScopeOverview';

const summary: MemoryScopeSummary = {
  totalCount: 3,
  totalSize: 2048,
  webSearch: { id: 'web_search', label: 'Web search', count: 0, size: 0 },
  personas: [
    { id: 'p-full', label: 'Researcher', count: 3, size: 2048 },
    { id: 'p-empty', label: 'Designer', count: 0, size: 0 },
  ],
};

describe('MemoryScopeOverview', () => {
  it('shows filled personas as cards and folds empty ones into a chip row', () => {
    const onSelect = vi.fn();
    render(<MemoryScopeOverview summary={summary} selectedScopeId="all" onSelect={onSelect} />);
    expect(screen.getByTestId('memory-scope-persona-p-full')).toHaveTextContent('Stored memory');
    const empty = screen.getByTestId('memory-scope-empty');
    expect(empty).toHaveTextContent('No memory yet · 1 personas');
    expect(empty).not.toHaveAttribute('open');
    fireEvent.click(within(empty).getByRole('button', { name: 'Designer' }));
    expect(onSelect).toHaveBeenCalledWith('p-empty');
  });

  it('marks the selected scope as pressed, also for an empty persona', () => {
    render(<MemoryScopeOverview summary={summary} selectedScopeId="p-empty" onSelect={vi.fn()} />);
    expect(screen.getByTestId('memory-scope-empty')).toHaveAttribute('open');
    expect(screen.getByRole('button', { name: 'Designer' })).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByTestId('memory-scope-all')).toHaveAttribute('aria-pressed', 'false');
  });
});
