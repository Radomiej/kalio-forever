import { describe, expect, it, vi } from 'vitest';
import { completeSubagentRuntime } from './subagent-runtime-completion';

type Input = Parameters<typeof completeSubagentRuntime>[0];

function complete(loopResult: Partial<Input['loopResult']>, streamedText: string) {
  return completeSubagentRuntime({
    request: { objective: 'finalize' } as unknown as Input['request'],
    childSessionId: 'child',
    loopResult: { lastMessageId: 'm1', finalText: '', exhausted: false, aborted: false, ...loopResult } as Input['loopResult'],
    maxIterations: 3,
    streamedText,
    turnId: 't1',
    vfs: {} as Input['vfs'],
    persistTerminal: vi.fn().mockResolvedValue('fallback'),
    onJournalCommitted: vi.fn(),
    abortSignal: new AbortController().signal,
  });
}

describe('completeSubagentRuntime result text', () => {
  it('returns the structured answer instead of streamed thinking', async () => {
    const result = await complete({ structuredOutput: { status: 'accepted', answer: 'The app is at todo/index.html.' } }, 'I am still torn.');
    expect(result.baseResultText).toBe('The app is at todo/index.html.');
  });

  it('keeps written text ahead of the structured answer and streamed text as the last resort', async () => {
    expect((await complete({ finalText: 'Written.', structuredOutput: { answer: 'Structured.' } }, 'streamed')).baseResultText).toBe('Written.');
    expect((await complete({}, 'streamed')).baseResultText).toBe('streamed');
  });
});
