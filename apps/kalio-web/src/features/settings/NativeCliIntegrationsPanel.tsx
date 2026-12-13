import { useCallback, useEffect, useRef, useState } from 'react';
import { CheckCircle2, ChevronDown, Loader2, RefreshCw, RotateCcw, ServerCog, XCircle } from 'lucide-react';
import type { DevinCliStatus } from '../../services/apiClient';
import { DevinCliIntegrationCard, type DevinCliSettings, type DevinNativeToolsPolicy } from './DevinCliIntegrationCard';
import { NativeIntegrationResetDialog } from './NativeIntegrationResetDialog';
import { CodexWindowsReadModeSetting } from './CodexWindowsReadModeSetting';
import { ClaudeAuthModeSetting } from './ClaudeAuthModeSetting';

type NativeCliIntegrationStatus = {
  id: string;
  provider: string;
  displayName: string;
  kind: string;
  authProfileId: string;
  status: 'offline' | 'starting' | 'online' | 'error';
  probeChecked?: boolean;
  connected: boolean;
  openSessionCount: number;
  processEpoch?: string;
  lastError?: string;
  profileIds: string[];
  models: string[];
  mcp: {
    inheritConfiguredMcp: boolean;
    source: 'settings' | 'environment' | 'default';
  };
};

type IntegrationAction = `${string}:check` | `${string}:reset` | `${string}:mcp` | `${string}:devin-tools` | `${string}:mcp-bridge`;

