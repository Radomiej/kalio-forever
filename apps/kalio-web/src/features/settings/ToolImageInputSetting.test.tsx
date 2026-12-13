import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ToolImageInputSetting } from './ToolImageInputSetting';

const endpoint = '/api/credentials/settings/tool-image-input';

function mockApi(initial: 'auto' | 'off') {
  let mode = initial;
  const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'PUT') {
      mode = (JSON.parse(String(init.body)) as { mode: 'auto' | 'off' }).mode;
      return new Response(null, { status: 204 });
    }
    return new Response(JSON.stringify({ mode }), { status: 200 });
  });
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}
afterEach(() => { vi.unstubAllGlobals(); });

describe('ToolImageInputSetting', () => {
  it('shows the stored mode, turns image input off and keeps it after remount', async () => {
    const fetcher = mockApi('auto');
    const user = userEvent.setup();
    const view = render(<ToolImageInputSetting />);
    const toggle = await screen.findByRole('checkbox', { name: 'Show tool images to the model' });
    expect(toggle).toBeChecked();
    await user.click(toggle);
    await waitFor(() => expect(toggle).not.toBeChecked());
    expect(fetcher).toHaveBeenCalledWith(endpoint, expect.objectContaining({ method: 'PUT', body: JSON.stringify({ mode: 'off' }) }));
    view.unmount();
    render(<ToolImageInputSetting />);
    expect(await screen.findByRole('checkbox', { name: 'Show tool images to the model' })).not.toBeChecked();
  });

  it('keeps the previous value when saving fails', async () => {
    const fetcher = mockApi('off');
    const user = userEvent.setup();
    render(<ToolImageInputSetting />);
    const toggle = await screen.findByRole('checkbox');
    fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await user.click(toggle);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save image input setting (503)');
    expect(toggle).not.toBeChecked();
  });

  it('hides the toggle after a failed load and reloads on request', async () => {
    const fetcher = mockApi('auto');
    fetcher.mockResolvedValueOnce(new Response(null, { status: 500 }));
    const user = userEvent.setup();
    render(<ToolImageInputSetting />);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load image input setting (500)');
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reload setting' }));
    expect(await screen.findByRole('checkbox')).toBeChecked();
  });
});
