import { useEffect, useId, useState } from 'react';
import { CodeBlock } from './CodeBlock';
import { useBaseTheme } from '../../theme/useBaseTheme';

type RenderState =
  | { status: 'pending' }
  | { status: 'ready'; svg: string }
  | { status: 'error'; message: string };

let mermaidReady: Promise<typeof import('mermaid').default> | null = null;

function loadMermaid() {
  mermaidReady ??= import('mermaid').then(({ default: mermaid }) => {
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: 'dark' });
    return mermaid;
  });
  mermaidReady.catch(() => {
    mermaidReady = null;
  });
  return mermaidReady;
}

// mermaid.render uses shared DOM scratch nodes, so overlapping renders (e.g. streaming updates) corrupt each other.
let renderQueue: Promise<unknown> = Promise.resolve();
let renderAttempt = 0;
const RENDER_DEBOUNCE_MS = 200;

function renderSerialized(baseId: string, code: string, theme: 'dark' | 'light'): Promise<{ svg: string }> {
  const attemptId = `${baseId}-${++renderAttempt}`;
  const run = renderQueue.then(async () => {
    const mermaid = await loadMermaid();
    // Diagrams follow the app theme: Mermaid's 'default' palette is the light one.
    mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: theme === 'light' ? 'default' : 'dark' });
    try {
      return await mermaid.render(attemptId, code);
    } finally {
      // On failure mermaid leaves its temporary error node behind; remove only this attempt's node.
      document.getElementById(`d${attemptId}`)?.remove();
    }
  });
  renderQueue = run.catch((error: unknown) => {
    console.debug('[MermaidDiagram] queued render settled with error', { attemptId, error });
  });
  return run;
}

interface MermaidDiagramProps {
  code: string;
}

export function MermaidDiagram({ code }: MermaidDiagramProps) {
  const reactId = useId();
  const diagramId = `mermaid-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [state, setState] = useState<RenderState>({ status: 'pending' });
  const baseTheme = useBaseTheme();

  useEffect(() => {
    let cancelled = false;
    // Debounce so a streaming reply renders once it stops changing, not on every chunk.
    const timer = setTimeout(() => {
      renderSerialized(diagramId, code, baseTheme)
        .then(({ svg }) => {
          if (!cancelled) setState({ status: 'ready', svg });
        })
        .catch((error: unknown) => {
          if (cancelled) return;
          // Expected for invalid syntax (or a reply that ended mid-diagram).
          console.warn('[MermaidDiagram] render failed', { diagramId, error });
          setState({ status: 'error', message: error instanceof Error ? error.message : String(error) });
        });
    }, RENDER_DEBOUNCE_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [code, diagramId, baseTheme]);

  if (state.status === 'ready') {
    return (
      <div className="my-3">
        <div
          data-testid="mermaid-diagram"
          className="overflow-x-auto rounded-lg bg-base-200 p-3 flex justify-center"
          dangerouslySetInnerHTML={{ __html: state.svg }}
        />
        <details className="mt-1 text-xs">
          <summary className="cursor-pointer text-base-content/60">Show source</summary>
          <CodeBlock language="mermaid" value={code} />
        </details>
      </div>
    );
  }

  return (
    <div className="my-3">
      <CodeBlock language="mermaid" value={code} />
      {state.status === 'error' && (
        <p data-testid="mermaid-error" className="mt-1 text-xs text-warning" title={state.message}>
          Diagram could not be rendered (invalid or incomplete Mermaid syntax).
        </p>
      )}
    </div>
  );
}
