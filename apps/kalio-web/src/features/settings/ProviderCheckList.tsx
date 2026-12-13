import { Check, Minus, X } from 'lucide-react';
import type { AgentCheckItem, ProviderAgentChecks } from './llm-panel.types';

const CHECK_LABELS: Array<[keyof ProviderAgentChecks, string]> = [
  ['keyValid', 'API key valid'],
  ['modelAvailable', 'Model available'],
  ['chat', 'Chat request'],
  ['toolCalling', 'Tool calling'],
];

function itemStatus(item: AgentCheckItem): 'ok' | 'failed' | 'skipped' {
  if (item.skipped) return 'skipped';
  return item.ok ? 'ok' : 'failed';
}

/** Four-line result of the real agent-path provider test. `testIdPrefix` yields `<prefix>-<checkKey>` ids. */
export function ProviderCheckList({ checks, testIdPrefix }: { checks: ProviderAgentChecks; testIdPrefix: string }) {
  return (
    <ul className="flex flex-col gap-0.5 text-xs" data-testid={testIdPrefix} aria-label="Provider test checklist">
      {CHECK_LABELS.map(([key, label]) => {
        const item = checks[key];
        const status = itemStatus(item);
        return (
          <li
            key={key}
            className={`flex items-start gap-1.5 ${status === 'failed' ? 'text-error' : status === 'ok' ? 'text-success' : 'text-base-content/50'}`}
            data-testid={`${testIdPrefix}-${key}`}
            data-status={status}
          >
            {status === 'ok' ? <Check size={12} className="mt-0.5 shrink-0" /> : status === 'failed' ? <X size={12} className="mt-0.5 shrink-0" /> : <Minus size={12} className="mt-0.5 shrink-0" />}
            <span>
              {label}
              {status === 'skipped' ? ' (skipped)' : ''}
              {status === 'failed' && item.error ? <span className="block break-words font-mono text-[11px]">{item.error}</span> : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
