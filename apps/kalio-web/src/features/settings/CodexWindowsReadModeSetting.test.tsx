import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CodexWindowsReadModeSetting } from './CodexWindowsReadModeSetting';

const endpoint = '/api/runtime/codex-native-boundary/settings';
const defaults = { platform: 'win32', windowsReadModeEnabled: false, environmentOverride: false, effectiveWindowsReadMode: false };
function mockApi(initial = defaults) {
  let settings = { ...initial };
  const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
    if (init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body)) as { windowsReadModeEnabled: boolean };
      settings = { ...settings, ...body, effectiveWindowsReadMode: body.windowsReadModeEnabled || settings.environmentOverride };
    }
    return new Response(JSON.stringify(settings), { status: 200 });
  });
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}
afterEach(() => { vi.unstubAllGlobals(); });

describe('CodexWindowsReadModeSetting', () => {
  it('saves via keyboard and pointer, and restores the backend value on remount', async () => {
    const fetcher = mockApi();
    const user = userEvent.setup();
    const view = render(<CodexWindowsReadModeSetting />);
    const toggle = await screen.findByRole('checkbox', { name: 'Allow Windows Codex disk reads' });
    expect(toggle).not.toBeChecked();
    expect(toggle).toHaveAccessibleDescription(/rest of the disk except blocked credential paths and the Kalio data folder/);
    await user.tab(); expect(toggle).toHaveFocus();
    await user.keyboard(' ');
    await waitFor(() => expect(toggle).toBeChecked());
    expect(fetcher).toHaveBeenCalledWith(endpoint, expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ windowsReadModeEnabled: true }) }));
    view.unmount();
    render(<CodexWindowsReadModeSetting />);
    const restored = await screen.findByRole('checkbox');
    expect(restored).toBeChecked();
    await user.click(restored);
    await waitFor(() => expect(restored).not.toBeChecked());
    expect(screen.getByRole('status')).toHaveTextContent('Effective mode: Off');
  });

  it.each(['linux', 'darwin', 'unknown'])('does not expose the option when the API reports %s', async (platform) => {
    const fetcher = mockApi({ ...defaults, platform });
    const view = render(<CodexWindowsReadModeSetting />);
    await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    await waitFor(() => expect(view.container).toBeEmptyDOMElement());
  });

  it('explains why the mode remains on when env overrides an off setting', async () => {
    mockApi({ ...defaults, environmentOverride: true, effectiveWindowsReadMode: true });
    render(<CodexWindowsReadModeSetting />);
    expect(await screen.findByRole('checkbox')).not.toBeChecked();
    expect(screen.getByText(/Enabled by KALIO_CODEX_WINDOWS_READ_MODE/)).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Effective mode: On');
  });

  it('keeps the previous saved state on failure, then allows a retry', async () => {
    const fetcher = mockApi();
    const user = userEvent.setup();
    render(<CodexWindowsReadModeSetting />);
    const toggle = await screen.findByRole('checkbox');
    fetcher.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await user.click(toggle);
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not save Windows Codex read mode (503)');
    expect(toggle).not.toBeChecked();
    expect(toggle).toBeEnabled();
    await user.click(toggle);
    await waitFor(() => expect(toggle).toBeChecked());
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('does not offer a toggle while loading or after a failed load, and can reload', async () => {
    const fetcher = mockApi();
    fetcher.mockResolvedValueOnce(new Response(null, { status: 500 }));
    const user = userEvent.setup();
    render(<CodexWindowsReadModeSetting />);
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load');
    await user.click(screen.getByRole('button', { name: 'Reload setting' }));
    expect(await screen.findByRole('checkbox')).not.toBeChecked();
  });

  it('retains keyboard focus and suppresses duplicate changes while a save is pending', async () => {
    const fetcher = mockApi();
    const user = userEvent.setup();
    render(<CodexWindowsReadModeSetting />);
    const toggle = await screen.findByRole('checkbox');
    let finish!: (response: Response) => void;
    fetcher.mockImplementationOnce(() => new Promise<Response>((resolve) => { finish = resolve; }));
    await user.tab();
    await user.keyboard(' ');
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute('aria-disabled', 'true');
    await user.keyboard(' ');
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === 'PATCH')).toHaveLength(1);
    finish(new Response(JSON.stringify({ ...defaults, windowsReadModeEnabled: true, effectiveWindowsReadMode: true })));
    await waitFor(() => expect(toggle).toBeChecked());
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute('aria-disabled', 'false');
  });
});