export function NativeCliIntegrationsPanel() {
  const [integrations, setIntegrations] = useState<NativeCliIntegrationStatus[]>([]);
  const [loading, setLoading] = useState(false);
  const [action, setAction] = useState<IntegrationAction | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [devinCli, setDevinCli] = useState<DevinCliStatus | null>(null);
  const [devinSettings, setDevinSettings] = useState<DevinCliSettings | null>(null);
  const [devinTokenOverride, setDevinTokenOverride] = useState('');
  const [devinStatusLoading, setDevinStatusLoading] = useState(false);
  const [recheckingAll, setRecheckingAll] = useState(false);
  const [pendingReset, setPendingReset] = useState<NativeCliIntegrationStatus | null>(null);
  const mounted = useRef(true);
  const requests = useRef(new Set<AbortController>());
  const revisions = useRef(new Map<string, number>());
  const reads = useRef({ integrations: 0, devin: 0, settings: 0 });
  const devinRefresh = useRef(false);
  const devinRevision = useRef(0);
  const beginRequest = useCallback(() => {
    const controller = new AbortController(); requests.current.add(controller);
    return { signal: controller.signal, valid: () => mounted.current && !controller.signal.aborted,
      close: () => requests.current.delete(controller) };
  }, []);
  useEffect(() => {
    mounted.current = true;
    const active = requests.current;
    return () => { mounted.current = false; active.forEach((request) => request.abort()); active.clear(); };
  }, []);

  const loadIntegrations = useCallback(async (): Promise<NativeCliIntegrationStatus[]> => {
    const request = beginRequest(); const read = ++reads.current.integrations;
    const before = new Map(revisions.current);
    setLoading(true);
    try {
      const response = await fetch('/api/runtime/native-cli-integrations', { signal: request.signal });
      if (!response.ok) throw new Error(`${response.status}: ${response.statusText}`);
      const loaded = await response.json() as NativeCliIntegrationStatus[];
      if (!request.valid()) return [];
      if (read === reads.current.integrations) setIntegrations((current) => {
        const changed = (id: string) => (revisions.current.get(id) ?? 0) !== (before.get(id) ?? 0);
        return [...loaded.filter((item) => !changed(item.authProfileId)), ...current.filter((item) => changed(item.authProfileId))];
      });
      return loaded;
    } catch (err: unknown) {
      if (request.valid() && read === reads.current.integrations) setError(err instanceof Error ? err.message : 'Failed to load native CLI integrations.');
      return [];
    } finally {
      if (request.valid() && read === reads.current.integrations) setLoading(false);
      request.close();
    }
  }, [beginRequest]);

  const loadDevinCliStatus = useCallback(async (refresh = false): Promise<DevinCliStatus | null> => {
    if (!refresh && devinRefresh.current) return null;
    const request = beginRequest(); const read = ++reads.current.devin;
    if (refresh) { devinRefresh.current = true; devinRevision.current++; }
    const revision = devinRevision.current;
    setDevinStatusLoading(true);
    try {
      const url = refresh ? '/api/runtime/devin-cli/status?refresh=true' : '/api/runtime/devin-cli/status';
      const response = await fetch(url, { signal: request.signal });
      if (!response.ok) throw new Error(`${response.status}: ${response.statusText}`);
      const loaded = await response.json() as DevinCliStatus;
      if (request.valid() && revision === devinRevision.current && read === reads.current.devin) setDevinCli(loaded);
      return loaded;
    } catch (err: unknown) {
      if (request.valid() && read === reads.current.devin) setError(err instanceof Error ? err.message : 'Failed to load Devin CLI status.');
      return null;
    } finally {
      if (refresh) { devinRefresh.current = false; devinRevision.current++; }
      if (request.valid() && read === reads.current.devin) setDevinStatusLoading(false);
      request.close();
    }
  }, [beginRequest]);

  const loadDevinCliSettings = useCallback(async (): Promise<DevinCliSettings | null> => {
    const request = beginRequest(); const read = ++reads.current.settings;
    try {
      const response = await fetch('/api/runtime/devin-cli/settings', { signal: request.signal });
      if (!response.ok) throw new Error(`${response.status}: ${response.statusText}`);
      const loaded = await response.json() as DevinCliSettings;
      if (request.valid() && read === reads.current.settings) setDevinSettings(loaded);
      return loaded;
    } catch (err: unknown) {
      if (request.valid() && read === reads.current.settings) setError(err instanceof Error ? err.message : 'Failed to load Devin CLI settings.');
      return null;
    } finally { request.close(); }
  }, [beginRequest]);

  const runAction = useCallback(async (integration: NativeCliIntegrationStatus, kind: 'check' | 'reset') => {
    if (!mounted.current) return;
    const request = beginRequest(); const id = integration.authProfileId;
    revisions.current.set(id, (revisions.current.get(id) ?? 0) + 1);
    const actionId = `${integration.authProfileId}:${kind}` as IntegrationAction;
    setAction(actionId);
    setError(null);
    if (kind === 'check') {
      setIntegrations((current) => current.map((item) => (
        item.authProfileId === integration.authProfileId
          ? { ...item, status: 'starting', connected: false }
          : item
      )));
    }
    try {
      const response = await fetch(`/api/runtime/native-cli-integrations/${encodeURIComponent(integration.authProfileId)}/${kind}`, {
        method: 'POST',
        signal: request.signal,
      });
      if (!response.ok) {
        const body = await response.json().catch((err: unknown) => {
          console.debug('[NativeCliIntegrationsPanel] action error response was not JSON', err);
          return null;
        }) as { message?: string } | null;
        throw new Error(body?.message ?? `${response.status}: ${response.statusText}`);
      }
      const updated = await response.json() as NativeCliIntegrationStatus;
      if (!request.valid()) return;
      if (kind === 'check' && integration.provider === 'codex') {
        const catalogResponse = await fetch(`/api/runtime/native-cli-integrations/${encodeURIComponent(integration.authProfileId)}/models/check`, { method: 'POST', signal: request.signal });
        if (!catalogResponse.ok) throw new Error(`Codex model catalog refresh failed (${catalogResponse.status}). Retry Recheck.`);
        const catalog = await catalogResponse.json() as { models: string[] };
        updated.models = catalog.models;
      }
      if (!request.valid()) return;
      setIntegrations((current) => current.map((item) => item.authProfileId === updated.authProfileId ? updated : item));
    } catch (err: unknown) {
      if (!request.valid()) return;
      const message = err instanceof Error ? err.message : `Failed to ${kind} native CLI integration.`;
      setError(message);
      if (kind === 'check') {
        setIntegrations((current) => current.map((item) => (
          item.authProfileId === integration.authProfileId
            ? { ...item, status: 'error', connected: false, lastError: message }
            : item
        )));
      }
    } finally {
      revisions.current.set(id, (revisions.current.get(id) ?? 0) + 1);
      if (request.valid()) setAction(null);
      request.close();
    }
  }, [beginRequest]);

  const refreshStatus = useCallback(async () => {
    await Promise.all([loadIntegrations(), loadDevinCliStatus(), loadDevinCliSettings()]);
  }, [loadDevinCliSettings, loadDevinCliStatus, loadIntegrations]);

  const recheckAll = useCallback(async () => {
    setRecheckingAll(true);
    setError(null);
    try {
      const [loaded] = await Promise.all([loadIntegrations(), loadDevinCliStatus(true), loadDevinCliSettings()]);
      for (const integration of loaded) {
        if (!mounted.current) break;
        await runAction(integration, 'check');
      }
    } finally {
      if (mounted.current) setRecheckingAll(false);
    }
  }, [loadDevinCliSettings, loadDevinCliStatus, loadIntegrations, runAction]);

  useEffect(() => {
    void refreshStatus();
    const intervalId = window.setInterval(() => void refreshStatus(), 30_000);
    return () => window.clearInterval(intervalId);
  }, [refreshStatus]);

  const updateMcpPolicy = async (integration: NativeCliIntegrationStatus, inheritConfiguredMcp: boolean) => {
    const actionId = `${integration.authProfileId}:mcp` as IntegrationAction;
    setAction(actionId);
    setError(null);
    try {
      const response = await fetch(`/api/runtime/native-cli-integrations/${encodeURIComponent(integration.authProfileId)}/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ inheritConfiguredMcp }),
      });
      if (!response.ok) {
        const body = await response.json().catch((err: unknown) => {
          console.debug('[NativeCliIntegrationsPanel] MCP policy error response was not JSON', err);
          return null;
        }) as { message?: string } | null;
        throw new Error(body?.message ?? `${response.status}: ${response.statusText}`);
      }
      await refreshStatus();
    } catch (err: unknown) {
      setError(err instanceof Error ? err.message : 'Failed to update Codex MCP policy.');
    } finally {
      setAction(null);
    }
  };

  const updateDevinNativeTool = async (category: keyof DevinNativeToolsPolicy, enabled: boolean) => {
    const actionId = `devin:${category}:devin-tools` as IntegrationAction;
    setAction(actionId);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch('/api/runtime/devin-cli/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ [category]: enabled }),
      });
      if (!response.ok) {
        const body = await response.json().catch((err: unknown) => {
          console.debug('[NativeCliIntegrationsPanel] Devin settings error response was not JSON', err);
          return null;
        }) as { message?: string } | null;
        throw new Error(body?.message ?? `${response.status}: ${response.statusText}`);
      }
      setDevinSettings(await response.json() as DevinCliSettings);
      setNotice(`Devin ${category} tools ${enabled ? 'enabled' : 'disabled'} and saved.`);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to update Devin native tool policy.';
      const persisted = await loadDevinCliSettings();
      setError(`${message} ${persisted ? 'Persisted settings reloaded; the action did not complete successfully.' : 'Could not reload persisted settings; their current state is unknown.'}`);
    } finally {
      setAction(null);
    }
  };

  const updateDevinBridgeToken = async (payload: { mcpBridgeToken?: string; generateMcpBridgeToken?: boolean; clearMcpBridgeToken?: boolean }) => {
    const actionId = 'devin:mcp-bridge' as IntegrationAction;
    setAction(actionId);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch('/api/runtime/devin-cli/settings', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!response.ok) {
        const body = await response.json().catch((err: unknown) => {
          console.debug('[NativeCliIntegrationsPanel] Devin bridge token response was not JSON', err);
          return null;
        }) as { message?: string } | null;
        throw new Error(body?.message ?? `${response.status}: ${response.statusText}`);
      }
      setDevinSettings(await response.json() as DevinCliSettings);
      setDevinTokenOverride('');
      setNotice(payload.generateMcpBridgeToken
        ? 'Local bridge token generated and saved. Its value is intentionally hidden.'
        : payload.clearMcpBridgeToken
          ? 'Local token override cleared. Environment fallback will be used only if configured.'
          : 'Local bridge token override saved. Its value is intentionally hidden.');
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : 'Failed to update the Devin MCP bridge token.';
      const persisted = await loadDevinCliSettings();
      setError(`${message} ${persisted ? 'Persisted settings reloaded; the action did not complete successfully.' : 'Could not reload persisted settings; their current state is unknown.'}`);
    } finally {
      setAction(null);
    }
  };

  const integrationGroups = [...new Set(integrations.map((integration) => integration.provider.toLowerCase()))]
    .map((provider) => ({
      provider,
      items: integrations.filter((integration) => integration.provider.toLowerCase() === provider),
    }));

  return (
    <section className="flex flex-col gap-4" aria-labelledby="agent-runtimes-title">
      <div className="flex items-center justify-between gap-4">
        <h3 id="agent-runtimes-title" className="text-base font-semibold">Agent runtimes</h3>
        <button
          type="button"
          className="btn btn-xs btn-ghost gap-1"
          disabled={loading || devinStatusLoading || recheckingAll || action !== null}
          onClick={() => void recheckAll()}
          title="Recheck all native integrations"
        >
          <RefreshCw size={12} className={loading || recheckingAll ? 'animate-spin' : ''} />
          Recheck
        </button>
      </div>

      {error && <div className="alert alert-error text-sm" role="alert">{error}</div>}
      {notice && <div className="alert alert-success py-2 text-sm" role="status" data-testid="native-integration-notice">{notice}</div>}

      <DevinCliIntegrationCard
        status={devinCli}
        settings={devinSettings}
        loading={devinStatusLoading || recheckingAll}
        onRefresh={() => { setError(null); void loadDevinCliStatus(true); void loadDevinCliSettings(); }}
        onUpdateNativeTool={(category, enabled) => void updateDevinNativeTool(category, enabled)}
        tokenOverride={devinTokenOverride}
        onTokenOverrideChange={setDevinTokenOverride}
        onUpdateBridgeToken={(payload) => void updateDevinBridgeToken(payload)}
        updating={action?.endsWith(':devin-tools') ?? false}
        bridgeUpdating={action === 'devin:mcp-bridge'}
      />

      {loading && integrations.length === 0 ? (
        <div className="flex items-center gap-2 text-sm text-base-content/50">
          <Loader2 size={14} className="animate-spin" />
          Checking native runtimes...
        </div>
      ) : integrations.length === 0 ? (
        <div className="rounded-lg border border-base-300 px-4 py-5 text-sm text-base-content/60">
          No native runtimes are configured yet.
        </div>
      ) : (
        <div className="flex flex-col gap-3">
          {integrationGroups.map((group) => (
            <details key={group.provider} className="rounded-xl border border-base-300 bg-base-200/10">
              <summary className="flex cursor-pointer list-none items-center gap-3 px-4 py-3">
                <ServerCog size={17} className="shrink-0 text-base-content/55" />
                <span className="flex-1 text-sm font-semibold">{friendlyProviderName(group.provider)}</span>
                <span className="badge badge-sm badge-outline">{group.items.length} {group.items.length === 1 ? 'profile' : 'profiles'}</span>
              </summary>
              <div className="flex flex-col gap-2 border-t border-base-300 p-3">
                {group.provider === 'codex' && <CodexWindowsReadModeSetting />}
                {group.provider === 'claude' && <ClaudeAuthModeSetting />}
          {group.items.map((integration) => {
            const checkAction = `${integration.authProfileId}:check` as IntegrationAction;
            const resetAction = `${integration.authProfileId}:reset` as IntegrationAction;
            return (
              <article key={integration.id} className="overflow-hidden rounded-xl border border-base-300">
                <div className="flex items-center gap-3 bg-base-200/40 px-4 py-3">
                  <ServerCog size={17} className="shrink-0 text-base-content/55" />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-semibold">{integration.models.join(', ') || integration.displayName}</div>
                    <div className="mt-0.5 text-[11px] text-base-content/45">
                      {integration.openSessionCount} {integration.openSessionCount === 1 ? 'session' : 'sessions'} · {integration.probeChecked === false ? 'Status not checked' : integration.connected ? 'Connected' : 'Disconnected'}
                    </div>
                  </div>
                  <StatusBadge status={integration.status} probeChecked={integration.probeChecked} />
                </div>

                <div className="flex flex-col gap-3 px-4 py-3">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-base-content/60">
                    <span className="rounded-md bg-base-200/70 px-2 py-1">
                      {integration.openSessionCount} {integration.openSessionCount === 1 ? 'open session' : 'open sessions'}
                    </span>
                    <span className={`rounded-md px-2 py-1 ${integration.connected ? 'bg-success/10 text-success' : 'bg-base-200/70'}`}>
                      {integration.probeChecked === false ? 'Not checked' : integration.connected ? 'Connected' : 'Not connected'}
                    </span>
                    <details className="ml-auto">
                      <summary className="flex cursor-pointer list-none items-center gap-1 rounded-md px-1.5 py-1 text-[11px] text-base-content/50 hover:bg-base-200/70 hover:text-base-content/80">
                        Details
                        <ChevronDown size={12} className="transition-transform" />
                      </summary>
                      <div className="mt-2 rounded-lg border border-base-300/70 bg-base-200/25 p-3 text-[11px] text-base-content/60">
                        <dl className="grid gap-x-4 gap-y-2 sm:grid-cols-2">
                          <div><dt className="text-base-content/40">Models</dt><dd className="break-words">{integration.models.join(', ') || 'None'}</dd></div>
                          <div><dt className="text-base-content/40">Profiles</dt><dd className="break-words">{integration.profileIds.join(', ') || 'None'}</dd></div>
                          <div><dt className="text-base-content/40">Auth profile</dt><dd className="break-words">{integration.authProfileId}</dd></div>
                          <div><dt className="text-base-content/40">Process</dt><dd className="break-all font-mono">{integration.processEpoch ?? 'Not started'}</dd></div>
                        </dl>
                      </div>
                    </details>
                  </div>

                  {integration.provider === 'codex' && (
                    <label className="flex cursor-pointer items-center justify-between gap-3 rounded-lg border border-base-300 bg-base-200/20 px-3 py-2.5" title="Allow external MCP servers configured in Codex for this integration.">
                      <span className="min-w-0">
                        <span className="block text-sm font-medium">External MCP servers</span>
                        <span className="mt-0.5 block text-xs text-base-content/50">
                          {integration.mcp.inheritConfiguredMcp ? 'Allowed' : 'Blocked'}
                        </span>
                      </span>
                      <input
                        type="checkbox"
                        className="toggle toggle-sm"
                        checked={integration.mcp.inheritConfiguredMcp}
                        disabled={action !== null || recheckingAll}
                        onChange={(event) => void updateMcpPolicy(integration, event.target.checked)}
                        aria-label="Allow Codex profile MCP servers"
                      />
                    </label>
                  )}
                  {integration.lastError && <div className="text-xs text-error">{integration.lastError}</div>}
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      className="btn btn-xs btn-primary gap-1"
                      disabled={action !== null || recheckingAll}
                      onClick={() => void runAction(integration, 'check')}
                    >
                      {action === checkAction ? <Loader2 size={12} className="animate-spin" /> : <CheckCircle2 size={12} />}
                      Recheck
                    </button>
                    {integration.provider === 'codex' && (
                      <button
                        type="button"
                        className="btn btn-xs btn-ghost gap-1 text-warning"
                        disabled={action !== null || recheckingAll}
                        onClick={() => setPendingReset(integration)}
                      >
                        {action === resetAction ? <Loader2 size={12} className="animate-spin" /> : <RotateCcw size={12} />}
                        Reset
                      </button>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
              </div>
            </details>
          ))}
        </div>
      )}
      {pendingReset && <NativeIntegrationResetDialog
        name={friendlyProviderName(pendingReset.provider)}
        onCancel={() => setPendingReset(null)}
        onConfirm={() => {
          const integration = pendingReset;
          setPendingReset(null);
          void runAction(integration, 'reset');
        }}
      />}
    </section>
  );
}

function friendlyProviderName(provider: string): string {
  if (provider === 'codex') return 'Codex';
  if (provider === 'claude') return 'Claude Code';
  return provider.replace(/(^|-)(\w)/g, (_match, separator: string, letter: string) => `${separator}${letter.toUpperCase()}`);
}

function StatusBadge({ status, probeChecked = true }: { status: NativeCliIntegrationStatus['status']; probeChecked?: boolean }) {
  const online = status === 'online';
  const starting = status === 'starting';
  return (
    <span className={`inline-flex items-center gap-1 text-xs ${probeChecked ? online ? 'text-success' : starting ? 'text-warning' : 'text-error' : 'text-base-content/50'}`}>
      {!probeChecked ? <ServerCog size={12} /> : online ? <CheckCircle2 size={12} /> : starting ? <Loader2 size={12} className="animate-spin" /> : <XCircle size={12} />}
      {!probeChecked ? 'Not checked' : online ? 'Online' : starting ? 'Checking' : status === 'error' ? 'Error' : 'Not started'}
    </span>
  );
}
