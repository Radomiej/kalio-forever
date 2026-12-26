import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import type { CreateOptions } from '../protocol';
import { NewChatFields } from './NewChatForm';
import { buildInput, canSend, initialDraft, MAX_PROMPT_BYTES, withPersona } from './newChatModel';

const options: CreateOptions = {
  personas: [{ id: 'default', label: 'Default' }, { id: 'coder', label: 'Coder', executionProfileId: 'prof-2' }, { id: 'gone', label: 'Gone', executionProfileId: 'missing' }],
  workflows: [{ id: 'wf-1', label: 'Review flow' }], projects: [{ id: 'system:none', label: 'No project' }, { id: 'p1', label: 'Alpha' }],
  executionProfiles: [{ id: 'prof-1', label: 'openai · gpt' }, { id: 'prof-2', label: 'Codex · x' }],
  defaults: { personaId: 'default', projectId: 'system:none', executionProfileId: 'prof-1' },
};

describe('new chat model', () => {
  it('preselects the same defaults as the web launch screen', () => {
    expect(initialDraft(options)).toEqual({ mode: 'chat', personaId: 'default', workflowId: 'wf-1', projectId: 'system:none', profileId: 'prof-1', prompt: '' });
  });
  it('switches to the persona recommended profile only when it is selectable', () => {
    const draft = initialDraft(options);
    expect(withPersona(draft, options, 'coder')).toMatchObject({ personaId: 'coder', profileId: 'prof-2' });
    expect(withPersona(draft, options, 'gone')).toMatchObject({ personaId: 'gone', profileId: 'prof-1' });
    expect(withPersona(draft, options, 'default').profileId).toBe('prof-1');
  });
  it('blocks sending without prompt, profile, selection, or while over the byte limit or sending', () => {
    const draft = { ...initialDraft(options), prompt: 'hi' };
    expect(canSend(draft, false)).toBe(true);
    expect(canSend(draft, true)).toBe(false);
    expect(canSend({ ...draft, prompt: '   ' }, false)).toBe(false);
    expect(canSend({ ...draft, profileId: '' }, false)).toBe(false);
    expect(canSend({ ...draft, personaId: '' }, false)).toBe(false);
    expect(canSend({ ...draft, mode: 'workflow', workflowId: '' }, false)).toBe(false);
    expect(canSend({ ...draft, prompt: 'ł'.repeat(MAX_PROMPT_BYTES / 2) }, false)).toBe(true);
    expect(canSend({ ...draft, prompt: 'ł'.repeat(MAX_PROMPT_BYTES / 2 + 1) }, false)).toBe(false);
  });
  it('builds a chat or workflow command with only the relevant selection', () => {
    const draft = { ...initialDraft(options), prompt: ' hi ', personaId: 'coder', projectId: 'p1' };
    expect(buildInput(draft)).toEqual({ mode: 'chat', prompt: 'hi', projectId: 'p1', executionProfileId: 'prof-1', personaId: 'coder' });
    expect(buildInput({ ...draft, mode: 'workflow' })).toEqual({ mode: 'workflow', prompt: 'hi', projectId: 'p1', executionProfileId: 'prof-1', workflowId: 'wf-1' });
  });
});

describe('new chat form markup', () => {
  const render = (draftOver: object, over: Partial<CreateOptions> = {}, extra: { sending?: boolean; error?: string } = {}) =>
    renderToStaticMarkup(<NewChatFields options={{ ...options, ...over }} draft={{ ...initialDraft(options), ...draftOver }} sending={extra.sending ?? false}
      error={extra.error ?? ''} onDraft={vi.fn()} onSubmit={vi.fn()}/>);
  it('shows persona, project and provider selects in chat mode and a workflow select in workflow mode', () => {
    const chat = render({ prompt: 'x' });
    expect(chat).toContain('>Chat</button>'); expect(chat).toContain('>Workflow</button>'); expect(chat).toContain('Persona'); expect(chat).toContain('Coder');
    expect(chat).toContain('Provider and model'); expect(chat).toContain('openai · gpt'); expect(chat).not.toContain('Review flow');
    const workflow = render({ mode: 'workflow' });
    expect(workflow).toContain('Review flow'); expect(workflow).not.toContain('>Persona<');
  });
  it('disables sending and explains a missing provider; disables workflow mode without workflows', () => {
    const html = render({ prompt: 'x', profileId: '' }, { executionProfiles: [], workflows: [] });
    expect(html).toContain('Connect a provider in Kalio');
    expect(html).toMatch(/data-testid="new-chat-send"[^>]*disabled|disabled=""[^>]*data-testid="new-chat-send"/);
    expect(html).toMatch(/<button[^>]*disabled=""[^>]*>Workflow/);
  });
  it('shows an error and the sending state', () => {
    const html = render({ prompt: 'x' }, {}, { sending: true, error: 'Too many attempts. Try again in a minute.' });
    expect(html).toContain('Too many attempts'); expect(html).toContain('Sending…');
  });
});
