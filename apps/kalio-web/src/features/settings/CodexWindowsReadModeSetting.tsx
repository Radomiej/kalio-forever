import { useEffect, useId, useRef, useState } from 'react';

type ReadModeSettings = {
  platform: string;
  windowsReadModeEnabled: boolean;
  environmentOverride: boolean;
  effectiveWindowsReadMode: boolean;
};
const endpoint = '/api/runtime/codex-native-boundary/settings';

export function CodexWindowsReadModeSetting() {
  const [settings, setSettings] = useState<ReadModeSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const descriptionId = useId();

  async function load(enabled?: boolean) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setError(null);
    setSaving(true);
    try {
      const response = await fetch(endpoint, {
        signal: controller.signal,
        ...(enabled === undefined ? {} : {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ windowsReadModeEnabled: enabled }),
        }),
      });
      if (!response.ok) throw new Error(`Could not ${enabled === undefined ? 'load' : 'save'} Windows Codex read mode (${response.status}).`);
      const updated = await response.json() as ReadModeSettings;
      if (!controller.signal.aborted) setSettings(updated);
    } catch (err: unknown) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Windows Codex read mode request failed.');
    } finally {
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  useEffect(() => {
    void load();
    return () => request.current?.abort();
  }, []);

  if (settings && settings.platform !== 'win32') return null;
  return (
    <div className="rounded-lg border border-base-300 bg-base-200/20 px-3 py-2.5">
      {settings && <>
        <label className="flex cursor-pointer items-center justify-between gap-3">
          <span className="text-sm font-medium">Windows Codex disk reads</span>
          <input type="checkbox" className="toggle toggle-sm"
            aria-label="Allow Windows Codex disk reads" aria-describedby={descriptionId}
            checked={settings.windowsReadModeEnabled} aria-disabled={saving}
            onChange={(event) => { if (!saving) void load(event.target.checked); }} />
        </label>
        <p id={descriptionId} className="mt-1 text-xs text-base-content/70">
          Native Codex commands can read the rest of the disk except blocked credential paths and the Kalio data folder. Network stays off; writes still need approval. Applies to all Codex profiles on the next turn.
        </p>
        {settings.environmentOverride && <p className="mt-1 text-xs text-warning">
          Enabled by KALIO_CODEX_WINDOWS_READ_MODE=deny-list even when this switch is off.
        </p>}
        <p className="mt-1 text-xs text-base-content/70" role="status">Effective mode: {settings.effectiveWindowsReadMode ? 'On' : 'Off'}</p>
      </>}
      {!settings && !error && <p className="text-xs text-base-content/70" role="status">Loading Codex read settings…</p>}
      {error && <div className="text-xs text-error" role="alert">
        {error} <button type="button" className="btn btn-xs btn-ghost" disabled={saving} onClick={() => void load()}>Reload setting</button>
      </div>}
    </div>
  );
}
