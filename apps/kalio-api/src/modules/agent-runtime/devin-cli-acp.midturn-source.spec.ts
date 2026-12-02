import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { methods, type ClientConnection, type PromptRequest, type StopReason } from '@agentclientprotocol/sdk';
import { KalioMcpBridgeContextRegistry } from '../../common/kalio-mcp-bridge-context';
import type { InternalLLMChunk } from '../chat/interfaces/llm-chunk.types';
import type { LLMSourceParams } from '../chat/interfaces/llm-source.interface';
import { DevinAcpIdleTimeoutError, runGuardedDevinPrompt, type ActiveDevinTurn } from './devin-cli-acp.execution-guard';
import type { DevinAcpPromptInput } from './devin-cli-acp.host';
import { DevinCliAcpLLMSource } from './devin-cli-acp.llm-source';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

async function collect(stream: AsyncIterable<InternalLLMChunk>): Promise<InternalLLMChunk[]> {
  const chunks: InternalLLMChunk[] = [];
  for await (const chunk of stream) chunks.push(chunk);
  return chunks;
}

function fixture() {
  const session: { active?: ActiveDevinTurn; poisoned?: boolean; prompted?: boolean } = {};
  const replies: ReturnType<typeof deferred<{ stopReason: StopReason }>>[] = [];
  const inputs: DevinAcpPromptInput[] = [];
  const entered = Array.from({ length: 5 }, () => deferred<void>());
  const request = vi.fn((_method: string, params: { sessionId: string; prompt: PromptRequest['prompt'] }) => {
    expect(params.sessionId).toBe('same-acp');
    const index = replies.length;
    const reply = deferred<{ stopReason: StopReason }>();
    replies.push(reply);
    if (index === 0 || index === 2 || index === 3) {
      session.active!.onToolActivity!({ toolCallId: `tool-${index}`, name: 'exec', status: 'completed' });
    }
    entered[index]!.resolve();
    return reply.promise;
  });
  const notify = vi.fn(async () => { replies.at(-1)!.resolve({ stopReason: 'cancelled' }); });
  const connection = { agent: { request, notify } } as unknown as ClientConnection;
  const host = {
    ensureSession: async () => ({ sessionId: 'same-acp', cwd: process.cwd(), processEpoch: 'epoch', resumed: false }),
    prompt: vi.fn((id: string, prompt: string, input: DevinAcpPromptInput) => {
      inputs.push(input);
      return runGuardedDevinPrompt(connection, session, id, prompt, input, undefined,
        { idleMs: 300, toolMs: 5000, cancelSettleMs: 10, sessionNewMs: 100, nudgeMs: 90 });
    }),
  };
  const source = new DevinCliAcpLLMSource(
    { get: async () => host } as never,
    { get: async () => ({ filesystem: false, web: false, terminal: true, source: 'settings' }) } as never,
    { getToken: async () => null } as never,
    new KalioMcpBridgeContextRegistry(),
  );
  const audit = vi.fn();
  const params: LLMSourceParams = {
    messages: [{ role: 'user', content: 'Run and summarize the check' }], tools: [], sessionId: 'chat', messageId: 'answer',
    onExternalAudit: audit,
    executionProfile: { id: 'devin', name: 'Devin', kind: 'devin-cli-acp', model: 'swe-2', approvalMode: 'kalio_strict',
      enabled: true, capabilitiesVersion: '1', createdAt: 0, updatedAt: 0 },
  };
  return { session, replies, inputs, entered, request, notify, host, audit,
    start: () => collect(source.stream(params)).catch((error: unknown) => error) };
}

describe('Devin source turn idle-nudge boundary', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('shares one nudge across the empty end_turn follow-up and resets it for the next source turn', async () => {
    const test = fixture();
    const first = test.start();
    await test.entered[0]!.promise;
    await vi.advanceTimersByTimeAsync(100);
    expect(test.request).toHaveBeenCalledTimes(2);
    expect(test.request).toHaveBeenLastCalledWith(methods.agent.session.prompt, {
      sessionId: 'same-acp', prompt: [{ type: 'text', text: 'Continue from the last tool result; if the task is done, reply with a short summary' }],
    }, undefined);
    test.replies[1]!.resolve({ stopReason: 'end_turn' });
    await test.entered[2]!.promise;
    expect(test.host.prompt).toHaveBeenLastCalledWith('same-acp', expect.stringContaining('previous turn ended without a written reply'), expect.any(Object));
    expect(test.inputs[1]!.idleNudgeState).toBe(test.inputs[0]!.idleNudgeState);
    expect(test.inputs[1]!.idleNudgeState?.sent).toBe(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(test.request).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(210);
    expect(await first).toBeInstanceOf(DevinAcpIdleTimeoutError);
    expect(test.audit.mock.calls.filter(([event]) => event.eventName === 'devin-cli-acp.turn.idle_nudge')).toHaveLength(1);
    expect(test.request).toHaveBeenCalledTimes(3);
    expect(test.session.active).toBeUndefined();

    const next = test.start();
    await test.entered[3]!.promise;
    expect(test.inputs[2]!.idleNudgeState).not.toBe(test.inputs[0]!.idleNudgeState);
    expect(test.inputs[2]!.idleNudgeState?.sent).toBe(false);
    await vi.advanceTimersByTimeAsync(100);
    expect(test.request).toHaveBeenCalledTimes(5);
    test.session.active!.onText('The check passed.');
    test.replies[4]!.resolve({ stopReason: 'end_turn' });
    expect(await next).toContainEqual({ type: 'done' });
    expect(test.audit.mock.calls.filter(([event]) => event.eventName === 'devin-cli-acp.turn.idle_nudge')).toHaveLength(2);
    expect(test.session.active).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });
});
