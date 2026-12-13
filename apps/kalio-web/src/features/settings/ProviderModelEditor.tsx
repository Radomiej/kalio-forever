import { useCallback, useEffect, useMemo, useState } from 'react';
import { Loader2 } from 'lucide-react';
import { ModelCombobox } from './ModelCombobox';
import { filterChatModels } from './llm-model-filter';
import { apiFetch } from './llm-panel.utils';

interface ProviderModelEditorProps {
  credentialId: string;
  model: string | undefined;
  /** Persists the model (optimistically in the parent); resolves true on success. */
  onSave: (credentialId: string, model: string) => Promise<boolean>;
}

/** Per-provider model picker fed by that provider's own model list (GET /credentials/:id/models). */
export function ProviderModelEditor({ credentialId, model, onSave }: ProviderModelEditorProps) {
  const [models, setModels] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [showAll, setShowAll] = useState(false);
  const [selected, setSelected] = useState(model ?? '');
  const [saving, setSaving] = useState(false);

  useEffect(() => setSelected(model ?? ''), [model]);

  const loadModels = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const result = await apiFetch<{ models?: string[] }>(`/credentials/${credentialId}/models`);
      setModels(Array.isArray(result?.models) ? result.models : []);
    } catch (err) {
      console.error('[ProviderModelEditor] Failed to load provider models', err instanceof Error ? err : new Error(String(err)));
      setLoadError(err instanceof Error ? err.message : 'Failed to load models');
    } finally {
      setLoading(false);
    }
  }, [credentialId]);

  useEffect(() => { void loadModels(); }, [loadModels]);

  const visible = useMemo(() => filterChatModels(models, showAll, model), [models, showAll, model]);
  const hidden = models.length - visible.length;
  const trimmed = selected.trim();
  const dirty = trimmed.length > 0 && trimmed !== (model ?? '');

  const save = async () => {
    setSaving(true);
    try {
      await onSave(credentialId, trimmed);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-1" onClick={(event) => event.stopPropagation()} data-testid={`provider-model-editor-${credentialId}`}>
      <span className="text-xs font-medium text-base-content/50">Default model</span>
      <div className="flex items-start gap-2">
        <div className="flex-1">
          <ModelCombobox
            value={selected}
            options={visible}
            onChange={setSelected}
            loading={loading}
            placeholder="e.g. gpt-4o-mini"
            aria-label="Provider default model"
            data-testid={`provider-model-select-${credentialId}`}
          />
        </div>
        <button
          type="button"
          className="btn btn-xs btn-primary mt-1"
          disabled={!dirty || saving}
          onClick={() => void save()}
          data-testid={`provider-model-save-${credentialId}`}
        >
          {saving ? <Loader2 size={12} className="animate-spin" /> : null}
          Save model
        </button>
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-base-content/60">
        {loadError ? <span className="text-warning" role="status">Model list unavailable ({loadError}); type a model id.</span> : <span />}
        <label className="flex cursor-pointer items-center gap-1.5">
          <input
            type="checkbox"
            className="checkbox checkbox-xs"
            checked={showAll}
            onChange={(event) => setShowAll(event.target.checked)}
            data-testid={`provider-model-show-all-${credentialId}`}
          />
          Show all models{!showAll && hidden > 0 ? ` (${hidden} hidden)` : ''}
        </label>
      </div>
    </div>
  );
}
