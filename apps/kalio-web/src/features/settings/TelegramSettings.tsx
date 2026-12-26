import { useEffect, useState } from 'react';

interface TelegramStatus {
  connected: boolean;
  botUsername?: string;
  chatIdRegistered: boolean;
  linkCode?: string;
}

async function apiFetch<T>(path: string, opts?: RequestInit): Promise<T> {
  const method = opts?.method?.toUpperCase() ?? 'GET';
  const res = await fetch(`/api${path}`, {
    headers: { 'Content-Type': 'application/json' },
    cache: method === 'GET' ? 'no-store' : undefined,
    ...opts,
  });
  if (!res.ok) {
    const body = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status}: ${body}`);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export function TelegramSettings() {
  const [status, setStatus] = useState<TelegramStatus>({ connected: false, chatIdRegistered: false });
  const [botToken, setBotToken] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = async () => {
    const nextStatus = await apiFetch<TelegramStatus>('/relay/telegram/status');
    setStatus(nextStatus);
  };

  useEffect(() => {
    loadStatus()
      .catch((err: unknown) => {
        console.error('[TelegramSettings] Failed to fetch status', err instanceof Error ? err : new Error(String(err)));
      });
  }, []);

  const handleConnect = async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await apiFetch<{ botUsername: string }>('/relay/telegram/connect', {
        method: 'POST',
        body: JSON.stringify({ botToken }),
      });
      setStatus({ connected: true, botUsername: result.botUsername, chatIdRegistered: false });
      setBotToken('');
      await loadStatus();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  const handleDisconnect = async () => {
    setLoading(true);
    setError(null);
    try {
      await apiFetch<void>('/relay/telegram/connect', { method: 'DELETE' });
      setStatus({ connected: false, chatIdRegistered: false });
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="flex flex-col gap-6 p-4">
      <div>
        <h2 className="text-base font-semibold mb-1">Telegram Notifications</h2>
        <p className="text-sm text-base-content/60">
          Connect a Telegram bot to receive escalation alerts and control agent sessions remotely.
          Paste your bot token, then link your private chat with a one-time code. Only that chat can
          use the bot.
        </p>
      </div>

      {/* Status badges */}
      <div className="flex items-center gap-2 flex-wrap">
        <span className={`badge badge-sm ${status.connected ? 'badge-success' : 'badge-ghost'}`}>
          {status.connected ? `Bot: @${status.botUsername ?? '...'}` : 'Bot: disconnected'}
        </span>
        {status.connected && (
          <span className={`badge badge-sm ${status.chatIdRegistered ? 'badge-success' : 'badge-warning'}`}>
            {status.chatIdRegistered ? 'Chat: linked' : 'Chat: not linked'}
          </span>
        )}
      </div>

      {error && (
        <div className="alert alert-error text-sm py-2">
          <span>{error}</span>
        </div>
      )}

      {status.connected ? (
        <div className="flex flex-col gap-4">
          {status.chatIdRegistered && (
            <p className="text-sm text-base-content/60">To use another chat, disconnect the bot and connect it again.</p>
          )}
          {!status.chatIdRegistered && (
            <div className="rounded border border-warning/40 bg-base-200 px-3 py-2 text-sm">
              {status.linkCode ? (
                <div className="flex flex-col gap-2">
                  <a
                    className="btn btn-primary btn-sm w-fit"
                    href={`https://t.me/${encodeURIComponent(status.botUsername ?? '')}?start=${status.linkCode}`}
                    target="_blank"
                    rel="noreferrer"
                  >
                    Link this bot to my Telegram
                  </a>
                  <span>
                    Or send this to <strong>@{status.botUsername}</strong> in a private chat:{' '}
                    <code className="font-mono select-all">/register {status.linkCode}</code>
                  </span>
                  <span>The code works once. Keep it to yourself, then use refresh below.</span>
                </div>
              ) : (
                <span>Refresh the status to get your one-time code.</span>
              )}
            </div>
          )}
          <div className="flex items-center gap-2 flex-wrap">
            <button
              className="btn btn-outline btn-sm"
              disabled={loading}
              onClick={() => {
                loadStatus().catch((err: unknown) => {
                  console.error('[TelegramSettings] refresh error', err instanceof Error ? err : new Error(String(err)));
                });
              }}
            >
              Refresh status
            </button>
            <button
              className="btn btn-error btn-sm w-fit"
              disabled={loading}
              onClick={() => {
                handleDisconnect().catch((err: unknown) => {
                  console.error('[TelegramSettings] disconnect error', err instanceof Error ? err : new Error(String(err)));
                });
              }}
            >
              {loading ? 'Disconnecting...' : 'Disconnect bot'}
            </button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-3 max-w-sm">
          <label className="form-control">
            <div className="label">
              <span className="label-text text-xs">Bot Token</span>
            </div>
            <input
              type="password"
              className="input input-bordered input-sm"
              placeholder="123456:ABC-DEF1234..."
              value={botToken}
              onChange={(e) => setBotToken(e.target.value)}
            />
            <div className="label">
              <span className="label-text-alt text-xs text-base-content/50">
                Create a bot via{' '}
                <a href="https://t.me/BotFather" target="_blank" rel="noreferrer" className="link">
                  @BotFather
                </a>{' '}
                and paste the token here. After connecting, Kalio shows a link that connects your chat.
              </span>
            </div>
          </label>
          <button
            className="btn btn-primary btn-sm w-fit"
            disabled={loading || !botToken}
            onClick={() => {
              handleConnect().catch((err: unknown) => {
                console.error('[TelegramSettings] connect error', err instanceof Error ? err : new Error(String(err)));
              });
            }}
          >
            {loading ? 'Connecting...' : 'Connect bot'}
          </button>
        </div>
      )}

      {status.connected && (
        <div className="text-sm text-base-content/60 space-y-1">
          <p className="font-medium text-base-content/80">Available commands in Telegram:</p>
          <ul className="list-disc list-inside space-y-0.5">
            <li><code>/register &lt;code&gt;</code> - link your private chat with the code from here</li>
            <li><code>/status</code> - show active sessions</li>
            <li><code>/stop</code> - stop all running sessions</li>
            <li><code>/help</code> - list all commands</li>
          </ul>
        </div>
      )}
    </div>
  );
}

