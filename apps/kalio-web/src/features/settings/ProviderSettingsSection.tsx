import { Plus } from 'lucide-react';
import type { Credential } from '@kalio/types';
import type { AddForm, ProviderAgentChecks, ProviderTestState } from './llm-panel.types';
import { ProviderCard } from './ProviderCard';
import { EnvProviderCard } from './ProviderEnvCard';
import { ProviderAddForm } from './ProviderAddForm';
import { ProviderListSkeleton } from './ProviderListSkeleton';
import { RuntimeProviderChoices } from './RuntimeProviderChoices';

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
  testChecks: ProviderAgentChecks | null;
  saving?: boolean;
  emptyStateMessage: string;
  onActivate: (credentialId: string) => void;
  onRemove: (credentialId: string) => void;
  /** Opens the runtime model editor for the server-default row. */
  onEdit?: () => void;
  onModelSave?: (credentialId: string, model: string) => Promise<boolean>;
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
  testChecks,
  saving,
  emptyStateMessage,
  onActivate,
  onRemove,
  onEdit,
  onModelSave,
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
        <p className="text-xs text-muted">
          Choose a connected agent for new conversations, or configure API providers below.
        </p>
      </div>

      <RuntimeProviderChoices />

      {loading ? (
        <ProviderListSkeleton />
      ) : (
        <>
          {showEnvFallback && envFallbackProviderId.toLowerCase() === 'mock' ? (envFallbackActive ?
            <div className="rounded-lg border border-warning/30 bg-warning/5 px-4 py-3 text-sm" role="status" data-testid="provider-env-mock">
              No AI provider is in use yet, so answers come from a built-in test provider. Add or choose a provider below.
            </div> : null
          ) : showEnvFallback ? (
            <EnvProviderCard
              isActive={envFallbackActive}
              isSyncing={syncing === '__env__'}
              locked={syncing !== null}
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
                  locked={syncing !== null}
                  onActivate={onActivate}
                  onRemove={onRemove}
                  onModelSave={onModelSave}
                />
              ))}
            </div>
          ) : (
            <div className="text-sm text-muted italic text-center py-6">
              {emptyStateMessage}
            </div>
          )}

          {showForm ? (
            <ProviderAddForm
              form={form}
              allowsKeylessAuth={allowsKeylessAuth}
              normalizedApiKey={normalizedApiKey}
              testState={testState}
              testError={testError}
              testChecks={testChecks}
              saving={saving}
              onCancelAdd={onCancelAdd}
              onSubmit={onSubmit}
              onSaveOnly={onSaveOnly}
              onProviderTypeChange={onProviderTypeChange}
              onNameChange={onNameChange}
              onApiKeyChange={onApiKeyChange}
              onBaseUrlChange={onBaseUrlChange}
              onModelChange={onModelChange}
              onTest={onTest}
            />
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
