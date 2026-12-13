import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ClaudeAuthModeSetting } from './ClaudeAuthModeSetting';

const endpoint = '/api/runtime/claude-auth/settings';

function mockApi(initial: { mode: 'subscription' | 'apiKey'; hasAnthropicCredential: boolean }) {
  let settings = { ...initial };
  const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'PATCH') settings = { ...settings, ...JSON.parse(String(init.body)) as { mode: 'subscription' | 'apiKey' } };
    return new Response(JSON.stringify(settings), { status: 200 });
  });
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}
afterEach(() => { vi.unstubAllGlobals(); });

describe('ClaudeAuthModeSetting', () => {
  it('shows the persisted mode, saves a change and restores it on remount', async () => {
    const fetcher = mockApi({ mode: 'subscription', hasAnthropicCredential: true });
    const user = userEvent.setup();
    const view = render(<ClaudeAuthModeSetting />);
    const select = await screen.findByRole('combobox', { name: 'Authentication' });
    expect(select).toHaveValue('subscription');
    expect(screen.getByRole('option', { name: 'Claude subscription login' })).toBeInTheDocument();
    await user.selectOptions(select, 'Anthropic API key (from Providers)');
    await waitFor(() => expect(select).toHaveValue('apiKey'));
    expect(fetcher).toHaveBeenCalledWith(endpoint, expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ mode: 'apiKey' }) }));
    view.unmount();
    render(<ClaudeAuthModeSetting />);
    expect(await screen.findByRole('combobox', { name: 'Authentication' })).toHaveValue('apiKey');
  });

  it('warns when API key mode is selected without a saved Anthropic credential', async () => {
    mockApi({ mode: 'apiKey', hasAnthropicCredential: false });
    render(<ClaudeAuthModeSetting />);
    expect(await screen.findByText(/No Anthropic credential is saved/)).toHaveAttribute('role', 'status');
  });

  it('keeps the previous value on a failed save and offers reload on a failed load', async () => {
    const fetcher = mockApi({ mode: 'subscription', hasAnthropicCredential: true });
    const user = userEvent.setup();
    render(<ClaudeAuthModeSetting />);
    const select = await screen.findByRole('combobox');
    fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await user.selectOptions(select, 'apiKey');
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save Claude authentication (503)');
    expect(select).toHaveValue('subscription');
  });

  it('does not offer the select after a failed load, then reloads', async () => {
    const fetcher = mockApi({ mode: 'subscription', hasAnthropicCredential: true });
    fetcher.mockResolvedValueOnce(new Response(null, { status: 500 }));
    const user = userEvent.setup();
    render(<ClaudeAuthModeSetting />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load Claude authentication (500)');
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reload setting' }));
    expect(await screen.findByRole('combobox')).toHaveValue('subscription');
  });
});
