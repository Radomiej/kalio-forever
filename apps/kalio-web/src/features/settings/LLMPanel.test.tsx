import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor, fireEvent, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { LLMPanel } from './LLMPanel';
import type { Credential } from '@kalio/types';
import { SettingsModal } from './SettingsModal';
import { useSettingsStore } from './settingsStore';

// ── Store mock ─────────────────────────────────────────────────────────────────

// ── Helpers ────────────────────────────────────────────────────────────────────
const CRED: Credential = {
  id: 'c1',
  name: 'My OpenAI',
  provider: 'openai',
  model: 'gpt-4o-mini',
  createdAt: 1704067200000,
};

type FetchMap = Record<string, unknown>;

/**
 * Replaces global.fetch with a mock that dispatches by `${METHOD} ${url}`.
 * Callers can provide a map like: { 'GET /api/credentials': [...], 'POST /api/credentials': {...} }
 * A status-204 entry means the response will be 204 No Content.
 */
function mockFetch(map: FetchMap) {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: RequestInfo, opts?: RequestInit) => {
      const method = opts?.method?.toUpperCase() ?? 'GET';
      const rawUrl = typeof input === 'string' ? input : input.url;
      const parsedUrl = new URL(rawUrl, window.location.origin);
      const requestPath = `${parsedUrl.pathname}${parsedUrl.search}`;
      const urlWithoutParams = parsedUrl.pathname;
      const key = `${method} ${requestPath}`;
      const keyNoParams = `${method} ${urlWithoutParams}`;
      const value = key in map
        ? map[key]
        : (keyNoParams in map ? map[keyNoParams] : (map[rawUrl] ?? map[urlWithoutParams] ?? null));

      if (value === null) {
        return Promise.resolve(new Response(null, { status: 404 }));
      }
      if (value === 204) {
        return Promise.resolve(new Response(null, { status: 204 }));
      }
      if (value instanceof Response) {
        return Promise.resolve(value);
      }
      return Promise.resolve(
        new Response(JSON.stringify(value), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
      );
    }),
  );
}

function defaultMap(opts: {
  credentials?: Credential[];
  activeId?: string | null;
  contextWindow?: number;
  maxToolAttempts?: number;
  webSearchTimeoutMs?: number;
  providerLocalTimeoutMs?: number;
  providerRemoteTimeoutMs?: number;
  providerMaxConcurrentStreams?: number;
  llmProvider?: string;
  llmModel?: string;
  llmBaseUrl?: string;
  llmSource?: 'db' | 'env';
  envDefault?: { provider: string; model: string; baseUrl: string; available: boolean };
} = {}): FetchMap {
  const runtimeSource = opts.llmSource ?? (opts.activeId ? 'db' : 'env');

  return {
    'GET /api/credentials': opts.credentials ?? [],
    'GET /api/credentials/active': { credentialId: opts.activeId ?? null },
    'GET /api/credentials/settings/context-window': { size: opts.contextWindow ?? 32000 },
    'GET /api/credentials/settings/generation': { temperature: 0.7, maxTokens: 4096 },
    'GET /api/credentials/settings/tool-timeouts': {
      webSearchTimeoutMs: opts.webSearchTimeoutMs ?? 120000,
      providerLocalTimeoutMs: opts.providerLocalTimeoutMs ?? 3000,
      providerRemoteTimeoutMs: opts.providerRemoteTimeoutMs ?? 15000,
      providerMaxConcurrentStreams: opts.providerMaxConcurrentStreams ?? 2,
    },
    'GET /api/llm/active/models': { models: [] },
    ...(opts.envDefault ? { 'GET /api/llm/env-default': opts.envDefault } : {}),
    'GET /api/llm/config': {
      provider: opts.llmProvider ?? 'openai',
      model: opts.llmModel ?? 'gpt-4o-mini',
      baseUrl: opts.llmBaseUrl ?? 'https://api.openai.com/v1',
      contextWindowSize: 32000,
      maxToolAttempts: opts.maxToolAttempts ?? 30,
      source: runtimeSource,
    },
  };
}

/** Like mockFetch, but GET /api/llm/config returns `dbConfig` once the saved credential has been activated. */
function mockFetchSwitchingOnActivate(map: FetchMap, dbConfig: unknown) {
  let activated = false;
  const switched: FetchMap = { ...map };
  Object.defineProperty(switched, 'GET /api/llm/config', {
    enumerable: true,
    get: () => (activated ? dbConfig : map['GET /api/llm/config']),
  });
  mockFetch(switched);
  const base = global.fetch as (input: RequestInfo, opts?: RequestInit) => Promise<Response>;
  vi.stubGlobal('fetch', vi.fn((input: RequestInfo, opts?: RequestInit) => {
    if ((opts?.method ?? 'GET').toUpperCase() === 'PUT' && String(input).startsWith('/api/credentials/active/')) {
      activated = true;
    }
    return base(input, opts);
  }));
}

function getRequestBody<T>(method: string, url: string): T {
  const calls = (global.fetch as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit | undefined][];
  const match = calls.find(([callUrl, opts]) => callUrl === url && (opts?.method?.toUpperCase() ?? 'GET') === method.toUpperCase());
  expect(match).toBeDefined();
  return JSON.parse((match![1]?.body as string) ?? '{}') as T;
}

beforeEach(() => {
  vi.restoreAllMocks();
  useSettingsStore.setState({
    requestedSettingsTab: null,
    runtimeModelFocusRequest: 0,
  });
});

// ── Tests ──────────────────────────────────────────────────────────────────────

