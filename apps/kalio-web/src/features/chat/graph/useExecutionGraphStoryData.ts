import { useEffect, useRef, useState } from 'react';
import type { ArchitectureExecutionEvent, ArchitectureGraphProjection, ArchitectureRun } from '@kalio/types';
import { apiClient, getSessionVfsFiles } from '../../../services/apiClient';
import { isStoryRunLive } from './executionGraphStory.model';

// TODO: legacy fallback — no Socket.IO channel carries ArchitectureExecutionEvent to the FE; branch-session
// signals (runtime snapshots, tool activity) drive refetches, and this bounded poll only covers live runs
// whose branch sessions emit nothing the FE is subscribed to (e.g. a long silent LLM call).
const LIVE_FALLBACK_POLL_MS = 5_000;

export interface StoryRunData {
  run: ArchitectureRun | null;
  graph: ArchitectureGraphProjection | null;
  events: ArchitectureExecutionEvent[];
  fileUpdatedAt: Record<string, number>;
  loading: boolean;
  error: string | null;
}

function mergeEvents(current: ArchitectureExecutionEvent[], incoming: ArchitectureExecutionEvent[]): ArchitectureExecutionEvent[] {
  const bySequence = new Map(current.map((event) => [event.sequence, event]));
  incoming.forEach((event) => bySequence.set(event.sequence, event));
  return [...bySequence.values()].sort((left, right) => left.sequence - right.sequence);
}

function isNotFound(error: unknown): boolean {
  const status = (error as { response?: { status?: number } } | null)?.response?.status;
  return status === 404;
}

const EMPTY: StoryRunData = { run: null, graph: null, events: [], fileUpdatedAt: {}, loading: true, error: null };

/**
 * Loads the backend truth for one architecture run (run record, events, schema graph, root VFS file times)
 * and refetches when `signalKey` changes (live branch-session signals) or, while live, on the fallback poll.
 */
export function useExecutionGraphStoryData(runId: string, signalKey: string): StoryRunData {
  const [data, setData] = useState<StoryRunData>(EMPTY);
  const [pollTick, setPollTick] = useState(0);
  const runIdRef = useRef(runId);
  const staticLoadedRef = useRef<'none' | 'live' | 'terminal'>('none');

  useEffect(() => {
    runIdRef.current = runId;
    staticLoadedRef.current = 'none';
    setData(EMPTY);
  }, [runId]);

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const [runResponse, eventsResponse] = await Promise.all([
          apiClient.get<ArchitectureRun>(`/api/architecture-runs/${encodeURIComponent(runId)}`),
          apiClient.get<ArchitectureExecutionEvent[]>(`/api/architecture-runs/${encodeURIComponent(runId)}/events`),
        ]);
        const run = runResponse.data;
        const live = isStoryRunLive(run);
        // Graph and VFS file times load once, and once more when the run turns terminal (final renders).
        const needsStatic = staticLoadedRef.current === 'none' || (!live && staticLoadedRef.current === 'live');
        const [graph, files] = needsStatic
          ? await Promise.all([
              apiClient.get<ArchitectureGraphProjection>(`/api/architecture-runs/${encodeURIComponent(runId)}/graph`)
                .then((response) => response.data)
                .catch((error: unknown) => {
                  if (isNotFound(error)) return null; // inline schemas are not in the registry: lanes come from events
                  throw error;
                }),
              run.rootSessionId
                ? getSessionVfsFiles(run.rootSessionId).catch((error: unknown) => {
                    console.error('[ExecutionGraphStory] root VFS list failed', { runId, error });
                    return null;
                  })
                : Promise.resolve(null),
            ])
          : [undefined, undefined];
        if (cancelled || runIdRef.current !== runId) return;
        if (needsStatic) staticLoadedRef.current = live ? 'live' : 'terminal';
        setData((current) => ({
          run,
          graph: graph === undefined ? current.graph : graph,
          events: mergeEvents(current.events, Array.isArray(eventsResponse.data) ? eventsResponse.data : []),
          fileUpdatedAt: files
            ? Object.fromEntries(files.files.map((file) => [file.path, file.updatedAt]))
            : current.fileUpdatedAt,
          loading: false,
          error: null,
        }));
      } catch (error: unknown) {
        console.error('[ExecutionGraphStory] run load failed', { runId, error });
        if (!cancelled) {
          setData((current) => ({ ...current, loading: false, error: error instanceof Error ? error.message : 'Run load failed' }));
        }
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [runId, signalKey, pollTick]);

  const live = isStoryRunLive(data.run);
  useEffect(() => {
    if (!live) return;
    const timer = window.setTimeout(() => setPollTick((tick) => tick + 1), LIVE_FALLBACK_POLL_MS);
    return () => window.clearTimeout(timer);
  }, [live, pollTick, data.events.length]);

  return data;
}
