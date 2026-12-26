import { useEffect, useRef, useState } from 'react';
import { Send } from 'lucide-react';
import { MAX_PROMPT_BYTES } from './newChatModel';
import { canSendFollowUp, followUpBytes, followUpTooLong, submitFollowUp, type FollowUpClient } from './threadComposerModel';

export function ThreadComposerView({ text, sending, online, error, hint, onText, onSubmit }: { text: string; sending: boolean; online: boolean; error: string; hint?: string;
  onText: (text: string) => void; onSubmit: () => void }) {
  const bytes = followUpBytes(text);
  return <form className="thread-composer" data-testid="thread-composer" onSubmit={event => { event.preventDefault(); onSubmit(); }}>
    <div className="thread-composer-row">
      <textarea rows={2} value={text} disabled={!online || sending} data-testid="thread-composer-input" aria-label="Message to this chat" placeholder="Message Kalio…"
        onChange={event => onText(event.target.value)}/>
      <button className="primary-button" type="submit" disabled={!canSendFollowUp(text, sending, online)} title={online ? undefined : hint} data-testid="thread-composer-send"><Send size={16} aria-hidden/> {sending ? 'Sending…' : 'Send'}</button>
    </div>
    {!online && hint && <p className="form-hint" role="status">{hint}</p>}
    {followUpTooLong(text) && <p className="form-error" role="alert">The message is too long: {Math.ceil(bytes / 1024)} KiB ({MAX_PROMPT_BYTES / 1024} KiB at most).</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
  </form>;
}

/** Mount with `key={sessionId}` so a draft never leaks into another thread. */
export function ThreadComposer({ client, sessionId, online, hint }: { client: FollowUpClient; sessionId: string; online: boolean; hint?: string }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  async function send() {
    if (!canSendFollowUp(text, sending, online)) return;
    setSending(true); setError('');
    const result = await submitFollowUp(client, sessionId, text);
    if (!mounted.current) return;
    setSending(false);
    if (result.ok) setText(''); else setError(result.error);
  }
  return <ThreadComposerView text={text} sending={sending} online={online} error={error} hint={hint} onText={value => { setText(value); setError(''); }} onSubmit={() => void send()}/>;
}
