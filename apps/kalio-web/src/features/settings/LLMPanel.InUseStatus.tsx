import { AlertTriangle, CheckCircle2 } from 'lucide-react';
import type { Credential } from '@kalio/types';
import type { LLMConfigWithSource } from './llm-panel.types';
import { PROVIDER_LABELS } from './llm-provider-settings';

/** True when a saved credential is selected but the server's effective config does not come from it. */
export function isSelectionNotInUse(
  selected: Credential | null,
  effective: LLMConfigWithSource | null,
): boolean {
  if (!selected || !effective) return false;
  return effective.source === 'env' || effective.provider !== selected.provider;
}

export function LLMInUseStatus({
  effective,
  selected,
  showWindowsLocalHint,
  loading = false,
}: {
  effective: LLMConfigWithSource | null;
  selected: Credential | null;
  showWindowsLocalHint: boolean;
  loading?: boolean;
}) {
  const notInUse = isSelectionNotInUse(selected, effective);
  const providerLabel = effective ? (PROVIDER_LABELS[effective.provider] ?? effective.provider) : null;
  const sourceLabel = effective?.source === 'env' ? 'server environment' : 'saved provider';

  return (
    <section className="flex flex-col gap-2" data-testid="provider-in-use-status">
      {!effective && loading ? (
        <div className="skeleton h-5 w-72" role="status" aria-label="Loading active provider" data-testid="provider-in-use-skeleton" />
      ) : null}
      {effective ? (
        <p className="flex items-center gap-2 text-sm" data-testid="provider-in-use-line">
          <CheckCircle2 size={14} className="shrink-0 text-sky-400" />
          <span>
            In use now: <span className="font-medium">{providerLabel}</span>
            {effective.model ? <> · <span className="font-mono">{effective.model}</span></> : null}
            {' · '}{sourceLabel}
          </span>
        </p>
      ) : null}
      {notInUse && selected && effective ? (
        <div className="alert alert-error py-2 text-xs gap-2" role="alert" data-testid="provider-not-in-use-banner">
          <AlertTriangle size={14} className="shrink-0" />
          <span>
            {selected.name} is selected but not in use. The server is currently running {providerLabel}
            {effective.model ? ` · ${effective.model}` : ''} from its {sourceLabel}, so chats will not use {selected.name}.
            Re-select it below; if this persists, check the server environment override.
          </span>
        </div>
      ) : null}
      {showWindowsLocalHint ? (
        <p className="text-xs text-base-content/50" data-testid="provider-health-local-hint">
          Windows local provider hint: keep the local server running and use the Windows-reachable localhost URL.
        </p>
      ) : null}
    </section>
  );
}
