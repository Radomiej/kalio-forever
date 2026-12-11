import { afterEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { access, readFile, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { ChildProcessWithoutNullStreams } from 'node:child_process';
import { Logger } from '@nestjs/common';
import type { ExecutionProfile } from '@kalio/types';
import type { LLMSourceParams } from '../chat/interfaces/llm-source.interface';
import type { InternalLLMChunk } from '../chat/interfaces/llm-chunk.types';
import { DevinCliPrintLLMSource } from './devin-cli-print.llm-source';
import { DevinPrintRunner } from './devin-cli-print.runner';
import { ProfiledLLMSource } from './profiled-llm-source';

const profile: ExecutionProfile = {
  id: 'devin-print', name: 'Devin print', kind: 'devin-cli-print', model: 'swe-2-1-high',
  approvalMode: 'kalio_strict', enabled: true, capabilitiesVersion: '1', createdAt: 1, updatedAt: 1,
};
const prefix = 'Headless worker run: do not load skills, do not call any MCP server or read external docs/boards; use only local file read, search and shell tools in this directory.';
const warning = 'warning: rejected a tool call that requires confirmation. Running in non-interactive mode.';

function params(overrides: Partial<LLMSourceParams> = {}): LLMSourceParams {
  return {
    executionProfile: profile, sessionId: 'session', messageId: 'message', tools: [],
    messages: [{ role: 'system', content: 'Do not forward.' }, { role: 'user', content: 'Inspect files.' }],
    ...overrides,
  };
}

async function collect(source: AsyncIterable<InternalLLMChunk>): Promise<InternalLLMChunk[]> {
  const chunks: InternalLLMChunk[] = [];
  for await (const chunk of source) chunks.push(chunk);
  return chunks;
}

function fakeChild(): ChildProcessWithoutNullStreams {
  return Object.assign(new EventEmitter(), {
    stdout: new PassThrough(), stderr: new PassThrough(), stdin: new PassThrough(),
    pid: 12345, exitCode: null, signalCode: null, kill: vi.fn(() => true),
  }) as unknown as ChildProcessWithoutNullStreams;
}

function fixture(options: { stdout?: string; stderr?: string; exitCode?: number | null; exportText?: string; hold?: boolean } = {}) {
  const child = fakeChild();
  let promptPath = '';
  let prompt = '';
  const runner = new DevinPrintRunner();
  const spawn = vi.spyOn(runner, 'spawn').mockImplementation((_executable, args) => {
    promptPath = args[args.indexOf('--prompt-file') + 1]!;
    void (async () => {
      prompt = await readFile(promptPath, 'utf8');
      if (options.exportText !== undefined) await writeFile(args[args.indexOf('--export') + 1]!, options.exportText);
      if (options.hold) return;
      child.stdout.emit('data', options.stdout ?? ' Final answer. \n');
      child.stderr.emit('data', Buffer.from(options.stderr ?? ''));
      (child.stdout as PassThrough).end();
      child.emit('exit', options.exitCode === undefined ? 0 : options.exitCode);
    })().catch(() => child.emit('error', new Error('fixture I/O failure')));
    return child;
  });
  const killTree = vi.spyOn(runner, 'killTree').mockResolvedValue();
  const startReaper = vi.spyOn(runner, 'startReaper').mockResolvedValue();
  return { source: new DevinCliPrintLLMSource(runner), child, spawn, killTree, startReaper,
    prompt: () => prompt, tempDir: () => dirname(promptPath) };
}

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

describe('DevinCliPrintLLMSource', () => {
  it('dispatches the print profile through the profiled source without calling ACP', async () => {
    const f = fixture();
    const unused = { stream: vi.fn() };
    const delegates = [unused, unused, unused, unused, unused, f.source] as unknown as ConstructorParameters<typeof ProfiledLLMSource>;
    expect(await collect(new ProfiledLLMSource(...delegates).stream(params())))
      .toEqual([{ type: 'text_delta', delta: 'Final answer.' }, { type: 'done' }]);
    expect(unused.stream).not.toHaveBeenCalled();
  });
  it('prompts the JSON contract and emits validated structured output', async () => {
    const f = fixture({ stdout: '{"route":"done"}\n' });
    const structuredOutput = { name: 'verdict', schema: { type: 'object', properties: { route: { type: 'string' } },
      required: ['route'], additionalProperties: false } };
    expect(await collect(f.source.stream(params({ structuredOutput }))))
      .toEqual([{ type: 'text_delta', delta: '{"route":"done"}' }, { type: 'structured_output', value: { route: 'done' } }, { type: 'done' }]);
    expect(f.prompt()).toContain('KALIO FINAL JSON CONTRACT');
  });
  it('rejects a final answer that does not match the structured output schema', async () => {
    const f = fixture({ stdout: 'Not JSON.' });
    const audit = vi.fn();
    const structuredOutput = { name: 'verdict', schema: { type: 'object' } };
    await expect(collect(f.source.stream(params({ structuredOutput, onExternalAudit: audit }))))
      .rejects.toMatchObject({ code: 'LLM_BAD_STRUCTURED_OUTPUT' });
    expect(audit).toHaveBeenCalledWith({ eventName: 'devin.print.failed', status: 'failed', data: { reason: 'LLM_BAD_STRUCTURED_OUTPUT' } });
  });
  it('passes safe argv/cwd, prefixes the transcript, returns one final answer, binds export and removes temp files', async () => {
    vi.stubEnv('DEVIN_CLI_PATH', 'C:/Devin CLI/devin.exe');
    const f = fixture({ exportText: JSON.stringify({ session_id: 'remote-1' }) });
    const bound = vi.fn();
    const audit = vi.fn();
    expect(await collect(f.source.stream(params({ cwd: ' C:/work tree ', onExternalThreadBound: bound, onExternalAudit: audit }))))
      .toEqual([{ type: 'text_delta', delta: 'Final answer.' }, { type: 'done' }]);
    const [executable, args, spawnOptions] = f.spawn.mock.calls[0]!;
    expect(executable).toBe('C:/Devin CLI/devin.exe');
    expect(args).toEqual(['--model', 'swe-2-1-high', '--permission-mode', 'auto', '--respect-workspace-trust', 'false',
      '--export', expect.stringContaining('export.json'), '--prompt-file', expect.stringContaining('prompt.txt'), '-p']);
    expect(spawnOptions).toEqual({ cwd: 'C:/work tree', shell: false, windowsHide: true,
      ...(process.platform === 'win32' ? {} : { detached: true }) });
    expect(f.prompt()).toBe(`${prefix}\n\nUSER:\nInspect files.`);
    expect(bound).toHaveBeenCalledWith('remote-1', { processEpoch: 'devin-print:remote-1' });
    expect(audit).toHaveBeenCalledWith({ eventName: 'devin.print.started', status: 'started',
      data: { model: 'swe-2-1-high', permissionMode: 'auto', resumed: false } });
    expect(audit).toHaveBeenCalledWith({ eventName: 'devin.print.completed', status: 'completed',
      data: { durationMs: expect.any(Number), exitCode: 0, outputChars: 13 } });
    await expect(access(f.tempDir())).rejects.toThrow();
  });

  it('resumes with -r and only the latest user text, omits images and skips binding', async () => {
    const f = fixture({ exportText: '{"session_id":"new-id"}' });
    const bound = vi.fn();
    await collect(f.source.stream(params({ externalThreadId: 'old-id', onExternalThreadBound: bound,
      messages: [{ role: 'user', content: 'old' }, { role: 'assistant', content: 'previous answer' },
        { role: 'user', content: [{ type: 'text', text: 'latest' }, { type: 'image_url', image_url: { url: 'secret-image' } }] }],
    })));
    expect(f.spawn.mock.calls[0]![1].slice(-2)).toEqual(['-r', 'old-id']);
    expect(f.prompt()).toBe(`${prefix}\n\nlatest`);
    expect(bound).not.toHaveBeenCalled();
  });

  it.each(['auto', 'accept-edits', 'smart'])('allows permission mode %s', async mode => {
    vi.stubEnv('DEVIN_PRINT_PERMISSION_MODE', mode);
    const f = fixture();
    await collect(f.source.stream(params()));
    expect(f.spawn.mock.calls[0]![1].slice(2, 4)).toEqual(['--permission-mode', mode]);
  });

  it.each(['dangerous', 'unexpected', ''])('rejects invalid mode %j with a warning and uses auto', async mode => {
    vi.stubEnv('DEVIN_PRINT_PERMISSION_MODE', mode);
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const f = fixture();
    await collect(f.source.stream(params()));
    expect(f.spawn.mock.calls[0]![1]).not.toContain('dangerous');
    expect(f.spawn.mock.calls[0]![1].slice(2, 4)).toEqual(['--permission-mode', 'auto']);
    expect(warn).toHaveBeenCalledWith('Invalid DEVIN_PRINT_PERMISSION_MODE; using auto.');
  });

  it.each([
    { stdout: '', stderr: warning, exitCode: 0, reason: 'DEVIN_PRINT_TOOL_REJECTED' },
    { stdout: '  ', stderr: 'private stderr', exitCode: 0, reason: 'DEVIN_PRINT_EMPTY_OUTPUT' },
    { stdout: 'partial output', stderr: 'private stderr', exitCode: 7, reason: 'DEVIN_PRINT_FAILED: exit 7' },
    { stdout: '', stderr: warning, exitCode: 3, reason: 'DEVIN_PRINT_FAILED: exit 3' },
  ])('classifies errors and cleans up: $reason', async options => {
    const warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const f = fixture(options);
    const audit = vi.fn();
    await expect(collect(f.source.stream(params({ onExternalAudit: audit })))).rejects.toThrow(options.reason);
    expect(audit).toHaveBeenLastCalledWith({ eventName: 'devin.print.failed', status: 'failed',
      data: { reason: options.reason.split(':')[0] } });
    expect(JSON.stringify(audit.mock.calls) + JSON.stringify(warn.mock.calls)).not.toContain(options.stderr);
    await expect(access(f.tempDir())).rejects.toThrow();
  });

  it('reports the exact permission rejection message', async () => {
    vi.stubEnv('DEVIN_PRINT_PERMISSION_MODE', 'accept-edits');
    const f = fixture({ stdout: '', stderr: warning });
    await expect(collect(f.source.stream(params()))).rejects.toThrow(
      'DEVIN_PRINT_TOOL_REJECTED: Devin needed a tool that permission mode "accept-edits" does not allow in print mode.');
  });

  it('classifies split rejection warnings even when later stderr exceeds 4 KiB', async () => {
    const f = fixture({ hold: true });
    const run = collect(f.source.stream(params()));
    await vi.waitFor(() => expect(f.spawn).toHaveBeenCalled());
    f.child.stderr.emit('data', Buffer.from(warning.slice(0, 25)));
    f.child.stderr.emit('data', Buffer.from(warning.slice(25)));
    f.child.stderr.emit('data', Buffer.from('x'.repeat(10000)));
    (f.child.stdout as PassThrough).end();
    f.child.emit('exit', 0);
    await expect(run).rejects.toThrow('DEVIN_PRINT_TOOL_REJECTED');
  });

  it('finishes on exit even when a leftover MCP server keeps stdout open, then reaps it', async () => {
    const f = fixture({ hold: true });
    const run = collect(f.source.stream(params()));
    await vi.waitFor(() => expect(f.spawn).toHaveBeenCalled());
    f.child.stdout.emit('data', 'Answer after exit.');
    f.child.emit('exit', 0); // no 'close' and no stdout end: the pipe is still held by an orphan
    expect(await run).toEqual([{ type: 'text_delta', delta: 'Answer after exit.' }, { type: 'done' }]);
    expect(f.startReaper).toHaveBeenCalledExactlyOnceWith(f.child);
    expect(f.child.stdout.destroyed).toBe(true);
  });

  it('times out, awaits process tree termination, then removes temp files', async () => {
    vi.stubEnv('DEVIN_PRINT_TIMEOUT_MS', '10');
    const f = fixture({ hold: true });
    const audit = vi.fn();
    await expect(collect(f.source.stream(params({ onExternalAudit: audit })))).rejects.toThrow('DEVIN_PRINT_TIMEOUT');
    expect(f.killTree).toHaveBeenCalledExactlyOnceWith(f.child);
    expect(audit).toHaveBeenLastCalledWith({ eventName: 'devin.print.failed', status: 'failed', data: { reason: 'DEVIN_PRINT_TIMEOUT' } });
    await expect(access(f.tempDir())).rejects.toThrow();
  });

  it('aborts with no text, kills the tree, audits cancellation and cleans up', async () => {
    const f = fixture({ hold: true });
    const controller = new AbortController();
    const audit = vi.fn();
    const run = collect(f.source.stream(params({ abortSignal: controller.signal, onExternalAudit: audit })));
    await vi.waitFor(() => expect(f.spawn).toHaveBeenCalled());
    f.child.stdout.emit('data', 'discard this');
    controller.abort();
    expect(await run).toEqual([]);
    expect(f.killTree).toHaveBeenCalledExactlyOnceWith(f.child);
    expect(audit).toHaveBeenLastCalledWith({ eventName: 'devin.print.cancelled', status: 'cancelled' });
    expect(audit.mock.calls.some(([event]) => event.eventName === 'devin.print.failed')).toBe(false);
    await expect(access(f.tempDir())).rejects.toThrow();
  });

  it('does not spawn for a pre-aborted signal or disabled tools', async () => {
    const f = fixture();
    expect(await collect(f.source.stream(params({ abortSignal: AbortSignal.abort() })))).toEqual([]);
    await expect(collect(f.source.stream(params({ toolsDisabled: true })))).rejects.toThrow('LLM_TOOLS_DISABLED_UNSUPPORTED');
    expect(f.spawn).not.toHaveBeenCalled();
  });

  it.each([undefined, '{invalid', '{"session_id":42}', 'null'])('ignores missing/invalid export %j', async exportText => {
    const f = fixture({ exportText });
    const bound = vi.fn();
    await collect(f.source.stream(params({ onExternalThreadBound: bound })));
    expect(bound).not.toHaveBeenCalled();
  });

  it('omits Kalio tools with audit and uses WORKSPACE_ROOT when cwd is blank', async () => {
    vi.stubEnv('WORKSPACE_ROOT', ' C:/workspace ');
    const f = fixture();
    const audit = vi.fn();
    await collect(f.source.stream(params({ cwd: ' ', providerToolNames: ['mcp'], onExternalAudit: audit,
      tools: [{ name: 'vfs_read', description: 'read', parameters: {}, requiresConfirmation: false }],
    })));
    expect(audit).toHaveBeenCalledWith({ eventName: 'devin.tools.omitted', status: 'started', data: { toolCount: 1, providerToolCount: 1 } });
    expect(f.spawn.mock.calls[0]![2]?.cwd).toBe('C:/workspace');
  });

  it('uses process.cwd when both cwd inputs are empty', async () => {
    vi.stubEnv('WORKSPACE_ROOT', ' ');
    const f = fixture();
    await collect(f.source.stream(params()));
    expect(f.spawn.mock.calls[0]![2]?.cwd).toBe(process.cwd());
  });

  it('waits for process-tree termination before cleanup and cancellation settlement', async () => {
    const f = fixture({ hold: true });
    let finishKill: () => void = () => { throw new Error('kill not started'); };
    f.killTree.mockImplementation(() => new Promise(resolve => { finishKill = resolve; }));
    const controller = new AbortController();
    const run = collect(f.source.stream(params({ abortSignal: controller.signal })));
    await vi.waitFor(() => expect(f.spawn).toHaveBeenCalled());
    controller.abort();
    await expect(access(f.tempDir())).resolves.toBeUndefined();
    finishKill();
    expect(await run).toEqual([]);
    await expect(access(f.tempDir())).rejects.toThrow();
  });

  it('sanitizes process errors and cleans up after failed spawn', async () => {
    const f = fixture({ hold: true });
    const run = collect(f.source.stream(params()));
    await vi.waitFor(() => expect(f.spawn).toHaveBeenCalled());
    f.child.emit('error', new Error('private stderr or command details'));
    await expect(run).rejects.toThrow(/^DEVIN_PRINT_FAILED$/);
    await expect(access(f.tempDir())).rejects.toThrow();
  });
});

describe('DevinPrintRunner', () => {
  it('kills the Windows process tree using argv without a shell', async () => {
    if (process.platform !== 'win32') return;
    const runner = new DevinPrintRunner();
    const child = fakeChild();
    const killer = fakeChild();
    const spawn = vi.spyOn(runner, 'spawn').mockReturnValue(killer);
    const run = runner.killTree(child);
    expect(spawn).toHaveBeenCalledWith('taskkill', ['/PID', '12345', '/T', '/F'], { shell: false, windowsHide: true });
    killer.emit('close', 0);
    await run;
  });

  it('starts one hidden PowerShell watcher that records the tree of the Devin pid, with argv and no shell', async () => {
    if (process.platform !== 'win32') return;
    const runner = new DevinPrintRunner();
    const watcher = fakeChild();
    const spawn = vi.spyOn(runner, 'spawn').mockReturnValue(watcher);
    const run = runner.startReaper(fakeChild());
    const [executable, args, options] = spawn.mock.calls[0]!;
    expect(executable).toBe('powershell.exe');
    expect(args.slice(0, 3)).toEqual(['-NoProfile', '-NonInteractive', '-Command']);
    expect(args[3]).toContain('$root = 12345;');
    expect(args[3]).toContain('$p.CreationDate -eq $seen[$k]');
    expect(options).toEqual({ shell: false, windowsHide: true });
    watcher.emit('close', 0);
    await run;
  });
});
