import { useEffect, useId, useRef, useState } from 'react';

type ToolImageInputMode = 'auto' | 'off';
const endpoint = '/api/credentials/settings/tool-image-input';

export function ToolImageInputSetting() {
  const [mode, setMode] = useState<ToolImageInputMode | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const descriptionId = useId();

  async function load(next?: ToolImageInputMode) {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setError(null);
    setSaving(true);
    try {
      const response = await fetch(endpoint, {
        signal: controller.signal,
        ...(next === undefined ? {} : {
          method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ mode: next }),
        }),
      });
      if (!response.ok) throw new Error(`Could not ${next === undefined ? 'load' : 'save'} image input setting (${response.status}).`);
      const value = next ?? (await response.json() as { mode: ToolImageInputMode }).mode;
      if (!controller.signal.aborted) setMode(value);
    } catch (err: unknown) {
      if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'Image input setting request failed.');
    } finally {
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  useEffect(() => {
    void load();
    return () => request.current?.abort();
  }, []);

  return (
    <div className="border-t border-base-300 pt-4">
      <h3 className="text-sm font-semibold mb-1">Tool Images</h3>
      {mode && <>
        <label className="flex items-center justify-between gap-3">
          <span className="text-sm">Show tool images to the model</span>
          <input type="checkbox" className="toggle toggle-sm" aria-describedby={descriptionId}
            checked={mode === 'auto'} disabled={saving}
            onChange={(event) => void load(event.target.checked ? 'auto' : 'off')} />
        </label>
        <p id={descriptionId} className="mt-1 text-xs text-base-content/60">
          Sends up to 2 images from the current turn's image tools (for example image_view) to direct LLM providers.
          If a provider refuses images, Kalio retries once without them. Turn off for models without vision.
        </p>
      </>}
      {!mode && !error && <p className="text-xs text-base-content/60" role="status">Loading image input setting…</p>}
      {error && <div className="text-xs text-error" role="alert">
        {error} <button type="button" className="btn btn-xs btn-ghost" disabled={saving} onClick={() => void load()}>Reload setting</button>
      </div>}
    </div>
  );
}
