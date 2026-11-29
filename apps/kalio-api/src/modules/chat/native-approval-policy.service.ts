import { Injectable } from '@nestjs/common';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { ToolMeta } from '@kalio/types';
import { AllowedPathsService } from '../allowed-paths/allowed-paths.service';
import { HitlPolicyService } from '../hitl/hitl-policy.service';

export interface NativeApprovalScope {
  sessionId: string;
  turnId?: string;
  runId?: string;
  cwd?: string;
  toolMetas?: readonly ToolMeta[];
  abortSignal?: AbortSignal;
}

const rejected = (reason: string) => ({ status: 'rejected' as const, reason });

/** Applies the existing tool policy without executing the native operation a second time. */
@Injectable()
export class NativeApprovalPolicyService {
  constructor(private readonly policy: HitlPolicyService, private readonly allowedPaths: AllowedPathsService) {}

  async evaluate(input: NativeApprovalScope & {
    method: string;
    params: Record<string, unknown>;
  }): Promise<{ status: 'manual' | 'rejected'; reason?: string }> {
    const { method, params } = input;
    if (!input.cwd || !isAbsolute(input.cwd)) return rejected('Native operation has no approved project root.');
    const command = method === 'item/commandExecution/requestApproval';
    const file = method === 'item/fileChange/requestApproval';
    const name = command ? 'terminal_spawn' : file ? 'fs_write' : `codex_native:${method}`;
    const args = command ? { ...params, command: commandText(params['command']) } : params;
    const nativeDecision = await this.policy.resolveApproval({
      kind: 'tool', name: `codex_native:${method}`, args: params, sessionId: input.sessionId,
      turnId: input.turnId, runId: input.runId, abortSignal: input.abortSignal,
    }, true);
    if (nativeDecision.status === 'rejected') return rejected(nativeDecision.reason ?? 'Denied by Kalio native policy.');
    const decision = await this.policy.resolveApproval({
      kind: 'tool', name, args, sessionId: input.sessionId, turnId: input.turnId,
      runId: input.runId, abortSignal: input.abortSignal,
    }, true);
    if (decision.status === 'rejected') return rejected(decision.reason ?? 'Denied by Kalio HITL policy.');
    if (!command && !file) return rejected('Native permission grants are not supported; use scoped Kalio tools.');
    // Codex v2 file approval contains itemId/reason/grantRoot, not the actual patch paths.
    // Uncorrelated provider metadata cannot authorize a mutation; Kalio fs tools retain full policy checks.
    if (file) return rejected('Native file approvals lack correlated changed paths; use scoped Kalio filesystem tools.');
    if (!input.toolMetas?.some(tool => tool.name === name)) return rejected(`Tool ${name} is outside the effective Kalio allowlist.`);
    if (!await this.allowedPaths.isAllowed(input.cwd)) return rejected('Project root is outside allowed roots.');
    if (command) {
      const cwd = params['cwd'];
      if (!commandText(params['command']) || typeof cwd !== 'string' || !within(input.cwd, cwd)
        || !await this.allowedPaths.isAllowedWithinRoot(cwd, input.cwd)) return rejected('Native command or working directory is outside policy.');
    }
    // Native escalation bypasses the execution sandbox. No global auto/bypass or command prefix
    // can prove the entire shell program stays in scope; retain explicit full-payload human HITL.
    return { status: 'manual', reason: 'Native operation requires explicit Kalio approval.' };
  }
}

function commandText(value: unknown): string {
  return typeof value === 'string' ? value.trim()
    : Array.isArray(value) && value.length > 0 && value.every(part => typeof part === 'string') ? value.join(' ') : '';
}

function within(root: string, target: string): boolean {
  if (!isAbsolute(target)) return false;
  const path = relative(resolve(root), resolve(target));
  return path === '' || (path !== '..' && !path.startsWith(`..${sep}`) && !isAbsolute(path));
}
