import { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { useSessionStore } from '../../store/sessionStore';
import { eventBus } from '../../services/eventBus';

/**
 * T-27: when the backend closes a stale approval (`replay_stale`), its card leaves the inbox via the
 * pending projection; this keeps a short inline note so the user knows why nothing ran.
 */
export function HomeStaleApprovalNotices() {
  const sessions = useSessionStore((s) => s.sessions);
  const [notices, setNotices] = useState<Record<string, string>>({});

  useEffect(() => eventBus.onToolConfirmationInvalidated?.((payload) => {
    if (payload.reason !== 'replay_stale') return;
    setNotices((current) => ({ ...current, [payload.sessionId]: payload.message ?? 'This approval is no longer active.' }));
  }), []);

  const entries = Object.entries(notices);
  if (entries.length === 0) return null;
  return (
    <div className="mb-2 flex flex-col gap-1" data-testid="home-hitl-stale-notices">
      {entries.map(([sessionId, message]) => (
        <div key={sessionId} role="status" className="flex items-start gap-2 rounded-lg bg-base-200 px-2 py-1.5 text-[11px] text-base-content/70">
          <span className="min-w-0 flex-1">
            <span className="font-semibold">{sessions.find((session) => session.id === sessionId)?.title?.trim() || `Session ${sessionId.slice(0, 8)}`}: </span>
            {message}
          </span>
          <button type="button" className="btn btn-ghost btn-xs h-5 min-h-0 w-5 p-0" aria-label="Dismiss notice"
            onClick={() => setNotices((current) => Object.fromEntries(Object.entries(current).filter(([id]) => id !== sessionId)))}>
            <X size={10} />
          </button>
        </div>
      ))}
    </div>
  );
}
