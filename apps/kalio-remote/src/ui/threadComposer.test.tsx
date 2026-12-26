import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { ThreadComposerView } from './ThreadComposer';
import { canSendFollowUp, followUpTooLong, submitFollowUp } from './threadComposerModel';
import { MAX_PROMPT_BYTES } from './newChatModel';

const noop = () => undefined;
const view = (props: Partial<Parameters<typeof ThreadComposerView>[0]> = {}) => renderToStaticMarkup(
  <ThreadComposerView text="" sending={false} online error="" onText={noop} onSubmit={noop} {...props}/>);

describe('thread composer validation', () => {
  it('requires a non-empty trimmed message, online host and no send in flight', () => {
    expect(canSendFollowUp('hej', false, true)).toBe(true);
    expect(canSendFollowUp('   ', false, true)).toBe(false);
    expect(canSendFollowUp('hej', true, true)).toBe(false);
    expect(canSendFollowUp('hej', false, false)).toBe(false);
  });
  it('limits by UTF-8 bytes like the relay, not by characters', () => {
    expect(canSendFollowUp('a'.repeat(MAX_PROMPT_BYTES), false, true)).toBe(true);
    expect(canSendFollowUp('a'.repeat(MAX_PROMPT_BYTES + 1), false, true)).toBe(false);
    const multibyte = 'ł'.repeat(MAX_PROMPT_BYTES / 2 + 1);
    expect(multibyte.length).toBeLessThan(MAX_PROMPT_BYTES);
    expect(followUpTooLong(multibyte)).toBe(true);
    expect(canSendFollowUp(multibyte, false, true)).toBe(false);
  });
});

describe('follow-up send flow', () => {
  it('sends the trimmed text and resolves ok when Kalio accepts', async () => {
    const sendMessage = vi.fn().mockResolvedValue(undefined);
    await expect(submitFollowUp({ sendMessage }, 's1', '  dalej  ')).resolves.toEqual({ ok: true });
    expect(sendMessage).toHaveBeenCalledWith('s1', 'dalej');
  });
  it('returns the rejection reason so the UI can keep the text and show it', async () => {
    const sendMessage = vi.fn().mockRejectedValue(new Error('Too many messages. Try again soon.'));
    await expect(submitFollowUp({ sendMessage }, 's1', 'x')).resolves.toEqual({ ok: false, error: 'Too many messages. Try again soon.' });
  });
  it('falls back to a readable message for non-Error failures', async () => {
    const sendMessage = vi.fn().mockRejectedValue('boom');
    await expect(submitFollowUp({ sendMessage }, 's1', 'x')).resolves.toEqual({ ok: false, error: 'The message could not be sent.' });
  });
});

describe('thread composer view', () => {
  it('exposes the test ids and enables send for a valid draft', () => {
    const html = view({ text: 'hej' });
    for (const id of ['thread-composer', 'thread-composer-input', 'thread-composer-send']) expect(html).toContain(`data-testid="${id}"`);
    expect(html).not.toContain('disabled');
  });
  it('is disabled with a hint while offline', () => {
    const html = view({ text: 'hej', online: false, hint: 'Kalio must be online to send a message.' });
    expect(html.match(/disabled=""/g)).toHaveLength(2);
    expect(html).toContain('Kalio must be online to send a message.');
  });
  it('is disabled while sending and shows progress', () => {
    const html = view({ text: 'hej', sending: true });
    expect(html.match(/disabled=""/g)).toHaveLength(2);
    expect(html).toContain('Sending…');
  });
  it('shows an inline rejection and keeps the draft text', () => {
    const html = view({ text: 'my message', error: 'Kalio rejected the message.' });
    expect(html).toContain('role="alert"');
    expect(html).toContain('Kalio rejected the message.');
    expect(html).toContain('my message');
  });
  it('warns when the message is over the byte limit and blocks send', () => {
    const html = view({ text: 'a'.repeat(MAX_PROMPT_BYTES + 1) });
    expect(html).toContain('The message is too long');
    expect(html).toContain('data-testid="thread-composer-send"');
    expect(html.match(/disabled=""/g)).toHaveLength(1);
  });
});
