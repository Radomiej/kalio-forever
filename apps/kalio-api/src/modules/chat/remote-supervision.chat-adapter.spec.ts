import { describe, expect, it, vi } from 'vitest';
import { RemoteSupervisionChatAdapter } from './remote-supervision.chat-adapter';

function harness() {
  const session = { id: 'session-1', title: 'Review', updatedAt: 10, createdAt: 1, personaId: 'persona-1',
    runtimeContext: undefined, projectId: undefined, parentSessionId: undefined };
  const row: { id: string; kind: string; status: string; sessionId: string; turnId: string; runId: string;
    toolCallId: string; revision: number; payload: Record<string, unknown>; continuation: Record<string, unknown>;
    createdAt: Date } = {
    id: 'approval-1', kind: 'tool_confirmation', status: 'pending', sessionId: 'session-1',
    turnId: 'turn-1', runId: 'run-1', toolCallId: 'call-1', revision: 2,
    payload: { toolName: 'terminal_spawn', args: { command: 'pwd' } },
    continuation: { executionState: 'pending' }, createdAt: new Date(100),
  };
  const sessions = { list: vi.fn().mockResolvedValue([session]), get: vi.fn().mockResolvedValue(session), getMessages: vi.fn().mockResolvedValue([]) };
  const active = { isActive: vi.fn().mockReturnValue(true) };
  const hitl = { listPendingForSessions: vi.fn().mockResolvedValue([row]), getById: vi.fn().mockImplementation(async () => row) };
  const dispatch = { resolveConfirmation: vi.fn().mockResolvedValue('resolved'), cancelConfirmation: vi.fn().mockResolvedValue('rejected') };
  const native = { resolve: vi.fn().mockResolvedValue(true) };
  const pipeline = { submit: vi.fn().mockResolvedValue(undefined) };
  const gateway = { emitSessionEvent: vi.fn() };
  const adapter = new RemoteSupervisionChatAdapter(sessions as never, active as never, hitl as never, dispatch as never, native as never, pipeline as never, gateway as never);
  return { adapter, row, hitl, dispatch, native, pipeline, sessions, gateway };
}

