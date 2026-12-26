import type { ArchitectureNodeKind } from '@kalio/types';
import { ArchitectGraphToolbar } from './ArchitectGraphToolbar';

type ArchitectEditMode = 'select' | 'add' | 'connect';

export function ArchitectGraphCanvasToolbar({
  addNodeKind,
  editMode,
  onAutoLayout,
  onModeChange,
  onResetViewport,
  onZoomIn,
  onZoomOut,
  runtimeMode,
  zoom,
}: {
  addNodeKind: ArchitectureNodeKind;
  editMode: ArchitectEditMode;
  onAutoLayout: () => void;
  onModeChange: (mode: ArchitectEditMode, kind?: ArchitectureNodeKind) => void;
  onResetViewport: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  runtimeMode: boolean;
  zoom: number;
}) {
  return (
    <ArchitectGraphToolbar
      editMode={runtimeMode ? 'select' : editMode}
      addNodeKind={addNodeKind}
      zoom={zoom}
      onModeChange={runtimeMode ? () => undefined : onModeChange}
      onZoomIn={onZoomIn}
      onZoomOut={onZoomOut}
      onResetViewport={onResetViewport}
      onAutoLayout={runtimeMode ? () => undefined : onAutoLayout}
    />
  );
}

export function ArchitectRuntimeModeIndicator({ runtimeMode }: { runtimeMode: boolean }) {
  return (
    <div
      className={`absolute right-3 top-3 z-10 max-sm:bottom-3 max-sm:top-auto rounded-md border px-2 py-1 text-2xs font-bold uppercase tracking-wide ${
        runtimeMode
          ? 'border-info/40 bg-sky-500/15 text-info'
          : 'border-base-300/70 bg-base-100/80 text-muted'
      }`}
      data-testid="architect-runtime-mode-indicator"
    >
      {runtimeMode ? 'Runtime preview' : 'Editor'}
    </div>
  );
}

export function ArchitectGraphEmptyState() {
  return (
    <section className="kalio-dark-surface flex flex-1 items-center justify-center bg-[#080b12] text-sm text-muted">
      No architecture schema loaded.
    </section>
  );
}
