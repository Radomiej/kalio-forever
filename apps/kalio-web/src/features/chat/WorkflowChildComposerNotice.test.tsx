import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AxiosError, AxiosHeaders } from 'axios';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ChatSession } from '@kalio/types';
import { useSessionStore } from '../../store/sessionStore';
import { ChatComposerSlot } from './ChatInterface.Composer';

const api = vi.hoisted(() => ({ get: vi.fn() }));
vi.mock('../../services/apiClient', () => ({ apiClient: { get: api.get } }));

const host: ChatSession = { id: 'host', personaId: 'default', title: 'Host', createdAt: 1, updatedAt: 1, runtimeContext: { runtimeKind: 'chat' } };
const child: ChatSession = { ...host, id: 'child', title: 'Designer', runtimeContext: {
  runtimeKind: 'agent-flow-branch', architectureSlotId: 'designer',
  architectureContext: { architectureRunId: 'run-1', schemaId: 'lab', schemaName: 'Lab A11y', hostSessionId: 'host' },
} };
const notFound = () => new AxiosError('nf', 'ERR', undefined, undefined,
  { status: 404, statusText: 'Not Found', data: {}, headers: {}, config: { headers: new AxiosHeaders() } });

function renderSlot(session: ChatSession, extra: { isStreaming?: boolean; onStop?: () => void; queuedDepth?: number } = {}) {
  return render(<ChatComposerSlot activeSession={session} onSend={vi.fn()} disabled={false} onStop={extra.onStop ?? vi.fn()}
    isStreaming={extra.isStreaming ?? false} queuedDepth={extra.queuedDepth ?? 0} />);
}

describe('T-17: ChatComposerSlot / WorkflowChildComposerNotice', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useSessionStore.setState({ sessions: [host, child], activeSessionId: child.id });
  });

  it('a host session keeps its composer', () => {
    renderSlot(host);
    expect(screen.getByRole('textbox')).toBeInTheDocument();
    expect(screen.queryByTestId('workflow-child-composer-notice')).toBeNull();
  });

  it('a child shows the read-only notice with no textbox, and Open host chat activates the host', async () => {
    renderSlot(child);
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.getByTestId('workflow-child-composer-notice')).toHaveTextContent('Step of workflow Lab A11y (read-only).');
    expect(screen.queryByTestId('chat-stop-btn')).toBeNull();
    fireEvent.click(await screen.findByTestId('workflow-child-open-host'));
    await waitFor(() => expect(useSessionStore.getState().activeSessionId).toBe('host'));
    expect(api.get).not.toHaveBeenCalled();
  });

  it('a streaming child shows Stop and the queued depth; Stop calls onStop', () => {
    const onStop = vi.fn();
    renderSlot(child, { isStreaming: true, onStop, queuedDepth: 2 });
    expect(screen.getByText('2 queued')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('chat-stop-btn'));
    expect(onStop).toHaveBeenCalledOnce();
  });

  it('fetches a host missing from the list by id, adds it, then activates it', async () => {
    useSessionStore.setState({ sessions: [child] });
    api.get.mockResolvedValueOnce({ data: host });
    renderSlot(child);
    fireEvent.click(await screen.findByTestId('workflow-child-open-host'));
    expect(api.get).toHaveBeenCalledWith('/api/sessions/host');
    await waitFor(() => expect(useSessionStore.getState().activeSessionId).toBe('host'));
    expect(useSessionStore.getState().sessions.map((item) => item.id)).toContain('host');
  });

  it('hides the button and shows the fallback copy when the host is gone (404)', async () => {
    useSessionStore.setState({ sessions: [child] });
    api.get.mockRejectedValueOnce(notFound());
    renderSlot(child);
    expect(await screen.findByTestId('workflow-child-no-host')).toHaveTextContent('Open it from the host conversation in the session list.');
    expect(screen.queryByTestId('workflow-child-open-host')).toBeNull();
  });
});
