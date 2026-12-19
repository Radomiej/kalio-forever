import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ArchitectureExecutionEvent, ArchitectureGraphProjection, ArchitectureRun, ToolConfirmationRequest } from '@kalio/types';
import stoolFixture from './__fixtures__/story-stool-reject-accept.json';
import { useAgentStore } from '../../../store/agentStore';
import type { StoryRunData } from './useExecutionGraphStoryData';

const hoisted = vi.hoisted(() => ({
  data: null as StoryRunData | null,
  identify: vi.fn(),
}));

vi.mock('./useExecutionGraphStoryData', () => ({
  useExecutionGraphStoryData: () => hoisted.data,
}));
vi.mock('../../../services/sessionWatchRegistry', () => ({
  identifyWatchedSession: hoisted.identify,
}));

import { ExecutionGraphStoryBoard } from './ExecutionGraphStoryBoard';

interface Fixture { run: ArchitectureRun; graph: ArchitectureGraphProjection | null; events: ArchitectureExecutionEvent[] }
const stool = stoolFixture as unknown as Fixture;
const ROOT = stool.run.rootSessionId as string;

function setData(overrides: Partial<StoryRunData> = {}) {
  hoisted.data = { run: stool.run, graph: null, events: stool.events, fileUpdatedAt: {}, loading: false, error: null, ...overrides };
}

function renderBoard(onOpen = vi.fn()) {
  return render(
    <ExecutionGraphStoryBoard
      runId={stool.run.id}
      rootSessionId={ROOT}
      title="Blender Modeler and Judge"
      modeSwitch={<span>mode</span>}
      talkView="graph"
      onTalkViewChange={vi.fn()}
      onOpenSessionInConversation={onOpen}
    />,
  );
}

beforeEach(() => {
  // jsdom has no Element.scrollTo; follow-live calls it on the grid container.
  HTMLElement.prototype.scrollTo = vi.fn();
  useAgentStore.setState({ pendingConfirmations: {} });
  setData();
});

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

describe('ExecutionGraphStoryBoard', () => {
  it('renders lanes, rounds, verdicts, route-back label and render thumbnails of a finished run', () => {
    renderBoard();

    expect(screen.getAllByTestId('story-lane-header').map((node) => node.textContent)).toEqual(['Modeler', 'Judge', 'Harness Report']);
    expect(screen.getAllByTestId('story-round-label').map((node) => node.textContent)).toEqual(['Round 1', 'Round 2']);
    expect(screen.getAllByTestId('story-verdict-badge').map((node) => node.textContent)).toEqual(['REJECT 7/10', 'ACCEPT 9/10']);
    expect(screen.getByText('sent back: 1 blocking')).toBeTruthy();
    expect(screen.getAllByTestId('story-edge-handover')).toHaveLength(3);
    const thumbnails = screen.getAllByTestId('story-card-thumbnail').map((img) => img.getAttribute('src'));
    expect(thumbnails.some((src) => src?.endsWith(`/api/sessions/${ROOT}/vfs/serve-path/renders/stool_v2/views.png`))).toBe(true);
    expect(screen.getByTestId('story-now-line').textContent).toBe('Round 2 · Run completed · last: ACCEPT 9/10 · nothing waiting on you');
    expect(screen.queryByTestId('story-follow-live')).toBeNull();
    expect(screen.getAllByTestId('story-card').every((card) => card.getAttribute('data-state') === 'done')).toBe(true);
    expect(screen.getByText(/addressing 1 fix from Judge r1/)).toBeTruthy();
    expect(hoisted.identify).toHaveBeenCalledWith(`arch-${stool.run.id}-judge`, 'execution-graph-story', { sticky: true });
  });

  it('opens a pinned panel with the full fix list on card selection', () => {
    renderBoard();
    const judgeCard = screen.getAllByTestId('story-card').find((card) => card.getAttribute('data-visit-key') === `${stool.run.id}:judge:21`);
    fireEvent.click(judgeCard as HTMLElement);
    const panel = screen.getByTestId('story-panel');
    expect(within(panel).getByText(/Verdict: sent back/)).toBeTruthy();
    expect(within(panel).getByTestId('story-panel-fixes').querySelectorAll('li')).toHaveLength(1);
  });

  it('shows waiting with an inline approval button and counts only this run\'s approvals', () => {
    const events = stool.events.filter((event) => event.sequence <= 46);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(events[events.length - 1].createdAt + 1_000);
    setData({ run: { ...stool.run, status: 'running' }, events });
    const approval: ToolConfirmationRequest = { requestId: 'r1', toolCallId: 'c1', sessionId: `arch-${stool.run.id}-modeler`, toolName: 'blender_render', args: {}, timeoutMs: 0 };
    const unrelated: ToolConfirmationRequest = { ...approval, requestId: 'r2', sessionId: 'old-unrelated-session' };
    useAgentStore.setState({ pendingConfirmations: { [approval.sessionId]: [approval], [unrelated.sessionId]: [unrelated] } });
    const onOpen = vi.fn();
    renderBoard(onOpen);

    const waiting = screen.getAllByTestId('story-card').find((card) => card.getAttribute('data-state') === 'waiting');
    expect(waiting?.getAttribute('data-visit-key')).toBe(`${stool.run.id}:modeler:34`);
    fireEvent.click(within(waiting as HTMLElement).getByTestId('story-card-open-approval'));
    expect(onOpen).toHaveBeenCalledWith(`arch-${stool.run.id}-modeler`);
    expect(screen.getByTestId('story-attention').textContent).toContain('needs you: 1');
    expect(screen.getByTestId('story-now-line').textContent).toContain('Modeler waiting for your approval');
    expect(screen.getByTestId('story-now-line').textContent).toContain('1 approval waiting on you');
  });

  it('turns follow-live off on a user scroll gesture and back on by click', () => {
    setData({ run: { ...stool.run, status: 'running' }, events: stool.events.filter((event) => event.sequence <= 40) });
    renderBoard();
    const follow = screen.getByTestId('story-follow-live');
    expect(follow.getAttribute('aria-pressed')).toBe('true');
    act(() => {
      fireEvent.wheel(screen.getByTestId('story-grid-scroll'));
    });
    expect(follow.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(follow);
    expect(follow.getAttribute('aria-pressed')).toBe('true');
  });

  it('never shows running for a run the backend no longer reports live', () => {
    setData({ run: { ...stool.run, status: 'running', reasonCode: 'runtime_missing' }, events: stool.events.filter((event) => event.sequence <= 40) });
    renderBoard();
    const states = screen.getAllByTestId('story-card').map((card) => card.getAttribute('data-state'));
    expect(states).not.toContain('running');
    expect(states).toContain('interrupted');
  });
});
