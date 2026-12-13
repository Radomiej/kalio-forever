import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, XCircle } from 'lucide-react';

export interface PanelToast {
  id: number;
  kind: 'success' | 'error';
  message: string;
}

const TOAST_VISIBLE_MS = 3_000;

/** Single-slot, auto-dismissing toast for settings save/activate feedback. */
export function usePanelToast() {
  const [toast, setToast] = useState<PanelToast | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const nextId = useRef(0);

  const showToast = useCallback((kind: PanelToast['kind'], message: string) => {
    if (timer.current) clearTimeout(timer.current);
    nextId.current += 1;
    setToast({ id: nextId.current, kind, message });
    timer.current = setTimeout(() => setToast(null), TOAST_VISIBLE_MS);
  }, []);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  return { toast, showToast };
}

export function LLMPanelToast({ toast }: { toast: PanelToast | null }) {
  if (!toast) return null;
  return (
    <div className="toast toast-end toast-bottom z-50" role="status" aria-live="polite" data-testid="llm-panel-toast">
      <div className={`alert py-2 text-xs ${toast.kind === 'success' ? 'alert-success' : 'alert-error'}`} data-kind={toast.kind}>
        {toast.kind === 'success' ? <CheckCircle2 size={14} /> : <XCircle size={14} />}
        <span>{toast.message}</span>
      </div>
    </div>
  );
}
