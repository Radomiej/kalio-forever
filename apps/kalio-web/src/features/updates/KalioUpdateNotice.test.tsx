import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { KalioUpdateNotice } from './KalioUpdateNotice';

const base = { currentVersion: '1.0.6', latestVersion: '1.0.7', updateAvailable: true, canAutoUpdate: true, updating: false, releaseUrl: 'https://github.com/Radomiej/kalio-forever/releases/tag/v1.0.7', notes: '', error: null };

function stubStatus(status: Record<string, unknown>) {
  const fetchMock = vi.fn(async () => new Response(JSON.stringify(status), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('KalioUpdateNotice', () => {
  afterEach(() => { vi.unstubAllGlobals(); sessionStorage.clear(); });

  it('stays hidden when Kalio is up to date', async () => {
    const fetchMock = stubStatus({ ...base, updateAvailable: false });
    render(<KalioUpdateNotice />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(screen.queryByTestId('kalio-update-notice')).not.toBeInTheDocument();
  });

  it('asks for confirmation before updating, and Cancel backs out', async () => {
    stubStatus(base);
    const user = userEvent.setup();
    render(<KalioUpdateNotice />);
    expect(await screen.findByText('Kalio 1.0.7 is available')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Update now' }));
    expect(screen.getByText(/Kalio will restart/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByText(/Kalio will restart/)).not.toBeInTheDocument();
  });

  it('shows release notes only (no update button) for a source checkout, and Later remembers the dismissal', async () => {
    stubStatus({ ...base, canAutoUpdate: false });
    const user = userEvent.setup();
    render(<KalioUpdateNotice />);
    await screen.findByText('Kalio 1.0.7 is available');
    expect(screen.queryByRole('button', { name: 'Update now' })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Release notes/ })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Dismiss update notification' }));
    expect(screen.queryByTestId('kalio-update-notice')).not.toBeInTheDocument();
    expect(sessionStorage.getItem('kalio-update-dismissed-1.0.7')).toBe('1');
  });
});
