import { useState } from 'react';
import { AlertCircle, CheckCircle2, ChevronDown, ChevronUp, Circle, Loader2, Plus, Zap } from 'lucide-react';
import type { Credential } from '@kalio/types';
import type { AddForm, ProviderTestState } from './llm-panel.types';
import { ProviderCard } from './ProviderCard';
import { ALL_PROVIDER_TYPES, PROVIDER_LABELS } from './llm-provider-settings';
import { RuntimeProviderChoices } from './RuntimeProviderChoices';

interface EnvProviderCardProps {
  isActive: boolean;
  isSyncing: boolean;
  providerId: string;
  providerLabel?: string;
  model?: string;
  onActivate: () => void;
  onEdit?: () => void;
}

function EnvProviderCard({
  isActive,
  isSyncing,
  providerId,
  providerLabel,
  model,
  onActivate,
  onEdit,
}: EnvProviderCardProps) {
  const [collapsed, setCollapsed] = useState(false);
  const canEditModel = isActive && typeof onEdit === 'function';

  return (
    <div
      className={`border rounded-lg overflow-hidden transition-colors ${isActive ? 'border-sky-500/40 bg-sky-500/5' : 'border-base-300 bg-base-200/50'}`}
      data-testid="provider-row-env"
    >
      <div
        className="flex items-center gap-3 px-4 py-3 cursor-pointer hover:bg-base-300/50"
        onClick={() => setCollapsed((value) => !value)}
      >
        <button
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-base-content/60 transition-colors hover:bg-base-300 hover:text-sky-400"
          onClick={(event) => {
            event.stopPropagation();
            onActivate();
          }}
          title={isActive ? 'In use' : 'Use server default'}
          aria-label={isActive ? 'Server default provider in use' : 'Use server default provider'}
          disabled={isSyncing}
          data-testid="provider-activate-env"
        >
          {isSyncing ? (
            <Loader2 size={16} className="animate-spin" />
          ) : isActive ? (
            <CheckCircle2 size={16} className="text-sky-400" />
          ) : (
            <Circle size={16} />
          )}
        </button>

        <div className="flex-1 flex items-center gap-2 min-w-0">
          <span className="badge badge-sm badge-outline font-mono shrink-0">{providerId}</span>
          <span className="font-medium text-sm truncate">Server default (from environment)</span>
          {model ? (
            <span className="text-xs text-base-content/50 font-mono truncate hidden sm:block">{model}</span>
          ) : null}
          {isActive ? <span className="badge badge-xs badge-info shrink-0" data-testid="provider-badge-in-use-env">In use</span> : null}
          {!isActive ? <span className="badge badge-xs badge-ghost shrink-0">Available</span> : null}
        </div>

        {collapsed ? <ChevronDown size={16} className="shrink-0" /> : <ChevronUp size={16} className="shrink-0" />}
      </div>

      {!collapsed ? (
        <div className="px-4 pb-4 space-y-3 border-t border-base-300">
          <div className="mt-3 space-y-1">
            <div className="text-xs text-base-content/50">
              <span className="font-medium">Provider:</span>{' '}
              <span className="font-mono">{providerLabel ?? 'Resolved from backend env configuration'}</span>
            </div>
            {(model || canEditModel) ? (
              <div className="flex flex-wrap items-center gap-2 text-xs text-base-content/50">
                <span className="font-medium">Default model:</span>
                <span className="font-mono">{model || 'not set'}</span>
                {canEditModel ? (
                  <button
                    type="button"
                    className="link link-primary link-hover text-xs font-medium"
                    onClick={(event) => {
                      event.stopPropagation();
                      onEdit?.();
                    }}
                    aria-label="Edit environment fallback model"
                    data-testid="provider-edit-env"
                  >
                    Edit
                  </button>
                ) : null}
              </div>
            ) : null}
            <div className="text-xs text-base-content/60 italic">
              Used when none of your own providers is selected. The key is read-only and managed by the server.
            </div>
            {!isActive ? (
              <button
                type="button"
                className="btn btn-xs btn-primary mt-1"
                onClick={(event) => { event.stopPropagation(); onActivate(); }}
                disabled={isSyncing}
                data-testid="provider-use-env"
              >
                Use server default
              </button>
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  );
}

interface ProviderSettingsSectionProps {
  credentials: Credential[];
  activeId: string | null;
  /** Credential id the server really uses (GET /llm/config source=db); defaults to activeId. */
  inUseCredentialId?: string | null;
  syncing: string | null;
  loading: boolean;
  showEnvFallback: boolean;
  envFallbackActive: boolean;
  envFallbackProviderId: string;
  envFallbackProviderLabel?: string;
  envFallbackModel?: string;
  showForm: boolean;
  form: AddForm;
  allowsKeylessAuth: boolean;
  normalizedApiKey?: string;
  testState: ProviderTestState;
  testError: string | null;
  emptyStateMessage: string;
  onActivate: (credentialId: string) => void;
  onRemove: (credentialId: string) => void;
  onEdit?: () => void;
  onUseEnvFallback: () => void;
  onShowAdd: () => void;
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

export function ProviderSettingsSection({
  credentials,
  activeId,
  inUseCredentialId = activeId,
  syncing,
  loading,
  showEnvFallback,
  envFallbackActive,
  envFallbackProviderId,
  envFallbackProviderLabel,
  envFallbackModel,
  showForm,
  form,
  allowsKeylessAuth,
  normalizedApiKey,
  testState,
  testError,
  emptyStateMessage,
  onActivate,
  onRemove,
  onEdit,
  onUseEnvFallback,
  onShowAdd,
  onCancelAdd,
  onSubmit,
  onSaveOnly,
  onProviderTypeChange,
  onNameChange,
  onApiKeyChange,
  onBaseUrlChange,
  onModelChange,
  onTest,
}: ProviderSettingsSectionProps) {
  const handleEdit = onEdit ?? (() => undefined);

  return (
    <section className="flex flex-col gap-4 border border-base-300 rounded-xl p-4 bg-base-200/10">
      <div>
        <h3 className="text-sm font-semibold mb-1">Providers</h3>
        <p className="text-xs text-base-content/60">
          Choose a connected agent for new conversations, or configure API providers below.
        </p>
      </div>

      <RuntimeProviderChoices />

      {loading ? (
        <div className="flex items-center gap-2 text-xs text-base-content/50 py-4">
          <Loader2 size={14} className="animate-spin" /> Loading credentials...
        </div>
      ) : (
        <>
          {showEnvFallback && envFallbackProviderId.toLowerCase() === 'mock' ? (
            <div className="rounded-lg border border-warning/30 bg-warning/5 px-4 py-3 text-sm" role="status" data-testid="provider-env-mock">
              The current QA environment uses a test-only fallback. Mock is not offered as a selectable provider.
            </div>
          ) : showEnvFallback ? (
            <EnvProviderCard
              isActive={envFallbackActive}
              isSyncing={syncing === '__env__'}
              providerId={envFallbackProviderId}
              providerLabel={envFallbackProviderLabel}
              model={envFallbackModel}
              onActivate={onUseEnvFallback}
              onEdit={handleEdit}
            />
          ) : null}

          {credentials.length > 0 ? (
            <div className="flex flex-col gap-2">
              {credentials.map((credential) => (
                <ProviderCard
                  key={credential.id}
                  credential={credential}
                  isActive={credential.id === activeId}
                  inUse={credential.id === inUseCredentialId}
                  isSyncing={syncing === credential.id}
                  onActivate={onActivate}
                  onRemove={onRemove}
                  onEdit={handleEdit}
                />
              ))}
            </div>
          ) : (
            <div className="text-sm text-base-content/50 italic text-center py-6">
              {emptyStateMessage}
            </div>
          )}

          {showForm ? (
            <form
              className="flex flex-col gap-3 border border-base-300 rounded-lg p-4 bg-base-200/40"
              onSubmit={onSubmit}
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
                  required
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
                <div className={`text-xs flex gap-1 items-center ${testState === 'ok' ? 'text-success' : 'text-error'}`}>
                  <AlertCircle size={12} /> {testError}
                </div>
              )}

              <div className="flex gap-2 items-center justify-between">
                <button
                  type="button"
                  className={`btn btn-ghost btn-xs gap-1 ${testState === 'ok' ? 'text-success' : testState === 'error' ? 'text-error' : 'text-base-content/60'}`}
                  onClick={onTest}
                  disabled={(!allowsKeylessAuth && !normalizedApiKey) || testState === 'testing'}
                  data-testid="add-provider-test"
                >
                  {testState === 'testing' ? <Loader2 size={12} className="animate-spin" /> : <Zap size={12} />}
                  {testState === 'ok' ? 'Connected!' : testState === 'error' ? 'Failed' : 'Test'}
                </button>

                <div className="flex gap-2">
                  <button type="button" className="btn btn-ghost btn-sm" onClick={onCancelAdd}>Cancel</button>
                  {/* data-testid="add-provider-submit" stays on the non-activating "Save only" action so legacy specs never change the active provider. */}
                  <button type="button" className="btn btn-outline btn-sm" onClick={onSaveOnly} data-testid="add-provider-submit">Save only</button>
                  <button type="submit" className="btn btn-primary btn-sm" data-testid="add-provider-submit-use">Save and use</button>
                </div>
              </div>
            </form>
          ) : (
            <button
              className="btn btn-primary btn-sm gap-2 self-start"
              onClick={onShowAdd}
              data-testid="add-provider-btn"
            >
              <Plus size={14} /> Add Provider
            </button>
          )}
        </>
      )}
    </section>
  );
}
