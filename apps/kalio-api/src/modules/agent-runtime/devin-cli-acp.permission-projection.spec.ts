import { describe, expect, it, vi } from 'vitest';
import { DevinCliAcpLLMSource } from './devin-cli-acp.llm-source';
import type { DevinAcpPromptInput } from './devin-cli-acp.host';

type PermissionTool = Parameters<DevinAcpPromptInput['onPermission']>[0]['toolCall'];

async function project(toolCall: PermissionTool) {
  const approval = vi.fn(async () => 'decline' as const);
  const host = {
    ensureSession: vi.fn(async () => ({ sessionId: 'acp', cwd: 'C:/fixture', processEpoch: 'epoch', resumed: false })),
    prompt: vi.fn(async (_id: string, _prompt: string, input: DevinAcpPromptInput) => {
      expect(await input.onPermission({ sessionId: 'acp', toolCall, options: [] })).toBe('decline');
      input.onText('Permission handled.');
      return 'end_turn' as const;
    }),
  };
  const source = new DevinCliAcpLLMSource({ get: vi.fn(async () => host) } as never,
    { get: vi.fn(async () => ({ filesystem: true, terminal: true, web: false, source: 'settings' })) } as never,
    { getToken: vi.fn(async () => null) } as never, { set: vi.fn(), clear: vi.fn() } as never);
  for await (const chunk of source.stream({
    messages: [{ role: 'user', content: 'Inspect fixture' }], tools: [], sessionId: 'kalio', messageId: 'answer',
    cwd: 'C:/fixture', onNativeApprovalRequested: approval,
    executionProfile: { id: 'devin', name: 'Devin', kind: 'devin-cli-acp', model: 'swe-2-1-high',
      approvalMode: 'kalio_strict', enabled: true, capabilitiesVersion: '1', createdAt: 0, updatedAt: 0 },
  })) expect(chunk).toBeDefined();
  expect(approval).toHaveBeenCalledOnce();
  return approval.mock.calls;
}

describe('Devin native permission projection', () => {
  it('passes ACP locations and only rawInput path/command to the existing approval callback', async () => {
    const calls = await project({ toolCallId: 'read', kind: 'read', title: 'Read file', name: null,
      locations: [{ path: 'C:/fixture/source.ts', line: 42 }],
      rawInput: { path: 'C:/fixture/source.ts', command: 'type source.ts', content: 'private body', token: 'private token' },
    });
    expect(calls).toEqual([[{ method: 'devin.session.request_permission', params: {
      sessionId: 'acp', options: [], toolCall: { toolCallId: 'read', kind: 'read', title: 'Read file', name: null,
        locations: [{ path: 'C:/fixture/source.ts' }], rawInput: { path: 'C:/fixture/source.ts', command: 'type source.ts' } },
    } }]]);
  });

  it('bounds strings and locations and removes control characters', async () => {
    const calls = await project({ toolCallId: 'exec', kind: 'execute',
      locations: Array.from({ length: 15 }, () => ({ path: 'C:/fixture/\u0000file.ts' })),
      rawInput: { path: 'p'.repeat(5000), command: '\u001b[31m' + 'x'.repeat(9000), ignored: 'private body' },
    });
    expect(calls).toEqual([[expect.objectContaining({ params: expect.objectContaining({ toolCall: expect.objectContaining({
      locations: Array.from({ length: 10 }, () => ({ path: 'C:/fixture/file.ts' })),
      rawInput: { path: 'p'.repeat(2048), command: '[31m' + 'x'.repeat(4092) },
    }) }) })]]);
  });

  it.each([undefined, null, 'private body', { content: 'private body', path: 42, command: false }])(
    'does not invent details or forward unrelated rawInput: %j', async rawInput => {
      const calls = await project({ toolCallId: 'read', kind: 'read', title: 'Read file', name: null, rawInput });
      expect(calls).toEqual([[{ method: 'devin.session.request_permission', params: {
        sessionId: 'acp', options: [], toolCall: { toolCallId: 'read', kind: 'read', title: 'Read file', name: null },
      } }]]);
    });
});
