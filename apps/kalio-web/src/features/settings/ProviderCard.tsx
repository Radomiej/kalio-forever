import { useState, useCallback } from 'react';
import {
  Trash2, Check, X, RefreshCw, Plug,
  ChevronDown, ChevronUp, CheckCircle2, Circle, Loader2, AlertTriangle,
} from 'lucide-react';
import type { Credential } from '@kalio/types';

interface ProviderCardProps {
  credential: Credential;
  /** The saved credential is the selected one (GET /credentials/active). */
  isActive: boolean;
  /** The server really uses this credential (GET /llm/config). Defaults to `isActive`. */
  inUse?: boolean;
  isSyncing: boolean;
  onActivate: (id: string) => void;
  onRemove: (id: string) => void;
  onEdit?: () => void;
}

export function ProviderCard({ credential, isActive, inUse = isActive, isSyncing, onActivate, onRemove, onEdit }: ProviderCardProps) {
  const [collapsed, setCollapsed] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testSuccess, setTestSuccess] = useState<boolean | null>(null);
  const [modelCount, setModelCount] = useState<number | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const selectedNotInUse = isActive && !inUse;
  const [testedAt, setTestedAt] = useState<Date | null>(null);
  const canEditModel = isActive && typeof onEdit === 'function';

  const testConnection = useCallback(async () => {
    setTesting(true);
    setStatus(null);
    setTestSuccess(null);

    try {
      const res = await fetch(`/api/credentials/${credential.id}/test`, { method: 'POST' });
      const json = await res.json() as { ok: boolean; modelCount?: number; error?: string };

      if (json.ok) {
        setTestSuccess(true);
        setModelCount(json.modelCount ?? null);
        setStatus(json.modelCount !== undefined ? `Connected — ${json.modelCount} models available` : 'Connected');
      } else {
        setTestSuccess(false);
        setStatus(`Failed: ${json.error ?? 'unknown error'}`);
      }
    } catch (e) {
      setTestSuccess(false);
      setStatus(`Failed: ${e instanceof Error ? e.message : 'network error'}`);
    } finally {
      setTestedAt(new Date());
      setTesting(false);
    }
  }, [credential.id]);

  const showBaseUrl = (credential.provider === 'custom' || credential.provider === 'ollama' || credential.provider === 'bitnet') && !!credential.baseUrl;

  return (
    <div
      className={`border rounded-lg overflow-hidden transition-colors ${selectedNotInUse ? 'border-error/50 bg-error/5' : inUse ? 'border-sky-500/40 bg-sky-500/5' : 'border-base-300 bg-base-200/50'}`}
      data-testid={`provider-row-${credential.id}`}
    >
      {/* Header */}
      <div
        className="flex items-center gap-3 px-4 py-3 cursor-pointer hover:bg-base-300/50"
        onClick={() => setCollapsed((v) => !v)}
      >
        {/* Activate toggle */}
        <button
          className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-base-content/60 transition-colors hover:bg-base-300 hover:text-sky-400"
          onClick={(e) => { e.stopPropagation(); onActivate(credential.id); }}
          title={inUse ? 'In use' : 'Use this provider'}
          aria-label={inUse ? `${credential.name} provider in use` : selectedNotInUse ? `${credential.name} provider selected but not in use` : `Activate ${credential.name} provider`}
          disabled={isSyncing}
          data-testid={`provider-activate-${credential.id}`}
        >
          {isSyncing ? (
            <Loader2 size={16} className="animate-spin" />
          ) : selectedNotInUse ? (
            <AlertTriangle size={16} className="text-error" />
          ) : inUse ? (
            <CheckCircle2 size={16} className="text-sky-400" />
          ) : (
            <Circle size={16} />
          )}
        </button>

        {/* Info */}
        <div className="flex-1 flex items-center gap-2 min-w-0">
          <span className="badge badge-sm badge-outline font-mono shrink-0">{credential.provider}</span>
          <span className="font-medium text-sm truncate">{credential.name}</span>
          {credential.model && (
            <span className="text-xs text-base-content/50 font-mono truncate hidden sm:block">{credential.model}</span>
          )}
          {inUse && <span className="badge badge-xs badge-info shrink-0" data-testid={`provider-badge-in-use-${credential.id}`}>In use</span>}
          {selectedNotInUse && (
            <span className="badge badge-xs badge-error shrink-0" data-testid={`provider-badge-not-in-use-${credential.id}`}>Selected but not in use</span>
          )}
          <span
            className={`badge badge-xs gap-1 shrink-0 ${testSuccess === true ? 'badge-success' : testSuccess === false ? 'badge-error' : 'badge-ghost'}`}
            data-testid={`provider-test-chip-${credential.id}`}
          >
            {testSuccess === true ? <Check size={10} /> : testSuccess === false ? <X size={10} /> : null}
            {testSuccess === true
              ? `Verified${testedAt ? ` ${testedAt.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : ''}${modelCount !== null ? ` · ${modelCount} models` : ''}`
              : testSuccess === false ? 'Test failed' : 'Not tested'}
          </span>
        </div>

        {collapsed ? <ChevronDown size={16} className="shrink-0" /> : <ChevronUp size={16} className="shrink-0" />}
      </div>

      {/* Body (collapsible) */}
      {!collapsed && (
        <div className="px-4 pb-4 space-y-3 border-t border-base-300">
          <div className="mt-3 space-y-1">
            <div className="text-xs text-base-content/50">
              <span className="font-medium">Provider:</span>{' '}
              <span className="font-mono">{credential.provider}</span>
            </div>
            {(credential.model || canEditModel) && (
              <div className="flex flex-wrap items-center gap-2 text-xs text-base-content/50">
                <span className="font-medium">Default model:</span>
                <span className="font-mono">{credential.model || 'not set'}</span>
                {canEditModel ? (
                  <button
                    type="button"
                    className="link link-primary link-hover inline-flex min-h-8 items-center px-1.5 text-xs font-medium"
                    onClick={(event) => {
                      event.stopPropagation();
                      onEdit?.();
                    }}
                    aria-label={`Edit model for ${credential.name}`}
                    data-testid={`provider-edit-${credential.id}`}
                  >
                    Edit
                  </button>
                ) : null}
              </div>
            )}
            {showBaseUrl && (
              <div className="text-xs text-base-content/50">
                <span className="font-medium">Base URL:</span>{' '}
                <span className="font-mono">{credential.baseUrl}</span>
              </div>
            )}
            <div className="text-xs text-base-content/60 italic">API key stored securely — never exposed</div>
          </div>

          {/* Status */}
          {status && (
            <div className={`text-xs ${testSuccess ? 'text-success' : 'text-error'}`}>
              {status}
            </div>
          )}

          {/* Actions */}
          <div className="flex items-center justify-between pt-2">
            <div className="flex items-center gap-2">
            {!inUse && (
              <button
                className="btn btn-xs btn-primary"
                onClick={(e) => { e.stopPropagation(); onActivate(credential.id); }}
                disabled={isSyncing}
                data-testid={`provider-use-${credential.id}`}
              >
                Use this provider
              </button>
            )}
            <button
              className={`btn btn-xs gap-1 ${testSuccess === true ? 'btn-success' : testSuccess === false ? 'btn-error btn-outline' : 'btn-outline btn-primary'}`}
              onClick={(e) => { e.stopPropagation(); void testConnection(); }}
              disabled={testing}
              data-testid={`provider-test-${credential.id}`}
            >
              {testing ? (
                <><RefreshCw size={12} className="animate-spin" /> Testing…</>
              ) : testSuccess === true ? (
                <><Check size={12} /> Connected</>
              ) : (
                <><Plug size={12} /> Test Connection</>
              )}
            </button>
            </div>

            {confirmRemove ? (
              <div className="flex items-center gap-2">
                <span className="text-xs text-warning">
                  {isActive ? 'Active provider — remove anyway?' : 'Remove this credential?'}
                </span>
                <button
                  className="btn btn-xs btn-error"
                  onClick={() => { onRemove(credential.id); setConfirmRemove(false); }}
                >
                  Yes
                </button>
                <button className="btn btn-xs btn-ghost" onClick={() => setConfirmRemove(false)}>
                  No
                </button>
              </div>
            ) : (
              <button
                className="btn btn-xs btn-ghost text-error hover:bg-error/10"
                onClick={(e) => {
                  e.stopPropagation();
                  if (isActive) { setConfirmRemove(true); } else { onRemove(credential.id); }
                }}
                disabled={isSyncing}
                data-testid={`provider-remove-${credential.id}`}
              >
                <Trash2 size={12} /> Remove
              </button>
            )}
          </div>
        </div>
      )}
    </div>
  );
}

