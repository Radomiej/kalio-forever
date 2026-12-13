import { describe, expect, it } from 'vitest';
import { DeviceRateLimiter, MAX_PROMPT_BYTES, parseCreate, parseMessage } from './remote-relay-commands';

describe('remote relay command validation', () => {
  it('parses a create command with trimmed prompt, defaults and option ids', () => {
    expect(parseCreate({ prompt: '  hi ', title: ' T ', personaId: 'p1', projectId: 'system:none', executionProfileId: 'api:c1' }, 'dev'))
      .toEqual({ ok: true, value: { mode: 'chat', prompt: 'hi', deviceId: 'dev', title: 'T', personaId: 'p1', projectId: 'system:none', executionProfileId: 'api:c1' } });
    expect(parseCreate({ prompt: 'x', mode: 'workflow', workflowId: 'wf' }, 'dev')).toMatchObject({ ok: true, value: { mode: 'workflow', workflowId: 'wf' } });
  });
  it.each([
    [{}, 'invalid_prompt'], [{ prompt: '  ' }, 'invalid_prompt'], [{ prompt: 'a\0' }, 'invalid_prompt'],
    [{ prompt: 'a'.repeat(MAX_PROMPT_BYTES + 1) }, 'prompt_too_long'],
    [{ prompt: 'ł'.repeat(MAX_PROMPT_BYTES / 2 + 1) }, 'prompt_too_long'],
    [{ prompt: 'x', mode: 'root' }, 'invalid_mode'],
    [{ prompt: 'x', title: 'a\nb' }, 'invalid_title'], [{ prompt: 'x', title: 't'.repeat(81) }, 'invalid_title'],
    [{ prompt: 'x', personaId: 'a b' }, 'invalid_option'], [{ prompt: 'x', workflowId: 5 }, 'invalid_option'],
  ])('rejects invalid create %#', (payload, reason) => {
    expect(parseCreate(payload as Record<string, unknown>, 'dev')).toEqual({ ok: false, reason });
  });
  it('accepts a prompt of exactly the byte limit', () => {
    expect(parseCreate({ prompt: 'a'.repeat(MAX_PROMPT_BYTES) }, 'dev').ok).toBe(true);
  });
  it('validates follow-up messages', () => {
    expect(parseMessage({ sessionId: 's-1', content: ' more ' }, 'dev')).toEqual({ ok: true, value: { sessionId: 's-1', content: 'more', deviceId: 'dev' } });
    expect(parseMessage({ sessionId: '../x', content: 'more' }, 'dev')).toEqual({ ok: false, reason: 'invalid_session' });
    expect(parseMessage({ sessionId: 's-1', content: '' }, 'dev')).toEqual({ ok: false, reason: 'invalid_prompt' });
  });
  it('limits per device and command over a sliding window and prunes idle keys', () => {
    const limiter = new DeviceRateLimiter();
    for (let i = 0; i < 6; i += 1) expect(limiter.allow('a', 'create', 6, 1_000)).toBe(true);
    expect(limiter.allow('a', 'create', 6, 1_000)).toBe(false);
    expect(limiter.allow('b', 'create', 6, 1_000)).toBe(true);
    expect(limiter.allow('a', 'message', 6, 1_000)).toBe(true);
    expect(limiter.allow('a', 'create', 6, 61_000)).toBe(true);
    limiter.prune(200_000);
    expect(limiter.allow('a', 'create', 1, 200_000)).toBe(true);
  });
});
