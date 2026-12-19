import { useState, type ComponentProps } from 'react';
import { BookOpen, Network } from 'lucide-react';
import { useSessionStore } from '../../../store/sessionStore';
import { ExecutionGraphView } from './ExecutionGraphView';
import { ExecutionGraphStoryBoard } from './ExecutionGraphStoryBoard';
import { architectureRunIdFromRootSession } from './executionGraphArchitectureRoot';
import { focusExecutionGraphMessages } from './executionGraphFocus';

export type ExecutionGraphMode = 'story' | 'detail';

export const EXECUTION_GRAPH_MODE_STORAGE_KEY = 'kalio.executionGraph.runMode';

export function readStoredExecutionGraphMode(): ExecutionGraphMode {
  try {
    return window.localStorage.getItem(EXECUTION_GRAPH_MODE_STORAGE_KEY) === 'detail' ? 'detail' : 'story';
  } catch (error: unknown) {
    console.error('[ExecutionGraphModeSwitch] stored mode read failed; using Story', error);
    return 'story';
  }
}

function storeExecutionGraphMode(mode: ExecutionGraphMode) {
  try {
    window.localStorage.setItem(EXECUTION_GRAPH_MODE_STORAGE_KEY, mode);
  } catch (error: unknown) {
    console.error('[ExecutionGraphModeSwitch] stored mode write failed', error);
  }
}

function ModeToggle({ mode, onChange }: { mode: ExecutionGraphMode; onChange: (mode: ExecutionGraphMode) => void }) {
  const options = [
    { value: 'story' as const, label: 'Story', icon: BookOpen },
    { value: 'detail' as const, label: 'Detail', icon: Network },
  ];
  return (
    <div className="inline-flex items-center gap-0.5 rounded-lg bg-base-200/70 p-0.5" role="group" aria-label="Run graph mode" data-testid="graph-mode-switch">
      {options.map((option) => {
        const Icon = option.icon;
        return (
          <button
            key={option.value}
            type="button"
            aria-pressed={mode === option.value}
            data-testid={`graph-mode-${option.value}`}
            onClick={() => onChange(option.value)}
            className={`inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors ${mode === option.value ? 'bg-primary/15 text-base-content' : 'text-base-content/55 hover:text-base-content/85'}`}
          >
            <Icon size={14} />
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Spec C7 wrapper: architecture runs default to the Story board, everything else keeps the existing
 * Detail graph untouched. The user's choice persists in localStorage.
 */
export function ExecutionGraphModeSwitch(props: NonNullable<ComponentProps<typeof ExecutionGraphView>> = {}) {
  const activeSessionId = useSessionStore((state) => state.activeSessionId);
  const activeSession = useSessionStore((state) => state.sessions.find((session) => session.id === state.activeSessionId) ?? null);
  const activeMessages = useSessionStore((state) => (state.activeSessionId ? state.sessionMessages[state.activeSessionId] : undefined));
  const [mode, setMode] = useState<ExecutionGraphMode>(readStoredExecutionGraphMode);
  const rootRunId = architectureRunIdFromRootSession(activeSession);
  // A host chat shows the Story of the latest architecture run it launched; the run record names its root session.
  const runId = rootRunId ?? focusExecutionGraphMessages(activeMessages ?? [], 'latest-architecture').latestArchitectureRunId;

  const changeMode = (next: ExecutionGraphMode) => {
    setMode(next);
    storeExecutionGraphMode(next);
  };

  if (!runId || !activeSessionId) return <ExecutionGraphView {...props} />;

  const toggle = <ModeToggle mode={mode} onChange={changeMode} />;
  if (mode === 'story') {
    return (
      <ExecutionGraphStoryBoard
        key={runId}
        runId={runId}
        rootSessionId={rootRunId ? activeSessionId : undefined}
        title={activeSession?.runtimeContext?.architectureContext?.schemaName}
        modeSwitch={toggle}
        talkView={props.talkView ?? 'graph'}
        onTalkViewChange={props.onTalkViewChange ?? (() => undefined)}
        sidebarExpand={props.sidebarExpand}
        onOpenSessionInConversation={props.onOpenSessionInConversation}
      />
    );
  }
  return (
    <div className="flex h-full flex-col overflow-hidden">
      <div className="flex shrink-0 items-center gap-2 border-b border-base-300 bg-base-100 px-3 py-1 text-xs text-base-content/60">
        <span>Run view</span>
        {toggle}
      </div>
      <div className="min-h-0 flex-1"><ExecutionGraphView {...props} /></div>
    </div>
  );
}
