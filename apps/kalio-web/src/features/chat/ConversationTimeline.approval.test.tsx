import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeActivitySnapshot, ToolConfirmationRequest } from '@kalio/types';
import { useAgentStore } from '../../store/agentStore';
import { useSessionStore } from '../../store/sessionStore';
import { eventBus } from '../../services/eventBus';
import { HomeHitlInbox } from '../landing/HomeHitlInbox';
import { ConversationTimeline } from './ConversationTimeline';

vi.mock('../../services/eventBus', () => ({
  eventBus: { identifySession: vi.fn(), confirmTool: vi.fn(), cancelTool: vi.fn() },
}));
vi.mock('./AgentTurnBubble', () => ({ AgentTurnBubble: () => null }));
vi.mock('./MessageBubble', () => ({ MessageBubble: () => <p>History</p> }));

const command = `powershell -NoProfile -Command "${'Write-Output approval-scope; '.repeat(20)}"`;
const request: ToolConfirmationRequest = {
  requestId: 'native-request', toolCallId: 'native-call', sessionId: 'session-native',
  toolName: 'codex_native:item/commandExecution/requestApproval',
  args: { method: 'item/commandExecution/requestApproval', params: { command, cwd: 'E:/fixture' } },
  timeoutMs: 0,
};
const snapshot: RuntimeActivitySnapshot = {
  sessionId: request.sessionId, active: true, turnId: 'turn-native', queueLength: 0,
  pendingConfirmations: [request], pendingBudgetApprovals: [], childExecutions: [], updatedAt: 20,
  run: { id: 'run-native', sessionId: request.sessionId, turnId: 'turn-native', revision: 3,
    phase: 'llm_streaming', status: 'active', retryCount: 0, safeResume: true,
    startedAt: 1, updatedAt: 10, lastHeartbeatAt: 10 },
  toolActivities: [{ callId: request.toolCallId, requestId: request.requestId,
    sessionId: request.sessionId, toolName: request.toolName, args: request.args,
    status: 'pending_confirmation', startedAt: 10 }],
};

function RecoveredApproval() {
  const activities = useAgentStore(state => state.sessionToolActivities[request.sessionId]);
  return <>
    <ConversationTimeline entries={[]} toolActivities={activities ?? []}
      answeredCallIds={new Set()} renderedMessages={[]} />
    <HomeHitlInbox onOpenSession={vi.fn()} />
  </>;
}

describe('native approval reload recovery', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSessionStore.setState({ sessions: [], activeSessionId: request.sessionId });
    useAgentStore.setState({ pendingConfirmations: {}, pendingBudgetApprovals: {},
      settledConfirmationRequestIds: {}, runtimeActivitySnapshots: {}, toolActivities: [],
      sessionToolActivities: {}, sessionStatusSnapshots: {}, bufferedSessionStatusSnapshots: {} });
  });

  it('hydrates pending approvals after session status at the same run revision, in chat and Ongoing actions', async () => {
    render(<RecoveredApproval />);
    act(() => {
      useAgentStore.getState().recordSessionStatusSnapshot({ sessionId: snapshot.sessionId,
        active: snapshot.active, turnId: snapshot.turnId, queueLength: 0, run: snapshot.run });
      useAgentStore.getState().setRuntimeActivitySnapshot(snapshot);
    });
    expect(screen.getByTestId('confirmation-confirm-btn')).toBeVisible();
    expect(screen.getByRole('button', { name: 'Approve' })).toBeVisible();
    expect(screen.getByTestId('args-expanded')).toHaveTextContent(JSON.stringify(command));
    await userEvent.setup().click(screen.getByTestId('confirmation-confirm-btn'));
    expect(eventBus.confirmTool).toHaveBeenCalledWith({ requestId: request.requestId, sessionId: request.sessionId });
    expect(screen.getByTestId('confirmation-confirm-btn')).toBeVisible();
    act(() => {
      useAgentStore.getState().removePendingConfirmation(request.sessionId, request.requestId);
      useAgentStore.getState().setRuntimeActivitySnapshot(snapshot);
    });
    expect(screen.queryByTestId('confirmation-confirm-btn')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
  });

  it('keeps an orphan native approval in a named sticky dock when history changes', () => {
    useAgentStore.getState().setRuntimeActivitySnapshot(snapshot);
    const activities = useAgentStore.getState().getToolActivitiesForSession(request.sessionId);
    const { rerender } = render(<ConversationTimeline entries={[]} toolActivities={activities}
      answeredCallIds={new Set()} renderedMessages={[]} />);
    const dock = screen.getByRole('region', { name: 'Pending approvals' });
    const button = within(dock).getByTestId('confirmation-confirm-btn');
    expect(dock).toHaveClass('sticky', 'bottom-0');
    rerender(<ConversationTimeline entries={Array.from({ length: 256 }, (_, index) => ({
      kind: 'user_message' as const, message: { id: `history-${index}`, sessionId: request.sessionId,
        role: 'user' as const, content: 'History', createdAt: index },
    }))} toolActivities={activities} answeredCallIds={new Set()} renderedMessages={[]} />);
    expect(within(screen.getByRole('region', { name: 'Pending approvals' }))
      .getByTestId('confirmation-confirm-btn')).toBe(button);
    expect(screen.getByTestId('args-expanded')).toHaveTextContent(JSON.stringify(command));
  });

  it('does not replace a newer run revision with a stale pending approval', () => {
    useAgentStore.getState().setRuntimeActivitySnapshot({ ...snapshot,
      pendingConfirmations: [], toolActivities: [], run: { ...snapshot.run!, revision: 4 } });
    useAgentStore.getState().setRuntimeActivitySnapshot(snapshot);
    expect(useAgentStore.getState().pendingConfirmations[request.sessionId] ?? []).toEqual([]);
  });

  it('does not revive a terminal lifecycle with conflicting status at the same revision', () => {
    useAgentStore.getState().setRuntimeActivitySnapshot({ ...snapshot, active: false,
      pendingConfirmations: [], toolActivities: [],
      run: { ...snapshot.run!, phase: 'completed', status: 'completed' } });
    useAgentStore.getState().setRuntimeActivitySnapshot(snapshot);
    expect(useAgentStore.getState().pendingConfirmations[request.sessionId] ?? []).toEqual([]);
    expect(useAgentStore.getState().getRuntimeActivitySnapshot(request.sessionId)?.run?.status).toBe('completed');
  });

  it('does not erase pending approvals from an older snapshot at the same run revision', () => {
    useAgentStore.getState().setRuntimeActivitySnapshot(snapshot);
    useAgentStore.getState().setRuntimeActivitySnapshot({ ...snapshot, updatedAt: snapshot.updatedAt - 1,
      pendingConfirmations: [], toolActivities: [] });
    expect(useAgentStore.getState().pendingConfirmations[request.sessionId]).toEqual([request]);
  });

  it('keeps duplicate authoritative snapshots as a no-op', () => {
    useAgentStore.getState().setRuntimeActivitySnapshot(snapshot);
    const current = useAgentStore.getState();
    useAgentStore.getState().setRuntimeActivitySnapshot(snapshot);
    expect(useAgentStore.getState()).toBe(current);
  });
});
