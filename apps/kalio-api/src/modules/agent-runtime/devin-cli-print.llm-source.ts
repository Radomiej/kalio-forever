import { Injectable, Logger } from '@nestjs/common';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import type { ILLMSource, LLMSourceParams } from '../chat/interfaces/llm-source.interface';
import type { InternalLLMChunk } from '../chat/interfaces/llm-chunk.types';
import type { ContextManagedLLMMessage } from '../../common/utils/context-managed-llm-message.util';
import { resolveDevinCliPath } from './devin-cli-model-catalog.service';
import { DevinPrintRunner } from './devin-cli-print.runner';
import { DevinStructuredOutput, DevinStructuredOutputError } from './devin-structured-output';

const HEADLESS_PREFIX = 'Headless worker run: do not load skills, do not call any MCP server or read external docs/boards; use only local file read, search and shell tools in this directory.';
const REJECTION = 'rejected a tool call that requires confirmation';
const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;
const EXIT_DRAIN_MS = 2000;
const REAP_WAIT_MS = 15_000;

@Injectable()
export class DevinCliPrintLLMSource implements ILLMSource {
  private readonly logger = new Logger(DevinCliPrintLLMSource.name);

  constructor(private readonly runner: DevinPrintRunner = new DevinPrintRunner()) {}

  async *stream(params: LLMSourceParams): AsyncGenerator<InternalLLMChunk> {
    if (params.toolsDisabled) throw new Error('LLM_TOOLS_DISABLED_UNSUPPORTED');
    const profile = params.executionProfile;
    if (!profile || profile.kind !== 'devin-cli-print') {
      throw new Error('Devin print source requires a devin-cli-print execution profile.');
    }
    if (params.tools.length > 0 || (params.providerToolNames?.length ?? 0) > 0) {
      await params.onExternalAudit?.({ eventName: 'devin.tools.omitted', status: 'started',
        data: { toolCount: params.tools.length, providerToolCount: params.providerToolNames?.length ?? 0 } });
    }
    if (params.abortSignal?.aborted) {
      await params.onExternalAudit?.({ eventName: 'devin.print.cancelled', status: 'cancelled' });
      return;
    }
    const permissionMode = this.permissionMode();
    const resumed = Boolean(params.externalThreadId);
    const startedAt = Date.now();
    let tempDir: string | undefined;
    try {
      // Print mode has no schema flag: prompt the JSON contract and validate the final answer locally, as ACP does.
      const structured = params.structuredOutput ? new DevinStructuredOutput(params.structuredOutput) : undefined;
      tempDir = await mkdtemp(join(tmpdir(), 'kalio-devin-print-'));
      const exportPath = join(tempDir, 'export.json');
      const promptPath = join(tempDir, 'prompt.txt');
      await writeFile(promptPath, `${HEADLESS_PREFIX}\n\n${buildPrompt(params.messages, resumed)}`
        + (structured ? `\n\n${structured.instruction}` : ''), 'utf8');
      const args = ['--model', profile.model, '--permission-mode', permissionMode,
        '--respect-workspace-trust', 'false', '--export', exportPath, '--prompt-file', promptPath, '-p'];
      if (params.externalThreadId) args.push('-r', params.externalThreadId);
      await params.onExternalAudit?.({ eventName: 'devin.print.started', status: 'started',
        data: { model: profile.model, permissionMode, resumed } });
      const result = await this.run(args, params);
      if (result.cancelled) {
        await params.onExternalAudit?.({ eventName: 'devin.print.cancelled', status: 'cancelled' });
        return;
      }
      if (result.timedOut) throw new Error('DEVIN_PRINT_TIMEOUT');
      if (!resumed) await this.bindExport(exportPath, params);
      if (result.exitCode !== 0) throw new Error(`DEVIN_PRINT_FAILED: exit ${result.exitCode}`);
      const output = result.stdout.trim();
      if (!output && result.rejected) {
        throw new Error(`DEVIN_PRINT_TOOL_REJECTED: Devin needed a tool that permission mode "${permissionMode}" does not allow in print mode.`);
      }
      if (!output) throw new Error('DEVIN_PRINT_EMPTY_OUTPUT');
      let structuredValue: unknown;
      if (structured) {
        structured.onText(output);
        structuredValue = structured.result();
      }
      await params.onExternalAudit?.({ eventName: 'devin.print.completed', status: 'completed',
        data: { durationMs: Date.now() - startedAt, exitCode: result.exitCode, outputChars: output.length } });
      yield { type: 'text_delta', delta: output };
      if (structured) yield { type: 'structured_output', value: structuredValue };
      yield { type: 'done' };
    } catch (error) {
      if (error instanceof DevinStructuredOutputError) {
        await params.onExternalAudit?.({ eventName: 'devin.print.failed', status: 'failed', data: { reason: error.code } });
        throw error;
      }
      const reason = error instanceof Error && /^DEVIN_PRINT_[A-Z_]+(?::|$)/.test(error.message)
        ? error.message.split(':')[0]! : 'DEVIN_PRINT_FAILED';
      this.logger.warn(`Devin print failed: ${reason}`);
      await params.onExternalAudit?.({ eventName: 'devin.print.failed', status: 'failed', data: { reason } });
      // eslint-disable-next-line preserve-caught-error -- Do not expose raw process errors through Error.cause.
      throw new Error(error instanceof Error && error.message.startsWith(`${reason}:`) ? error.message : reason);
    } finally {
      if (tempDir) await rm(tempDir, { recursive: true, force: true });
    }
  }

