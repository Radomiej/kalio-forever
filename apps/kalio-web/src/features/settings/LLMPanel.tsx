import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import type { Credential } from '@kalio/types';
import { useSettingsStore } from './settingsStore';
import { LLMPanelErrorAlert, LLMPanelHeader } from './LLMPanel.Chrome';
import { LLMPanelToast, usePanelToast } from './LLMPanel.Toast';
import { useAddProviderForm } from './useAddProviderForm';
import { ProviderSettingsSection } from './ProviderSettingsSection';
import { LLMInUseStatus, isSelectionNotInUse } from './LLMPanel.InUseStatus';
import { LLMRuntimeSettingsSection } from './LLMPanel.RuntimeSettings';
import { buildLLMPanelDerivedState } from './LLMPanel.derived';
import { PROVIDER_LABELS } from './llm-provider-settings';
import type { EnvDefaultProvider, LLMConfigWithSource } from './llm-panel.types';
import {
  apiFetch,
  buildActiveRuntimeConfig,
  fetchEnvDefault,
  normalizeMaxToolAttempts,
} from './llm-panel.utils';
import {
  DEFAULT_TOOL_TIMEOUT_SETTINGS,
  normalizeToolTimeout,
  type ToolTimeoutKey,
  type ToolTimeoutSettings,
} from './tool-timeout-settings';

type MaxToolAttemptsSaveStatus = 'idle' | 'saving' | 'saved' | 'error';

const MAX_TOOL_ATTEMPTS_SAVED_RESET_MS = 2_000;

