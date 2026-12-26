import { useCallback, useEffect, useRef, useState } from 'react';
import { decisionSettingsRequest } from '../settings/decision-settings.transport';
import { isTauriDesktopRuntime } from './desktopUpdater';

export interface KalioUpdateStatus {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  canAutoUpdate: boolean;
  updating: boolean;
  releaseUrl: string | null;
  notes: string | null;
  error: string | null;
  lastUpdateError?: { at: number; message: string } | null;
}

export type KalioUpdatePhase = 'idle' | 'confirming' | 'updating' | 'failed';

const RECHECK_MS = 6 * 3_600_000;
const POLL_MS = 3_000;
const UPDATE_TIMEOUT_MS = 180_000;
const dismissKey = (version: string) => `kalio-update-dismissed-${version}`;

async function fetchStatus(refresh = false): Promise<KalioUpdateStatus> {
  const response = await fetch(`/api/updates/status${refresh ? '?refresh=1' : ''}`, { cache: 'no-store' });
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json() as Promise<KalioUpdateStatus>;
}

/** Checks for a newer Kalio release and drives the "click -> confirm -> auto-update -> reload" flow. */
export function useKalioUpdate() {
  const [status, setStatus] = useState<KalioUpdateStatus | null>(null);
  const [phase, setPhase] = useState<KalioUpdatePhase>('idle');
  const [message, setMessage] = useState<string | null>(null);
  const [dismissed, setDismissed] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);

  const stopPolling = useCallback(() => {
    if (pollRef.current) clearInterval(pollRef.current);
    pollRef.current = null;
  }, []);

  useEffect(() => {
    if (isTauriDesktopRuntime()) return undefined; // The desktop app has its own signed updater.
    let cancelled = false;
    const check = () => {
      fetchStatus().then((next) => {
        if (cancelled) return;
        setStatus(next);
        setDismissed(!!next.latestVersion && sessionStorage.getItem(dismissKey(next.latestVersion)) === '1');
      }).catch(() => undefined);
    };
    check();
    const timer = setInterval(check, RECHECK_MS);
    return () => { cancelled = true; clearInterval(timer); stopPolling(); };
  }, [stopPolling]);

  const dismiss = useCallback(() => {
    if (status?.latestVersion) sessionStorage.setItem(dismissKey(status.latestVersion), '1');
    setDismissed(true);
    setPhase('idle');
  }, [status?.latestVersion]);

  const askConfirm = useCallback(() => { setPhase('confirming'); setMessage(null); }, []);
  const cancel = useCallback(() => setPhase('idle'), []);

  const confirm = useCallback(async () => {
    const target = status?.latestVersion;
    if (!target) return;
    setPhase('updating');
    setMessage(null);
    let updateStartedAt = 0;
    try {
      const response = await decisionSettingsRequest('/api/updates/apply', { method: 'POST', body: '{}' });
      updateStartedAt = ((await response.json()) as { startedAt: number }).startedAt;
    } catch (error) {
      setPhase('failed');
      setMessage(error instanceof Error ? error.message : 'Cannot start the update.');
      return;
    }
    let lastProgressAt = Date.now();
    stopPolling();
    // The server goes away while the updater swaps versions; keep polling until the new version answers.
    pollRef.current = setInterval(() => {
      fetchStatus().then((next) => {
        if (next.currentVersion === target) {
          stopPolling();
          window.location.reload();
          return;
        }
        if (next.updating) lastProgressAt = Date.now(); // Still downloading: a slow line is not a failure.
        if (next.lastUpdateError && next.lastUpdateError.at >= updateStartedAt) {
          stopPolling();
          setPhase('failed');
          setMessage(`The update failed: ${next.lastUpdateError.message}. You are still on ${next.currentVersion}.`);
        }
      }).catch(() => undefined);
      if (Date.now() - lastProgressAt > UPDATE_TIMEOUT_MS) {
        stopPolling();
        setPhase('failed');
        setMessage('The update did not finish in time. Check logs/updater.log in your Kalio folder; the previous version is restored on failure.');
      }
    }, POLL_MS);
  }, [status?.latestVersion, stopPolling]);

  const visible = !!status?.updateAvailable && !dismissed;
  return { status, phase, message, visible, askConfirm, cancel, confirm, dismiss };
}
