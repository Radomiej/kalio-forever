import { useState } from 'react';
import { CheckCircle2, ChevronDown, ChevronUp, Circle, Loader2 } from 'lucide-react';

interface EnvProviderCardProps {
  isActive: boolean;
  isSyncing: boolean;
  /** Any provider switch is in flight; activation is disabled to avoid out-of-order rollbacks. */
  locked?: boolean;
  providerId: string;
  providerLabel?: string;
  model?: string;
  onActivate: () => void;
  onEdit?: () => void;
}

export function EnvProviderCard({
  isActive,
  isSyncing,
  locked = false,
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
          disabled={isSyncing || locked}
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
          {!isActive ? <span className="badge badge-xs badge-ghost shrink-0" data-testid="provider-badge-available-env">Available</span> : null}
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
                disabled={isSyncing || locked}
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
