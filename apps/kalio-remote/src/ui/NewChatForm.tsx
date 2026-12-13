import { useEffect, useState } from 'react';
import type { CreateInput, CreateOptions } from '../protocol';
import { buildInput, canSend, initialDraft, MAX_PROMPT_BYTES, promptBytes, withPersona, type NewChatDraft } from './newChatModel';

export type NewChatClient = { requestCreateOptions(): Promise<CreateOptions>; createSession(input: CreateInput): Promise<string> };
type Item = { id: string; label: string };

function Select({ label, value, items, empty, testId, disabled, onChange }: { label: string; value: string; items: Item[]; empty: string; testId: string; disabled: boolean; onChange: (id: string) => void }) {
  return <label>{label}<select value={value} disabled={disabled || items.length === 0} onChange={event => onChange(event.target.value)} data-testid={testId}>
    {items.length === 0 ? <option value="">{empty}</option> : null}
    {value === '' && items.length > 0 ? <option value="">Wybierz…</option> : null}
    {items.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
  </select></label>;
}

export function NewChatFields({ options, draft, sending, error, onDraft, onSubmit }: { options: CreateOptions; draft: NewChatDraft; sending: boolean; error: string;
  onDraft: (draft: NewChatDraft) => void; onSubmit: () => void }) {
  const bytes = promptBytes(draft.prompt.trim());
  return <form className="pair-form new-chat-form" onSubmit={event => { event.preventDefault(); onSubmit(); }}>
    <div className="mode-switch" role="group" aria-label="Tryb">
      {(['chat', 'workflow'] as const).map(item => <button key={item} type="button" className={draft.mode === item ? 'active' : ''} aria-pressed={draft.mode === item}
        disabled={sending || (item === 'workflow' && options.workflows.length === 0)} onClick={() => onDraft({ ...draft, mode: item })}>{item === 'chat' ? 'Tryb czatu' : 'Tryb workflow'}</button>)}
    </div>
    {draft.mode === 'chat'
      ? <Select label="Persona" value={draft.personaId} items={options.personas} empty="Brak person" testId="new-chat-persona" disabled={sending} onChange={id => onDraft(withPersona(draft, options, id))}/>
      : <Select label="Workflow" value={draft.workflowId} items={options.workflows} empty="Brak workflow" testId="new-chat-workflow" disabled={sending} onChange={id => onDraft({ ...draft, workflowId: id })}/>}
    <Select label="Projekt" value={draft.projectId} items={options.projects} empty="Brak projektów" testId="new-chat-project" disabled={sending} onChange={id => onDraft({ ...draft, projectId: id })}/>
    <Select label="Dostawca i model" value={draft.profileId} items={options.executionProfiles} empty="Brak dostępnego dostawcy" testId="new-chat-profile" disabled={sending} onChange={id => onDraft({ ...draft, profileId: id })}/>
    {options.executionProfiles.length === 0 && <p className="form-hint" role="status">Połącz dostawcę w Kalio (Ustawienia), aby rozpocząć czat.</p>}
    <label>Wiadomość<textarea rows={5} value={draft.prompt} disabled={sending} data-testid="new-chat-prompt"
      placeholder={draft.mode === 'chat' ? 'O co chcesz zapytać Kalio?' : 'Jakie zadanie ma wykonać workflow?'}
      onFocus={event => event.currentTarget.scrollIntoView?.({ block: 'center' })} onChange={event => onDraft({ ...draft, prompt: event.target.value })}/></label>
    {bytes > MAX_PROMPT_BYTES && <p className="form-error" role="alert">Wiadomość jest za długa: {Math.ceil(bytes / 1024)} KiB (maks. 8 KiB).</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    <button className="primary-button" type="submit" disabled={!canSend(draft, sending)} data-testid="new-chat-send">{sending ? 'Wysyłanie…' : 'Wyślij'}</button>
  </form>;
}

export function NewChatForm({ client, onCreated, onError }: { client: NewChatClient; onCreated: (sessionId: string) => void; onError: (message: string) => void }) {
  const [options, setOptions] = useState<CreateOptions | null>(null);
  const [draft, setDraft] = useState<NewChatDraft | null>(null);
  const [loadError, setLoadError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    let cancelled = false;
    setOptions(null); setLoadError('');
    client.requestCreateOptions().then(value => {
      if (cancelled) return;
      setOptions(value); setDraft(initialDraft(value));
    }, (failure: unknown) => { if (!cancelled) setLoadError(failure instanceof Error ? failure.message : 'Nie udało się wczytać opcji.'); });
    return () => { cancelled = true; };
  }, [client, attempt]);
  async function send() {
    if (!draft || !canSend(draft, sending)) return;
    setSending(true); setError('');
    try {
      onCreated(await client.createSession(buildInput(draft)));
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : 'Nie udało się utworzyć czatu.';
      setError(message); onError(message);
    } finally { setSending(false); }
  }
  if (loadError) return <div className="pair-form"><p className="form-error" role="alert">{loadError}</p><button className="primary-button" onClick={() => setAttempt(n => n + 1)}>Spróbuj ponownie</button></div>;
  if (!options || !draft) return <p role="status" className="form-hint">Wczytywanie opcji…</p>;
  return <NewChatFields options={options} draft={draft} sending={sending} error={error} onDraft={setDraft} onSubmit={() => void send()}/>;
}
