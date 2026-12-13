import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NativeCliIntegrationsPanel } from './NativeCliIntegrationsPanel';

const STATUS = {
  id: 'codex:chatgpt-default',
  provider: 'codex',
  displayName: 'Codex App Server (chatgpt-default)',
  kind: 'codex-app-server',
  authProfileId: 'chatgpt-default',
  status: 'online',
  connected: true,
  openSessionCount: 2,
  processEpoch: 'epoch-1',
  profileIds: ['codex-guard', 'codex-luna'],
  models: ['gpt-5.4', 'gpt-5.6-luna'],
  mcp: { inheritConfiguredMcp: false, source: 'default' },
};

const DEVIN_STATUS = {
  executable: 'devin.exe',
  version: '3000.2.17',
  authenticated: true,
  acp: true,
  probeChecked: true,
  models: ['glm-5-2', 'swe-1-7'],
  modelCatalogStatus: 'ready',
  modelCatalogStale: false,
  modelCatalogDiscoveredAt: 1,
  hostCount: 0,
  hosts: [],
};

const DEVIN_SETTINGS = {
  mcpBridge: { enabled: true, configuredBy: 'settings', transport: 'streamable-http' },
  nativeTools: { filesystem: false, web: false, terminal: false, source: 'default' },
};

describe('NativeCliIntegrationsPanel', () => {
  it('preserves a newer Recheck result while accepting another integration from an older poll', async () => {
    let poll: (() => void) | undefined;
    vi.spyOn(window, 'setInterval').mockImplementation((handler, timeout) => { if (timeout === 30_000) poll = handler as () => void; return 1 as unknown as ReturnType<typeof window.setInterval>; });
    vi.spyOn(window, 'clearInterval').mockImplementation(() => undefined);
    const original = vi.mocked(global.fetch).getMockImplementation()!;
    const other = { ...STATUS, id: 'codex:second', authProfileId: 'second', models: ['other-model'] };
    let hold = false; let finish!: (response: Response) => void;
    vi.mocked(global.fetch).mockImplementation((input, init) => {
      if (String(input) === '/api/runtime/native-cli-integrations') return hold
        ? new Promise<Response>((resolve) => { finish = resolve; })
        : Promise.resolve(new Response(JSON.stringify([STATUS, other]), { status: 200 }));
      if (String(input) === '/api/runtime/native-cli-integrations/chatgpt-default/check') return Promise.resolve(new Response(JSON.stringify({ ...STATUS, openSessionCount: 9 }), { status: 200 }));
      return original(input, init);
    });
    render(<NativeCliIntegrationsPanel />);
    await screen.findByText('Codex');
    fireEvent.click(screen.getByText('Codex', { exact: true }).closest('summary')!);
    const card = screen.getAllByText('gpt-5.4, gpt-5.6-luna', { exact: true })[0].closest('article')!;
    hold = true; act(() => poll?.());
    fireEvent.click(within(card).getByRole('button', { name: 'Recheck' }));
    await within(card).findByText('9 open sessions');
    await act(async () => { finish(new Response(JSON.stringify([
      { ...STATUS, status: 'offline', connected: false, openSessionCount: 0 }, { ...other, openSessionCount: 7 },
    ]), { status: 200 })); });
    expect(within(card).getByText('9 open sessions')).toBeInTheDocument();
    expect(screen.getByText('7 open sessions')).toBeInTheDocument();
  });
  it('does not let a cached Devin poll override an explicit in-flight Recheck', async () => {
    let poll: (() => void) | undefined;
    vi.spyOn(window, 'setInterval').mockImplementation((handler, timeout) => { if (timeout === 30_000) poll = handler as () => void; return 1 as unknown as ReturnType<typeof window.setInterval>; });
    vi.spyOn(window, 'clearInterval').mockImplementation(() => undefined);
    const original = vi.mocked(global.fetch).getMockImplementation()!;
    let checking = false; let finishCheck!: (response: Response) => void;
    let finishOld: ((response: Response) => void) | undefined;
    vi.mocked(global.fetch).mockImplementation((input, init) => {
      if (String(input) === '/api/runtime/devin-cli/status?refresh=true') {
        checking = true; return new Promise<Response>((resolve) => { finishCheck = resolve; });
      }
      if (String(input) === '/api/runtime/devin-cli/status' && checking) return new Promise<Response>((resolve) => { finishOld = resolve; });
      return original(input, init);
    });
    render(<NativeCliIntegrationsPanel />);
    const card = await screen.findByTestId('devin-cli-integration-card');
    await waitFor(() => expect(within(card).getByRole('button', { name: 'Recheck' })).toBeEnabled());
    fireEvent.click(within(card).getByRole('button', { name: 'Recheck' }));
    act(() => poll?.());
    await act(async () => { finishCheck(new Response(JSON.stringify({ ...DEVIN_STATUS, hostCount: 5 }), { status: 200 })); });
    if (finishOld) await act(async () => { finishOld?.(new Response(JSON.stringify(DEVIN_STATUS), { status: 200 })); });
    expect(within(card).getByText(/5 model hosts/)).toBeInTheDocument();
  });
  it('aborts outstanding status reads on unmount', async () => {
    const signals: Array<AbortSignal | undefined> = [];
    vi.mocked(global.fetch).mockImplementation((_input, init) => {
      signals.push(init?.signal ?? undefined); return new Promise<Response>(() => undefined);
    });
    const { unmount } = render(<NativeCliIntegrationsPanel />);
    unmount();
    expect(signals).toHaveLength(3);
    signals.forEach((signal) => expect(signal?.aborted).toBe(true));
  });
  it('does not launch a model check after an unmounted integration check returns late', async () => {
    const original = vi.mocked(global.fetch).getMockImplementation()!;
    let finish!: (response: Response) => void; let signal: AbortSignal | undefined;
    vi.mocked(global.fetch).mockImplementation((input, init) => {
      if (String(input) === '/api/runtime/native-cli-integrations/chatgpt-default/check') {
        signal = init?.signal ?? undefined;
        return new Promise<Response>((resolve) => { finish = resolve; });
      }
      return original(input, init);
    });
    const { unmount } = render(<NativeCliIntegrationsPanel />);
    await screen.findByText('Codex'); fireEvent.click(screen.getByText('Codex', { exact: true }).closest('summary')!);
    const card = screen.getAllByText('gpt-5.4, gpt-5.6-luna', { exact: true })[0].closest('article')!;
    fireEvent.click(within(card).getByRole('button', { name: 'Recheck' }));
    unmount(); expect(signal?.aborted).toBe(true);
    await act(async () => { finish(new Response(JSON.stringify(STATUS), { status: 200 })); });
    expect(vi.mocked(global.fetch).mock.calls.some(([input]) => String(input).endsWith('/models/check'))).toBe(false);
  });
  it('shows the Claude authentication select only inside the Claude Code group', async () => {
    const original = vi.mocked(global.fetch).getMockImplementation()!;
    const claude = { ...STATUS, id: 'claude:local', provider: 'claude', kind: 'claude-agent-sdk', authProfileId: 'claude-local', models: ['claude-sonnet-4-6'] };
    vi.mocked(global.fetch).mockImplementation((input, init) => {
      if (String(input) === '/api/runtime/native-cli-integrations' && !init?.method) return Promise.resolve(new Response(JSON.stringify([STATUS, claude]), { status: 200 }));
      if (String(input) === '/api/runtime/claude-auth/settings') return Promise.resolve(new Response(JSON.stringify({ mode: 'apiKey', hasAnthropicCredential: true }), { status: 200 }));
      return original(input, init);
    });
    render(<NativeCliIntegrationsPanel />);
    const claudeGroup = (await screen.findByText('Claude Code', { exact: true })).closest('details')!;
    await waitFor(() => expect(within(claudeGroup).getByRole('combobox', { name: 'Authentication' })).toHaveValue('apiKey'));
    expect(screen.getAllByRole('combobox', { name: 'Authentication' })).toHaveLength(1);
  });
  it('refuses overlapping explicit Devin Rechecks while the first response is unresolved', async () => {
    const original = vi.mocked(global.fetch).getMockImplementation()!;
    let finish!: (response: Response) => void;
    vi.mocked(global.fetch).mockImplementation((input, init) => String(input) === '/api/runtime/devin-cli/status?refresh=true'
      ? new Promise<Response>((resolve) => { finish = resolve; }) : original(input, init));
    render(<NativeCliIntegrationsPanel />);
    const card = await screen.findByTestId('devin-cli-integration-card');
    const button = within(card).getByRole('button', { name: 'Recheck' });
    await waitFor(() => expect(button).toBeEnabled());
    fireEvent.click(button); expect(button).toBeDisabled(); fireEvent.click(button);
    expect(vi.mocked(global.fetch).mock.calls.filter(([input]) => String(input) === '/api/runtime/devin-cli/status?refresh=true')).toHaveLength(1);
    await act(async () => { finish(new Response(JSON.stringify({ ...DEVIN_STATUS, hostCount: 4 }), { status: 200 })); });
    expect(within(card).getByText(/4 model hosts/)).toBeInTheDocument();
  });
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url === '/api/runtime/codex-native-boundary/settings') {
        return new Response(JSON.stringify({ platform: 'linux', windowsReadModeEnabled: false, environmentOverride: false, effectiveWindowsReadMode: false }), { status: 200 });
      }
      if (url === '/api/runtime/native-cli-integrations' && !init?.method) {
        return new Response(JSON.stringify([STATUS]), { status: 200 });
      }
      if ((url === '/api/runtime/devin-cli/status' || url === '/api/runtime/devin-cli/status?refresh=true') && !init?.method) {
        return new Response(JSON.stringify(DEVIN_STATUS), { status: 200 });
      }
      if (url === '/api/runtime/devin-cli/settings' && !init?.method) {
        return new Response(JSON.stringify(DEVIN_SETTINGS), { status: 200 });
      }
      if (url === '/api/runtime/devin-cli/settings' && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>;
        return new Response(JSON.stringify({
          ...DEVIN_SETTINGS,
          nativeTools: {
            ...DEVIN_SETTINGS.nativeTools,
            ...body,
            source: 'settings',
          },
        }), { status: 200 });
      }
      if (url.endsWith('/check') || url.endsWith('/reset')) {
        if (url.endsWith('/models/check')) return new Response(JSON.stringify({ models: STATUS.models }), { status: 200 });
        return new Response(JSON.stringify({ ...STATUS, ...(url.endsWith('/reset') ? { status: 'offline', connected: false, openSessionCount: 0 } : {}) }), { status: 200 });
      }
      if (url.endsWith('/settings') && init?.method === 'PATCH') {
        const body = JSON.parse(String(init.body)) as { inheritConfiguredMcp: boolean };
        return new Response(JSON.stringify({ inheritConfiguredMcp: body.inheritConfiguredMcp, source: 'settings' }), { status: 200 });
      }
      return new Response(null, { status: 404 });
    }));
    vi.stubGlobal('confirm', vi.fn(() => true));
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('shows connection state and open native sessions', async () => {
    render(<NativeCliIntegrationsPanel />);

    expect(await screen.findByText('Codex')).toBeInTheDocument();
    fireEvent.click(screen.getByText('Codex', { exact: true }).closest('summary')!);
    expect(within(screen.getByTestId('devin-cli-integration-card')).getByRole('button', { name: 'Browse 2 models' })).toBeInTheDocument();
    expect(within(screen.getByTestId('devin-cli-integration-card')).getByText('CLI ready')).toBeInTheDocument();
    expect(screen.getAllByText('Online')).toHaveLength(1);
    expect(screen.getByText('2 open sessions')).toBeInTheDocument();
    expect(screen.getAllByText(/gpt-5\.6-luna/).length).toBeGreaterThan(0);
  });

  it('keeps the discovered model catalog collapsed until the user opens it', async () => {
    render(<NativeCliIntegrationsPanel />);
    const card = await screen.findByTestId('devin-cli-integration-card');
    expect(within(card).getByRole('button', { name: 'Browse 2 models' })).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: 'Devin models' })).not.toBeInTheDocument();

    fireEvent.click(within(card).getByRole('button', { name: 'Browse 2 models' }));

    const dialog = screen.getByRole('dialog', { name: 'Devin models' });
    expect(within(dialog).getByText('glm-5-2')).toBeInTheDocument();
    expect(within(dialog).getByText('swe-1-7')).toBeInTheDocument();
    fireEvent.change(within(dialog).getByRole('searchbox', { name: 'Search Devin models' }), { target: { value: 'swe' } });
    expect(within(dialog).getByText('swe-1-7')).toBeInTheDocument();
    expect(within(dialog).queryByText('glm-5-2')).not.toBeInTheDocument();
  });

  it('loads status without launching native CLI checks when the panel opens', async () => {
    render(<NativeCliIntegrationsPanel />);
    await screen.findByText('Codex');
    await screen.findByTestId('devin-cli-integration-card');

    const calls = vi.mocked(global.fetch).mock.calls;
    expect(calls.some(([input, init]) => String(input).endsWith('/check') && init?.method === 'POST')).toBe(false);
    expect(calls.some(([input]) => String(input) === '/api/runtime/devin-cli/status?refresh=true')).toBe(false);
  });

  it('keeps the 30-second status poll free of CLI checks and forced discovery', async () => {
    const intervalCallbacks = new Map<ReturnType<typeof window.setInterval>, () => void>();
    let nextIntervalId = 1;
    vi.spyOn(window, 'setInterval').mockImplementation((handler, timeout) => {
      const intervalId = { id: nextIntervalId++ } as unknown as ReturnType<typeof window.setInterval>;
      if (timeout === 30_000 && typeof handler === 'function') intervalCallbacks.set(intervalId, handler as () => void);
      return intervalId;
    });
    vi.spyOn(window, 'clearInterval').mockImplementation((intervalId) => { intervalCallbacks.delete(intervalId as ReturnType<typeof window.setInterval>); });
    render(<NativeCliIntegrationsPanel />);
    await screen.findByText('Codex');
    await screen.findByTestId('devin-cli-integration-card');
    expect(intervalCallbacks.size).toBe(1);

    await act(async () => {
      intervalCallbacks.values().next().value?.();
    });

    const calls = vi.mocked(global.fetch).mock.calls;
    expect(calls.some(([input, init]) => String(input).endsWith('/check') && init?.method === 'POST')).toBe(false);
    expect(calls.some(([input]) => String(input) === '/api/runtime/devin-cli/status?refresh=true')).toBe(false);
  });

  it('refreshes Devin CLI probes only when its Recheck button is pressed', async () => {
    render(<NativeCliIntegrationsPanel />);
    const card = await screen.findByTestId('devin-cli-integration-card');
    const recheckButton = within(card).getByRole('button', { name: 'Recheck' });
    await waitFor(() => expect(recheckButton).toBeEnabled());

    fireEvent.click(recheckButton);

    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith('/api/runtime/devin-cli/status?refresh=true', expect.objectContaining({ signal: expect.any(AbortSignal) })));
  });

  it('runs all integration checks only when Recheck all is pressed', async () => {
    render(<NativeCliIntegrationsPanel />);
    await screen.findByText('Codex');
    const recheckAllButton = screen.getByTitle('Recheck all native integrations');
    await waitFor(() => expect(recheckAllButton).toBeEnabled());

    fireEvent.click(recheckAllButton);

    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith('/api/runtime/devin-cli/status?refresh=true', expect.objectContaining({ signal: expect.any(AbortSignal) })));
    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith(
      '/api/runtime/native-cli-integrations/chatgpt-default/check',
      expect.objectContaining({ method: 'POST' }),
    ));

    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith(
      '/api/runtime/native-cli-integrations/chatgpt-default/models/check',
      expect.objectContaining({ method: 'POST' }),
    ));
  });

  it('reports catalog failure without resetting the host', async () => {
    const original = vi.mocked(global.fetch).getMockImplementation()!;
    vi.mocked(global.fetch).mockImplementation((input, init) => String(input).endsWith('/models/check')
      ? Promise.resolve(new Response(null, { status: 503 })) : original(input, init));
    render(<NativeCliIntegrationsPanel />);
    await screen.findByText('Codex');
    fireEvent.click(screen.getByTitle('Recheck all native integrations'));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Codex model catalog refresh failed (503). Retry Recheck.'));
    expect(vi.mocked(global.fetch).mock.calls.some(([input]) => String(input).endsWith('/reset'))).toBe(false);
  });

  it('checks and resets an integration from the panel', async () => {
    render(<NativeCliIntegrationsPanel />);
    await screen.findByText('Codex');
    fireEvent.click(screen.getByText('Codex', { exact: true }).closest('summary')!);
    const codexTitle = (await screen.findAllByText('gpt-5.4, gpt-5.6-luna', { exact: true }))[0];
    const codexCard = codexTitle.closest('article');
    if (!codexCard) throw new Error('Codex integration card was not rendered.');
    const codexControls = within(codexCard);

    fireEvent.click(codexControls.getByRole('button', { name: 'Recheck' }));
    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith(
      '/api/runtime/native-cli-integrations/chatgpt-default/check',
      expect.objectContaining({ method: 'POST' }),
    ));

    fireEvent.click(codexControls.getByRole('button', { name: 'Reset' }));
    expect(vi.mocked(global.fetch).mock.calls.some(([input]) => String(input).endsWith('/reset'))).toBe(false);
    const resetDialog = screen.getByRole('dialog', { name: 'Reset Codex server' });
    fireEvent.click(within(resetDialog).getByRole('button', { name: 'Reset server' }));
    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith(
      '/api/runtime/native-cli-integrations/chatgpt-default/reset',
      expect.objectContaining({ method: 'POST' }),
    ));
  });

  it('toggles inherited Codex MCP access from the integration settings', async () => {
    render(<NativeCliIntegrationsPanel />);
    await screen.findByText('Codex');

    fireEvent.click(screen.getByRole('checkbox', { name: 'Allow Codex profile MCP servers' }));

    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith(
      '/api/runtime/native-cli-integrations/chatgpt-default/settings',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ inheritConfiguredMcp: true }),
      }),
    ));
  });

  it('toggles Devin native filesystem access through the integration settings', async () => {
    render(<NativeCliIntegrationsPanel />);
    await screen.findByText('Codex');

    fireEvent.click(screen.getByRole('checkbox', { name: 'Allow Devin filesystem tools' }));

    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith(
      '/api/runtime/devin-cli/settings',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ filesystem: true }),
      }),
    ));
    expect(await screen.findByRole('status')).toHaveTextContent('Devin filesystem tools enabled and saved.');
  });

  it('generates a local Devin bridge token from Settings', async () => {
    render(<NativeCliIntegrationsPanel />);
    await screen.findByText('Codex');

    fireEvent.click(screen.getByRole('button', { name: 'Generate local token' }));

    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith(
      '/api/runtime/devin-cli/settings',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ generateMcpBridgeToken: true }),
      }),
    ));
    expect(await screen.findByRole('status')).toHaveTextContent('Local bridge token generated and saved. Its value is intentionally hidden.');
  });

  it('saves a manual Devin bridge token override from Settings', async () => {
    render(<NativeCliIntegrationsPanel />);
    await screen.findByText('Codex');

    fireEvent.change(screen.getByLabelText('Kalio MCP bridge token override'), {
      target: { value: 'manual-bridge-token-123' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save override' }));

    await waitFor(() => expect(global.fetch).toHaveBeenCalledWith(
      '/api/runtime/devin-cli/settings',
      expect.objectContaining({
        method: 'PATCH',
        body: JSON.stringify({ mcpBridgeToken: 'manual-bridge-token-123' }),
      }),
    ));
  });

  it.each(['native policy', 'bridge token'])('reloads persisted settings after a failed %s reset without retrying the write', async (kind) => {
    let poll: (() => void) | undefined;
    const realSetInterval = window.setInterval.bind(window);
    vi.spyOn(window, 'setInterval').mockImplementation((handler, timeout) => {
      if (timeout === 30_000 && typeof handler === 'function') poll = handler as () => void;
      return realSetInterval(handler, timeout) as unknown as ReturnType<typeof window.setInterval>;
    });
    const originalFetch = global.fetch;
    let saved = false;
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/runtime/devin-cli/settings' && init?.method === 'PATCH') {
        saved = true;
        return new Response(JSON.stringify({ message: 'Host reset failed' }), { status: 500 });
      }
      if (String(input) === '/api/runtime/devin-cli/settings' && !init?.method && saved) {
        return new Response(JSON.stringify({
          ...DEVIN_SETTINGS,
          nativeTools: { ...DEVIN_SETTINGS.nativeTools, filesystem: true, source: 'settings' },
        }), { status: 200 });
      }
      return originalFetch(input, init);
    });
    vi.stubGlobal('fetch', fetchMock);
    render(<NativeCliIntegrationsPanel />);
    await screen.findByText('Codex');
    if (kind === 'native policy') fireEvent.click(screen.getByRole('checkbox', { name: 'Allow Devin filesystem tools' }));
    else fireEvent.click(screen.getByRole('button', { name: 'Generate local token' }));
    await waitFor(() => expect(screen.getByRole('checkbox', { name: 'Allow Devin filesystem tools' })).toBeChecked());
    expect(screen.getByRole('alert')).toHaveTextContent('Host reset failed');
    expect(screen.queryByTestId('native-integration-notice')).not.toBeInTheDocument();
    expect(fetchMock.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(1);
    await act(async () => { poll?.(); });
    expect(screen.getByRole('alert')).toHaveTextContent('Host reset failed');
  });

  it('reports unknown persisted state when recovery read also fails', async () => {
    const originalFetch = global.fetch;
    let failed = false;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/runtime/devin-cli/settings' && init?.method === 'PATCH') {
        failed = true;
        return new Response(JSON.stringify({ message: 'Host reset failed' }), { status: 500 });
      }
      if (String(input) === '/api/runtime/devin-cli/settings' && !init?.method && failed) {
        return new Response(null, { status: 503 });
      }
      return originalFetch(input, init);
    }));
    render(<NativeCliIntegrationsPanel />);
    await screen.findByText('Codex');
    fireEvent.click(screen.getByRole('checkbox', { name: 'Allow Devin filesystem tools' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('current state is unknown'));
    expect(screen.getByRole('alert')).toHaveTextContent('Host reset failed');
    expect(screen.getByRole('checkbox', { name: 'Allow Devin filesystem tools' })).not.toBeChecked();
    expect(screen.queryByTestId('native-integration-notice')).not.toBeInTheDocument();
  });
});
