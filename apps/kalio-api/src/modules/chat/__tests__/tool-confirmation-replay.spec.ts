import { describe, expect, it, vi } from 'vitest';
import { SessionEventsService } from '../session-events.service';
import { ToolConfirmationService } from '../tool-confirmation.service';

function fixture() {
  const events = new SessionEventsService();
  const emit = vi.fn();
  events.onRuntimeEvent(emit);
  const service = new ToolConfirmationService(null, null, null, null, events);
  for (const requestId of ['native-replay', 'unrelated']) {
    service.seedPendingConfirmation({
      requestId, sessionId: 'session', toolCallId: requestId,
      toolName: 'codex_native:item/commandExecution/requestApproval', args: {}, timeoutMs: 0,
    });
  }
  return { emit, service };
}

describe('seeded confirmation runtime delivery', () => {
  it.each(['approve', 'cancel'] as const)('broadcasts %s settlement and preserves unrelated requests', async action => {
    const { emit, service } = fixture();
    if (action === 'approve') await service.resolveConfirmation('native-replay', 'session');
    else await service.cancelConfirmation('native-replay', 'session');
    expect(emit).toHaveBeenCalledOnce();
    expect(emit).toHaveBeenCalledWith('tool:confirmation_invalidated', {
      requestId: 'native-replay', sessionId: 'session', toolCallId: 'native-replay',
      reason: action === 'approve' ? 'confirmed' : 'cancelled',
    });
    expect(service.getPendingConfirmations('session').map(request => request.requestId)).toEqual(['unrelated']);
  });

  it('never broadcasts success or consumes a request for another session', async () => {
    const { emit, service } = fixture();
    expect(await service.resolveConfirmation('native-replay', 'other-session')).toBe('session_mismatch');
    expect(emit).not.toHaveBeenCalled();
    expect(service.getPendingConfirmations('session')).toHaveLength(2);
  });
});
