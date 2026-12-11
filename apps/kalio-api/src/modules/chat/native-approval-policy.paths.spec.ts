import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, symlinkSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { AllowedPathsService } from '../allowed-paths/allowed-paths.service';
import { HitlPolicyService } from '../hitl/hitl-policy.service';
import { NativeApprovalPolicyService } from './native-approval-policy.service';
import type { ToolMeta } from '@kalio/types';

describe('native project boundary with two globally allowed roots', () => {
  let temporary: string;
  let project: string;
  let junction: string;
  let service: NativeApprovalPolicyService;
  beforeEach(() => {
    temporary = mkdtempSync(join(tmpdir(), 'kalio-native-policy-'));
    project = join(temporary, 'project');
    const external = join(temporary, 'external');
    mkdirSync(project);
    mkdirSync(external);
    junction = join(project, 'link');
    symlinkSync(external, junction, process.platform === 'win32' ? 'junction' : 'dir');
    const drizzle = { db: { select: () => ({ from: vi.fn().mockResolvedValue([{ path: project }, { path: external }]) }) } };
    const paths = new AllowedPathsService(drizzle as never);
    const policy = new HitlPolicyService({ getConfig: async () => ({ mode: 'bypass', rules: [] }) } as never, {} as never);
    service = new NativeApprovalPolicyService(policy, paths);
  });
  afterEach(() => {
    if (!temporary.startsWith(resolve(tmpdir()) + sep)) throw new Error('Unexpected fixture cleanup root');
    rmSync(temporary, { recursive: true, force: true });
  });

  it('denies native command cwd through a junction into another globally allowed root', async () => {
    expect(await service.evaluate({ sessionId: 's1', cwd: project, toolMetas: [{ name: 'terminal_spawn' } as ToolMeta],
      method: 'item/commandExecution/requestApproval', params: { command: 'git status', cwd: junction } })).toMatchObject({ status: 'rejected' });
  });

  it('denies a new file below a junction even when the external root is globally allowed', async () => {
    expect(await service.evaluate({ sessionId: 's1', cwd: project, toolMetas: [{ name: 'fs_write' } as ToolMeta],
      method: 'item/fileChange/requestApproval', params: { changes: [{ path: join(junction, 'new.txt') }] } })).toMatchObject({ status: 'rejected' });
  });

  it('denies a grantRoot junction even when the individual change is in the project', async () => {
    expect(await service.evaluate({ sessionId: 's1', cwd: project, toolMetas: [{ name: 'fs_write' } as ToolMeta],
      method: 'item/fileChange/requestApproval', params: { grantRoot: junction, changes: [{ path: 'new.txt' }] } })).toMatchObject({ status: 'rejected' });
  });
});
