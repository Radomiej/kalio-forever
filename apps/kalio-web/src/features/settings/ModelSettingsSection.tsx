import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { Loader2, RefreshCw, Check, AlertCircle } from 'lucide-react';
import type { Credential } from '@kalio/types';
import { ModelCombobox } from './ModelCombobox';
import { filterChatModels } from './llm-model-filter';
import type { ActiveRuntimeConfig, LLMConfigWithSource } from './llm-panel.types';
import { PROVIDER_LABELS } from './llm-provider-settings';
import { SettingsRangeField } from './SettingsRangeField';
import { formatLargeTokenCount } from './settings-format';

interface Props {
  activeRuntimeConfig: ActiveRuntimeConfig | null;
  providers?: Credential[];
  activeProviderId?: string | null;
  envFallback?: { provider: string; label: string; model?: string } | null;
  providerSyncing?: boolean;
  onRuntimeConfigChange: (updated: LLMConfigWithSource) => void;
  onActivateProvider?: (credentialId: string) => void;
  onUseEnvFallback?: () => void;
  focusModelInputSignal?: number;
}

interface GenSettings {
  temperature: number;
  maxTokens: number;
  maxTokensIsDefault?: boolean;
}

const DEFAULT_GEN_SETTINGS: GenSettings = { temperature: 0.7, maxTokens: 16384 }; // keep in sync with the API default (T-48)
const MAX_OUTPUT_TOKENS_LIMIT = 262_144;
const MAX_OUTPUT_TOKENS_MIN = 256;

function parseFiniteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function sanitizeGenSettings(value: unknown): GenSettings {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return DEFAULT_GEN_SETTINGS;
  }

  const raw = value as Record<string, unknown>;
  return {
    temperature: parseFiniteNumber(raw['temperature']) ?? DEFAULT_GEN_SETTINGS.temperature,
    maxTokens: parseFiniteNumber(raw['maxTokens']) ?? DEFAULT_GEN_SETTINGS.maxTokens,
    maxTokensIsDefault: raw['maxTokensIsDefault'] === true,
  };
}

