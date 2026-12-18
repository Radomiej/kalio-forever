import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { VFSService } from '../vfs/vfs.service';
import {
  appendLogTail, blenderWrapperPath, buildBlenderEnv, classifyBlenderOutcome, formatBlenderCamera,
  BLENDER_BUSY_ERROR, BLENDER_INSTALL_HINT, BLENDER_MAX_WAITING, BLENDER_OUTPUT_FILES,
  quietSuccessLogTail, type BlenderCamera, type BlenderRenderResult,
} from './blender-render.helpers';

export interface BlenderRenderRequest {
  vfsSessionId: string;
  name: string;
  code: string;
  timeoutSec: number;
  camera?: BlenderCamera;
  abortSignal?: AbortSignal;
}

interface Waiter { start: () => void; reject: (error: Error) => void }
interface ProcessExit { code: number | null; signal: NodeJS.Signals | null; timedOut: boolean; logTail: string }

const SHUTDOWN_ERROR = 'Blender renderer is shutting down.';

/**
 * Runs model-written bpy scripts in a headless Blender child, one at a time.
 * VFS exception (spec §4): the child writes its outputs directly into the VFS-resolved folder.
 */
@Injectable()
export class BlenderRenderService implements OnModuleDestroy {
  private readonly logger = new Logger(BlenderRenderService.name);
  platform: NodeJS.Platform = process.platform;
  private busy = false;
  private readonly waiting: Waiter[] = [];
  private active: { child: ChildProcess; shutdown: () => void } | null = null;
  private destroyed = false;

  constructor(private readonly vfs: VFSService) {}

  async render(request: BlenderRenderRequest): Promise<BlenderRenderResult> {
    const queuedAt = Date.now();
    await this.acquire(request.abortSignal);
    try {
      return await this.renderInSlot(request, Date.now() - queuedAt);
    } finally {
      this.release();
    }
  }

  onModuleDestroy(): void {
    this.destroyed = true;
    for (const waiter of this.waiting.splice(0)) waiter.reject(new Error(SHUTDOWN_ERROR));
    this.active?.shutdown();
  }

