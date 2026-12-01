import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { WebSearchPanel } from './WebSearchPanel';

const fetchMock = vi.fn();

const baseConfig = {
  provider: 'perplexity',
  configured: true,
  apiKeyMasked: null,
  baseUrl: 'http://127.0.0.1:3792',
  effectiveProvider: 'duckduckgo',
  automatic: true,
};

function jsonResponse(body: unknown) {
  return { ok: true, status: 200, json: async () => body };
}

describe('WebSearchPanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.defineProperty(globalThis, 'fetch', { value: fetchMock, configurable: true, writable: true });
    fetchMock.mockResolvedValue(jsonResponse(baseConfig));
  });

  it('shows the effective provider and that it was chosen automatically', async () => {
    render(<WebSearchPanel />);
    expect(await screen.findByText(/DuckDuckGo \(built-in, no key\)/)).toBeInTheDocument();
    expect(screen.getByText(/automatic/i)).toBeInTheDocument();
  });

  it('offers the local provider with a base URL field and no key field', async () => {
    render(<WebSearchPanel />);
    fireEvent.click(await screen.findByTestId('configure-search-btn'));

    fireEvent.click(screen.getByRole('button', { name: 'Local search service (mcp-web-search)' }));

    expect(screen.getByLabelText('Base URL')).toHaveValue('http://127.0.0.1:3792');
    expect(screen.queryByLabelText('API Key')).not.toBeInTheDocument();
  });

  it('saves the local provider with its base URL and no API key', async () => {
    render(<WebSearchPanel />);
    fireEvent.click(await screen.findByTestId('configure-search-btn'));
    fireEvent.click(screen.getByRole('button', { name: 'Local search service (mcp-web-search)' }));
    fireEvent.change(screen.getByLabelText('Base URL'), { target: { value: 'http://localhost:4000' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => {
      const put = fetchMock.mock.calls.find(([, init]) => init?.method === 'PUT');
      expect(put?.[0]).toBe('/api/search/config');
      expect(JSON.parse(put?.[1].body)).toEqual({ provider: 'local-http', baseUrl: 'http://localhost:4000' });
    });
  });

  it('still shows the key field for Perplexity', async () => {
    render(<WebSearchPanel />);
    fireEvent.click(await screen.findByTestId('configure-search-btn'));
    expect(screen.getByLabelText('API Key')).toBeInTheDocument();
    expect(screen.queryByLabelText('Base URL')).not.toBeInTheDocument();
  });
});