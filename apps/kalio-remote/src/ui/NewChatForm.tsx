import { useEffect, useState } from 'react';
import { Send } from 'lucide-react';
import type { CreateInput, CreateOptions } from '../protocol';
import { buildInput, canSend, initialDraft, MAX_PROMPT_BYTES, promptBytes, withPersona, type NewChatDraft } from './newChatModel';

export type NewChatClient = { requestCreateOptions(): Promise<CreateOptions>; createSession(input: CreateInput): Promise<string> };
type Item = { id: string; label: string };

function Select({ label, value, items, empty, testId, disabled, onChange }: { label: string; value: string; items: Item[]; empty: string; testId: string; disabled: boolean; onChange: (id: string) => void }) {
  return <label>{label}<select value={value} disabled={disabled || items.length === 0} onChange={event => onChange(event.target.value)} data-testid={testId}>
    {items.length === 0 ? <option value="">{empty}</option> : null}
    {value === '' && items.length > 0 ? <option value="">Choose…</option> : null}
    {items.map(item => <option key={item.id} value={item.id}>{item.label}</option>)}
  </select></label>;
}

export function NewChatFields({ options, draft, sending, error, onDraft, onSubmit }: { options: CreateOptions; draft: NewChatDraft; sending: boolean; error: string;
  onDraft: (draft: NewChatDraft) => void; onSubmit: () => void }) {
  const bytes = promptBytes(draft.prompt.trim());
  return <form className="pair-form new-chat-form" onSubmit={event => { event.preventDefault(); onSubmit(); }}>
    <div className="mode-switch" role="group" aria-label="Mode">
      {(['chat', 'workflow'] as const).map(item => <button key={item} type="button" className={draft.mode === item ? 'active' : ''} aria-pressed={draft.mode === item}
        disabled={sending || (item === 'workflow' && options.workflows.length === 0)} onClick={() => onDraft({ ...draft, mode: item })}>{item === 'chat' ? 'Chat' : 'Workflow'}</button>)}
    </div>
    {draft.mode === 'chat'
      ? <Select label="Persona" value={draft.personaId} items={options.personas} empty="No personas" testId="new-chat-persona" disabled={sending} onChange={id => onDraft(withPersona(draft, options, id))}/>
      : <Select label="Workflow" value={draft.workflowId} items={options.workflows} empty="No workflows" testId="new-chat-workflow" disabled={sending} onChange={id => onDraft({ ...draft, workflowId: id })}/>}
    <Select label="Project" value={draft.projectId} items={options.projects} empty="No projects" testId="new-chat-project" disabled={sending} onChange={id => onDraft({ ...draft, projectId: id })}/>
    <Select label="Provider and model" value={draft.profileId} items={options.executionProfiles} empty="No provider available" testId="new-chat-profile" disabled={sending} onChange={id => onDraft({ ...draft, profileId: id })}/>
    {options.executionProfiles.length === 0 && <p className="form-hint" role="status">Connect a provider in Kalio (Settings) to start a chat.</p>}
    <label>Message<textarea rows={5} value={draft.prompt} disabled={sending} data-testid="new-chat-prompt"
      placeholder={draft.mode === 'chat' ? 'What do you want to ask Kalio?' : 'What should the workflow do?'}
      onFocus={event => event.currentTarget.scrollIntoView?.({ block: 'center' })} onChange={event => onDraft({ ...draft, prompt: event.target.value })}/></label>
    {bytes > MAX_PROMPT_BYTES && <p className="form-error" role="alert">The message is too long: {Math.ceil(bytes / 1024)} KiB (8 KiB at most).</p>}
    {error && <p className="form-error" role="alert">{error}</p>}
    <button className="primary-button" type="submit" disabled={!canSend(draft, sending)} data-testid="new-chat-send"><Send size={16} aria-hidden/> {sending ? 'Sending…' : 'Send'}</button>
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
    }, (failure: unknown) => { if (!cancelled) setLoadError(failure instanceof Error ? failure.message : 'The options could not be loaded.'); });
    return () => { cancelled = true; };
  }, [client, attempt]);
  async function send() {
    if (!draft || !canSend(draft, sending)) return;
    setSending(true); setError('');
    try {
      onCreated(await client.createSession(buildInput(draft)));
    } catch (failure) {
      const message = failure instanceof Error ? failure.message : 'The chat could not be created.';
      setError(message); onError(message);
    } finally { setSending(false); }
  }
  if (loadError) return <div className="pair-form"><p className="form-error" role="alert">{loadError}</p><button className="primary-button" onClick={() => setAttempt(n => n + 1)}>Try again</button></div>;
  if (!options || !draft) return <p role="status" className="form-hint">Loading options…</p>;
  return <NewChatFields options={options} draft={draft} sending={sending} error={error} onDraft={setDraft} onSubmit={() => void send()}/>;
}