describe('LLMPanel', () => {
  it('renders a generic LLM settings heading', async () => {
    mockFetch(defaultMap());
    render(<LLMPanel />);
    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'LLM Settings' })).toBeInTheDocument(),
    );
  });

  it('shows loading spinner initially', () => {
    // Never resolves so loading stays visible
    vi.stubGlobal('fetch', vi.fn(() => new Promise(() => {})));
    render(<LLMPanel />);
    expect(screen.getByText(/loading credentials/i)).toBeInTheDocument();
  });

  it('renders empty state when no credentials', async () => {
    mockFetch(defaultMap());
    render(<LLMPanel />);
    await waitFor(() =>
      expect(screen.getByText(/no credentials configured/i)).toBeInTheDocument(),
    );
  });

  it('renders credential rows after load', async () => {
    mockFetch(defaultMap({ credentials: [CRED] }));
    render(<LLMPanel />);
    await waitFor(() =>
      expect(screen.getByTestId(`provider-row-${CRED.id}`)).toBeInTheDocument(),
    );
    expect(screen.getByText('My OpenAI')).toBeInTheDocument();
  });

  it('exposes accessible names for runtime controls and provider activation', async () => {
    mockFetch(defaultMap({ credentials: [CRED], activeId: CRED.id }));
    render(<LLMPanel />);

    await waitFor(() => expect(screen.getByLabelText('Active model')).toBeInTheDocument());

    expect(screen.getByLabelText('Refresh model list')).toBeInTheDocument();
    expect(screen.getByLabelText('Temperature')).toBeInTheDocument();
    expect(screen.getByLabelText('Max output tokens')).toBeInTheDocument();
    expect(screen.getByLabelText('Context window')).toBeInTheDocument();
    expect(screen.getByLabelText('Max tool attempts')).toBeInTheDocument();
    expect(screen.getByLabelText('Max provider streams')).toBeInTheDocument();
    expect(screen.getByLabelText('Web search timeout')).toBeInTheDocument();
    expect(screen.getByLabelText('Local provider probe timeout')).toBeInTheDocument();
    expect(screen.getByLabelText('Remote provider probe timeout')).toBeInTheDocument();
    expect(screen.getByLabelText('My OpenAI provider in use')).toBeInTheDocument();
  });

  it('explains that selected provider and connection verification are separate states', async () => {
    mockFetch(defaultMap({ activeId: CRED.id, credentials: [CRED] }));
    render(<LLMPanel />);

    await waitFor(() => expect(screen.getByTestId('provider-in-use-line')).toBeInTheDocument());

    expect(screen.queryByTestId('provider-health-card')).not.toBeInTheDocument();
    expect(screen.getByTestId(`provider-test-chip-${CRED.id}`)).toHaveTextContent('Not tested');
  });

  it('shows the local provider hint when a local provider is selected', async () => {
    mockFetch(defaultMap());
    const user = userEvent.setup();
    render(<LLMPanel />);

    await waitFor(() => screen.getByTestId('add-provider-btn'));
    await user.click(screen.getByTestId('add-provider-btn'));
    await user.click(screen.getByRole('button', { name: 'BitNet' }));

    expect(screen.getByTestId('provider-health-local-hint')).toHaveTextContent(/^Local provider: keep its server running/);
  });

  it('shows the local provider hint when a local provider is already active', async () => {
    const localCredential: Credential = {
      id: 'c-bitnet',
      name: 'Local BitNet',
      provider: 'bitnet',
      baseUrl: 'http://localhost:8080/v1',
      model: 'bitnet-b1.58-2b-4t',
      createdAt: 1704067200000,
    };

    mockFetch(defaultMap({
      credentials: [localCredential],
      activeId: localCredential.id,
      llmProvider: 'bitnet',
      llmModel: 'bitnet-b1.58-2b-4t',
      llmBaseUrl: 'http://localhost:8080/v1',
    }));
    render(<LLMPanel />);

    await waitFor(() => expect(screen.getByTestId('provider-in-use-status')).toBeInTheDocument());
    expect(screen.getByTestId('provider-health-local-hint')).toHaveTextContent(/^Local provider: keep its server running/);
  });

  it('shows active badge on the active credential', async () => {
    mockFetch(defaultMap({ credentials: [CRED], activeId: CRED.id }));
    render(<LLMPanel />);
    await waitFor(() => expect(screen.getByText('In use')).toBeInTheDocument());
  });

  const ENV_DEFAULT = { provider: 'openai', model: 'env-gpt-4', baseUrl: 'https://api.openai.com/v1', available: true };

  it('requests the runtime settings tab and model focus when edit is clicked on the in-use server default', async () => {
    mockFetch(defaultMap({ llmSource: 'env', llmModel: 'env-gpt-4', envDefault: ENV_DEFAULT }));
    const user = userEvent.setup();
    render(<LLMPanel />);

    const editButton = await screen.findByTestId('provider-edit-env');
    await user.click(editButton);

    expect(useSettingsStore.getState().requestedSettingsTab).toBe('runtime');
    await waitFor(() => expect(screen.getByTestId('model-selector')).toHaveFocus());
  });

  it('switches SettingsModal to runtime mode and focuses the model selector from the server default edit', async () => {
    mockFetch(defaultMap({ llmSource: 'env', llmModel: 'env-gpt-4', envDefault: ENV_DEFAULT }));
    const user = userEvent.setup();
    render(<SettingsModal onClose={() => undefined} initialTab="llm" />);

    const editButton = await screen.findByTestId('provider-edit-env');
    await user.click(editButton);

    expect(await screen.findByRole('heading', { name: 'Runtime Settings', level: 2 })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('model-selector')).toHaveFocus());
  });

  it('renders a dedicated runtime settings panel for an env-backed active provider', async () => {
    mockFetch({
      ...defaultMap({
        llmProvider: 'xiaomimimo',
        llmModel: 'mimo-v2.5-pro',
        llmBaseUrl: 'https://token-plan-ams.xiaomimimo.com/v1',
        llmSource: 'env',
      }),
      'GET /api/credentials/settings/generation': { temperature: 0.7, maxTokens: 4096 },
      'GET /api/llm/active/models': { models: ['mimo-v2.5-pro', 'mimo-v2-thinking'] },
    });

    render(<LLMPanel mode="runtime" />);

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Runtime Settings' })).toBeInTheDocument(),
    );

    expect(screen.getByText('Runtime provider').parentElement).toHaveTextContent(/xiaomi mimo/i);
    expect(screen.getByText('Runtime provider').parentElement).toHaveTextContent(/env fallback/i);
    expect(screen.queryByText(/activate a provider above to select its model/i)).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId('model-selector')).toHaveValue('mimo-v2.5-pro'));
  });

  it('keeps runtime controls out of provider settings', async () => {
    mockFetch(defaultMap({ credentials: [CRED], activeId: CRED.id }));
    render(<LLMPanel mode="providers" />);

    await screen.findByRole('heading', { name: 'LLM Settings', level: 2 });

    expect(screen.queryByRole('heading', { name: 'Runtime Settings', level: 3 })).not.toBeInTheDocument();
    expect(screen.queryByTestId('model-selector')).not.toBeInTheDocument();
  });

  it('renders runtime mode without the provider management list', async () => {
    mockFetch(defaultMap({ credentials: [CRED], activeId: CRED.id }));
    const fetchMock = vi.mocked(globalThis.fetch);
    const fetchImplementation = fetchMock.getMockImplementation()!;
    let resolveCredentials!: (response: Response) => void;
    const credentialsResponse = new Promise<Response>((resolve) => {
      resolveCredentials = resolve;
    });
    fetchMock.mockImplementation((...args) => (
      args[0] === '/api/credentials' ? credentialsResponse : fetchImplementation(...args)
    ));
    render(<LLMPanel mode="runtime" />);

    await waitFor(() =>
      expect(screen.getByRole('heading', { name: 'Runtime Settings', level: 2 })).toBeInTheDocument(),
    );

    // The heading is visible while provider data is still loading.
    expect(screen.queryByTestId('runtime-provider-selector')).not.toBeInTheDocument();
    resolveCredentials(new Response(JSON.stringify([CRED]), {
      headers: { 'Content-Type': 'application/json' },
    }));

    expect(await screen.findByTestId('runtime-provider-selector')).toHaveValue(CRED.id);
    expect(screen.queryByTestId('add-provider-btn')).not.toBeInTheDocument();
    expect(screen.queryByTestId(`provider-row-${CRED.id}`)).not.toBeInTheDocument();
    expect(screen.getAllByRole('heading', { name: 'Runtime Settings' })).toHaveLength(1);
  });

  it('saves the active model through the runtime endpoint when the env provider is active', async () => {
    mockFetch({
      ...defaultMap({
        llmProvider: 'xiaomimimo',
        llmModel: 'mimo-v2.5-pro',
        llmBaseUrl: 'https://token-plan-ams.xiaomimimo.com/v1',
        llmSource: 'env',
      }),
      'GET /api/credentials/settings/generation': { temperature: 0.7, maxTokens: 4096 },
      'GET /api/llm/active/models': { models: ['mimo-v2.5-pro', 'mimo-v2-thinking'] },
      'PUT /api/llm/active/model': {
        provider: 'xiaomimimo',
        model: 'mimo-v2-thinking',
        baseUrl: 'https://token-plan-ams.xiaomimimo.com/v1',
        contextWindowSize: 32000,
        maxToolAttempts: 8,
        source: 'env',
      },
    });
    const user = userEvent.setup();

    render(<LLMPanel />);

    const modelInput = await screen.findByTestId('model-selector');
    await user.clear(modelInput);
    await user.type(modelInput, 'mimo-v2-thinking');
    await user.click(screen.getByTestId('model-save'));

    await waitFor(() => expect(screen.getByTestId('model-save')).toHaveTextContent('Saved'));
    expect(getRequestBody<{ model: string }>('PUT', '/api/llm/active/model').model).toBe('mimo-v2-thinking');
  });

  it('opens add-provider form on button click', async () => {
    mockFetch(defaultMap());
    const user = userEvent.setup();
    render(<LLMPanel />);
    await waitFor(() => screen.getByTestId('add-provider-btn'));
    await user.click(screen.getByTestId('add-provider-btn'));
    expect(screen.getByTestId('add-provider-form')).toBeInTheDocument();
  });

  it('changing provider type pre-fills base URL and model', async () => {
    mockFetch(defaultMap());
    const user = userEvent.setup();
    render(<LLMPanel />);
    await waitFor(() => screen.getByTestId('add-provider-btn'));
    await user.click(screen.getByTestId('add-provider-btn'));

    // switch to DeepSeek
    await user.click(screen.getByRole('button', { name: 'DeepSeek' }));
    const modelInput = screen.getByTestId('add-provider-model') as HTMLInputElement;
    expect(modelInput.value).toBe('deepseek-reasoner');
  });

  it('pre-fills name with provider label and updates on provider change', async () => {
    mockFetch(defaultMap());
    render(<LLMPanel />);
    await waitFor(() => screen.getByTestId('add-provider-btn'));
    fireEvent.click(screen.getByTestId('add-provider-btn'));

    const nameInput = screen.getByRole('textbox', { name: /name/i }) as HTMLInputElement;
    expect(nameInput.value).toBe('OpenAI');

    fireEvent.click(screen.getByRole('button', { name: 'DeepSeek' }));
    expect(nameInput.value).toBe('DeepSeek');

    // user types custom name — provider switch should not overwrite it
    fireEvent.change(nameInput, { target: { value: 'Custom' } });
    fireEvent.click(screen.getByRole('button', { name: 'OpenRouter' }));
    expect(nameInput.value).toBe('Custom');
  }, 15_000);

  it('supports bitnet in the add-provider form', async () => {
    mockFetch(defaultMap());
    const user = userEvent.setup();
    render(<LLMPanel />);

    await waitFor(() => screen.getByTestId('add-provider-btn'));
    await user.click(screen.getByTestId('add-provider-btn'));
    await user.click(screen.getByRole('button', { name: 'BitNet' }));

    const nameInput = screen.getByRole('textbox', { name: /name/i }) as HTMLInputElement;
    const modelInput = screen.getByTestId('add-provider-model') as HTMLInputElement;
    const baseUrlInput = screen.getByRole('textbox', { name: /base url/i }) as HTMLInputElement;

    expect(nameInput.value).toBe('BitNet');
    expect(modelInput.value).toBe('bitnet-b1.58-2b-4t');
    expect(baseUrlInput.value).toBe('http://localhost:8080/v1');
  });

  it('test button is disabled when API key is empty', async () => {
    mockFetch(defaultMap());
    const user = userEvent.setup();
    render(<LLMPanel />);
    await waitFor(() => screen.getByTestId('add-provider-btn'));
    await user.click(screen.getByTestId('add-provider-btn'));
    expect(screen.getByTestId('add-provider-test')).toBeDisabled();
  });

  it('allows local providers to be tested without an API key', async () => {
    const map = {
      ...defaultMap(),
      'POST /api/credentials/test': { ok: true, latencyMs: 12 },
    };
    mockFetch(map);
    const user = userEvent.setup();
    render(<LLMPanel />);

    await waitFor(() => screen.getByTestId('add-provider-btn'));
    await user.click(screen.getByTestId('add-provider-btn'));
    await user.click(screen.getByRole('button', { name: 'BitNet' }));

    expect(screen.getByTestId('add-provider-apikey')).not.toBeRequired();
    expect(screen.getByTestId('add-provider-test')).toBeEnabled();

    await user.click(screen.getByTestId('add-provider-test'));

    await waitFor(() => expect(screen.getByTestId('add-provider-test')).toHaveTextContent('Connected!'));
  });

  it('allows saving local providers without an API key', async () => {
    const created: Credential = {
      id: 'c-bitnet',
      name: 'Local BitNet',
      provider: 'bitnet',
      baseUrl: 'http://localhost:8080/v1',
      model: 'bitnet-b1.58-2b-4t',
      createdAt: 1704067200000,
    };
    const map = {
      ...defaultMap(),
      'POST /api/credentials': created,
    };
    mockFetch(map);
    const user = userEvent.setup();
    render(<LLMPanel />);

    await waitFor(() => screen.getByTestId('add-provider-btn'));
    await user.click(screen.getByTestId('add-provider-btn'));
    await user.click(screen.getByRole('button', { name: 'BitNet' }));

    const nameInput = screen.getByRole('textbox', { name: /name/i });
    fireEvent.change(nameInput, { target: { value: 'Local BitNet' } });
    await user.click(screen.getByTestId('add-provider-submit'));

    await waitFor(() => expect(screen.getByTestId('provider-row-c-bitnet')).toBeInTheDocument());
  });

  it('REGRESSION: posts provider test credentials in the request body instead of the query string', async () => {
    const map = {
      ...defaultMap(),
      'POST /api/credentials/test': { ok: true, latencyMs: 12 },
    };
    mockFetch(map);
    const user = userEvent.setup();
    render(<LLMPanel />);

    await waitFor(() => screen.getByTestId('add-provider-btn'));
    await user.click(screen.getByTestId('add-provider-btn'));
    await user.type(screen.getByTestId('add-provider-apikey'), 'sk-secret-key');
    await user.click(screen.getByTestId('add-provider-test'));

    await waitFor(() => expect(screen.getByTestId('add-provider-test')).toHaveTextContent('Connected!'));

    const fetchCalls = (global.fetch as ReturnType<typeof vi.fn>).mock.calls as [string, RequestInit | undefined][];
    const testCall = fetchCalls.find(
      ([url, opts]) => url === '/api/credentials/test' && (opts?.method?.toUpperCase() ?? 'GET') === 'POST',
    );

    expect(testCall).toBeDefined();
    expect(testCall?.[0]).not.toContain('apiKey=');
    expect(JSON.parse((testCall?.[1]?.body as string) ?? '{}')).toMatchObject({
      provider: 'openai',
      apiKey: 'sk-secret-key',
      model: 'gpt-4o-mini',
      baseUrl: 'https://api.openai.com/v1',
    });
  });

  it('test button shows "Connected!" on successful test', async () => {
    const map = {
      ...defaultMap(),
      'POST /api/credentials/test': { ok: true, latencyMs: 18 },
    };
    mockFetch(map);
    render(<LLMPanel />);
    await waitFor(() => screen.getByTestId('add-provider-btn'));
    fireEvent.click(screen.getByTestId('add-provider-btn'));
    fireEvent.change(screen.getByTestId('add-provider-apikey'), { target: { value: 'sk-test-key' } });
    fireEvent.click(screen.getByTestId('add-provider-test'));
    await waitFor(() => expect(screen.getByTestId('add-provider-test')).toHaveTextContent('Connected!'));
  }, 15_000);

  it('test button shows "Failed" on unsuccessful test', async () => {
    // No mock for /api/llm/models → 404 response → test fails
    mockFetch(defaultMap());
    const user = userEvent.setup();
    render(<LLMPanel />);
    await waitFor(() => screen.getByTestId('add-provider-btn'));
    await user.click(screen.getByTestId('add-provider-btn'));
    await user.type(screen.getByTestId('add-provider-apikey'), 'bad-key');
    await user.click(screen.getByTestId('add-provider-test'));
    await waitFor(() => expect(screen.getByTestId('add-provider-test')).toHaveTextContent('Failed'));
  });

  it('surfaces plain-text provider test errors without swallowing the response parse failure', async () => {
    const map = {
      ...defaultMap(),
      'POST /api/credentials/test': new Response('Upstream timeout', {
        status: 502,
        headers: { 'Content-Type': 'text/plain' },
      }),
    };
    mockFetch(map);
    const user = userEvent.setup();
    render(<LLMPanel />);

    await waitFor(() => screen.getByTestId('add-provider-btn'));
    await user.click(screen.getByTestId('add-provider-btn'));
    await user.type(screen.getByTestId('add-provider-apikey'), 'sk-test-key');
    await user.click(screen.getByTestId('add-provider-test'));

    await waitFor(() => expect(screen.getByTestId('add-provider-test')).toHaveTextContent('Failed'));
    expect(screen.getByText('HTTP 502: Upstream timeout')).toBeInTheDocument();
  });

  it('submitting add form adds the credential to the list', async () => {
    const created: Credential = { ...CRED, id: 'c-new', name: 'New Key' };
    const map = {
      ...defaultMap(),
      'POST /api/credentials': created,
    };
    mockFetch(map);
    const user = userEvent.setup();
    render(<LLMPanel />);
    await waitFor(() => screen.getByTestId('add-provider-btn'));
    await user.click(screen.getByTestId('add-provider-btn'));
    const nameInput = screen.getByRole('textbox', { name: /name/i });
    fireEvent.change(nameInput, { target: { value: 'New Key' } });
    fireEvent.change(screen.getByTestId('add-provider-apikey'), { target: { value: 'sk-test' } });
    await user.click(screen.getByTestId('add-provider-submit'));
    await waitFor(() => expect(screen.getByTestId(`provider-row-${created.id}`)).toBeInTheDocument());
    // form should be hidden after submit
    expect(screen.queryByTestId('add-provider-form')).not.toBeInTheDocument();
  });

  it('clicking activate calls PUT and shows active badge', async () => {
    const map = {
      ...defaultMap({ credentials: [CRED], activeId: null }),
      [`PUT /api/credentials/active/${CRED.id}`]: 204 as const,
      'GET /api/llm/config': { provider: 'openai', model: 'gpt-4o-mini', baseUrl: '', contextWindowSize: 32000, maxToolAttempts: 8 },
    };
    mockFetch(map);
    const user = userEvent.setup();
    render(<LLMPanel />);
    await waitFor(() => screen.getByTestId(`provider-activate-${CRED.id}`));
    await user.click(screen.getByTestId(`provider-activate-${CRED.id}`));
    await waitFor(() => expect(screen.getByText('In use')).toBeInTheDocument());
  });

  it('switches the current model from env runtime to the saved provider model when activating a credential (REGRESSION)', async () => {
    mockFetchSwitchingOnActivate({
      ...defaultMap({
        credentials: [CRED],
        activeId: null,
        llmProvider: 'xiaomimimo',
        llmModel: 'env-gpt-4',
        llmBaseUrl: 'https://token-plan-ams.xiaomimimo.com/v1',
        llmSource: 'env',
      }),
      [`PUT /api/credentials/active/${CRED.id}`]: 204 as const,
      'GET /api/llm/active/models': { models: ['env-gpt-4', CRED.model ?? ''] },
    }, {
      provider: 'openai', model: 'gpt-4o-mini', baseUrl: 'https://api.openai.com/v1',
      contextWindowSize: 32000, maxToolAttempts: 30, source: 'db',
    });

    const user = userEvent.setup();
    render(<LLMPanel />);

    await waitFor(() => expect(screen.getByText(/current model:/i)).toHaveTextContent('env-gpt-4'));
    await waitFor(() => expect(screen.getByTestId('model-selector')).toHaveValue('env-gpt-4'));

    await user.click(screen.getByTestId(`provider-activate-${CRED.id}`));

    await waitFor(() => expect(screen.getByTestId(`provider-row-${CRED.id}`)).toHaveTextContent('In use'));
    await waitFor(() => expect(screen.getByText(/current model:/i)).toHaveTextContent('gpt-4o-mini'));
    await waitFor(() => expect(screen.getByTestId('model-selector')).toHaveValue('gpt-4o-mini'));
  });

  it('bypasses browser cache when reading runtime config so provider switches reflect fresh backend state (REGRESSION)', async () => {
    let activeCredentialId: string | null = null;

    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, opts?: RequestInit) => {
        const method = opts?.method?.toUpperCase() ?? 'GET';
        const envConfig = {
          provider: 'xiaomimimo',
          model: 'env-gpt-4',
          baseUrl: 'https://token-plan-ams.xiaomimimo.com/v1',
          contextWindowSize: 32000,
          maxToolAttempts: 8,
          source: 'env',
        };
        const dbConfig = {
          provider: 'openai',
          model: 'gpt-4o-mini',
          baseUrl: 'https://api.openai.com/v1',
          contextWindowSize: 32000,
          maxToolAttempts: 8,
          source: 'db',
        };

        if (method === 'GET' && url === '/api/credentials') {
          return Promise.resolve(new Response(JSON.stringify([CRED]), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }

        if (method === 'GET' && url === '/api/credentials/active') {
          return Promise.resolve(new Response(JSON.stringify({ credentialId: activeCredentialId }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }

        if (method === 'GET' && url === '/api/credentials/settings/context-window') {
          return Promise.resolve(new Response(JSON.stringify({ size: 32000 }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }

        if (method === 'GET' && url === '/api/credentials/settings/generation') {
          return Promise.resolve(new Response(JSON.stringify({ temperature: 0.7, maxTokens: 4096 }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }

        if (method === 'GET' && url === '/api/credentials/settings/tool-timeouts') {
          return Promise.resolve(new Response(JSON.stringify({
            webSearchTimeoutMs: 120000,
            providerLocalTimeoutMs: 3000,
            providerRemoteTimeoutMs: 15000,
          }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }

        if (method === 'GET' && url === '/api/llm/active/models') {
          const models = activeCredentialId ? ['gpt-4o-mini'] : ['env-gpt-4', 'env-gpt-4-mini'];
          return Promise.resolve(new Response(JSON.stringify({ models }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }

        if (method === 'GET' && url === '/api/llm/config') {
          const freshConfig = activeCredentialId ? dbConfig : envConfig;
          const cachedConfig = dbConfig;
          const body = opts?.cache === 'no-store' ? freshConfig : cachedConfig;
          return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }

        if (method === 'PUT' && url === `/api/credentials/active/${CRED.id}`) {
          activeCredentialId = CRED.id;
          return Promise.resolve(new Response(null, { status: 204 }));
        }

        if (method === 'DELETE' && url === '/api/credentials/active') {
          activeCredentialId = null;
          return Promise.resolve(new Response(null, { status: 204 }));
        }

        return Promise.resolve(new Response(null, { status: 404 }));
      }),
    );

    const user = userEvent.setup();
    render(<LLMPanel />);

    await waitFor(() => expect(screen.getByTestId('model-selector')).toHaveValue('env-gpt-4'));

    await user.click(screen.getByTestId(`provider-activate-${CRED.id}`));
    await waitFor(() => expect(screen.getByTestId('model-selector')).toHaveValue('gpt-4o-mini'));

    // The server default row stays visible (as an available, not in-use option) once a saved provider is in use.
    expect(screen.getByTestId('provider-row-env')).toHaveTextContent('Available');
    expect(screen.getByTestId('provider-use-env')).toHaveTextContent('Use server default');
  });

  it('hides the env row while a saved provider is in use and the env provider is unknown (REGRESSION)', async () => {
    let activeCredentialId: string | null = CRED.id;

    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, opts?: RequestInit) => {
        const method = opts?.method?.toUpperCase() ?? 'GET';

        if (method === 'GET' && url === '/api/credentials') {
          return Promise.resolve(new Response(JSON.stringify([CRED]), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }

        if (method === 'GET' && url === '/api/credentials/active') {
          return Promise.resolve(new Response(JSON.stringify({ credentialId: activeCredentialId }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }

        if (method === 'GET' && url === '/api/credentials/settings/context-window') {
          return Promise.resolve(new Response(JSON.stringify({ size: 32000 }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }

        if (method === 'GET' && url === '/api/credentials/settings/generation') {
          return Promise.resolve(new Response(JSON.stringify({ temperature: 0.7, maxTokens: 4096 }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }

        if (method === 'GET' && url === '/api/credentials/settings/tool-timeouts') {
          return Promise.resolve(new Response(JSON.stringify({
            webSearchTimeoutMs: 120000,
            providerLocalTimeoutMs: 3000,
            providerRemoteTimeoutMs: 15000,
          }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }

        if (method === 'GET' && url === '/api/llm/active/models') {
          const models = activeCredentialId ? ['gpt-4o-mini'] : ['env-gpt-4', 'env-gpt-4-mini'];
          return Promise.resolve(new Response(JSON.stringify({ models }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }

        if (method === 'GET' && url === '/api/llm/config') {
          const body = activeCredentialId
            ? {
                provider: 'openai',
                model: 'gpt-4o-mini',
                baseUrl: 'https://api.openai.com/v1',
                contextWindowSize: 32000,
                maxToolAttempts: 8,
                source: 'db',
              }
            : {
                provider: 'openai',
                model: 'env-gpt-4',
                baseUrl: 'https://api.openai.com/v1',
                contextWindowSize: 32000,
                maxToolAttempts: 8,
                source: 'env',
              };

          return Promise.resolve(new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }

        if (method === 'DELETE' && url === '/api/credentials/active') {
          activeCredentialId = null;
          return Promise.resolve(new Response(null, { status: 204 }));
        }

        return Promise.resolve(new Response(null, { status: 404 }));
      }),
    );

    render(<LLMPanel />);

    await waitFor(() => expect(screen.getByTestId('model-selector')).toHaveValue('gpt-4o-mini'));
    expect(screen.queryByTestId('provider-row-env')).not.toBeInTheDocument();
  });

  it('logs a non-fatal error when backend config refresh fails after activation', async () => {
    let llmConfigReads = 0;
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, opts?: RequestInit) => {
        const method = opts?.method?.toUpperCase() ?? 'GET';

        if (method === 'GET' && url === '/api/credentials') {
          return Promise.resolve(new Response(JSON.stringify([CRED]), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }

        if (method === 'GET' && url === '/api/credentials/active') {
          return Promise.resolve(new Response(JSON.stringify({ credentialId: null }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }

        if (method === 'GET' && url === '/api/credentials/settings/context-window') {
          return Promise.resolve(new Response(JSON.stringify({ size: 32000 }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }

        if (method === 'GET' && url === '/api/credentials/settings/tool-timeouts') {
          return Promise.resolve(new Response(JSON.stringify({
            webSearchTimeoutMs: 120000,
            providerLocalTimeoutMs: 3000,
            providerRemoteTimeoutMs: 15000,
          }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }

        if (method === 'GET' && url === '/api/llm/config') {
          llmConfigReads += 1;
          if (llmConfigReads === 1) {
            return Promise.resolve(new Response(JSON.stringify({
              provider: 'openai',
              model: 'gpt-4o-mini',
              baseUrl: 'https://api.openai.com/v1',
              contextWindowSize: 32000,
              maxToolAttempts: 8,
              source: 'db',
            }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
          }

          return Promise.resolve(new Response('refresh failed', { status: 500 }));
        }

        if (method === 'PUT' && url === `/api/credentials/active/${CRED.id}`) {
          return Promise.resolve(new Response(null, { status: 204 }));
        }

        return Promise.resolve(new Response(null, { status: 404 }));
      }),
    );

    const user = userEvent.setup();
    render(<LLMPanel />);

    await waitFor(() => screen.getByTestId(`provider-activate-${CRED.id}`));
    await user.click(screen.getByTestId(`provider-activate-${CRED.id}`));

    await waitFor(() => expect(screen.getByText('In use')).toBeInTheDocument());
    expect(consoleError).toHaveBeenCalledWith(
      '[LLMPanel] Failed to refresh backend config',
      expect.any(Error),
    );
  });

  it('clicking delete removes the credential row', async () => {
    const map = {
      ...defaultMap({ credentials: [CRED] }),
      [`DELETE /api/credentials/${CRED.id}`]: 204 as const,
    };
    mockFetch(map);
    const user = userEvent.setup();
    render(<LLMPanel />);
    await waitFor(() => screen.getByTestId(`provider-remove-${CRED.id}`));
    await user.click(screen.getByTestId(`provider-remove-${CRED.id}`));
    await waitFor(() =>
      expect(screen.queryByTestId(`provider-row-${CRED.id}`)).not.toBeInTheDocument(),
    );
  });

  it('REGRESSION: removing the active credential restores the last env runtime when the first refresh is stale', async () => {
    let activeCredentialId: string | null = null;
    let staleEnvRefreshPending = false;

    vi.stubGlobal(
      'fetch',
      vi.fn((url: string, opts?: RequestInit) => {
        const method = opts?.method?.toUpperCase() ?? 'GET';

        if (method === 'GET' && url === '/api/credentials') {
          return Promise.resolve(new Response(JSON.stringify([CRED]), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }

        if (method === 'GET' && url === '/api/credentials/active') {
          return Promise.resolve(new Response(JSON.stringify({ credentialId: activeCredentialId }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }

        if (method === 'GET' && url === '/api/credentials/settings/context-window') {
          return Promise.resolve(new Response(JSON.stringify({ size: 32000 }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }

        if (method === 'GET' && url === '/api/credentials/settings/generation') {
          return Promise.resolve(new Response(JSON.stringify({ temperature: 0.7, maxTokens: 4096 }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }

        if (method === 'GET' && url === '/api/credentials/settings/tool-timeouts') {
          return Promise.resolve(new Response(JSON.stringify({
            webSearchTimeoutMs: 120000,
            providerLocalTimeoutMs: 3000,
            providerRemoteTimeoutMs: 15000,
          }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }

        if (method === 'GET' && url === '/api/llm/active/models') {
          const models = activeCredentialId ? ['gpt-4o-mini'] : ['env-gpt-4', 'env-gpt-4-mini'];
          return Promise.resolve(new Response(JSON.stringify({ models }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }

        if (method === 'GET' && url === '/api/llm/config') {
          const envConfig = {
            provider: 'xiaomimimo',
            model: 'env-gpt-4',
            baseUrl: 'https://token-plan-ams.xiaomimimo.com/v1',
            contextWindowSize: 32000,
            maxToolAttempts: 8,
            source: 'env',
          };
          const dbConfig = {
            provider: 'openai',
            model: 'gpt-4o-mini',
            baseUrl: 'https://api.openai.com/v1',
            contextWindowSize: 32000,
            maxToolAttempts: 8,
            source: 'db',
          };

          if (activeCredentialId) {
            return Promise.resolve(new Response(JSON.stringify(dbConfig), { status: 200, headers: { 'Content-Type': 'application/json' } }));
          }

          if (staleEnvRefreshPending) {
            staleEnvRefreshPending = false;
            return Promise.resolve(new Response(JSON.stringify(dbConfig), { status: 200, headers: { 'Content-Type': 'application/json' } }));
          }

          return Promise.resolve(new Response(JSON.stringify(envConfig), { status: 200, headers: { 'Content-Type': 'application/json' } }));
        }

        if (method === 'PUT' && url === `/api/credentials/active/${CRED.id}`) {
          activeCredentialId = CRED.id;
          return Promise.resolve(new Response(null, { status: 204 }));
        }

        if (method === 'DELETE' && url === `/api/credentials/${CRED.id}`) {
          activeCredentialId = null;
          staleEnvRefreshPending = true;
          return Promise.resolve(new Response(null, { status: 204 }));
        }

        return Promise.resolve(new Response(null, { status: 404 }));
      }),
    );

    const user = userEvent.setup();
    render(<LLMPanel />);

    await waitFor(() => expect(screen.getByTestId('model-selector')).toHaveValue('env-gpt-4'));

    await user.click(screen.getByTestId(`provider-activate-${CRED.id}`));
    await waitFor(() => expect(screen.getByTestId('model-selector')).toHaveValue('gpt-4o-mini'));

    await user.click(screen.getByTestId(`provider-remove-${CRED.id}`));
    await user.click(screen.getByRole('button', { name: 'Yes' }));

    await waitFor(() => expect(screen.queryByTestId(`provider-row-${CRED.id}`)).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByText(/current model:/i)).toHaveTextContent('env-gpt-4'));
    await waitFor(() => expect(screen.getByTestId('model-selector')).toHaveValue('env-gpt-4'));
  });

  it('context window slider is rendered with correct initial value', async () => {
    mockFetch(defaultMap({ contextWindow: 64000 }));
    render(<LLMPanel />);
    await waitFor(() =>
      expect(screen.getByTestId('context-window-slider')).toBeInTheDocument(),
    );
    const slider = screen.getByTestId('context-window-slider') as HTMLInputElement;
    expect(slider.value).toBe('64000');
    expect(screen.getByTestId('context-window-value')).toHaveTextContent('64k');
  });

  it('context window badge updates on slider change', async () => {
    const map = {
      ...defaultMap(),
      'PUT /api/credentials/settings/context-window': 204 as const,
    };
    mockFetch(map);
    render(<LLMPanel />);
    await waitFor(() => screen.getByTestId('context-window-slider'));
    const slider = screen.getByTestId('context-window-slider') as HTMLInputElement;
    slider.value = '128000';
    fireEvent.input(slider);
    fireEvent.mouseUp(slider);
    await waitFor(() =>
      expect(screen.getByTestId('context-window-value')).toHaveTextContent('128k'),
    );
  });

  it('max tool attempts badge updates on slider change', async () => {
    const map = {
      ...defaultMap(),
      'PUT /api/credentials/settings/max-tool-attempts': 204 as const,
    };
    mockFetch(map);
    render(<LLMPanel />);
    await waitFor(() => screen.getByTestId('max-tool-attempts-slider'));
    const slider = screen.getByTestId('max-tool-attempts-slider') as HTMLInputElement;
    slider.value = '25';
    fireEvent.input(slider);
    fireEvent.mouseUp(slider);
    await waitFor(() =>
      expect(screen.getByTestId('max-tool-attempts-value')).toHaveTextContent('25'),
    );
  });

  it('persists max tool attempts on slider input and shows save feedback', async () => {
    const map = {
      ...defaultMap(),
      'PUT /api/credentials/settings/max-tool-attempts': 204 as const,
    };
    mockFetch(map);
    render(<LLMPanel />);
    await waitFor(() => screen.getByTestId('max-tool-attempts-slider'));
    const slider = screen.getByTestId('max-tool-attempts-slider') as HTMLInputElement;

    fireEvent.input(slider, { target: { value: '25' } });

    await waitFor(() => expect(getRequestBody<{ size: number }>(
      'PUT',
      '/api/credentials/settings/max-tool-attempts',
    ).size).toBe(25));
    await waitFor(() =>
      expect(screen.getByTestId('max-tool-attempts-save-status')).toHaveTextContent('Saved'),
    );
  });

  it('uses 30 as the local max tool attempts fallback when backend omits the setting', async () => {
    const map = defaultMap();
    const config = map['GET /api/llm/config'];
    if (typeof config !== 'object' || config === null || Array.isArray(config)) {
      throw new Error('Expected object LLM config fixture');
    }
    delete (config as { maxToolAttempts?: number }).maxToolAttempts;
    mockFetch(map);

    render(<LLMPanel />);

    await waitFor(() =>
      expect(screen.getByTestId('max-tool-attempts-value')).toHaveTextContent('30'),
    );
  });

  it('renders tool timeout controls with backend values', async () => {
    mockFetch(defaultMap({
      webSearchTimeoutMs: 180000,
      providerLocalTimeoutMs: 5000,
      providerRemoteTimeoutMs: 45000,
      providerMaxConcurrentStreams: 4,
    }));
    render(<LLMPanel />);

    await waitFor(() => expect(screen.getByTestId('provider-max-streams-slider')).toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('web-search-timeout-slider')).toBeInTheDocument());

    expect(screen.getByTestId('provider-max-streams-value')).toHaveTextContent('4');
    expect((screen.getByTestId('web-search-timeout-slider') as HTMLInputElement).value).toBe('180000');
    expect((screen.getByTestId('provider-local-timeout-slider') as HTMLInputElement).value).toBe('5000');
    expect((screen.getByTestId('provider-remote-timeout-slider') as HTMLInputElement).value).toBe('45000');
    expect(
      screen.getByTestId('provider-max-streams-slider').compareDocumentPosition(screen.getByTestId('web-search-timeout-slider')) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
  });

  it('updates web search timeout badge on slider change', async () => {
    const map = {
      ...defaultMap(),
      'PUT /api/credentials/settings/tool-timeouts': 204 as const,
    };
    mockFetch(map);
    render(<LLMPanel />);

    await waitFor(() => screen.getByTestId('web-search-timeout-slider'));
    fireEvent.change(screen.getByTestId('web-search-timeout-slider'), { target: { value: '180000' } });

    await waitFor(() => expect(screen.getByTestId('web-search-timeout-value')).toHaveTextContent('180s'));
  });

  it('does not persist tool timeout slider until release', async () => {
    const map = {
      ...defaultMap(),
      'PUT /api/credentials/settings/tool-timeouts': 204 as const,
    };
    mockFetch(map);
    render(<LLMPanel />);

    await waitFor(() => screen.getByTestId('web-search-timeout-slider'));
    const slider = screen.getByTestId('web-search-timeout-slider');
    const fetchMock = globalThis.fetch as ReturnType<typeof vi.fn>;

    fireEvent.change(slider, { target: { value: '180000' } });

    expect(screen.getByTestId('web-search-timeout-value')).toHaveTextContent('180s');
    expect(
      fetchMock.mock.calls.some(([url, opts]) => url === '/api/credentials/settings/tool-timeouts' && (opts as RequestInit | undefined)?.method === 'PUT'),
    ).toBe(false);

    fireEvent.mouseUp(slider);

    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(([url, opts]) => url === '/api/credentials/settings/tool-timeouts' && (opts as RequestInit | undefined)?.method === 'PUT'),
      ).toBe(true),
    );
  });

  it('shows an error and restores the previous timeout when save fails', async () => {
    mockFetch(defaultMap());
    render(<LLMPanel />);

    await waitFor(() => screen.getByTestId('web-search-timeout-slider'));
    const slider = screen.getByTestId('web-search-timeout-slider');

    fireEvent.change(slider, { target: { value: '180000' } });
    fireEvent.mouseUp(slider);

    await waitFor(() => expect(screen.getByText(/failed to update tool timeout/i)).toBeInTheDocument());
    expect(screen.getByTestId('web-search-timeout-value')).toHaveTextContent('120s');
    expect((screen.getByTestId('web-search-timeout-slider') as HTMLInputElement).value).toBe('120000');
  });

  it('shows error banner when initial load fails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.resolve(new Response('Server error', { status: 500 }))),
    );
    render(<LLMPanel />);
    await waitFor(() =>
      expect(screen.getByText(/500: Server error/i)).toBeInTheDocument(),
    );
  });

  it('keeps provider test disabled when API key contains only whitespace (REGRESSION)', async () => {
    mockFetch(defaultMap());
    const user = userEvent.setup();
    render(<LLMPanel />);

    await waitFor(() => screen.getByTestId('add-provider-btn'));
    await user.click(screen.getByTestId('add-provider-btn'));

    fireEvent.change(screen.getByTestId('add-provider-apikey'), { target: { value: '   ' } });

    expect(screen.getByTestId('add-provider-test')).toBeDisabled();
  });

  it('omits a whitespace-only API key from the create payload (REGRESSION)', async () => {
    const map = {
      ...defaultMap(),
      'POST /api/credentials': { ...CRED, id: 'c-space-api-key' },
    };
    mockFetch(map);
    const user = userEvent.setup();
    render(<LLMPanel />);

    await waitFor(() => screen.getByTestId('add-provider-btn'));
    await user.click(screen.getByTestId('add-provider-btn'));
    await user.click(screen.getByRole('button', { name: 'Ollama' }));
    fireEvent.change(screen.getByTestId('add-provider-apikey'), { target: { value: '   ' } });
    await user.click(screen.getByTestId('add-provider-submit'));

    await waitFor(() => expect(screen.getByTestId('provider-row-c-space-api-key')).toBeInTheDocument());
    expect(getRequestBody<{ apiKey?: string }>('POST', '/api/credentials').apiKey).toBeUndefined();
  });

  it('omits a whitespace-only baseUrl from the create payload (REGRESSION)', async () => {
    const map = {
      ...defaultMap(),
      'POST /api/credentials': { ...CRED, id: 'c-space-base-url' },
    };
    mockFetch(map);
    const user = userEvent.setup();
    render(<LLMPanel />);

    await waitFor(() => screen.getByTestId('add-provider-btn'));
    await user.click(screen.getByTestId('add-provider-btn'));
    fireEvent.change(screen.getByRole('textbox', { name: /base url/i }), { target: { value: '   ' } });
    await user.type(screen.getByTestId('add-provider-apikey'), 'sk-test');
    await user.click(screen.getByTestId('add-provider-submit'));

    await waitFor(() => expect(screen.getByTestId('provider-row-c-space-base-url')).toBeInTheDocument());
    expect(getRequestBody<{ baseUrl?: string }>('POST', '/api/credentials').baseUrl).toBeUndefined();
  });

  it('omits a whitespace-only model from the create payload (REGRESSION)', async () => {
    const map = {
      ...defaultMap(),
      'POST /api/credentials': { ...CRED, id: 'c-space-model' },
    };
    mockFetch(map);
    const user = userEvent.setup();
    render(<LLMPanel />);

    await waitFor(() => screen.getByTestId('add-provider-btn'));
    await user.click(screen.getByTestId('add-provider-btn'));
    fireEvent.change(screen.getByTestId('add-provider-model'), { target: { value: '   ' } });
    await user.type(screen.getByTestId('add-provider-apikey'), 'sk-test');
    await user.click(screen.getByTestId('add-provider-submit'));

    await waitFor(() => expect(screen.getByTestId('provider-row-c-space-model')).toBeInTheDocument());
    expect(getRequestBody<{ model?: string }>('POST', '/api/credentials').model).toBeUndefined();
  });

  it('falls back to the provider label when name contains only whitespace (REGRESSION)', async () => {
    const map = {
      ...defaultMap(),
      'POST /api/credentials': { ...CRED, id: 'c-space-name' },
    };
    mockFetch(map);
    const user = userEvent.setup();
    render(<LLMPanel />);

    await waitFor(() => screen.getByTestId('add-provider-btn'));
    await user.click(screen.getByTestId('add-provider-btn'));
    fireEvent.change(screen.getByRole('textbox', { name: /name/i }), { target: { value: '   ' } });
    await user.type(screen.getByTestId('add-provider-apikey'), 'sk-test');
    await user.click(screen.getByTestId('add-provider-submit'));

    await waitFor(() => expect(screen.getByTestId('provider-row-c-space-name')).toBeInTheDocument());
    expect(getRequestBody<{ name: string }>('POST', '/api/credentials').name).toBe('OpenAI');
  });
  it('keeps the context window slider disabled until the saved value loads', async () => {
    mockFetch(defaultMap({ contextWindow: 64000 }));
    const baseFetch = globalThis.fetch;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo, opts?: RequestInit) => {
      const url = typeof input === 'string' ? input : input.url;
      if (url.includes('/credentials/settings/context-window') && (opts?.method ?? 'GET') === 'GET') await gate;
      return baseFetch(input, opts);
    }));
    render(<LLMPanel />);

    const slider = await screen.findByLabelText('Context window');
    expect(slider).toBeDisabled();
    release();
    await waitFor(() => expect(slider).toBeEnabled());
    expect(screen.getByTestId('context-window-value')).toHaveTextContent('64k');
  });

  it('saves LLM request timeout in seconds as a backend millisecond setting', async () => {
    mockFetch({ ...defaultMap(), 'PUT /api/credentials/settings/tool-timeouts': 204 as const });
    render(<LLMPanel />);
    const input = await screen.findByLabelText('LLM request timeout (seconds)');
    expect(input).toHaveValue(120);
    fireEvent.change(input, { target: { value: '600' } });
    fireEvent.blur(input);
    await waitFor(() => expect(globalThis.fetch).toHaveBeenCalledWith(
      '/api/credentials/settings/tool-timeouts',
      expect.objectContaining({ method: 'PUT', body: JSON.stringify({ providerRequestTimeoutMs: 600000 }) }),
    ));
  });

  it('restores the saved LLM request timeout and reports failed persistence', async () => {
    mockFetch(defaultMap());
    render(<LLMPanel />);
    const input = await screen.findByLabelText('LLM request timeout (seconds)');
    fireEvent.change(input, { target: { value: '600' } });
    fireEvent.blur(input);
    await screen.findByText(/failed to update tool timeout/i);
    expect(input).toHaveValue(120);
  });


  describe('server truth and activation clarity', () => {
    it('shows the effective provider status line from GET /api/llm/config', async () => {
      mockFetch(defaultMap({ credentials: [CRED], activeId: CRED.id, llmProvider: 'openai', llmModel: 'gpt-4o-mini' }));
      render(<LLMPanel />);
      await waitFor(() => expect(screen.getByTestId('provider-in-use-line')).toHaveTextContent('In use now: OpenAI · gpt-4o-mini · saved provider'));
      expect(screen.queryByTestId('provider-not-in-use-banner')).not.toBeInTheDocument();
      expect(screen.getByTestId(`provider-badge-in-use-${CRED.id}`)).toHaveTextContent('In use');
    });

    it('warns and marks the card "Selected but not in use" when the server still uses the environment provider', async () => {
      mockFetch(defaultMap({
        credentials: [CRED], activeId: CRED.id, llmSource: 'env', llmProvider: 'anthropic', llmModel: 'claude-haiku-5-5',
      }));
      render(<LLMPanel />);
      const banner = await screen.findByTestId('provider-not-in-use-banner');
      expect(banner).toHaveTextContent('My OpenAI is selected but not in use');
      expect(banner).toHaveTextContent('Anthropic (Claude) · claude-haiku-5-5');
      expect(screen.getByTestId('provider-in-use-line')).toHaveTextContent('server environment');
      expect(screen.getByTestId(`provider-badge-not-in-use-${CRED.id}`)).toHaveTextContent('Selected but not in use');
      expect(screen.queryByTestId(`provider-badge-in-use-${CRED.id}`)).not.toBeInTheDocument();
      expect(screen.getByTestId('provider-badge-in-use-env')).toBeInTheDocument();
      expect(screen.getByTestId(`provider-use-${CRED.id}`)).toHaveTextContent('Use this provider');
    });

    it('re-fetches the effective config after activation and moves the In use badge', async () => {
      mockFetchSwitchingOnActivate({
        ...defaultMap({ credentials: [CRED], activeId: null, llmSource: 'env', llmProvider: 'anthropic', llmModel: 'claude-haiku-5-5' }),
        [`PUT /api/credentials/active/${CRED.id}`]: 204 as const,
      }, {
        provider: 'openai', model: 'gpt-4o-mini', baseUrl: '', contextWindowSize: 32000, maxToolAttempts: 30, source: 'db',
      });
      const user = userEvent.setup();
      render(<LLMPanel />);
      await waitFor(() => expect(screen.getByTestId('provider-badge-in-use-env')).toBeInTheDocument());
      await user.click(await screen.findByTestId(`provider-use-${CRED.id}`));
      await waitFor(() => expect(screen.getByTestId(`provider-badge-in-use-${CRED.id}`)).toBeInTheDocument());
      expect(screen.queryByTestId('provider-badge-in-use-env')).not.toBeInTheDocument();
      expect(screen.getByTestId('provider-in-use-line')).toHaveTextContent('In use now: OpenAI · gpt-4o-mini · saved provider');
    });

    it('keeps the server default row visible with plain-language copy when the env provider is known', async () => {
      mockFetch(defaultMap({ credentials: [CRED], activeId: CRED.id, llmSource: 'env' }));
      render(<LLMPanel />);
      const row = await screen.findByTestId('provider-row-env');
      expect(row).toHaveTextContent('Server default (from environment)');
      expect(row).toHaveTextContent('Used when none of your own providers is selected');
      expect(screen.getByTestId('provider-badge-in-use-env')).toBeInTheDocument();
    });

    it('does not offer the test-only mock fallback next to an active saved provider', async () => {
      mockFetch(defaultMap({ credentials: [CRED], activeId: CRED.id, llmProvider: 'mock' }));
      render(<LLMPanel />);
      await screen.findByTestId(`provider-row-${CRED.id}`);
      expect(screen.queryByTestId('provider-row-env')).not.toBeInTheDocument();
      expect(screen.queryByTestId('provider-env-mock')).not.toBeInTheDocument();
    });

    it('"Save only" saves without activating, "Save and use" saves then activates', async () => {
      const created: Credential = { ...CRED, id: 'c-new', name: 'OpenAI' };
      mockFetch({
        ...defaultMap(),
        'POST /api/credentials': created,
        'PUT /api/credentials/active/c-new': 204 as const,
      });
      const putCalls = () => (global.fetch as ReturnType<typeof vi.fn>).mock.calls
        .filter(([url, opts]) => String(url).startsWith('/api/credentials/active/') && (opts as RequestInit | undefined)?.method === 'PUT');
      const user = userEvent.setup();
      render(<LLMPanel />);

      await user.click(await screen.findByTestId('add-provider-btn'));
      await user.type(screen.getByTestId('add-provider-apikey'), 'sk-test');
      await user.click(screen.getByTestId('add-provider-submit'));
      await screen.findByTestId('provider-row-c-new');
      expect(putCalls()).toHaveLength(0);

      await user.click(screen.getByTestId('add-provider-btn'));
      await user.type(screen.getByTestId('add-provider-apikey'), 'sk-test');
      await user.click(screen.getByTestId('add-provider-submit-use'));
      await waitFor(() => expect(putCalls()).toHaveLength(1));
    });

    it('filters non-chat models by default and reveals them with "Show all models"', async () => {
      mockFetch({
        ...defaultMap({ credentials: [CRED], activeId: CRED.id }),
        'GET /api/llm/active/models': { models: ['gpt-6.3', 'gpt-image-1', 'gpt-realtime-1.5', 'whisper-1', 'gpt-5'] },
      });
      const user = userEvent.setup();
      render(<LLMPanel />);
      await waitFor(() => expect(screen.getByTestId('model-show-all')).toBeInTheDocument());
      expect(screen.getByTestId('model-source-provider')).toHaveTextContent('Models from: OpenAI');
      await waitFor(() => expect(screen.getByTestId('model-show-all').closest('label')).toHaveTextContent('3 hidden'));

      const open = () => user.click(within(screen.getByTestId('model-selector').parentElement!).getByLabelText('Toggle options'));
      await open();
      const options = () => within(screen.getByRole('listbox')).getAllByRole('option').map((o) => o.textContent);
      expect(options()).toEqual(['gpt-6.3', 'gpt-5']);

      await user.click(screen.getByTestId('model-show-all'));
      if (!screen.queryByRole('listbox')) await open();
      expect(options()).toEqual(['gpt-6.3', 'gpt-image-1', 'gpt-realtime-1.5', 'whisper-1', 'gpt-5']);
    });
  });

  describe('fluent provider settings (T-20261212-19)', () => {
    const ENV = { provider: 'openai', model: 'env-gpt-4', baseUrl: 'https://api.openai.com/v1', available: true };
    const CHECKS_OK = {
      keyValid: { ok: true }, modelAvailable: { ok: true }, chat: { ok: true }, toolCalling: { ok: true },
    };

    it('always shows the server default row from GET /api/llm/env-default, even right after load with a saved provider in use', async () => {
      mockFetch({ ...defaultMap({ credentials: [CRED], activeId: CRED.id, envDefault: ENV }) });
      render(<LLMPanel />);
      const row = await screen.findByTestId('provider-row-env');
      expect(row).toHaveTextContent('Server default (from environment)');
      expect(row).toHaveTextContent('env-gpt-4');
      expect(screen.getByTestId('provider-badge-available-env')).toHaveTextContent('Available');
      expect(screen.queryByTestId('provider-badge-in-use-env')).not.toBeInTheDocument();
    });

    it('shows the In use badge on the server default row when the environment provider is effective', async () => {
      mockFetch({ ...defaultMap({ credentials: [CRED], activeId: null, llmSource: 'env', envDefault: ENV }) });
      render(<LLMPanel />);
      await screen.findByTestId('provider-row-env');
      expect(screen.getByTestId('provider-badge-in-use-env')).toBeInTheDocument();
    });

    it('hides the server default row when the env provider is not usable (no key/model)', async () => {
      mockFetch({ ...defaultMap({ credentials: [CRED], activeId: CRED.id, envDefault: { ...ENV, available: false } }) });
      render(<LLMPanel />);
      await screen.findByTestId(`provider-row-${CRED.id}`);
      expect(screen.queryByTestId('provider-row-env')).not.toBeInTheDocument();
    });

    it('does not show the test provider notice while a saved provider is in use', async () => {
      mockFetch({ ...defaultMap({ credentials: [CRED], activeId: CRED.id, envDefault: { provider: 'mock', model: '', baseUrl: '', available: true } }) });
      render(<LLMPanel />);
      await screen.findByTestId(`provider-row-${CRED.id}`);
      expect(screen.queryByTestId('provider-env-mock')).not.toBeInTheDocument();
      expect(screen.queryByTestId('provider-row-env')).not.toBeInTheDocument();
      expect(screen.queryByTestId('provider-activate-env')).not.toBeInTheDocument();
    });

    it('asks for a provider (never a selectable test row) while none is in use', async () => {
      mockFetch({ ...defaultMap({ credentials: [], activeId: null, llmSource: 'env', llmProvider: 'mock', envDefault: { provider: 'mock', model: '', baseUrl: '', available: true } }) });
      render(<LLMPanel />);
      expect(await screen.findByTestId('provider-env-mock')).toHaveTextContent(/No AI provider is in use yet/);
      expect(screen.queryByTestId('provider-row-env')).not.toBeInTheDocument();
      expect(screen.queryByTestId('provider-activate-env')).not.toBeInTheDocument();
    });

    it('labels the model list with the provider the backend really listed, and describes the effective provider when the selection is not in use', async () => {
      mockFetch({
        ...defaultMap({ credentials: [CRED], activeId: CRED.id, llmSource: 'env', llmProvider: 'anthropic', llmModel: 'claude-haiku-5-5' }),
        'GET /api/llm/active/models': { models: ['claude-haiku-5-5'], provider: 'anthropic', source: 'env' },
      });
      render(<LLMPanel />);
      await waitFor(() => expect(screen.getByTestId('model-source-provider')).toHaveTextContent('Models from: Anthropic (Claude)'));
      await waitFor(() => expect(screen.getByTestId('model-selector')).toHaveValue('claude-haiku-5-5'));
    });

    it('add-form test shows the four-line checklist with the provider error on failure', async () => {
      mockFetch({
        ...defaultMap(),
        'POST /api/credentials/test': {
          ok: false,
          latencyMs: 12,
          error: 'tools are not supported',
          checks: { ...CHECKS_OK, toolCalling: { ok: false, error: 'tools are not supported' } },
        },
      });
      const user = userEvent.setup();
      render(<LLMPanel />);
      await user.click(await screen.findByTestId('add-provider-btn'));
      await user.type(screen.getByTestId('add-provider-apikey'), 'sk-test');
      await user.click(screen.getByTestId('add-provider-test'));

      await waitFor(() => expect(screen.getByTestId('add-provider-check-toolCalling')).toHaveAttribute('data-status', 'failed'));
      expect(screen.getByTestId('add-provider-check-toolCalling')).toHaveTextContent('tools are not supported');
      expect(screen.getByTestId('add-provider-check-keyValid')).toHaveAttribute('data-status', 'ok');
      expect(screen.getByTestId('add-provider-check-modelAvailable')).toHaveAttribute('data-status', 'ok');
      expect(screen.getByTestId('add-provider-check-chat')).toHaveAttribute('data-status', 'ok');
      expect(screen.getByTestId('add-provider-test')).toHaveTextContent('Failed');
    });

    it('focuses the API key field when the add form opens and closes it on Escape', async () => {
      mockFetch(defaultMap());
      const user = userEvent.setup();
      render(<LLMPanel />);
      await user.click(await screen.findByTestId('add-provider-btn'));
      expect(screen.getByTestId('add-provider-apikey')).toHaveFocus();
      await user.keyboard('{Escape}');
      expect(screen.queryByTestId('add-provider-form')).not.toBeInTheDocument();
    });

    it('saves a per-card default model for a provider that is not in use and toasts', async () => {
      const other: Credential = { ...CRED, id: 'c2', name: 'Second', model: 'gpt-4o-mini' };
      mockFetch({
        ...defaultMap({ credentials: [CRED, other], activeId: CRED.id }),
        'GET /api/credentials/c2/models': { models: ['gpt-6.3', 'gpt-image-1', 'gpt-4o-mini'] },
        'GET /api/credentials/c1/models': { models: ['gpt-4o-mini'] },
        'PATCH /api/credentials/c2/model': { ...other, model: 'gpt-6.3' },
      });
      const user = userEvent.setup();
      render(<LLMPanel />);

      const input = await screen.findByTestId('provider-model-select-c2');
      await waitFor(() => expect(screen.getByTestId('provider-model-show-all-c2').closest('label')).toHaveTextContent('1 hidden'));
      await user.clear(input);
      await user.type(input, 'gpt-6.3');
      await user.click(screen.getByTestId('provider-model-save-c2'));

      await waitFor(() => expect(getRequestBody<{ model: string }>('PATCH', '/api/credentials/c2/model')).toEqual({ model: 'gpt-6.3' }));
      await waitFor(() => expect(screen.getByTestId('llm-panel-toast')).toHaveTextContent('Model set to gpt-6.3'));
      expect(screen.getByTestId('provider-row-c2')).toHaveTextContent('gpt-6.3');
    });

    it('rolls the per-card model back and shows an error toast when saving fails', async () => {
      mockFetch({
        ...defaultMap({ credentials: [CRED], activeId: CRED.id }),
        'GET /api/credentials/c1/models': { models: ['gpt-4o-mini', 'gpt-6.3'] },
        'PATCH /api/credentials/c1/model': new Response(JSON.stringify({ message: 'nope' }), {
          status: 500, headers: { 'Content-Type': 'application/json' },
        }),
      });
      const user = userEvent.setup();
      render(<LLMPanel />);
      const input = await screen.findByTestId('provider-model-select-c1');
      await user.clear(input);
      await user.type(input, 'gpt-6.3');
      await user.click(screen.getByTestId('provider-model-save-c1'));

      await waitFor(() => expect(screen.getByTestId('llm-panel-toast')).toHaveTextContent('Could not save model'));
      expect(within(screen.getByTestId('provider-row-c1')).getAllByText('gpt-4o-mini').length).toBeGreaterThan(0);
    });

    it('optimistically marks the provider in use on activation and rolls back with an error toast on failure', async () => {
      mockFetch({
        ...defaultMap({ credentials: [CRED], activeId: null, llmSource: 'env', llmProvider: 'anthropic', llmModel: 'claude-haiku-5-5' }),
        'PUT /api/credentials/active/c1': new Response(JSON.stringify({ message: 'boom' }), {
          status: 500, headers: { 'Content-Type': 'application/json' },
        }),
      });
      const user = userEvent.setup();
      render(<LLMPanel />);
      await user.click(await screen.findByTestId(`provider-use-${CRED.id}`));
      await waitFor(() => expect(screen.getByTestId('llm-panel-toast')).toHaveTextContent('Could not switch provider'));
      expect(screen.queryByTestId(`provider-badge-in-use-${CRED.id}`)).not.toBeInTheDocument();
    });

    it('toasts after a successful activation', async () => {
      mockFetchSwitchingOnActivate({
        ...defaultMap({ credentials: [CRED], activeId: null, llmSource: 'env', llmProvider: 'anthropic', llmModel: 'claude-haiku-5-5' }),
        [`PUT /api/credentials/active/${CRED.id}`]: 204 as const,
      }, { provider: 'openai', model: 'gpt-4o-mini', baseUrl: '', contextWindowSize: 32000, maxToolAttempts: 30, source: 'db' });
      const user = userEvent.setup();
      render(<LLMPanel />);
      await user.click(await screen.findByTestId(`provider-use-${CRED.id}`));
      await waitFor(() => expect(screen.getByTestId('llm-panel-toast')).toHaveTextContent('My OpenAI is now in use'));
    });

    it('shows loading skeletons instead of an empty layout while the panel loads', async () => {
      vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => undefined)));
      render(<LLMPanel mode="providers" />);
      expect(screen.getByTestId('provider-list-skeleton')).toBeInTheDocument();
      expect(screen.getByTestId('provider-in-use-skeleton')).toBeInTheDocument();
    });
  });
  describe('provider form and activation hardening (REGRESSION)', () => {
    const CRED_B: Credential = { ...CRED, id: 'c2', name: 'Second', provider: 'anthropic', model: 'claude' };

    /** Wraps the current fetch stub so selected `${METHOD} ${path}` keys can return custom (possibly delayed) responses. */
    function overrideFetch(overrides: Record<string, () => Promise<Response>>) {
      const base = global.fetch as unknown as (input: RequestInfo, init?: RequestInit) => Promise<Response>;
      vi.stubGlobal('fetch', vi.fn((input: RequestInfo, init?: RequestInit) => {
        const rawUrl = typeof input === 'string' ? input : input.url;
        const handler = overrides[`${init?.method?.toUpperCase() ?? 'GET'} ${new URL(rawUrl, window.location.origin).pathname}`];
        return handler ? handler() : base(input, init);
      }));
    }
    const postCount = () => (global.fetch as ReturnType<typeof vi.fn>).mock.calls
      .filter(([url, opts]) => url === '/api/credentials' && (opts as RequestInit | undefined)?.method === 'POST').length;
    const jsonResponse = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status, headers: { 'Content-Type': 'application/json' } });

    it('Save only does not POST a keyless credential for a provider that requires an API key', async () => {
      mockFetch({ ...defaultMap(), 'POST /api/credentials': { ...CRED, id: 'new' } });
      render(<LLMPanel mode="providers" />);
      fireEvent.click(await screen.findByTestId('add-provider-btn'));
      fireEvent.click(screen.getByTestId('add-provider-submit'));

      await screen.findByText(/API key is required/i);
      expect(postCount()).toBe(0);
    });

    it('treats the provider name as optional (no native required attribute)', async () => {
      mockFetch(defaultMap());
      render(<LLMPanel mode="providers" />);
      fireEvent.click(await screen.findByTestId('add-provider-btn'));
      expect(screen.getByPlaceholderText('e.g. My OpenAI Key')).not.toBeRequired();
    });

    it('creates one credential on double submit and disables both save buttons while saving', async () => {
      mockFetch(defaultMap());
      let release: (r: Response) => void = () => undefined;
      overrideFetch({ 'POST /api/credentials': () => new Promise<Response>((resolve) => { release = resolve; }) });
      render(<LLMPanel mode="providers" />);
      fireEvent.click(await screen.findByTestId('add-provider-btn'));
      fireEvent.change(screen.getByTestId('add-provider-apikey'), { target: { value: 'sk-test' } });
      const saveOnly = screen.getByTestId('add-provider-submit');
      fireEvent.click(saveOnly);
      fireEvent.click(saveOnly);

      await waitFor(() => expect(saveOnly).toBeDisabled());
      expect(screen.getByTestId('add-provider-submit-use')).toBeDisabled();
      expect(postCount()).toBe(1);
      release(jsonResponse({ ...CRED, id: 'new' }));
      await waitFor(() => expect(screen.queryByTestId('add-provider-form')).not.toBeInTheDocument());
      expect(postCount()).toBe(1);
    });

    it('Save and use names the new provider in the toast', async () => {
      mockFetch({
        ...defaultMap(),
        'POST /api/credentials': { ...CRED, id: 'fresh', name: 'Fresh Cred' },
        'PUT /api/credentials/active/fresh': 204,
      });
      render(<LLMPanel mode="providers" />);
      fireEvent.click(await screen.findByTestId('add-provider-btn'));
      fireEvent.change(screen.getByTestId('add-provider-apikey'), { target: { value: 'sk-test' } });
      fireEvent.click(screen.getByTestId('add-provider-submit-use'));

      await waitFor(() => expect(screen.getByTestId('llm-panel-toast')).toHaveTextContent('Fresh Cred is now in use'));
    });

    it('disables every activation control while one is in flight so a failed switch cannot roll back a newer one', async () => {
      mockFetch(defaultMap({ credentials: [CRED, CRED_B], activeId: null }));
      let release: (r: Response) => void = () => undefined;
      overrideFetch({ 'PUT /api/credentials/active/c1': () => new Promise<Response>((resolve) => { release = resolve; }) });
      render(<LLMPanel mode="providers" />);
      fireEvent.click(await screen.findByTestId('provider-activate-c1'));

      await waitFor(() => expect(screen.getByTestId('provider-activate-c2')).toBeDisabled());
      expect(screen.getByTestId('provider-activate-env')).toBeDisabled();
      fireEvent.click(screen.getByTestId('provider-activate-c2'));
      const puts = (global.fetch as ReturnType<typeof vi.fn>).mock.calls
        .filter(([url, opts]) => String(url).startsWith('/api/credentials/active/') && (opts as RequestInit | undefined)?.method === 'PUT');
      expect(puts).toHaveLength(1);

      release(jsonResponse({ message: 'boom' }, 500));
      await waitFor(() => expect(screen.getByTestId('provider-activate-c2')).not.toBeDisabled());
    });

    it('refetches /llm/active/models once per provider switch', async () => {
      const map = defaultMap({ credentials: [CRED, CRED_B], activeId: 'c1', llmProvider: 'openai', llmModel: 'gpt-4o-mini' });
      mockFetch({ ...map, 'GET /api/llm/active/models': { models: ['m1'], provider: 'openai' }, 'PUT /api/credentials/active/c2': 204 });
      const modelCalls = () => (global.fetch as ReturnType<typeof vi.fn>).mock.calls.filter(([url]) => url === '/api/llm/active/models').length;
      render(<LLMPanel />);
      await waitFor(() => expect(modelCalls()).toBe(1));
      overrideFetch({
        'GET /api/llm/config': () => Promise.resolve(jsonResponse({ provider: 'anthropic', model: 'claude', baseUrl: '', contextWindowSize: 32000, maxToolAttempts: 30, source: 'db' })),
      });
      fireEvent.click(screen.getByTestId('provider-activate-c2'));

      await waitFor(() => expect(screen.getByTestId('llm-panel-toast')).toHaveTextContent('Second is now in use'));
      // overrideFetch installed a fresh spy, so this counts only the calls caused by the switch.
      await waitFor(() => expect(modelCalls()).toBe(1));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(modelCalls()).toBe(1);
    });

    it('clears a stale error banner when the next activation starts', async () => {
      mockFetch(defaultMap({ credentials: [CRED], activeId: null }));
      let fail = true;
      overrideFetch({
        'PUT /api/credentials/active/c1': () => Promise.resolve(fail ? jsonResponse({ message: 'boom' }, 500) : new Response(null, { status: 204 })),
      });
      render(<LLMPanel mode="providers" />);
      fireEvent.click(await screen.findByTestId('provider-activate-c1'));
      await waitFor(() => expect(document.body).toHaveTextContent('boom'));
      fail = false;
      fireEvent.click(await screen.findByTestId('provider-activate-c1'));

      await waitFor(() => expect(screen.getByTestId('llm-panel-toast')).toHaveTextContent('is now in use'));
      expect(document.body).not.toHaveTextContent('boom');
    });
  });
});
