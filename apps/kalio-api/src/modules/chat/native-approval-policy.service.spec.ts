import { describe, expect, it, vi } from 'vitest';
import { resolve } from 'node:path';
import type { HitlConfig, ToolMeta } from '@kalio/types';
import { HitlPolicyService } from '../hitl/hitl-policy.service';
import { NativeApprovalPolicyService } from './native-approval-policy.service';

const root = resolve('project-fixture');
const terminal = { name: 'terminal_spawn' } as ToolMeta;
const write = { name: 'fs_write' } as ToolMeta;

function fixture(config: Partial<HitlConfig> = {}) {
  const policy = new HitlPolicyService({ getConfig: async () => ({ mode: 'bypass', rules: [], ...config }) } as never, {} as never);
  const paths = { isAllowed: vi.fn().mockResolvedValue(true), isAllowedWithinRoot: vi.fn().mockResolvedValue(true) };
  const service = new NativeApprovalPolicyService(policy, paths as never);
  const request = {
    sessionId: 's1', cwd: root, toolMetas: [terminal, write],
    method: 'item/commandExecution/requestApproval',
    params: { command: 'git status', cwd: root } as Record<string, unknown>,
  };
  return { service, request, paths };
}

describe('NativeApprovalPolicyService shared policy', () => {
  it('honors terminal hard-deny before an operator can approve', async () => {
    const { service, request } = fixture();
    request.params.command = 'powershell -Command "Remove-Item C:/private"';
    expect(await service.evaluate(request)).toMatchObject({ status: 'rejected', reason: expect.stringContaining('inspector.delete') });
  });

  it('honors configured command deny rules in bypass mode', async () => {
    const { service, request } = fixture({ rules: [{ id: 'no-git', kind: 'tool', name: 'terminal_spawn', executable: 'git', decision: 'deny' }] });
    expect(await service.evaluate(request)).toEqual({ status: 'rejected', reason: 'Denied by HITL rule no-git.' });
  });

  it('requires full-command human review even when bypass or a prefix rule allows it', async () => {
    const { service, request } = fixture({ rules: [{ id: 'git', kind: 'tool', name: 'terminal_spawn', executable: 'git', decision: 'allow' }] });
    request.params.command = 'git status; Get-Content C:/private/MEMORY.md';
    expect(await service.evaluate(request)).toMatchObject({ status: 'manual' });
  });

  it('rejects commands outside the effective tool allowlist', async () => {
    const { service, request } = fixture();
    expect(await service.evaluate({ ...request, toolMetas: [write] })).toMatchObject({ status: 'rejected', reason: expect.stringContaining('allowlist') });
  });

  it.each([undefined, '', 'relative'])('rejects missing/relative project root %s', async cwd => {
    const { service, request } = fixture();
    expect(await service.evaluate({ ...request, cwd })).toMatchObject({ status: 'rejected' });
  });

  it('rejects sibling project cwd and canonical path denial', async () => {
    const { service, request, paths } = fixture();
    request.params.cwd = `${root}-other`;
    expect(await service.evaluate(request)).toMatchObject({ status: 'rejected' });
    request.params.cwd = root;
    paths.isAllowed.mockResolvedValue(false);
    expect(await service.evaluate(request)).toMatchObject({ status: 'rejected' });
  });

  it('rejects file changes even when hypothetical provider path metadata appears in-project', async () => {
    const { service, request } = fixture();
    request.method = 'item/fileChange/requestApproval';
    request.params = { changes: [{ path: 'src/file.ts', diff: '+example' }] };
    expect(await service.evaluate(request)).toMatchObject({ status: 'rejected' });
    request.params = { changes: [{ path: '../other/file.ts' }] };
    expect(await service.evaluate(request)).toMatchObject({ status: 'rejected' });
  });

  it('rejects file root grants without changed paths and broad native permissions', async () => {
    const { service, request } = fixture();
    expect(await service.evaluate({ ...request, method: 'item/fileChange/requestApproval', params: { grantRoot: root } })).toMatchObject({ status: 'rejected' });
    expect(await service.evaluate({ ...request, method: 'item/permissions/requestApproval', params: { permissions: { network: { enabled: true } } } })).toMatchObject({ status: 'rejected' });
  });

  it('applies filesystem hard-deny rules before refusing uncorrelated native files', async () => {
    const { service, request } = fixture({ rules: [{ id: 'deny-write', kind: 'tool', name: 'fs_write', decision: 'deny' }] });
    request.method = 'item/fileChange/requestApproval';
    request.params = { changes: [{ path: 'src/private.ts', diff: '+private' }] };
    expect(await service.evaluate(request)).toMatchObject({ status: 'rejected', reason: 'Denied by HITL rule deny-write.' });
  });

  it('never calls an auto approval model for native escalation', async () => {
    const decision = { evaluateApproval: vi.fn().mockResolvedValue({ agree: true }) };
    const policy = new HitlPolicyService({ getConfig: async () => ({ mode: 'auto', autoPersonaId: 'model', rules: [] }) } as never, decision as never);
    const service = new NativeApprovalPolicyService(policy, { isAllowed: vi.fn().mockResolvedValue(true), isAllowedWithinRoot: vi.fn().mockResolvedValue(true) } as never);
    const { request } = fixture();
    expect(await service.evaluate(request)).toMatchObject({ status: 'manual' });
    expect(decision.evaluateApproval).not.toHaveBeenCalled();
  });

  it('does not authorize native deletion from hypothetical changes metadata', async () => {
    const { service, request } = fixture();
    request.method = 'item/fileChange/requestApproval';
    request.params = { changes: [{ path: 'src/file.ts', kind: 'delete' }] };
    expect(await service.evaluate({ ...request, toolMetas: [write, { name: 'fs_delete' } as ToolMeta] }))
      .toMatchObject({ status: 'rejected' });
  });

  it('also honors explicit native method deny rules', async () => {
    const { service, request } = fixture({ rules: [{ id: 'native-deny', kind: 'tool', name: 'codex_native:item/commandExecution/requestApproval', decision: 'deny' }] });
    expect(await service.evaluate(request)).toEqual({ status: 'rejected', reason: 'Denied by HITL rule native-deny.' });
  });
});