  private permissionMode(): 'auto' | 'accept-edits' | 'smart' {
    const mode = process.env['DEVIN_PRINT_PERMISSION_MODE'];
    if (mode === undefined || mode === 'auto') return 'auto';
    if (mode === 'accept-edits' || mode === 'smart') return mode;
    this.logger.warn('Invalid DEVIN_PRINT_PERMISSION_MODE; using auto.');
    return 'auto';
  }

  private async bindExport(path: string, params: LLMSourceParams): Promise<void> {
    let exported: unknown;
    try {
      exported = JSON.parse(await readFile(path, 'utf8'));
    } catch {
      this.logger.debug('Devin print session export unavailable or invalid.');
      return;
    }
    if (exported && typeof exported === 'object' && 'session_id' in exported && typeof exported.session_id === 'string') {
      await params.onExternalThreadBound?.(exported.session_id, { processEpoch: `devin-print:${exported.session_id}` });
    }
  }

  /** Lets buffered stdout drain briefly, then reaps processes the run left behind and releases the pipes. */
  private async settleAfterExit(child: ChildProcessWithoutNullStreams, reaped: Promise<void>): Promise<void> {
    if (!child.stdout.readableEnded) {
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, EXIT_DRAIN_MS);
        child.stdout.once('end', () => { clearTimeout(timer); resolve(); });
      });
    }
    let reapTimer: NodeJS.Timeout | undefined;
    const reapedInTime = await Promise.race([
      reaped.then(() => true),
      new Promise<boolean>((resolve) => { reapTimer = setTimeout(() => resolve(false), REAP_WAIT_MS); }),
    ]);
    clearTimeout(reapTimer);
    if (!reapedInTime) this.logger.warn('Devin print leftover-process reaper did not finish in time.');
    child.stdout.destroy();
    child.stderr.destroy();
  }

  private run(args: string[], params: LLMSourceParams): Promise<{
    stdout: string; exitCode: number | null; rejected: boolean; cancelled?: boolean; timedOut?: boolean;
  }> {
    if (params.abortSignal?.aborted) return Promise.resolve({ stdout: '', exitCode: null, rejected: false, cancelled: true });
    const child = this.runner.spawn(resolveDevinCliPath(), args, {
      cwd: params.cwd?.trim() || process.env['WORKSPACE_ROOT']?.trim() || process.cwd(), shell: false, windowsHide: true,
      // On POSIX the child leads a process group so its MCP servers can be killed with it.
      ...(process.platform === 'win32' ? {} : { detached: true }),
    });
    // The prompt comes from --prompt-file; an open stdin pipe could make a non-TTY CLI wait for input.
    child.stdin.end();
    const reaped = this.runner.startReaper(child);
    return new Promise((resolve, reject) => {
      let stdout = '';
      let stderr = Buffer.alloc(0);
      let rejected = false;
      let stopping = false;
      const timeout = Number(process.env['DEVIN_PRINT_TIMEOUT_MS']);
      const timeoutMs = Number.isFinite(timeout) && timeout > 0 ? Math.min(timeout, 2_147_483_647) : DEFAULT_TIMEOUT_MS;
      const cleanup = () => {
        clearTimeout(timer);
        params.abortSignal?.removeEventListener('abort', abort);
      };
      const stop = (cancelled: boolean) => {
        if (stopping) return;
        stopping = true;
        cleanup();
        void this.runner.killTree(child).then(() => {
          resolve({ stdout: '', exitCode: null, rejected, cancelled, timedOut: !cancelled });
        }, () => reject(new Error('DEVIN_PRINT_KILL_FAILED')));
      };
      const abort = () => stop(true);
      const timer = setTimeout(() => stop(false), timeoutMs);
      child.stdout.setEncoding('utf8');
      child.stdout.on('data', (data: string) => { stdout += data; });
      child.stderr.on('data', (data: Buffer) => {
        // Classify across chunk boundaries while retaining at most 4 KiB of stderr.
        const tail = data.subarray(-4096);
        rejected ||= stderr.toString('utf8').includes(REJECTION) || data.includes(REJECTION)
          || Buffer.concat([stderr.subarray(-(REJECTION.length - 1)), data.subarray(0, REJECTION.length)]).includes(REJECTION);
        stderr = Buffer.concat([stderr.subarray(Math.max(0, stderr.length - (4096 - tail.length))), tail]);
      });
      child.once('error', () => {
        if (stopping) return;
        stopping = true;
        cleanup();
        reject(new Error('DEVIN_PRINT_FAILED'));
      });
      // 'exit', not 'close': an MCP server Devin started can inherit stdout and keep it open after Devin exits,
      // so 'close' may never fire (observed on Windows with Devin CLI 3000.11.234).
      child.once('exit', (exitCode) => {
        if (stopping) return;
        stopping = true;
        cleanup();
        void this.settleAfterExit(child, reaped).then(() => resolve({ stdout, exitCode, rejected }));
      });
      params.abortSignal?.addEventListener('abort', abort, { once: true });
      if (params.abortSignal?.aborted) abort();
    });
  }
}

function buildPrompt(messages: ContextManagedLLMMessage[], resumed: boolean): string {
  const contentText = (content: ContextManagedLLMMessage['content']) => typeof content === 'string' ? content
    : content.filter((part) => part.type === 'text').map((part) => part.text).join('\n');
  if (resumed) {
    const latest = [...messages].reverse().find((message) => message.role === 'user');
    return (latest && contentText(latest.content)) || 'Continue the current task.';
  }
  return messages.filter((message) => message.role !== 'system')
    .map((message) => `${message.role.toUpperCase()}:\n${contentText(message.content)}`).join('\n\n') || 'Continue the current task.';
}