  private acquire(signal: AbortSignal | undefined): Promise<void> {
    if (this.destroyed) return Promise.reject(new Error(SHUTDOWN_ERROR));
    if (signal?.aborted) return Promise.reject(abortError());
    if (!this.busy) {
      this.busy = true;
      return Promise.resolve();
    }
    if (this.waiting.length >= BLENDER_MAX_WAITING) return Promise.reject(new Error(BLENDER_BUSY_ERROR));
    return new Promise<void>((resolvePromise, rejectPromise) => {
      const onAbort = () => {
        const index = this.waiting.indexOf(waiter);
        if (index >= 0) this.waiting.splice(index, 1);
        rejectPromise(abortError());
      };
      const waiter: Waiter = {
        start: () => { signal?.removeEventListener('abort', onAbort); resolvePromise(); },
        reject: (error) => { signal?.removeEventListener('abort', onAbort); rejectPromise(error); },
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.waiting.push(waiter);
    });
  }

  private release(): void {
    const next = this.waiting.shift();
    if (next) next.start();
    else this.busy = false;
  }

  /** Script write, stale-output delete, spawn and result read all happen inside the slot. */
  private async renderInSlot(request: BlenderRenderRequest, queueMs: number): Promise<BlenderRenderResult> {
    const { vfsSessionId, name, code, timeoutSec } = request;
    if (request.abortSignal?.aborted) throw abortError();
    const script = `models/${name}.py`;
    const outDir = `renders/${name}`;
    const root = this.vfs.ensureSessionSandbox(vfsSessionId);
    const outAbs = this.vfs.assertSandboxPath(root, resolve(root, outDir));
    mkdirSync(outAbs, { recursive: true });
    this.vfs.assertSandboxPath(root, outAbs);
    this.vfs.writeFile({ sessionId: vfsSessionId, filePath: script, content: code });
    const scriptAbs = this.vfs.assertSandboxPath(root, resolve(root, script));
    for (const file of BLENDER_OUTPUT_FILES) {
      if (existsSync(join(outAbs, file))) this.vfs.deleteFile(vfsSessionId, `${outDir}/${file}`);
    }

    const tempDir = mkdtempSync(join(tmpdir(), 'kalio-blender-'));
    const startedAt = Date.now();
    try {
      const cameraArgs = request.camera ? ['--camera', formatBlenderCamera(request.camera)] : [];
      const exit = await this.runBlender([...cameraArgs, scriptAbs, outAbs], buildBlenderEnv(process.env, tempDir, this.platform), timeoutSec, request.abortSignal);
      const existing = new Set<string>(BLENDER_OUTPUT_FILES.filter((file) => existsSync(join(outAbs, file))));
      const factsText = existing.has('facts.json') ? this.vfs.readFile(vfsSessionId, `${outDir}/facts.json`).content : null;
      const outcome = classifyBlenderOutcome({ ...exit, exitCode: exit.code, timeoutSec, factsText, existing, outDir });
      const durationMs = Date.now() - startedAt;
      this.logger.log(`[blender_render] ${name} exit=${exit.signal ?? exit.code} ok=${outcome.ok} ${durationMs}ms`);
      return {
        ...outcome, name, script, outDir, logTail: outcome.ok ? quietSuccessLogTail(exit.logTail) : exit.logTail,
        codeSha256: createHash('sha256').update(code).digest('hex'), queueMs, durationMs,
      };
    } finally {
      rmSync(tempDir, { recursive: true, force: true });
    }
  }

  private runBlender(paths: string[], env: NodeJS.ProcessEnv, timeoutSec: number, signal?: AbortSignal): Promise<ProcessExit> {
    const binary = process.env['KALIO_BLENDER_PATH'] || 'blender';
    const args = ['-b', '--factory-startup', '--python-exit-code', '1', '--python', blenderWrapperPath(), '--', ...paths];
    return new Promise<ProcessExit>((resolvePromise, rejectPromise) => {
      const child = spawn(binary, args, {
        env, detached: this.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
      });
      let logTail = '';
      let timedOut = false;
      let failure: Error | null = null;
      const kill = (reason: Error | null) => {
        if (reason && !failure) failure = reason;
        this.killTree(child);
      };
      const timer = setTimeout(() => { timedOut = true; kill(null); }, timeoutSec * 1000);
      const onAbort = () => kill(abortError());
      signal?.addEventListener('abort', onAbort, { once: true });
      this.active = { child, shutdown: () => kill(new Error(SHUTDOWN_ERROR)) };
      const settle = () => {
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        this.active = null;
      };
      child.stdout?.on('data', (chunk: Buffer) => { logTail = appendLogTail(logTail, chunk.toString()); });
      child.stderr?.on('data', (chunk: Buffer) => { logTail = appendLogTail(logTail, chunk.toString()); });
      child.once('error', (error: NodeJS.ErrnoException) => {
        settle();
        this.logger.warn(`[blender_render] spawn failed: ${error.message}`);
        rejectPromise(error.code === 'ENOENT' ? new Error(BLENDER_INSTALL_HINT) : error);
      });
      child.once('close', (code: number | null, exitSignal: NodeJS.Signals | null) => {
        settle();
        if (failure) rejectPromise(failure);
        else resolvePromise({ code, signal: exitSignal, timedOut, logTail });
      });
    });
  }

  private killTree(child: ChildProcess): void {
    if (child.pid === undefined) return;
    if (this.platform === 'win32') {
      const killer = spawn('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
      killer.once('error', (error) => this.logger.warn(`[blender_render] taskkill failed: ${error.message}`));
      return;
    }
    try {
      process.kill(-child.pid, 'SIGKILL');
    } catch (error) {
      // ESRCH: the group already exited between the exit and the kill.
      this.logger.warn(`[blender_render] kill failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}

function abortError(): Error {
  const error = new Error('Blender render aborted.');
  error.name = 'AbortError';
  return error;
}
