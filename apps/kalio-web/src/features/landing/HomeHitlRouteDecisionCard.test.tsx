import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { RouteDecisionRequest } from '@kalio/types';
import { HomeHitlRouteDecisionCard } from './HomeHitlRouteDecisionCard';

const decision: RouteDecisionRequest = {
  id: 'rd-1', sessionId: 'root-session-1', architectureRunId: 'arch-1', routerNodeId: 'router',
  routerLabel: 'Quality router', question: 'Review found conflicts. Where next?', revision: 3, requestedAt: 1,
  options: [{ id: 'fix', label: 'Fix code' }, { id: '__finalize', label: 'Finish with current results' }],
};

describe('HomeHitlRouteDecisionCard', () => {
  it('renders the question and options and answers with id, revision and option', async () => {
    const onAnswer = vi.fn();
    render(<HomeHitlRouteDecisionCard decision={decision} submitting={false} onAnswer={onAnswer} onOpenSession={vi.fn()} />);

    expect(screen.getByTestId('route-decision-card')).toHaveTextContent('Quality router');
    expect(screen.getByText('Review found conflicts. Where next?')).toBeVisible();
    expect(screen.getByTestId('route-decision-option-__finalize')).toHaveClass('btn-ghost');
    expect(screen.getByTestId('route-decision-option-fix')).toHaveClass('btn-warning');

    await userEvent.setup().click(screen.getByRole('button', { name: 'Fix code' }));
    expect(onAnswer).toHaveBeenCalledExactlyOnceWith('rd-1', 3, 'fix');
  });

  it('disables every option while submitting', () => {
    render(<HomeHitlRouteDecisionCard decision={decision} submitting onAnswer={vi.fn()} onOpenSession={vi.fn()} />);
    expect(screen.getByTestId('route-decision-option-fix')).toBeDisabled();
    expect(screen.getByTestId('route-decision-option-__finalize')).toBeDisabled();
  });
});
