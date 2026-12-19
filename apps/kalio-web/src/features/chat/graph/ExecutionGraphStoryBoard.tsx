import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { TalkView } from '../../../App.types';
import { useAgentStore } from '../../../store/agentStore';
import { useSessionStore } from '../../../store/sessionStore';
import { selectPendingConfirmationsForSession } from '../../../store/agentRuntimeSelectors';
import { identifyWatchedSession } from '../../../services/sessionWatchRegistry';
import { buildExecutionGraphStory } from './executionGraphStory.model';
import {
  buildStoryAttention,
  buildStoryFilmstrip,
  buildStoryNowLine,
  buildStoryScoreSeries,
} from './executionGraphStory.summary';
import { useExecutionGraphStoryData } from './useExecutionGraphStoryData';
import { ExecutionGraphStoryHeader } from './ExecutionGraphStoryHeader';
import { ExecutionGraphStoryGrid } from './ExecutionGraphStoryGrid';
import { ExecutionGraphStoryPanel } from './ExecutionGraphStoryPanel';

export interface ExecutionGraphStoryBoardProps {
  runId: string;
  /** The active session when it is the run's root; otherwise the run record supplies it. */
  rootSessionId?: string;
  title?: string;
  modeSwitch: ReactNode;
  talkView: TalkView;
  onTalkViewChange: (view: TalkView) => void;
  sidebarExpand?: ReactNode;
  onOpenSessionInConversation?: (sessionId: string) => void;
}

const UI_CLOCK_MS = 1_000;

function uniqueIds(ids: Array<string | undefined>): string[] {
  return [...new Set(ids.filter((id): id is string => Boolean(id)))];
}

export function ExecutionGraphStoryBoard({
  runId, rootSessionId, title, modeSwitch, talkView, onTalkViewChange, sidebarExpand, onOpenSessionInConversation,
}: ExecutionGraphStoryBoardProps) {
  const [signalSessionIds, setSignalSessionIds] = useState<string[]>(rootSessionId ? [rootSessionId] : []);
  const signalKey = useAgentStore((state) => signalSessionIds
    .map((id) => `${state.runtimeActivitySnapshots[id]?.updatedAt ?? 0}:${state.pendingConfirmations[id]?.length ?? 0}`)
    .join('|'));
  const sessionSignal = useSessionStore((state) => state.sessions
    .filter((session) => signalSessionIds.includes(session.id))
    .map((session) => session.updatedAt)
    .join('|'));
  const data = useExecutionGraphStoryData(runId, `${signalKey}#${sessionSignal}`);
  const pendingConfirmations = useAgentStore((state) => state.pendingConfirmations);

  const runSessionIds = useMemo(() => uniqueIds([
    rootSessionId,
    data.run?.rootSessionId,
    ...Object.values(data.run?.branchSessionIds ?? {}),
    ...(data.graph?.nodes.map((node) => node.sessionId) ?? []),
  ]), [data.graph, data.run, rootSessionId]);
  const runSessionKey = runSessionIds.join('|');

  useEffect(() => {
    setSignalSessionIds(runSessionKey.split('|').filter(Boolean));
    // Subscribe the run's sessions to the existing runtime-snapshot channel (approvals, tool activity).
    runSessionKey.split('|').filter(Boolean).forEach((sessionId) => identifyWatchedSession(sessionId, 'execution-graph-story', { sticky: true }));
  }, [runSessionKey]);

  const pendingApprovals = useMemo(
    () => runSessionIds.flatMap((sessionId) => selectPendingConfirmationsForSession({ sessionId, pendingConfirmations })),
    [pendingConfirmations, runSessionIds],
  );
  const model = useMemo(() => buildExecutionGraphStory({
    runId,
    run: data.run,
    graph: data.graph,
    events: data.events,
    pendingApprovals,
  }), [data.events, data.graph, data.run, pendingApprovals, runId]);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!model.live) return;
    const timer = window.setInterval(() => setNow(Date.now()), UI_CLOCK_MS);
    return () => window.clearInterval(timer);
  }, [model.live]);

  const maxVisitsValue = data.run?.context?.maxArchitectureNodeVisits;
  const maxVisits = typeof maxVisitsValue === 'number' ? maxVisitsValue : undefined;
  const nowLine = buildStoryNowLine(model, { pendingApprovalCount: pendingApprovals.length, maxVisits });
  const attention = buildStoryAttention(model, { pendingApprovalCount: pendingApprovals.length, now });
  const filmstrip = useMemo(() => buildStoryFilmstrip(model, data.run?.prompt), [data.run?.prompt, model]);
  const scoreSeries = useMemo(() => buildStoryScoreSeries(model), [model]);

  useEffect(() => {
    if (attention.count === 0) return;
    const baseTitle = document.title;
    document.title = `(${attention.count}) needs you · ${baseTitle}`;
    return () => {
      document.title = baseTitle;
    };
  }, [attention.count]);

  const [followLive, setFollowLive] = useState(true);
  const scrollRef = useRef<HTMLDivElement>(null);
  const followTargetKey = model.activeVisitKey ?? model.visits[model.visits.length - 1]?.key;
  useEffect(() => {
    const container = scrollRef.current;
    if (!followLive || !model.live || !container || !followTargetKey) return;
    const card = container.querySelector<HTMLElement>(`[data-visit-key="${followTargetKey}"]`);
    if (!card) return;
    const cardBox = card.getBoundingClientRect();
    const box = container.getBoundingClientRect();
    container.scrollTo({
      top: container.scrollTop + cardBox.top - box.top - 72,
      left: container.scrollLeft + cardBox.left - box.left - 96,
      behavior: 'smooth',
    });
  }, [followLive, followTargetKey, model.live, model.rounds.length]);

  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const selected = model.visits.find((visit) => visit.key === selectedKey) ?? null;
  const laneFor = (nodeId: string) => model.lanes.find((lane) => lane.nodeId === nodeId);

  return (
    <div data-testid="execution-graph-story" className="flex h-full flex-col overflow-hidden bg-base-100 xl:flex-row">
      <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
        <ExecutionGraphStoryHeader
          title={title ?? data.graph?.schemaName ?? 'Run story'}
          nowLine={data.loading && data.events.length === 0 ? 'Loading run…' : nowLine}
          attention={attention}
          live={model.live}
          followLive={followLive}
          onFollowLiveChange={setFollowLive}
          scoreSeries={scoreSeries}
          filmstrip={filmstrip}
          rootSessionId={data.run?.rootSessionId ?? rootSessionId}
          modeSwitch={modeSwitch}
          talkView={talkView}
          onTalkViewChange={onTalkViewChange}
          sidebarExpand={sidebarExpand}
          error={data.error}
        />
        <ExecutionGraphStoryGrid
          ref={scrollRef}
          model={model}
          rootSessionId={data.run?.rootSessionId ?? rootSessionId}
          fileUpdatedAt={data.fileUpdatedAt}
          now={now}
          selectedKey={selectedKey}
          onSelect={(key) => setSelectedKey((current) => (current === key ? null : key))}
          onOpenSession={onOpenSessionInConversation}
          onUserScroll={() => {
            if (model.live) setFollowLive(false);
          }}
        />
      </div>
      {selected && (
        <ExecutionGraphStoryPanel
          visit={selected}
          laneLabel={laneFor(selected.nodeId)?.label ?? selected.nodeId}
          sessionId={selected.sessionId ?? laneFor(selected.nodeId)?.sessionId}
          onClose={() => setSelectedKey(null)}
          onOpenSession={onOpenSessionInConversation}
        />
      )}
    </div>
  );
}
