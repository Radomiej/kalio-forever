import { InternalServerErrorException, Logger, NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { rejectWorkflowChildSend } from './workflow-child-send-guard';

const logger = new Logger('test');
const sessions = (result: unknown) => ({ get: vi.fn(async () => {
  if (result instanceof Error) throw result;
  return result;
}) });

describe('rejectWorkflowChildSend (T-17 §12.2 gaps 1 and 8)', () => {
  it('replies to the sender with the read-only error for a workflow branch', async () => {
    const reply = vi.fn();
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    await expect(rejectWorkflowChildSend(sessions({ id: 'c', runtimeContext: { runtimeKind: 'agent-flow-branch' } }) as never, 'c', reply, logger)).resolves.toBe(true);
    expect(reply).toHaveBeenCalledWith({ sessionId: 'c', code: 'QUEUE_DROPPED', message: 'This is a workflow step. Send messages in the host chat.', hadContent: false });
  });

  it.each([
    ['a host chat', { id: 'h', runtimeContext: { runtimeKind: 'chat', architectureContext: { schemaId: 'lab' } } }],
    ['a subagent with inherited workflow fields', { id: 's', runtimeContext: { runtimeKind: 'subagent', architectureContext: { architectureRunId: 'r' } } }],
    ['an unknown session (404 passes, as today)', new NotFoundException('Session not found: x')],
  ])('lets %s through', async (_label, result) => {
    const reply = vi.fn();
    await expect(rejectWorkflowChildSend(sessions(result) as never, 'x', reply, logger)).resolves.toBe(false);
    expect(reply).not.toHaveBeenCalled();
  });

  it('logs and rethrows any other lookup failure', async () => {
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const failure = new InternalServerErrorException('db down');
    await expect(rejectWorkflowChildSend(sessions(failure) as never, 'x', vi.fn(), logger)).rejects.toBe(failure);
    expect(error).toHaveBeenCalledWith(expect.stringContaining('Workflow child check failed session=x'));
  });
});