export function LLMPanel({ mode = 'full' }: { mode?: 'full' | 'providers' | 'runtime' } = {}) {
  const [credentials, setCredentials] = useState<Credential[]>([]);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [contextWindow, setContextWindow] = useState(32000);
  const [maxToolAttempts, setMaxToolAttempts] = useState(30);
  const [toolTimeouts, setToolTimeouts] = useState<ToolTimeoutSettings>(DEFAULT_TOOL_TIMEOUT_SETTINGS);
  const [runtimeConfig, setRuntimeConfig] = useState<LLMConfigWithSource | null>(null);
  const [lastEnvRuntimeConfig, setLastEnvRuntimeConfig] = useState<LLMConfigWithSource | null>(null);
  const [envDefault, setEnvDefault] = useState<EnvDefaultProvider | null>(null);
  const [pendingActivation, setPendingActivation] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [syncing, setSyncing] = useState<string | null>(null);
  // Synchronous mirror of `syncing`: one provider mutation at a time, so a slow failed switch cannot roll back a newer one.
  const syncingRef = useRef(false);
  const [maxToolAttemptsSaveStatus, setMaxToolAttemptsSaveStatus] = useState<MaxToolAttemptsSaveStatus>('idle');
  const persistedContextWindow = useRef(32000);
  const contextWindowSaveInFlight = useRef(false);
  const persistedMaxToolAttempts = useRef(30);
  const maxToolAttemptsSaveInFlight = useRef(false);
  const pendingMaxToolAttemptsSave = useRef<number | null>(null);
  const maxToolAttemptsSavedResetTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const persistedToolTimeouts = useRef<ToolTimeoutSettings>({ ...DEFAULT_TOOL_TIMEOUT_SETTINGS });
  const pendingToolTimeoutCommits = useRef<Partial<Record<ToolTimeoutKey, boolean>>>({});

  const setBackendConfig = useSettingsStore((s) => s.setBackendConfig);
  const requestSettingsTab = useSettingsStore((s) => s.requestSettingsTab);
  const requestRuntimeModelFocus = useSettingsStore((s) => s.requestRuntimeModelFocus);
  const runtimeModelFocusRequest = useSettingsStore((s) => s.runtimeModelFocusRequest);
  const { toast, showToast } = usePanelToast();
  const applyRuntimeConfig = useCallback((config: LLMConfigWithSource) => {
    setRuntimeConfig(config);
    setBackendConfig(config);
    setMaxToolAttempts(config.maxToolAttempts ?? 30);
    if (config.source === 'env') {
      setLastEnvRuntimeConfig(config);
    }
  }, [setBackendConfig]);
  const activeCredential = useMemo(
    () => credentials.find((credential) => credential.id === activeId) ?? null,
    [activeId, credentials],
  );
  const selectionNotInUse = isSelectionNotInUse(activeCredential, runtimeConfig);
  const activeRuntimeConfig = useMemo(
    () => buildActiveRuntimeConfig(activeCredential, runtimeConfig, selectionNotInUse),
    [activeCredential, runtimeConfig, selectionNotInUse],
  );
  const envRuntimeConfig = runtimeConfig?.source === 'env' ? runtimeConfig : lastEnvRuntimeConfig;

  const reportUpdateError = useCallback((message: string, err: unknown) => {
    const error = err instanceof Error ? err : new Error(String(err));
    console.error(`[LLMPanel] ${message}`, error);
    setError(message);
  }, []);

  const refreshBackendConfig = useCallback(async (expectedSource?: 'db' | 'env') => {
    try {
      const cfg = await apiFetch<LLMConfigWithSource>('/llm/config');

      if (expectedSource === 'env' && cfg.source !== 'env' && lastEnvRuntimeConfig) {
        applyRuntimeConfig(lastEnvRuntimeConfig);
        return;
      }

      applyRuntimeConfig(cfg);
    } catch (err) {
      console.error(
        '[LLMPanel] Failed to refresh backend config',
        err instanceof Error ? err : new Error(String(err)),
      );
    }
  }, [applyRuntimeConfig, lastEnvRuntimeConfig]);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [creds, active, cw, toolTimeouts, llmCfg, envDefaultResult] = await Promise.all([
        apiFetch<Credential[]>('/credentials'),
        apiFetch<{ credentialId: string | null }>('/credentials/active'),
        apiFetch<{ size: number }>('/credentials/settings/context-window'),
        apiFetch<ToolTimeoutSettings>('/credentials/settings/tool-timeouts'),
        apiFetch<LLMConfigWithSource>('/llm/config'),
        fetchEnvDefault(),
      ]);
      setEnvDefault(envDefaultResult);
      const normalizedToolTimeouts = { ...DEFAULT_TOOL_TIMEOUT_SETTINGS, ...toolTimeouts };
      setCredentials(creds);
      setActiveId(active.credentialId);
      setContextWindow(cw.size);
      persistedContextWindow.current = cw.size;
      setToolTimeouts(normalizedToolTimeouts);
      persistedToolTimeouts.current = normalizedToolTimeouts;
      applyRuntimeConfig(llmCfg);
      persistedMaxToolAttempts.current = llmCfg.maxToolAttempts ?? 30;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load');
    } finally {
      setLoading(false);
    }
  }, [applyRuntimeConfig]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => () => {
    if (maxToolAttemptsSavedResetTimer.current) {
      clearTimeout(maxToolAttemptsSavedResetTimer.current);
    }
  }, []);

  const handleActivate = async (credentialId: string, knownName?: string) => {
    if (syncingRef.current) return;
    syncingRef.current = true;
    setError(null);
    const previousActiveId = activeId;
    setSyncing(credentialId);
    // Optimistic: show the new provider as in use right away; roll back if the server refuses.
    setPendingActivation(credentialId);
    setActiveId(credentialId);
    try {
      await apiFetch(`/credentials/active/${credentialId}`, { method: 'PUT' });
      await refreshBackendConfig();
      const name = knownName ?? credentials.find((c) => c.id === credentialId)?.name;
      showToast('success', `${name ?? 'Provider'} is now in use`);
    } catch (err) {
      setActiveId(previousActiveId);
      const message = err instanceof Error ? err.message : 'Failed to activate';
      setError(message);
      showToast('error', `Could not switch provider: ${message}`);
    } finally {
      setPendingActivation(null);
      setSyncing(null);
      syncingRef.current = false;
    }
  };

  const addForm = useAddProviderForm({
    onCreated: async (created, activate) => {
      setCredentials((prev) => [...prev, created]);
      showToast('success', `${created.name} saved`);
      if (activate) await handleActivate(created.id, created.name);
    },
    onError: setError,
  });

  const handleCredentialModelSave = async (credentialId: string, model: string): Promise<boolean> => {
    const previous = credentials.find((c) => c.id === credentialId)?.model;
    setCredentials((current) => current.map((c) => (c.id === credentialId ? { ...c, model } : c)));
    try {
      const updated = await apiFetch<Credential>(`/credentials/${credentialId}/model`, {
        method: 'PATCH',
        body: JSON.stringify({ model }),
      });
      setCredentials((current) => current.map((c) => (c.id === credentialId ? { ...c, model: updated.model ?? model } : c)));
      if (credentialId === activeId) await refreshBackendConfig();
      showToast('success', `Model set to ${model}`);
      return true;
    } catch (err) {
      setCredentials((current) => current.map((c) => (c.id === credentialId ? { ...c, model: previous } : c)));
      showToast('error', `Could not save model: ${err instanceof Error ? err.message : 'unknown error'}`);
      return false;
    }
  };

  const handleRuntimeConfigChange = useCallback((updated: LLMConfigWithSource) => {
    applyRuntimeConfig(updated);

    if (activeId) {
      setCredentials((current) => current.map((credential) => (
        credential.id === activeId
          ? {
              ...credential,
              model: updated.model,
              baseUrl: updated.baseUrl || undefined,
            }
          : credential
      )));
    }
  }, [activeId, applyRuntimeConfig]);

  const handleEditActiveModel = useCallback(() => {
    requestSettingsTab('runtime');
    requestRuntimeModelFocus();
  }, [requestRuntimeModelFocus, requestSettingsTab]);

  const handleUseEnvFallback = useCallback(async () => {
    if (syncingRef.current) return;
    syncingRef.current = true;
    setError(null);
    const previousActiveId = activeId;
    setSyncing('__env__');
    setPendingActivation('__env__');
    setActiveId(null);
    try {
      await apiFetch('/credentials/active', { method: 'DELETE' });
      if (lastEnvRuntimeConfig) {
        applyRuntimeConfig(lastEnvRuntimeConfig);
      }
      await refreshBackendConfig('env');
      showToast('success', 'Server default is now in use');
    } catch (err) {
      setActiveId(previousActiveId);
      const message = err instanceof Error ? err.message : 'Failed to switch to env fallback';
      setError(message);
      showToast('error', `Could not switch provider: ${message}`);
    } finally {
      setPendingActivation(null);
      setSyncing(null);
      syncingRef.current = false;
    }
  }, [activeId, applyRuntimeConfig, lastEnvRuntimeConfig, refreshBackendConfig, showToast]);

  const handleRemove = async (credentialId: string) => {
    if (syncingRef.current) return;
    syncingRef.current = true;
    setError(null);
    setSyncing(credentialId);
    try {
      await apiFetch(`/credentials/${credentialId}`, { method: 'DELETE' });
      setCredentials((prev) => prev.filter((c) => c.id !== credentialId));
      if (activeId === credentialId) {
        setActiveId(null);
        if (lastEnvRuntimeConfig) {
          applyRuntimeConfig(lastEnvRuntimeConfig);
        }
        await refreshBackendConfig('env');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to remove');
    } finally {
      setSyncing(null);
      syncingRef.current = false;
    }
  };

  const derived = buildLLMPanelDerivedState({
    activeRuntimeConfig,
    runtimeConfig,
    lastEnvRuntimeConfig,
    showForm: addForm.showForm,
    allowsKeylessAuth: addForm.allowsKeylessAuth,
    activeId,
    envDefault,
  });
  const envIsEffective = pendingActivation === '__env__' || (pendingActivation === null && runtimeConfig?.source === 'env');
  const inUseCredentialId = pendingActivation && pendingActivation !== '__env__'
    ? pendingActivation
    : selectionNotInUse ? null : activeId;

  const handleContextWindowInputChange = (size: number) => {
    if (!Number.isFinite(size)) return;
    setContextWindow(Math.max(4000, Math.min(1_000_000, Math.round(size))));
  };

  const handleContextWindowCommit = async (size: number) => {
    if (!Number.isFinite(size) || contextWindowSaveInFlight.current) return;

    const normalized = Math.max(4000, Math.min(1_000_000, Math.round(size)));
    const previousValue = persistedContextWindow.current;
    if (normalized === previousValue) return;

    contextWindowSaveInFlight.current = true;
    try {
      await apiFetch('/credentials/settings/context-window', {
        method: 'PUT',
        body: JSON.stringify({ size: normalized }),
      });
      persistedContextWindow.current = normalized;
      await refreshBackendConfig();
    } catch (err) {
      reportUpdateError('Failed to update context window', err);
      persistedContextWindow.current = previousValue;
      setContextWindow(previousValue);
    } finally {
      contextWindowSaveInFlight.current = false;
    }
  };

  const handleMaxToolAttemptsCommit = async (size: number) => {
    if (!Number.isFinite(size)) return;

    const normalized = normalizeMaxToolAttempts(size);
    if (maxToolAttemptsSaveInFlight.current) {
      pendingMaxToolAttemptsSave.current = normalized;
      setMaxToolAttemptsSaveStatus('saving');
      return;
    }

    const previousValue = persistedMaxToolAttempts.current;
    if (normalized === previousValue) {
      setMaxToolAttemptsSaveStatus('saved');
      if (maxToolAttemptsSavedResetTimer.current) {
        clearTimeout(maxToolAttemptsSavedResetTimer.current);
      }
      maxToolAttemptsSavedResetTimer.current = setTimeout(() => {
        setMaxToolAttemptsSaveStatus('idle');
      }, MAX_TOOL_ATTEMPTS_SAVED_RESET_MS);
      return;
    }

    maxToolAttemptsSaveInFlight.current = true;
    setMaxToolAttemptsSaveStatus('saving');
    if (maxToolAttemptsSavedResetTimer.current) {
      clearTimeout(maxToolAttemptsSavedResetTimer.current);
      maxToolAttemptsSavedResetTimer.current = null;
    }
    try {
      await apiFetch('/credentials/settings/max-tool-attempts', {
        method: 'PUT',
        body: JSON.stringify({ size: normalized }),
      });
      persistedMaxToolAttempts.current = normalized;
      await refreshBackendConfig();
      setMaxToolAttempts(normalized);
      setMaxToolAttemptsSaveStatus('saved');
      maxToolAttemptsSavedResetTimer.current = setTimeout(() => {
        setMaxToolAttemptsSaveStatus('idle');
      }, MAX_TOOL_ATTEMPTS_SAVED_RESET_MS);
    } catch (err) {
      reportUpdateError('Failed to update max tool attempts', err);
      persistedMaxToolAttempts.current = previousValue;
      setMaxToolAttempts(previousValue);
      setMaxToolAttemptsSaveStatus('error');
    } finally {
      maxToolAttemptsSaveInFlight.current = false;
      const pendingValue = pendingMaxToolAttemptsSave.current;
      pendingMaxToolAttemptsSave.current = null;
      if (pendingValue !== null && pendingValue !== persistedMaxToolAttempts.current) {
        void handleMaxToolAttemptsCommit(pendingValue);
      }
    }
  };

  const handleMaxToolAttemptsInputChange = (size: number) => {
    if (!Number.isFinite(size)) return;
    const normalized = normalizeMaxToolAttempts(size);
    setMaxToolAttempts(normalized);
    void handleMaxToolAttemptsCommit(normalized);
  };

  const handleToolTimeoutInputChange = (key: ToolTimeoutKey, value: number) => {
    const normalized = normalizeToolTimeout(key, value);
    setToolTimeouts((current) => ({ ...current, [key]: normalized }));
  };

  const commitToolTimeoutChange = async (key: ToolTimeoutKey, value: number) => {
    const normalized = normalizeToolTimeout(key, value);
    const previousValue = persistedToolTimeouts.current[key];
    if (normalized === previousValue || pendingToolTimeoutCommits.current[key]) return;

    pendingToolTimeoutCommits.current[key] = true;
    try {
      await apiFetch('/credentials/settings/tool-timeouts', {
        method: 'PUT',
        body: JSON.stringify({ [key]: normalized }),
      });
      persistedToolTimeouts.current = { ...persistedToolTimeouts.current, [key]: normalized };
    } catch (err) {
      reportUpdateError('Failed to update tool timeout', err);
      setToolTimeouts((current) => ({ ...current, [key]: previousValue }));
    } finally {
      delete pendingToolTimeoutCommits.current[key];
    }
  };

  return (
    <div className="flex flex-col gap-5" data-testid="llm-panel">
      <LLMPanelHeader
        title={mode === 'runtime' ? 'Runtime Settings' : 'LLM Settings'}
        description={
          mode === 'runtime'
            ? 'Adjust the active provider model and turn-level limits.'
            : mode === 'providers'
              ? 'Configure provider credentials and connection health. Active provider selection is stored in the database, and API keys remain write-only.'
              : 'Configure model behavior, runtime limits, and provider credentials. Active provider selection is stored in the database, and API keys remain write-only.'
        }
      />
      {error && <LLMPanelErrorAlert error={error} onClear={() => setError(null)} />}

      {mode !== 'runtime' ? (
        <LLMInUseStatus
          effective={runtimeConfig}
          selected={activeCredential}
          showWindowsLocalHint={derived.showWindowsLocalHint}
          loading={loading}
        />
      ) : null}

      {mode !== 'runtime' ? (
        <ProviderSettingsSection
          credentials={credentials}
          activeId={activeId}
          inUseCredentialId={inUseCredentialId}
          syncing={syncing}
          loading={loading}
          showEnvFallback={derived.showEnvFallback}
          envFallbackActive={envIsEffective}
          envFallbackProviderId={derived.envFallbackProviderId}
          envFallbackProviderLabel={derived.envFallbackProviderLabel}
          envFallbackModel={derived.envFallbackModel}
          showForm={addForm.showForm}
          form={addForm.form}
          allowsKeylessAuth={addForm.allowsKeylessAuth}
          normalizedApiKey={addForm.normalizedApiKey}
          testState={addForm.testState}
          testError={addForm.testError}
          testChecks={addForm.testChecks}
          saving={addForm.saving}
          emptyStateMessage={derived.providerEmptyStateMessage}
          onActivate={(credentialId) => void handleActivate(credentialId)}
          onRemove={(credentialId) => void handleRemove(credentialId)}
          onEdit={() => void handleEditActiveModel()}
          onUseEnvFallback={() => void handleUseEnvFallback()}
          onModelSave={handleCredentialModelSave}
          onShowAdd={() => addForm.setShowForm(true)}
          onCancelAdd={addForm.handleCancelAdd}
          onSubmit={(event) => { setError(null); void addForm.handleAdd(event, true); }}
          onSaveOnly={() => { setError(null); void addForm.handleAdd(undefined, false); }}
          onProviderTypeChange={addForm.handleProviderChange}
          onNameChange={(value) => addForm.setForm((current) => ({ ...current, name: value, nameEdited: true }))}
          onApiKeyChange={(value) => addForm.setForm((current) => ({ ...current, apiKey: value }))}
          onBaseUrlChange={(value) => addForm.setForm((current) => ({ ...current, baseUrl: value }))}
          onModelChange={(value) => addForm.setForm((current) => ({ ...current, model: value }))}
          onTest={() => void addForm.handleTest()}
        />
      ) : null}

      {mode !== 'providers' ? (
        <LLMRuntimeSettingsSection
          activeRuntimeConfig={activeRuntimeConfig}
          providers={credentials}
          activeProviderId={activeId}
          envFallback={envRuntimeConfig ? {
            provider: envRuntimeConfig.provider,
            label: PROVIDER_LABELS[envRuntimeConfig.provider] ?? envRuntimeConfig.provider,
            model: envRuntimeConfig.model,
          } : null}
          providerSyncing={syncing !== null}
          contextWindow={contextWindow}
          settingsLoading={loading}
          maxToolAttempts={maxToolAttempts}
          maxToolAttemptsSaveStatus={maxToolAttemptsSaveStatus}
          toolTimeouts={toolTimeouts}
          focusModelInputSignal={runtimeModelFocusRequest}
          onRuntimeConfigChange={handleRuntimeConfigChange}
          onActivateProvider={(credentialId) => void handleActivate(credentialId)}
          onUseEnvFallback={() => void handleUseEnvFallback()}
          onContextWindowInputChange={handleContextWindowInputChange}
          onContextWindowCommit={(size) => void handleContextWindowCommit(size)}
          onMaxToolAttemptsInputChange={handleMaxToolAttemptsInputChange}
          onMaxToolAttemptsCommit={(size) => void handleMaxToolAttemptsCommit(size)}
          onToolTimeoutInputChange={handleToolTimeoutInputChange}
          onToolTimeoutCommit={(key, value) => void commitToolTimeoutChange(key, value)}
        />
      ) : null}
      <LLMPanelToast toast={toast} />
    </div>
  );
}
