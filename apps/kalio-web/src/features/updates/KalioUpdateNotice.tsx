import { ArrowUpCircle, ExternalLink, Loader2, X } from 'lucide-react';
import { useKalioUpdate } from './useKalioUpdate';

export function KalioUpdateNotice(): React.ReactElement | null {
  const { status, phase, message, visible, askConfirm, cancel, confirm, dismiss } = useKalioUpdate();
  if (!visible || !status) return null;

  const updating = phase === 'updating';
  return (
    <div
      className="fixed bottom-4 right-4 z-50 w-[min(26rem,calc(100vw-2rem))] rounded-lg border border-emerald-400/40 bg-base-200/95 p-3 text-sm shadow-xl backdrop-blur"
      data-testid="kalio-update-notice"
      role="status"
      aria-live="polite"
      aria-busy={updating}
    >
      <div className="flex items-start gap-3">
        <ArrowUpCircle className="mt-0.5 shrink-0 text-emerald-300" size={18} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <p className="font-semibold">Kalio {status.latestVersion} is available</p>
          <p className="mt-1 text-xs text-base-content/70">You are on {status.currentVersion}.</p>
          {phase === 'confirming' && (
            <p className="mt-2 text-xs text-warning">
              Kalio will restart and running tasks will stop. The previous version is restored if the update fails. Continue?
            </p>
          )}
          {updating && (
            <p className="mt-2 flex items-center gap-2 text-xs text-emerald-300">
              <Loader2 size={12} className="animate-spin" aria-hidden="true" /> Updating and restarting… this page reloads when ready.
            </p>
          )}
          {message && <p className="mt-2 text-xs text-error" role="alert">{message}</p>}
          {!status.canAutoUpdate && (
            <p className="mt-2 text-xs text-base-content/60">
              This install cannot update itself (source checkout). Pull the new release and rebuild, or install the packaged runtime.
            </p>
          )}
        </div>
        {!updating && (
          <button type="button" className="btn btn-ghost btn-xs h-7 min-h-0 w-7 shrink-0 p-0" onClick={dismiss} aria-label="Dismiss update notification" title="Later">
            <X size={15} aria-hidden="true" />
          </button>
        )}
      </div>
      <div className="mt-3 flex items-center justify-end gap-2">
        {status.releaseUrl && (
          <a className="btn btn-ghost btn-xs mr-auto" href={status.releaseUrl} target="_blank" rel="noreferrer noopener">
            Release notes <ExternalLink size={11} aria-hidden="true" />
          </a>
        )}
        {phase === 'confirming' ? (
          <>
            <button type="button" className="btn btn-ghost btn-xs" onClick={cancel}>Cancel</button>
            <button type="button" className="btn btn-success btn-xs" onClick={() => { void confirm(); }}>Update and restart</button>
          </>
        ) : status.canAutoUpdate && !updating ? (
          <button type="button" className="btn btn-success btn-xs" onClick={askConfirm}>
            {phase === 'failed' ? 'Retry update' : 'Update now'}
          </button>
        ) : null}
      </div>
    </div>
  );
}
