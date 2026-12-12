import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { Credential } from '@kalio/types';
import { ProviderCard } from './ProviderCard';

const fetchMock = vi.fn();

function makeCredential(overrides: Partial<Credential> = {}): Credential {
  return {
    id: 'cred-1',
    name: 'Primary Provider',
    provider: 'custom',
    baseUrl: 'http://localhost:11434',
    model: 'gpt-4.1',
    createdAt: 1,
    ...overrides,
  };
}

describe('ProviderCard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(globalThis, 'fetch', {
      value: fetchMock,
      configurable: true,
      writable: true,
    });
  });

  it('renders provider details and calls onActivate from the header control', () => {
    const onActivate = vi.fn();

    render(
      <ProviderCard
        credential={makeCredential()}
        isActive={true}
        isSyncing={false}
        onActivate={onActivate}
        onRemove={() => undefined}
      />,
    );

    expect(screen.getByText('In use')).toBeInTheDocument();
    expect(screen.getByText('http://localhost:11434')).toBeInTheDocument();
    expect(screen.getAllByText('gpt-4.1').length).toBeGreaterThan(0);

    fireEvent.click(screen.getByTestId('provider-activate-cred-1'));
    expect(onActivate).toHaveBeenCalledWith('cred-1');
  });

  it('renders a model combobox on every card, in use or not, when a save handler is provided', async () => {
    fetchMock.mockResolvedValue({ ok: true, status: 200, headers: new Headers(), json: async () => ({ models: ['gpt-4.1', 'gpt-5'] }) });
    const onModelSave = vi.fn().mockResolvedValue(true);

    render(
      <ProviderCard
        credential={makeCredential()}
        isActive={false}
        isSyncing={false}
        onActivate={() => undefined}
        onRemove={() => undefined}
        onModelSave={onModelSave}
      />,
    );

    const input = await screen.findByTestId('provider-model-select-cred-1');
    expect(screen.getByTestId('provider-model-save-cred-1')).toBeDisabled();
    fireEvent.change(input, { target: { value: 'gpt-5' } });
    fireEvent.click(screen.getByTestId('provider-model-save-cred-1'));
    await waitFor(() => expect(onModelSave).toHaveBeenCalledWith('cred-1', 'gpt-5'));
  });

  it('shows success details when connection test succeeds', async () => {
    fetchMock.mockResolvedValue({
      json: async () => ({
        ok: true,
        modelCount: 12,
        checks: { keyValid: { ok: true }, modelAvailable: { ok: true }, chat: { ok: true }, toolCalling: { ok: true } },
      }),
    });

    render(
      <ProviderCard
        credential={makeCredential()}
        isActive={false}
        isSyncing={false}
        onActivate={() => undefined}
        onRemove={() => undefined}
      />,
    );

    fireEvent.click(screen.getByTestId('provider-test-cred-1'));

    expect(await screen.findByText(/Agent path verified — 12 models available/i)).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith('/api/credentials/cred-1/test-agent', { method: 'POST' });
    expect(screen.getByTestId('provider-test-cred-1')).toHaveTextContent('Connected');
    for (const key of ['keyValid', 'modelAvailable', 'chat', 'toolCalling']) {
      expect(screen.getByTestId(`provider-check-cred-1-${key}`)).toHaveAttribute('data-status', 'ok');
    }
    expect(screen.getByTestId('provider-test-chip-cred-1')).toHaveTextContent('Verified');
  });

  it('lists the failing check with the provider error text on cards', async () => {
    fetchMock.mockResolvedValue({
      json: async () => ({
        ok: false,
        error: 'model does not support tools',
        checks: {
          keyValid: { ok: true }, modelAvailable: { ok: true }, chat: { ok: true },
          toolCalling: { ok: false, error: 'model does not support tools' },
        },
      }),
    });

    render(
      <ProviderCard
        credential={makeCredential()}
        isActive={false}
        isSyncing={false}
        onActivate={() => undefined}
        onRemove={() => undefined}
      />,
    );

    fireEvent.click(screen.getByTestId('provider-test-cred-1'));
    const item = await screen.findByTestId('provider-check-cred-1-toolCalling');
    expect(item).toHaveAttribute('data-status', 'failed');
    expect(item).toHaveTextContent('model does not support tools');
    expect(screen.getByTestId('provider-test-chip-cred-1')).toHaveTextContent('Test failed');
  });

  it('shows backend and network errors from connection tests', async () => {
    fetchMock
      .mockResolvedValueOnce({
        json: async () => ({ ok: false, error: 'bad credentials' }),
      })
      .mockRejectedValueOnce(new Error('network down'));

    render(
      <ProviderCard
        credential={makeCredential()}
        isActive={false}
        isSyncing={false}
        onActivate={() => undefined}
        onRemove={() => undefined}
      />,
    );

    fireEvent.click(screen.getByTestId('provider-test-cred-1'));
    expect(await screen.findByText(/Failed: bad credentials/i)).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('provider-test-cred-1'));
    expect(await screen.findByText(/Failed: network down/i)).toBeInTheDocument();
  });

  it('removes inactive credentials immediately', () => {
    const onRemove = vi.fn();

    render(
      <ProviderCard
        credential={makeCredential()}
        isActive={false}
        isSyncing={false}
        onActivate={() => undefined}
        onRemove={onRemove}
      />,
    );

    fireEvent.click(screen.getByTestId('provider-remove-cred-1'));
    expect(onRemove).toHaveBeenCalledWith('cred-1');
  });

  it('asks for confirmation before removing the active provider', async () => {
    const onRemove = vi.fn();

    render(
      <ProviderCard
        credential={makeCredential()}
        isActive={true}
        isSyncing={false}
        onActivate={() => undefined}
        onRemove={onRemove}
      />,
    );

    fireEvent.click(screen.getByTestId('provider-remove-cred-1'));
    expect(screen.getByText(/remove anyway/i)).toBeInTheDocument();

    fireEvent.click(screen.getByText('No'));
    expect(onRemove).not.toHaveBeenCalled();

    fireEvent.click(screen.getByTestId('provider-remove-cred-1'));
    fireEvent.click(screen.getByText('Yes'));

    await waitFor(() => expect(onRemove).toHaveBeenCalledWith('cred-1'));
  });
});
