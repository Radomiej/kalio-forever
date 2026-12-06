import { describe, expect, it, vi } from 'vitest';
import { DevinCliAcpLLMSource } from './devin-cli-acp.llm-source';
import { DevinAcpFirstUpdateTimeoutError, DevinAcpIdleTimeoutError } from './devin-cli-acp.execution-guard';
import { DevinAcpPhaseTimeoutError } from './devin-cli-acp.request-guard';
import { KalioMcpBridgeContextRegistry } from '../../common/kalio-mcp-bridge-context';
import type { DevinAcpPromptInput } from './devin-cli-acp.host';
import type { LLMSourceParams } from '../chat/interfaces/llm-source.interface';

function fixture(failure: Error, failRecovery = false, startup = false) {
  const prompt = vi.fn(async (_id: string, _prompt: string, turn: DevinAcpPromptInput) => {
    turn.onText('Completed'); return 'end_turn' as const;
  });
  if (!startup) prompt.mockRejectedValueOnce(failure);
  if (failRecovery) prompt.mockRejectedValueOnce(failure);
  const fresh = { sessionId: 'fresh', processEpoch: 'new-epoch', cwd: process.cwd(), resumed: false };
  const host = { ensureSession: vi.fn(async () => ({ ...fresh, sessionId: 'old', processEpoch: 'old-epoch' })),
    restartSession: vi.fn(async () => fresh), prompt,
    getStatus: () => ({ status: 'online', processEpoch: 'new-epoch' }) };
  if (startup) host.ensureSession.mockRejectedValueOnce(failure);
  const bound = vi.fn(); const audit = vi.fn();
  const source = new DevinCliAcpLLMSource({ get: async () => host } as never,
    { get: async () => ({ filesystem: false, web: false, terminal: false, source: 'default' }) } as never,
    { getToken: async () => null } as never, new KalioMcpBridgeContextRegistry());
  const params: LLMSourceParams = { messages: [{ role: 'user', content: 'Old objective' },
    { role: 'assistant', content: 'Prior work complete' }, { role: 'user', content: 'Revisit objective' }],
  tools: [], sessionId: 'branch', messageId: 'answer', externalThreadId: 'old',
  onExternalThreadBound: bound, onExternalAudit: audit,
  executionProfile: { id: 'devin', name: 'Devin', kind: 'devin-cli-acp', model: 'swe-2',
    approvalMode: 'kalio_strict', enabled: true, capabilitiesVersion: '1', createdAt: 0, updatedAt: 0 } };
  const run = async () => { const chunks = []; for await (const chunk of source.stream(params)) chunks.push(chunk); return chunks; };
  return { host, bound, audit, run, params };
}

describe('Devin source fresh-session recovery', () => {
  it('restarts and rebinds once after a silent revisit, replaying context to the fresh session', async () => {
    const f = fixture(new DevinAcpFirstUpdateTimeoutError(30_000));
    expect(await f.run()).toContainEqual({ type: 'text_delta', delta: 'Completed' });
    expect(f.host.restartSession).toHaveBeenCalledOnce();
    expect(f.bound).toHaveBeenCalledExactlyOnceWith('fresh', { processEpoch: 'new-epoch' });
    expect(f.host.prompt.mock.calls[0][1]).not.toContain('Old objective');
    expect(f.host.prompt.mock.calls[1][1]).toContain('Prior work complete');
    expect(f.host.prompt.mock.calls[1][0]).toBe('fresh');
    expect(f.audit).toHaveBeenCalledWith(expect.objectContaining({ eventName: 'devin-cli-acp.session.recovered' }));
  });

  it('does not retry an idle failure after provider activity', async () => {
    const failure = new DevinAcpIdleTimeoutError(300_000, false);
    const f = fixture(failure);
    f.host.prompt.mockReset();
    f.host.prompt.mockImplementationOnce(async (_id, _prompt, turn) => { turn.onThought('Provider started working'); throw failure; });
    await expect(f.run()).rejects.toBeInstanceOf(DevinAcpIdleTimeoutError);
    expect(f.host.restartSession).not.toHaveBeenCalled();
  });

  it('does not loop when the replacement session also fails', async () => {
    const f = fixture(new DevinAcpFirstUpdateTimeoutError(30_000), true);
    await expect(f.run()).rejects.toBeInstanceOf(DevinAcpFirstUpdateTimeoutError);
    expect(f.host.restartSession).toHaveBeenCalledOnce(); expect(f.host.prompt).toHaveBeenCalledTimes(2);
  });

  it('recovers once from a pre-prompt phase timeout', async () => {
    const f = fixture(new DevinAcpPhaseTimeoutError('initialize', 30_000), false, true);
    await f.run(); expect(f.host.restartSession).toHaveBeenCalledOnce(); expect(f.host.prompt).toHaveBeenCalledOnce();
    expect(f.bound).toHaveBeenCalledOnce();
  });

  it('passes the guard activity observer and cancellation signal into the owning bridge context', async () => {
    const registry = new KalioMcpBridgeContextRegistry(); const activity = vi.fn(); const turnAbort = new AbortController();
    const source = new DevinCliAcpLLMSource({ get: async () => ({
      ensureSession: async () => ({ sessionId: 'acp', processEpoch: 'epoch', cwd: process.cwd(), resumed: false }),
      prompt: async (_id: string, _prompt: string, turn: DevinAcpPromptInput) => {
        const release = turn.onTurnStart?.(activity, turnAbort.signal);
        const context = registry.get('branch');
        expect(context?.onBridgeActivity).toBeTypeOf('function'); expect(context?.abortSignal).toBe(turnAbort.signal);
        context?.onBridgeActivity?.({ callId: 'a', state: 'waiting' });
        expect(activity).toHaveBeenCalledWith({ callId: 'a', state: 'waiting' });
        turn.onText('Completed'); release?.(); return 'end_turn' as const;
      },
    }) } as never, { get: async () => ({ filesystem: false, web: false, terminal: false, source: 'default' }) } as never,
    { getToken: async () => 'synthetic-bridge-token' } as never, registry);
    const f = fixture(new Error('unused'));
    for await (const chunk of source.stream({ ...f.params, externalThreadId: undefined })) expect(chunk).toBeDefined();
    expect(registry.get('branch')).toBeUndefined();
  });
});
