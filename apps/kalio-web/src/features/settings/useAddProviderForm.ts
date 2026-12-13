import { useCallback, useRef, useState } from 'react';
import type { Credential, CreateCredentialDto } from '@kalio/types';
import { isLocalLlmProviderConfig, PROVIDER_BASE_URLS, PROVIDER_DEFAULT_MODELS, PROVIDER_LABELS } from './llm-provider-settings';
import type { AddForm, ProviderAgentCheckResult, ProviderAgentChecks, ProviderTestState } from './llm-panel.types';
import { apiFetch, emptyForm, normalizeOptionalText, normalizeProviderName } from './llm-panel.utils';

interface UseAddProviderFormOptions {
  /** Called after the credential is saved; `activate` is true for "Save and use". */
  onCreated: (created: Credential, activate: boolean) => Promise<void>;
  onError: (message: string) => void;
}

/** State and handlers of the "Add Provider" form, including the real agent-path test. */
export function useAddProviderForm({ onCreated, onError }: UseAddProviderFormOptions) {
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<AddForm>(emptyForm());
  const [testState, setTestState] = useState<ProviderTestState>('idle');
  const [testError, setTestError] = useState<string | null>(null);
  const [testChecks, setTestChecks] = useState<ProviderAgentChecks | null>(null);
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);

  const normalizedApiKey = normalizeOptionalText(form.apiKey);
  const normalizedBaseUrl = normalizeOptionalText(form.baseUrl);
  const normalizedModel = normalizeOptionalText(form.model);
  const allowsKeylessAuth = isLocalLlmProviderConfig(form.provider, normalizedBaseUrl);

  const resetTest = useCallback(() => {
    setTestState('idle');
    setTestError(null);
    setTestChecks(null);
  }, []);

  const handleProviderChange = (provider: string) => {
    setForm((f) => ({
      ...f,
      provider,
      baseUrl: PROVIDER_BASE_URLS[provider] ?? '',
      model: PROVIDER_DEFAULT_MODELS[provider] ?? '',
      name: f.nameEdited ? f.name : (PROVIDER_LABELS[provider] || ''),
    }));
    resetTest();
  };

  const handleTest = async () => {
    setTestState('testing');
    setTestError(null);
    setTestChecks(null);
    try {
      const result = await apiFetch<ProviderAgentCheckResult>('/credentials/test', {
        method: 'POST',
        body: JSON.stringify({
          provider: form.provider,
          apiKey: normalizedApiKey ?? '',
          model: normalizedModel ?? PROVIDER_DEFAULT_MODELS[form.provider] ?? '',
          baseUrl: normalizedBaseUrl,
        }),
      });
      setTestChecks(result.checks ?? null);
      if (!result.ok) {
        throw new Error(result.error ?? 'Provider test failed');
      }
      setTestState('ok');
      setTestError(`Agent path verified in ${result.latencyMs}ms`);
    } catch (e) {
      setTestState('error');
      setTestError(e instanceof Error ? e.message : 'Network error');
    }
  };

  const handleAdd = async (e: React.FormEvent | undefined, activate: boolean) => {
    e?.preventDefault();
    if (savingRef.current) return;
    // "Save only" is a type=button action and bypasses the native `required` check, so validate here.
    if (!allowsKeylessAuth && !normalizedApiKey) {
      onError('API key is required for this provider');
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      const dto: CreateCredentialDto = {
        name: normalizeProviderName(form.name, form.provider),
        provider: form.provider,
        apiKey: normalizedApiKey,
        baseUrl: normalizedBaseUrl,
        model: normalizedModel,
      };
      const created = await apiFetch<Credential>('/credentials', { method: 'POST', body: JSON.stringify(dto) });
      setForm(emptyForm());
      setShowForm(false);
      resetTest();
      await onCreated(created, activate);
    } catch (err) {
      onError(err instanceof Error ? err.message : 'Failed to add');
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const handleCancelAdd = useCallback(() => {
    setShowForm(false);
    resetTest();
  }, [resetTest]);

  return {
    showForm,
    setShowForm,
    form,
    setForm,
    testState,
    testError,
    testChecks,
    saving,
    normalizedApiKey,
    allowsKeylessAuth,
    handleProviderChange,
    handleTest,
    handleAdd,
    handleCancelAdd,
  };
}