describe('RemoteSupervisionChatAdapter', () => {
  it('T-74: projects a route decision with its options and answers it with approve + optionId', async () => {
    const { row, hitl, dispatch, sessions, native, pipeline, gateway } = harness();
    row.kind = 'route_decision';
    row.payload = { question: 'Ship or research?', routerLabel: 'Router', options: [{ id: 'artifact', label: 'Artifact' }, { id: 7 }] };
    const registry = { answer: vi.fn().mockResolvedValue('resumed') };
    const adapter = new RemoteSupervisionChatAdapter(sessions as never, { isActive: vi.fn() } as never, hitl as never, dispatch as never,
      native as never, pipeline as never, gateway as never, registry as never);
    const approval = (await adapter.snapshot()).approvals[0]!;
    expect(approval).toMatchObject({ kind: 'route_decision', decisionAvailable: true, question: 'Ship or research?',
      toolName: 'Router', options: [{ id: 'artifact', label: 'Artifact' }] });
    const input = { approvalId: approval.id, revision: approval.revision, argsSha256: approval.argsSha256, deviceId: 'device-1' };
    await expect(adapter.decide({ ...input, decision: 'deny' })).resolves.toEqual({ status: 'rejected' });
    await expect(adapter.decide({ ...input, decision: 'approve' })).resolves.toEqual({ status: 'rejected' });
    await expect(adapter.decide({ ...input, decision: 'approve', optionId: 'artifact' })).resolves.toEqual({ status: 'settled' });
    expect(registry.answer).toHaveBeenCalledWith({ id: 'approval-1', revision: 2, optionId: 'artifact', source: 'Remote device device-1' });
    registry.answer.mockResolvedValueOnce('stale');
    await expect(adapter.decide({ ...input, decision: 'approve', optionId: 'artifact' })).resolves.toEqual({ status: 'stale' });
    expect(dispatch.resolveConfirmation).not.toHaveBeenCalled();
  });
  it('projects a pending approval with availability and SHA-256 revision/digest', async () => {
    const { adapter, hitl } = harness();
    const result = await adapter.snapshot();
    expect(hitl.listPendingForSessions).toHaveBeenCalledWith(['session-1']);
    expect(result.approvals[0]).toMatchObject({ id: 'approval-1', decisionAvailable: true, kind: 'tool_confirmation' });
    expect(result.approvals[0]?.revision).toMatch(/^[a-f0-9]{64}$/);
    expect(result.approvals[0]?.argsSha256).toMatch(/^[a-f0-9]{64}$/);
  });
  it('shortens oversized arguments and leaves their decision to the desktop', async () => {
    const { adapter, row, dispatch } = harness();
    row.payload = { toolName: 'fs_write', args: { path: 'a.txt', content: 'x'.repeat(40_000) } };
    const approval = (await adapter.snapshot()).approvals[0]!;
    expect(approval).toMatchObject({ decisionAvailable: false, availabilityReason: 'desktop_only', args: { path: 'a.txt' } });
    expect(JSON.stringify(approval.args).length).toBeLessThan(2_000);
    await expect(adapter.decide({ approvalId: approval.id, revision: approval.revision, argsSha256: approval.argsSha256, decision: 'approve', deviceId: 'device-1' }))
      .resolves.toEqual({ status: 'stale' });
    expect(dispatch.resolveConfirmation).not.toHaveBeenCalled();
  });
  it('tells the phone why the last reply is missing, but not while a turn runs or after a good one', async () => {
    const { row, hitl, dispatch, sessions, native, pipeline, gateway } = harness();
    expect(row.sessionId).toBe('session-1');
    const active = { isActive: vi.fn().mockReturnValue(false) };
    const journal = { getLatestForSession: vi.fn().mockResolvedValue({ id: 'run-9', status: 'failed', errorMessage: 'provider unreachable', updatedAt: 50 }) };
    const adapter = new RemoteSupervisionChatAdapter(sessions as never, active as never, hitl as never, dispatch as never,
      native as never, pipeline as never, gateway as never, undefined, undefined, journal as never);
    expect((await adapter.session('session-1'))?.messages).toEqual([
      { id: 'run-failure:run-9', sessionId: 'session-1', role: 'system', createdAt: 50, content: 'The last reply failed: provider unreachable' }]);
    journal.getLatestForSession.mockResolvedValueOnce({ id: 'run-10', status: 'completed', updatedAt: 60 });
    expect((await adapter.session('session-1'))?.messages).toEqual([]);
    active.isActive.mockReturnValue(true);
    expect((await adapter.session('session-1'))?.messages).toEqual([]);
  });
  it('rejects stale fingerprints without settlement', async () => {
    const { adapter, dispatch } = harness();
    await expect(adapter.decide({ approvalId: 'approval-1', revision: 'stale', argsSha256: 'stale', decision: 'approve', deviceId: 'device-1' }))
      .resolves.toEqual({ status: 'stale' });
    expect(dispatch.resolveConfirmation).not.toHaveBeenCalled();
  });
  it('accepts only one current approval after local settlement changes its durable state', async () => {
    const { adapter, row, dispatch } = harness();
    const approval = (await adapter.snapshot()).approvals[0]!;
    const input = { approvalId: approval.id, revision: approval.revision, argsSha256: approval.argsSha256, decision: 'approve' as const, deviceId: 'device-1' };
    await expect(adapter.decide(input)).resolves.toEqual({ status: 'settled' });
    row.status = 'approved';
    await expect(adapter.decide(input)).resolves.toEqual({ status: 'stale' });
    expect(dispatch.resolveConfirmation).toHaveBeenCalledTimes(1);
  });
  it('returns stale when the existing local settlement reports a lost CAS race', async () => {
    const { adapter, dispatch } = harness();
    dispatch.resolveConfirmation.mockResolvedValueOnce('not_found');
    const approval = (await adapter.snapshot()).approvals[0]!;
    await expect(adapter.decide({ approvalId: approval.id, revision: approval.revision, argsSha256: approval.argsSha256, decision: 'approve', deviceId: 'device-1' }))
      .resolves.toEqual({ status: 'stale' });
  });
  it('settles persisted native Codex approval through the native resolver', async () => {
    const { adapter, row, native, dispatch } = harness();
    row.kind = 'tool_confirmation';
    row.payload = { toolName: 'codex_native:terminal', nativeApproval: true, nativeMethod: 'terminal', args: { method: 'terminal', params: {} } };
    row.continuation = { version: 1, kind: 'codex_native_approval', executionState: 'pending', sessionId: 'session-1', turnId: 'turn-1', runId: 'run-1' };
    const approval = (await adapter.snapshot()).approvals[0]!;
    expect(approval).toMatchObject({ kind: 'native_approval', decisionAvailable: true });
    await expect(adapter.decide({ approvalId: approval.id, revision: approval.revision, argsSha256: approval.argsSha256, decision: 'approve', deviceId: 'device-1' }))
      .resolves.toEqual({ status: 'settled' });
    expect(native.resolve).toHaveBeenCalledWith('approval-1', 'session-1', 'accept', 'Remote device device-1');
    expect(dispatch.resolveConfirmation).not.toHaveBeenCalled();
  });
  it('keeps native approval markers out of the generic tool dispatcher', async () => {
    const { adapter, row, dispatch, native } = harness();
    row.payload = { toolName: 'codex_native:terminal', nativeApproval: true, args: { method: 'terminal', params: {} } };
    row.continuation = { kind: 'wrong_native_family', executionState: 'pending' };
    const approval = (await adapter.snapshot()).approvals[0]!;
    expect(approval.decisionAvailable).toBe(false);
    await expect(adapter.decide({ approvalId: approval.id, revision: approval.revision,
      argsSha256: approval.argsSha256, decision: 'approve', deviceId: 'device-1' }))
      .resolves.toEqual({ status: 'stale' });
    expect(dispatch.resolveConfirmation).not.toHaveBeenCalled();
    expect(native.resolve).not.toHaveBeenCalled();
  });

  it('submits a prompt through the pipeline with the session persona and reports unknown sessions', async () => {
    const { adapter, pipeline, sessions } = harness();
    await expect(adapter.submitPrompt({ sessionId: 'session-1', content: 'hello' })).resolves.toBe('accepted');
    expect(pipeline.submit).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'session-1', content: 'hello', personaId: 'persona-1' }), expect.any(Function));
    sessions.get.mockRejectedValueOnce(Object.assign(new Error('nf'), { status: 404 }));
    await expect(adapter.submitPrompt({ sessionId: 'missing', content: 'x' })).resolves.toBe('session_not_found');
    expect(pipeline.submit).toHaveBeenCalledTimes(1);
  });
  it('T-17: refuses a workflow child before the pipeline, emitting nothing (judge condition 7)', async () => {
    const { adapter, pipeline, sessions, gateway } = harness();
    sessions.get.mockResolvedValueOnce({ id: 'arch-r-root', personaId: 'default', runtimeContext: { runtimeKind: 'agent-flow-root' } });
    await expect(adapter.submitPrompt({ sessionId: 'arch-r-root', content: 'x' })).resolves.toBe('session_not_found');
    expect(pipeline.submit).not.toHaveBeenCalled();
    expect(gateway.emitSessionEvent).not.toHaveBeenCalled();
  });
  it('REGRESSION: broadcasts remote turn events to web subscribers of the session', async () => {
    const { adapter, pipeline, gateway } = harness();
    pipeline.submit.mockImplementationOnce(async (_payload: unknown, send: (event: string, data: unknown) => void) => {
      send('chat:chunk', { sessionId: 'session-1', content: 'hi' });
      send('chat:done', { sessionId: 'session-1' });
    });
    await expect(adapter.submitPrompt({ sessionId: 'session-1', content: 'hello' })).resolves.toBe('accepted');
    expect(gateway.emitSessionEvent.mock.calls.map((call) => call[1])).toEqual(['chat:chunk', 'chat:done']);
    expect(gateway.emitSessionEvent).toHaveBeenCalledWith('session-1', 'chat:chunk', { sessionId: 'session-1', content: 'hi' });
  });
  it('reports a failed submission as session_busy instead of acknowledging it', async () => {
    const { adapter, pipeline } = harness();
    pipeline.submit.mockRejectedValueOnce(new Error('boom'));
    await expect(adapter.submitPrompt({ sessionId: 'session-1', content: 'hello' })).resolves.toBe('session_busy');
  });
  it.each(['QUEUE_FULL', 'QUEUE_DROPPED', 'RUNTIME_PERSISTENCE_FAILED'])('rejects when admission emits %s', async (code) => {
    const { adapter, pipeline } = harness();
    pipeline.submit.mockImplementationOnce(async (_payload: unknown, send: (event: string, data: unknown) => void) => {
      send('chat:error', { sessionId: 'session-1', code, message: 'refused', hadContent: false });
    });
    await expect(adapter.submitPrompt({ sessionId: 'session-1', content: 'hello' })).resolves.toBe('session_busy');
  });
  it('acknowledges on the first admission emit without waiting for the turn to finish', async () => {
    const { adapter, pipeline } = harness();
    let finishTurn: () => void = () => undefined;
    pipeline.submit.mockImplementationOnce((_payload: unknown, send: (event: string, data: unknown) => void) => {
      send('chat:queued', { sessionId: 'session-1', queueLength: 1, position: 1 });
      return new Promise<void>((resolve) => { finishTurn = resolve; });
    });
    await expect(adapter.submitPrompt({ sessionId: 'session-1', content: 'hello' })).resolves.toBe('accepted');
    finishTurn();
  });
  it('treats an in-turn LLM error as an admitted prompt', async () => {
    const { adapter, pipeline } = harness();
    pipeline.submit.mockImplementationOnce(async (_payload: unknown, send: (event: string, data: unknown) => void) => {
      send('chat:error', { sessionId: 'session-1', code: 'LLM_ERROR', message: 'provider down', hadContent: false });
    });
    await expect(adapter.submitPrompt({ sessionId: 'session-1', content: 'hello' })).resolves.toBe('accepted');
  });
});
