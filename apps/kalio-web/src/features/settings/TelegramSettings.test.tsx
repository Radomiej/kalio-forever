import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { TelegramSettings } from './TelegramSettings';

const respond = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });

describe('TelegramSettings', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('shows the one-time code and a direct link right after connecting', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(respond({ connected: false, chatIdRegistered: false }))
      .mockResolvedValueOnce(respond({ botUsername: 'my_bot' }))
      .mockResolvedValueOnce(respond({ connected: true, botUsername: 'my_bot', chatIdRegistered: false, linkCode: 'ABCDEFGH23' })));
    render(<TelegramSettings />);

    fireEvent.change(screen.getByPlaceholderText(/ABC-DEF/), { target: { value: '1:x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Connect bot' }));

    expect(await screen.findByText('/register ABCDEFGH23')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Link this bot to my Telegram' })).toHaveAttribute('href', 'https://t.me/my_bot?start=ABCDEFGH23');
  });

  it('explains how to move the bot once a chat is linked', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(respond({ connected: true, botUsername: 'my_bot', chatIdRegistered: true })));
    render(<TelegramSettings />);
    expect(await screen.findByText('Chat: linked')).toBeInTheDocument();
    expect(screen.getByText(/disconnect the bot and connect it again/)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Link this bot/ })).toBeNull();
  });
});
