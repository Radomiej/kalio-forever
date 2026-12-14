import { useEffect, useRef } from 'react';
import { AlertCircle, Loader2, Zap } from 'lucide-react';
import type { AddForm, ProviderAgentChecks, ProviderTestState } from './llm-panel.types';
import { ALL_PROVIDER_TYPES, PROVIDER_LABELS } from './llm-provider-settings';
import { ProviderCheckList } from './ProviderCheckList';

export interface ProviderAddFormProps {
  form: AddForm;
  allowsKeylessAuth: boolean;
  normalizedApiKey?: string;
  testState: ProviderTestState;
  testError: string | null;
  testChecks: ProviderAgentChecks | null;
  /** True while the credential POST is in flight; disables both save actions. */
  saving?: boolean;
  onCancelAdd: () => void;
  /** Primary form action (Enter or "Save and use"): save and make the provider selected. */
  onSubmit: (event: React.FormEvent) => void;
  /** Secondary form action: save the provider without selecting it. */
  onSaveOnly: () => void;
  onProviderTypeChange: (provider: string) => void;
  onNameChange: (value: string) => void;
  onApiKeyChange: (value: string) => void;
  onBaseUrlChange: (value: string) => void;
  onModelChange: (value: string) => void;
  onTest: () => void;
}

export function ProviderAddForm({
  form,
  allowsKeylessAuth,
  normalizedApiKey,
  testState,
  testError,
  testChecks,
  saving = false,
  onCancelAdd,
  onSubmit,
  onSaveOnly,
  onProviderTypeChange,
  onNameChange,
  onApiKeyChange,
  onBaseUrlChange,
  onModelChange,
  onTest,
}: ProviderAddFormProps) {
  const apiKeyRef = useRef<HTMLInputElement>(null);

  // Land the cursor on the one field the user must fill in.
  useEffect(() => {
    apiKeyRef.current?.focus({ preventScroll: false });
  }, []);

  return (
    <form
      className="flex flex-col gap-3 border border-base-300 rounded-lg p-4 bg-base-200/40"
      onSubmit={onSubmit}
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.stopPropagation();
          onCancelAdd();
        }
      }}
      data-testid="add-provider-form"
    >
      <h4 className="text-sm font-semibold">Add Provider</h4>

      <label className="form-control gap-1">
        <span className="text-xs text-base-content/60">Name <span className="text-base-content/40">(optional - defaults to provider)</span></span>
        <input
          className="input input-bordered input-sm"
          placeholder="e.g. My OpenAI Key"
          value={form.name}
          onChange={(event) => onNameChange(event.target.value)}
        />
      </label>

      <div className="flex gap-2 flex-wrap">
        {ALL_PROVIDER_TYPES.map((provider) => (
          <button
            key={provider}
            type="button"
            className={`btn btn-xs ${form.provider === provider ? 'btn-primary' : 'btn-ghost border border-base-300'}`}
            onClick={() => onProviderTypeChange(provider)}
          >
            {PROVIDER_LABELS[provider]}
          </button>
        ))}
      </div>

      <label className="form-control gap-1">
        <span className="text-xs text-base-content/60">
          API Key {allowsKeylessAuth ? <span className="text-base-content/40">(optional for local providers)</span> : null}
        </span>
        <input
          ref={apiKeyRef}
          className="input input-bordered input-sm font-mono"
          type="password"
          placeholder={allowsKeylessAuth ? 'Optional for local endpoint' : 'sk-...'}
          value={form.apiKey}
          onChange={(event) => onApiKeyChange(event.target.value)}
          data-testid="add-provider-apikey"
          required={!allowsKeylessAuth}
        />
      </label>

      <label className="form-control gap-1">
        <span className="text-xs text-base-content/60">Base URL</span>
        <input
          className="input input-bordered input-sm font-mono"
          value={form.baseUrl}
          onChange={(event) => onBaseUrlChange(event.target.value)}
        />
      </label>

      <label className="form-control gap-1">
        <span className="text-xs text-base-content/60">Model</span>
        <input
          className="input input-bordered input-sm font-mono"
          value={form.model}
          onChange={(event) => onModelChange(event.target.value)}
          data-testid="add-provider-model"
        />
      </label>

      {testError && (
        <div className={`text-xs flex gap-1 items-center ${testState === 'ok' ? 'text-success' : 'text-error'}`} data-testid="add-provider-test-message">
          <AlertCircle size={12} /> {testError}
        </div>
      )}
      {testChecks ? <ProviderCheckList checks={testChecks} testIdPrefix="add-provider-check" /> : null}

      <div className="flex gap-2 items-center justify-between">
        <button
          type="button"
          className={`btn btn-ghost btn-xs gap-1 ${testState === 'ok' ? 'text-success' : testState === 'error' ? 'text-error' : 'text-base-content/60'}`}
          onClick={onTest}
          disabled={(!allowsKeylessAuth && !normalizedApiKey) || testState === 'testing'}
          data-testid="add-provider-test"
        >
          {testState === 'testing' ? <Loader2 size={12} className="animate-spin" /> : <Zap size={12} />}
          {testState === 'testing' ? 'Testing…' : testState === 'ok' ? 'Connected!' : testState === 'error' ? 'Failed' : 'Test'}
        </button>

        <div className="flex gap-2">
          <button type="button" className="btn btn-ghost btn-sm" onClick={onCancelAdd}>Cancel</button>
          {/* data-testid="add-provider-submit" stays on the non-activating "Save only" action so legacy specs never change the active provider. */}
          <button type="button" className="btn btn-outline btn-sm" onClick={onSaveOnly} disabled={saving} data-testid="add-provider-submit">Save only</button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={saving} data-testid="add-provider-submit-use">Save and use</button>
        </div>
      </div>
    </form>
  );
}