async function apiFetch<T>(path: string, opts?: RequestInit): Promise<T> {
  const method = opts?.method?.toUpperCase() ?? 'GET';
  const res = await fetch(`/api${path}`, {
    headers: { 'Content-Type': 'application/json' },
    cache: method === 'GET' ? 'no-store' : undefined,
    ...opts,
  });
  if (!res.ok) {
    const text = await res.text().catch(() => res.statusText);
    throw new Error(`${res.status}: ${text}`);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export function ModelSettingsSection({
  activeRuntimeConfig,
  providers = [],
  activeProviderId = null,
  envFallback = null,
  providerSyncing = false,
  onRuntimeConfigChange,
  onActivateProvider = () => undefined,
  onUseEnvFallback = () => undefined,
  focusModelInputSignal = 0,
}: Props) {
  const [models, setModels] = useState<string[]>([]);
  /** Provider the list really came from (GET /llm/active/models), so the label never disagrees with the options. */
  const [modelsProvider, setModelsProvider] = useState<string | null>(null);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState<string | null>(null);
  const [showAllModels, setShowAllModels] = useState(false);
  const [selectedModel, setSelectedModel] = useState<string>(activeRuntimeConfig?.model ?? '');
  const [modelSaving, setModelSaving] = useState(false);
  const [modelSaved, setModelSaved] = useState(false);

  const [genSettings, setGenSettings] = useState<GenSettings>(DEFAULT_GEN_SETTINGS);
  const [genLoading, setGenLoading] = useState(true);
  const [genSaving, setGenSaving] = useState(false);
  const [genSaved, setGenSaved] = useState(false);
  const [genError, setGenError] = useState<string | null>(null);
  const committedGenSettingsRef = useRef<GenSettings>(DEFAULT_GEN_SETTINGS);
  const genSaveInFlightRef = useRef(false);

  // Keep the combobox in sync with the active runtime provider.
  useEffect(() => {
    setSelectedModel(activeRuntimeConfig?.model ?? '');
  }, [activeRuntimeConfig?.credentialId, activeRuntimeConfig?.model, activeRuntimeConfig?.source]);

  useEffect(() => {
    setModelSaved(false);
  }, [activeRuntimeConfig?.credentialId, activeRuntimeConfig?.source]);

  // Load generation settings once
  useEffect(() => {
    setGenLoading(true);
    apiFetch<GenSettings>('/credentials/settings/generation')
      .then((s) => {
        const next = sanitizeGenSettings(s);
        committedGenSettingsRef.current = next;
        setGenSettings(next);
      })
      .catch((err: unknown) => {
        console.error(
          '[ModelSettingsSection] Failed to load generation settings',
          err instanceof Error ? err : new Error(String(err)),
        );
        committedGenSettingsRef.current = DEFAULT_GEN_SETTINGS;
        setGenSettings(DEFAULT_GEN_SETTINGS);
      })
      .finally(() => setGenLoading(false));
  }, []);

  // A saved-provider selection that the server does not use yet has no credentialId (transient while a switch is
  // syncing); fetching then would list the old provider's models, so wait for the settled config.
  const hasActiveConfig = activeRuntimeConfig !== null && !(activeRuntimeConfig.source === 'db' && !activeRuntimeConfig.credentialId);
  const activeProvider = activeRuntimeConfig?.provider;
  const activeCredentialId = activeRuntimeConfig?.credentialId;
  const activeSource = activeRuntimeConfig?.source;
  const modelsRequestSeq = useRef(0);

  // Keyed on primitives so a config refresh with identical identity does not refetch; stale responses are ignored.
  const fetchModels = useCallback(async () => {
    if (!hasActiveConfig) return;
    const requestId = ++modelsRequestSeq.current;
    setModelsLoading(true);
    setModelsError(null);
    try {
      const { models: list, provider } = await apiFetch<{ models: string[]; provider?: string }>('/llm/active/models');
      if (requestId !== modelsRequestSeq.current) return;
      setModels(list);
      setModelsProvider(provider ?? null);
    } catch (e) {
      if (requestId !== modelsRequestSeq.current) return;
      setModelsError(e instanceof Error ? e.message : 'Failed to load models');
    } finally {
      if (requestId === modelsRequestSeq.current) setModelsLoading(false);
    }
    // activeProvider/activeCredentialId/activeSource are deliberate refetch triggers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasActiveConfig, activeProvider, activeCredentialId, activeSource]);

  useEffect(() => {
    void fetchModels();
  }, [fetchModels]);

  const visibleModels = useMemo(
    () => filterChatModels(models, showAllModels, activeRuntimeConfig?.model),
    [models, showAllModels, activeRuntimeConfig?.model],
  );
  const hiddenModelCount = models.length - visibleModels.length;

  const handleModelSave = async () => {
    if (!activeRuntimeConfig || !selectedModel) return;
    setModelSaving(true);
    setModelsError(null);
    try {
      const updated = await apiFetch<LLMConfigWithSource>('/llm/active/model', {
        method: 'PUT',
        body: JSON.stringify({ model: selectedModel }),
      });
      onRuntimeConfigChange(updated);
      setModelSaved(true);
      setTimeout(() => setModelSaved(false), 2000);
    } catch (e) {
      setModelsError(e instanceof Error ? e.message : 'Failed to save model');
    } finally {
      setModelSaving(false);
    }
  };

  const persistGenerationSettings = async (patch: Partial<GenSettings>, rollbackMaxTokens?: number) => {
    if (genSaveInFlightRef.current) {
      return;
    }

    genSaveInFlightRef.current = true;
    setGenSaving(true);
    setGenError(null);

    try {
      await apiFetch('/credentials/settings/generation', {
        method: 'PUT',
        body: JSON.stringify(patch),
      });
      if (patch.maxTokens !== undefined) {
        patch = { ...patch, maxTokensIsDefault: false };
        setGenSettings((current) => ({ ...current, maxTokensIsDefault: false }));
      }
      committedGenSettingsRef.current = { ...committedGenSettingsRef.current, ...patch };
      setGenSaved(true);
      setTimeout(() => setGenSaved(false), 2000);
    } catch (e) {
      setGenError(e instanceof Error ? e.message : 'Failed to save');
      if (rollbackMaxTokens !== undefined) {
        setGenSettings((current) => ({ ...current, maxTokens: rollbackMaxTokens }));
      }
    } finally {
      genSaveInFlightRef.current = false;
      setGenSaving(false);
    }
  };

  const handleGenSave = async () => {
    const { temperature, maxTokens, maxTokensIsDefault } = genSettings;
    // Saving the temperature must not turn the default output limit into a chosen one.
    const keepDefault = maxTokensIsDefault && maxTokens === committedGenSettingsRef.current.maxTokens;
    await persistGenerationSettings({ temperature, ...(keepDefault ? {} : { maxTokens }) });  };

  const handleTemperatureInput = (event: React.FormEvent<HTMLInputElement>) => {
    const next = Number.parseFloat((event.target as HTMLInputElement).value);
    if (!Number.isFinite(next)) {
      return;
    }
    setGenSettings((g) => ({ ...g, temperature: next }));
    setGenSaved(false);
  };

  const handleMaxTokensInput = (event: React.FormEvent<HTMLInputElement>) => {
    const next = Number.parseInt((event.target as HTMLInputElement).value, 10);
    if (!Number.isFinite(next)) {
      return;
    }
    setGenSettings((g) => ({ ...g, maxTokens: next }));
    setGenSaved(false);
  };

  const handleMaxTokensCommit = async (value: number) => {
    if (!Number.isFinite(value)) {
      return;
    }

    const normalized = Math.max(MAX_OUTPUT_TOKENS_MIN, Math.min(MAX_OUTPUT_TOKENS_LIMIT, Math.round(value)));
    const previousValue = committedGenSettingsRef.current.maxTokens;
    if (normalized === previousValue) {
      return;
    }

    await persistGenerationSettings({ maxTokens: normalized }, previousValue);
  };

  const runtimeProviderValue = activeRuntimeConfig?.source === 'db'
    ? activeProviderId ?? activeRuntimeConfig.credentialId ?? ''
    : '__env__';

  return (
    <div className="flex flex-col gap-5">
      <div>
        <h3 className="text-sm font-semibold mb-1">Runtime provider</h3>
        {!activeRuntimeConfig ? (
          <p className="text-xs text-base-content/50 italic">
            Add or select a provider in LLM Settings before changing its model.
          </p>
        ) : (
          <div className="rounded-lg border border-base-300 bg-base-200/30 p-3 flex flex-col gap-3">
            <label className="flex flex-col gap-1 text-xs text-base-content/60">
              Effective runtime provider for new turns
              <select
                className="select select-bordered select-sm w-full"
                value={runtimeProviderValue}
                disabled={providerSyncing}
                onChange={(event) => {
                  if (event.target.value === '__env__') {
                    onUseEnvFallback();
                  } else if (event.target.value) {
                    onActivateProvider(event.target.value);
                  }
                }}
                aria-label="Runtime provider"
                data-testid="runtime-provider-selector"
              >
                {envFallback ? (
                  <option value="__env__">
                    {envFallback.label} · environment
                  </option>
                ) : null}
                {providers.map((provider) => (
                  <option key={provider.id} value={provider.id}>
                    {provider.name} · {PROVIDER_LABELS[provider.provider] ?? provider.provider}
                  </option>
                ))}
                {!envFallback && providers.length === 0 ? (
                  <option value="">No provider configured</option>
                ) : null}
              </select>
            </label>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="badge badge-sm badge-outline font-mono">{activeRuntimeConfig.provider}</span>
              <span className="text-sm font-medium text-base-content">{activeRuntimeConfig.displayName}</span>
              <span className="badge badge-ghost badge-xs ml-auto">
                {activeRuntimeConfig.source === 'db' ? 'saved provider' : 'env fallback'}
              </span>
            </div>
            {activeRuntimeConfig.source === 'env' && (
              <p className="text-xs text-warning" role="status">
                New turns use this environment fallback. Connected agent selection in LLM Settings is separate.
              </p>
            )}
            <div className="text-xs text-base-content/60 flex flex-col gap-1">
              <div>Current model: <span className="font-mono text-base-content/80">{activeRuntimeConfig.model || 'not set'}</span></div>
              {activeRuntimeConfig.baseUrl ? (
                <div>Base URL: <span className="font-mono text-base-content/80">{activeRuntimeConfig.baseUrl}</span></div>
              ) : null}
            </div>
          </div>
        )}
      </div>

      <div>
        <h3 className="text-sm font-semibold mb-1">Active Model</h3>
        {!activeRuntimeConfig ? (
          <p className="text-xs text-base-content/50 italic">
            No active provider configured yet.
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="text-xs text-base-content/60">
              Select the runtime model used for new turns.
            </p>

            <div className="flex gap-2 items-start">
              <div className="flex-1">
                <ModelCombobox
                  value={selectedModel}
                  options={visibleModels}
                  onChange={(v) => { setSelectedModel(v); setModelSaved(false); }}
                  loading={modelsLoading}
                  placeholder="e.g. gpt-4o-mini"
                  focusRequestId={focusModelInputSignal}
                  aria-label="Active model"
                  data-testid="model-selector"
                />
                <div className="mt-1 flex flex-wrap items-center justify-between gap-2 text-xs text-base-content/60">
                  <span data-testid="model-source-provider">
                    Models from: {PROVIDER_LABELS[modelsProvider ?? activeRuntimeConfig.provider] ?? modelsProvider ?? activeRuntimeConfig.provider}
                  </span>
                  <label className="flex cursor-pointer items-center gap-1.5">
                    <input
                      type="checkbox"
                      className="checkbox checkbox-xs"
                      checked={showAllModels}
                      onChange={(event) => setShowAllModels(event.target.checked)}
                      data-testid="model-show-all"
                    />
                    Show all models
                    {!showAllModels && hiddenModelCount > 0 ? ` (${hiddenModelCount} hidden: image, audio, embedding, ...)` : ''}
                  </label>
                </div>
                {modelsError && (
                  <p className="text-xs text-error mt-1 flex items-center gap-1">
                    <AlertCircle size={11} /> {modelsError}
                  </p>
                )}
              </div>

              <button
                className="btn btn-xs btn-ghost text-base-content/50"
                onClick={() => void fetchModels()}
                disabled={modelsLoading}
                title="Refresh model list"
                aria-label="Refresh model list"
              >
                <RefreshCw size={12} className={modelsLoading ? 'animate-spin' : ''} />
              </button>

              <button
                className={`btn btn-sm gap-1 ${modelSaved ? 'btn-success' : 'btn-primary'}`}
                onClick={() => void handleModelSave()}
                disabled={modelSaving || !selectedModel || selectedModel === activeRuntimeConfig.model}
                data-testid="model-save"
              >
                {modelSaving ? (
                  <Loader2 size={13} className="animate-spin" />
                ) : modelSaved ? (
                  <><Check size={13} /> Saved</>
                ) : (
                  'Save'
                )}
              </button>
            </div>
          </div>
        )}
      </div>

      {/* ── Generation Parameters ──────────────────────────────────────────────── */}
      <div>
        <h3 className="text-sm font-semibold mb-1">Generation defaults</h3>
        <p className="text-xs text-base-content/60 mb-3">
          Saved for the selected runtime. Providers such as Codex may ignore fields they do not expose.
        </p>
        {genLoading ? (
          <div className="flex items-center gap-2 text-xs text-base-content/50">
            <Loader2 size={12} className="animate-spin" /> Loading…
          </div>
        ) : (
          <div className="flex flex-col gap-4">
            {/* Temperature */}
            <div>
              <SettingsRangeField
                ariaLabel="Temperature"
                label="Temperature"
                marks={[
                  { value: 0, label: '0 (deterministic)' },
                  { value: 1, label: '1 (balanced)' },
                  { value: 2, label: '2 (creative)' },
                ]}
                min={0}
                max={2}
                step={0.05}
                value={genSettings.temperature}
                valueLabel={genSettings.temperature.toFixed(2)}
                onInput={handleTemperatureInput}
                testId="gen-temperature"
              />
            </div>

            {/* Max Tokens */}
            <div>
              <SettingsRangeField
                ariaLabel="Max output tokens"
                inputClassName="range range-sm range-secondary w-full"
                label="Max Output Tokens"
                marks={[
                  { value: 256, label: '256' },
                  { value: 4_096, label: '4k' },
                  { value: 65_536, label: '64k' },
                  { value: 262_144, label: '256k' },
                ]}
                min={MAX_OUTPUT_TOKENS_MIN}
                max={MAX_OUTPUT_TOKENS_LIMIT}
                step={256}
                value={genSettings.maxTokens}
                valueLabel={formatLargeTokenCount(genSettings.maxTokens)}
                onInput={handleMaxTokensInput}
                onMouseUp={(event) => void handleMaxTokensCommit(parseInt((event.target as HTMLInputElement).value, 10))}
                onTouchEnd={(event) => void handleMaxTokensCommit(parseInt((event.target as HTMLInputElement).value, 10))}
                onBlur={(event) => void handleMaxTokensCommit(parseInt((event.target as HTMLInputElement).value, 10))}
                testId="gen-max-tokens"
              />
              {genSettings.maxTokensIsDefault && (
                <p className="mt-1 text-xs text-base-content/70" data-testid="gen-max-tokens-default">
                  Default. Claude models use their own, higher limit until you choose one.
                </p>
              )}
            </div>

            {genError && (
              <p className="text-xs text-error flex items-center gap-1">
                <AlertCircle size={11} /> {genError}
              </p>
            )}

            <button
              className={`btn btn-sm self-end gap-1 ${genSaved ? 'btn-success' : 'btn-outline'}`}
              onClick={() => void handleGenSave()}
              disabled={genSaving}
              data-testid="gen-save"
            >
              {genSaving ? (
                <Loader2 size={13} className="animate-spin" />
              ) : genSaved ? (
                <><Check size={13} /> Saved</>
              ) : (
                'Save Parameters'
              )}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
