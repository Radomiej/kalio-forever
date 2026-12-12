import { useEffect, useId, useState } from 'react';
import { CodeBlock } from './CodeBlock';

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

interface MermaidDiagramProps {
  code: string;
}

export function MermaidDiagram({ code }: MermaidDiagramProps) {
  const reactId = useId();
  const diagramId = `mermaid-${reactId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const [state, setState] = useState<RenderState>({ status: 'pending' });

  useEffect(() => {
    let cancelled = false;
    loadMermaid()
      .then((mermaid) => mermaid.render(diagramId, code))
      .then(({ svg }) => {
        if (!cancelled) setState({ status: 'ready', svg });
      })
      .catch((error: unknown) => {
        // Expected while a reply is still streaming (incomplete diagram) or for invalid syntax.
        console.warn('[MermaidDiagram] render failed', { diagramId, error });
        document.getElementById(`d${diagramId}`)?.remove();
        if (!cancelled) {
          setState({ status: 'error', message: error instanceof Error ? error.message : String(error) });
        }
      });
    return () => {
      cancelled = true;
    };
  }, [code, diagramId]);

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
