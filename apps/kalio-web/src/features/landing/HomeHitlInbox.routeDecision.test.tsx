import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RouteDecisionRequest } from '@kalio/types';
import { useAgentStore } from '../../store/agentStore';
import { useSessionStore } from '../../store/sessionStore';
import { HomeHitlInbox } from './HomeHitlInbox';
import type { RouteDecisionsController } from './useRouteDecisions';

vi.mock('../../services/eventBus', () => ({
  eventBus: { identifySession: vi.fn(), confirmTool: vi.fn(), cancelTool: vi.fn() },
}));

const decision: RouteDecisionRequest = {
  id: 'rd-1', sessionId: 'root-session', architectureRunId: 'arch-1', routerNodeId: 'router', routerLabel: 'Router',
  question: 'Where next?', revision: 4, requestedAt: 1,
  options: [{ id: 'node-fix', label: 'Fix' }, { id: '__finalize', label: 'Finish with current results' }],
};

function controller(overrides: Partial<RouteDecisionsController> = {}): RouteDecisionsController {
  return { decisions: [decision], submittingId: null, notice: null, answer: vi.fn().mockResolvedValue(undefined), ...overrides };
}

describe('Home inbox route decisions', () => {
  beforeEach(() => {
    useSessionStore.setState({ sessions: [{
      id: 'root-session', personaId: 'p', title: 'Workflow run', createdAt: 1, updatedAt: 1,
    }] });
    useAgentStore.setState({
      pendingConfirmations: {}, pendingBudgetApprovals: {}, sessionToolActivities: {}, toolActivities: [],
      settledConfirmationRequestIds: {},
    });
  });

  it('counts a pending route decision and answers through the controller', async () => {
    const routeDecisions = controller();
    const onOpenSession = vi.fn();
    render(<HomeHitlInbox onOpenSession={onOpenSession} routeDecisions={routeDecisions} />);

    expect(screen.queryByTestId('home-hitl-empty')).toBeNull();
    expect(screen.getByText('1 pending action from active agents.')).toBeVisible();
    expect(screen.getByTestId('route-decision-card')).toHaveTextContent('Workflow run');

    const user = userEvent.setup();
    await user.click(screen.getByTestId('route-decision-option-node-fix'));
    expect(routeDecisions.answer).toHaveBeenCalledExactlyOnceWith('rd-1', 4, 'node-fix');
    await user.click(screen.getByTestId('route-decision-open-rd-1'));
    expect(onOpenSession).toHaveBeenCalledWith('root-session');
  });

  it('shows the stale notice and the empty state once the decision is gone', () => {
    render(<HomeHitlInbox onOpenSession={vi.fn()} routeDecisions={controller({ decisions: [], notice: 'Already decided.' })} />);
    expect(screen.getByRole('status')).toHaveTextContent('Already decided.');
    expect(screen.getByTestId('home-hitl-empty')).toBeVisible();
    expect(screen.queryByTestId('route-decision-card')).toBeNull();
  });
});
