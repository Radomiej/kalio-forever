import { useEffect, useId, useRef, useState } from 'react';

type ClaudeAuthMode = 'subscription' | 'apiKey';
type ClaudeAuthSettings = { mode: ClaudeAuthMode; hasAnthropicCredential: boolean };
const endpoint = '/api/runtime/claude-auth/settings';

export function ClaudeAuthModeSetting() {
  const [settings, setSettings] = useState<ClaudeAuthSettings | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const descriptionId = useId();

  async function load(mode?: ClaudeAuthMode) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setError(null);
    setSaving(true);
    try {
      const response = await fetch(endpoint, {
        signal: controller.signal,
        ...(mode === undefined ? {} : {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode }),
        }),
      });
      if (!response.ok) throw new Error(`Could not ${mode === undefined ? 'load' : 'save'} Claude authentication (${response.status}).`);
      const updated = await response.json() as ClaudeAuthSettings;
      if (!controller.signal.aborted) setSettings(updated);
    } catch (err: unknown) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Claude authentication request failed.');
    } finally {
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  useEffect(() => {
    void load();
    return () => request.current?.abort();
  }, []);

  return (
    <div className="rounded-lg border border-base-300 bg-base-200/20 px-3 py-2.5">
      {settings && <>
        <label className="flex items-center justify-between gap-3">
          <span className="text-sm font-medium">Authentication</span>
          <select className="select select-bordered select-sm" aria-describedby={descriptionId}
            value={settings.mode} disabled={saving}
            onChange={(event) => void load(event.target.value as ClaudeAuthMode)}>
            <option value="subscription">Claude subscription login</option>
            <option value="apiKey">Anthropic API key (from Providers)</option>
          </select>
        </label>
        <p id={descriptionId} className="mt-1 text-xs text-base-content/70">
          Applies to the Claude Agent SDK runtime and the Claude Code CLI agent on the next run. API key mode uses the saved Anthropic provider credential and a Kalio-owned Claude config folder, not your personal Claude login.
        </p>
        {settings.mode === 'apiKey' && !settings.hasAnthropicCredential && (
          <p className="mt-1 text-xs text-warning" role="status">
            No Anthropic credential is saved. Add one under Settings, Providers; Claude runs will fail until then.
          </p>
        )}
      </>}
      {!settings && !error && <p className="text-xs text-base-content/70" role="status">Loading Claude authentication…</p>}
      {error && <div className="text-xs text-error" role="alert">
        {error} <button type="button" className="btn btn-xs btn-ghost" disabled={saving} onClick={() => void load()}>Reload setting</button>
      </div>}
    </div>
  );
}
