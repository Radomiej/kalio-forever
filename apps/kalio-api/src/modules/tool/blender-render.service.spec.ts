import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import { assertSandboxPath } from '../vfs/session-sandbox-path';

const mocks = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock('node:child_process', () => ({ spawn: mocks.spawn }));

import { BlenderRenderService } from './blender-render.service';
import type { VFSService } from '../vfs/vfs.service';
import { blenderWrapperPath } from './blender-render.helpers';

class FakeChild extends EventEmitter {
  stdout = new EventEmitter();
  stderr = new EventEmitter();
  readonly pid: number;
  constructor(pid: number) { super(); this.pid = pid; }
}

interface Spawned { child: FakeChild; bin: string; args: string[]; options: { env: NodeJS.ProcessEnv; detached?: boolean } }

let root: string;
let spawned: Spawned[];
let nextPid: number;

function fakeVfs(): VFSService {
  const abs = (rel: string) => assertSandboxPath(root, resolve(root, rel));
  return {
    ensureSessionSandbox: () => root,
    assertSandboxPath: (r: string, p: string) => assertSandboxPath(r, p),
    writeFile: ({ filePath, content }: { filePath: string; content: string }) => {
      const p = abs(filePath);
      mkdirSync(resolve(p, '..'), { recursive: true });
      writeFileSync(p, content, 'utf8');
    },
    deleteFile: (_s: string, filePath: string) => rmSync(abs(filePath)),
    readFile: (_s: string, filePath: string) => ({ content: readFileSync(abs(filePath), 'utf8') }),
  } as unknown as VFSService;
}

function outDirOf(s: Spawned): string { return s.args[s.args.length - 1]; }
function scriptOf(s: Spawned): string { return s.args[s.args.length - 2]; }

function finish(s: Spawned, opts: { facts?: object | string | null; files?: string[]; code?: number | null; signal?: NodeJS.Signals | null } = {}) {
  const out = outDirOf(s);
  mkdirSync(out, { recursive: true });
  for (const f of opts.files ?? ['views.png', 'view_front.png', 'view_right.png', 'view_top.png', 'view_iso.png', 'model.glb']) {
    writeFileSync(join(out, f), 'x');
  }
  const facts = opts.facts === undefined ? { ok: true, mesh_objects: 1 } : opts.facts;
  if (facts !== null) writeFileSync(join(out, 'facts.json'), typeof facts === 'string' ? facts : JSON.stringify(facts));
  s.child.stdout.emit('data', Buffer.from('Fra:1 Mem:11.04M (Peak 12.51M) | Time:00:00.00 | Scene\n12:00:01 | INFO: Primitives created: 3\nlog line\n'));
  s.child.emit('close', opts.code === undefined ? 0 : opts.code, opts.signal ?? null);
}

async function flush() { for (let i = 0; i < 10; i += 1) await Promise.resolve(); await new Promise((r) => setImmediate(r)); }

describe('BlenderRenderService', () => {
  let service: BlenderRenderService;
  let killSpy: MockInstance<typeof process.kill>;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'blender-vfs-'));
    spawned = [];
    nextPid = 1000;
    mocks.spawn.mockReset();
    mocks.spawn.mockImplementation((bin: string, args: string[], options: Spawned['options']) => {
      const child = new FakeChild(nextPid++);
      if (bin === 'taskkill') return child;
      spawned.push({ child, bin, args, options });
      return child;
    });
    killSpy = vi.spyOn(process, 'kill').mockImplementation(() => true);
    service = new BlenderRenderService(fakeVfs());
    service.platform = 'linux';
    delete process.env['KALIO_BLENDER_PATH'];
  });

  afterEach(() => {
    killSpy.mockRestore();
    vi.useRealTimers();
    rmSync(root, { recursive: true, force: true });
    delete process.env['ant'];
  });

  const req = (over: Partial<Parameters<BlenderRenderService['render']>[0]> = {}) => ({
    vfsSessionId: 's1', name: 'chair_v1', code: 'import bpy', timeoutSec: 120, ...over,
  });

  it('spawns the default binary with an argument array, the wrapper asset and VFS paths', async () => {
    const pending = service.render(req());
    await flush();
    const [s] = spawned;
    expect(s.bin).toBe('blender');
    expect(s.args.slice(0, 6)).toEqual(['-b', '--factory-startup', '--python-exit-code', '1', '--python', blenderWrapperPath()]);
    expect(s.args[6]).toBe('--');
    expect(scriptOf(s)).toBe(join(root, 'models/chair_v1.py'));
    expect(outDirOf(s)).toBe(join(root, 'renders/chair_v1'));
    expect(readFileSync(scriptOf(s), 'utf8')).toBe('import bpy');
    expect(s.options.detached).toBe(true);
    finish(s);
    const result = await pending;
    expect(result).toMatchObject({
      ok: true, name: 'chair_v1', script: 'models/chair_v1.py', outDir: 'renders/chair_v1',
      views: 'renders/chair_v1/views.png', glb: 'renders/chair_v1/model.glb', error: null,
      facts: { ok: true, mesh_objects: 1 },
    });
    expect(result.singleViews).toHaveLength(4);
    expect(result.logTail).toContain('log line');
    expect(result.logTail).not.toContain('Fra:1');
    expect(result.codeSha256).toMatch(/^[0-9a-f]{64}$/);
  });

  it('passes a reference camera to the wrapper before the paths, and nothing when unset', async () => {
    const pending = service.render(req({ camera: { azimuthDeg: -30.5, elevationDeg: 12 } }));
    await flush();
    expect(spawned[0].args.slice(7, 9)).toEqual(['--camera', '-30.5,12']);
    expect(outDirOf(spawned[0])).toBe(join(root, 'renders/chair_v1'));
    finish(spawned[0]);
    await pending;
    const second = service.render(req({ name: 'chair_v2' }));
    await flush();
    expect(spawned[1].args).toHaveLength(9);
    finish(spawned[1]);
    await second;
    const third = service.render(req({ name: 'chair_v3', camera: { azimuthDeg: 0, elevationDeg: 5, target: [0, 0, 1.6], frameM: 0.5 } }));
    await flush();
    expect(spawned[2].args.slice(7, 9)).toEqual(['--camera', '0,5,0,0,1.6,0.5']);
    finish(spawned[2]);
    await third;
  });

  it('uses KALIO_BLENDER_PATH when set', async () => {
    process.env['KALIO_BLENDER_PATH'] = '/opt/blender/blender';
    const pending = service.render(req());
    await flush();
    expect(spawned[0].bin).toBe('/opt/blender/blender');
    finish(spawned[0]);
    await pending;
  });

  it('resolves the wrapper next to the shipped assets', () => {
    expect(blenderWrapperPath()).toBe(resolve(__dirname, '../../assets/blender/render_views.py'));
    expect(existsSync(blenderWrapperPath())).toBe(true);
  });

  it('passes only allow-listed env vars; secrets never reach the child', async () => {
    process.env['ant'] = 'secret-value';
    const pending = service.render(req());
    await flush();
    const env = spawned[0].options.env;
    expect(env['ant']).toBeUndefined();
    expect(env['ANTHROPIC_API_KEY']).toBeUndefined();
    expect(Object.keys(env).sort()).toEqual(expect.arrayContaining(['HOME', 'TMPDIR']));
    expect(Object.values(env)).not.toContain('secret-value');
    finish(spawned[0]);
    await pending;
  });

  it('forwards KALIO_BLENDER_PYTHONPATH (extra libraries such as sand3d) only when set', async () => {
    process.env['KALIO_BLENDER_PYTHONPATH'] = '/opt/kalio/blender-libs';
    try {
      const pending = service.render(req());
      await flush();
      expect(spawned[0].options.env['KALIO_BLENDER_PYTHONPATH']).toBe('/opt/kalio/blender-libs');
      finish(spawned[0]);
      await pending;
    } finally {
      delete process.env['KALIO_BLENDER_PYTHONPATH'];
    }
    const second = service.render(req({ name: 'chair_v2' }));
    await flush();
    expect(spawned[1].options.env['KALIO_BLENDER_PYTHONPATH']).toBeUndefined();
    finish(spawned[1]);
    await second;
  });

  it('deletes stale outputs before the spawn', async () => {
    const out = join(root, 'renders/chair_v1');
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'views.png'), 'old');
    writeFileSync(join(out, 'facts.json'), '{"ok":true}');
    const pending = service.render(req());
    await flush();
    expect(existsSync(join(out, 'views.png'))).toBe(false);
    finish(spawned[0], { facts: { ok: false, error: 'Traceback: boom' }, files: [], code: 1 });
    const result = await pending;
    expect(result).toMatchObject({ ok: false, views: null, error: 'Traceback: boom', facts: { ok: false } });
    expect(result.logTail).toContain('Fra:1'); // failures keep the full log
  });

  describe('classification', () => {
    it('model error returns the facts error and fills existing files', async () => {
      const pending = service.render(req());
      await flush();
      finish(spawned[0], { facts: { ok: false, error: 'The script created no visible mesh objects.' }, files: ['view_front.png'], code: 1 });
      const r = await pending;
      expect(r).toMatchObject({ ok: false, error: 'The script created no visible mesh objects.', views: null, singleViews: ['renders/chair_v1/view_front.png'] });
    });

    it('non-zero exit with ok facts is an incomplete result', async () => {
      const pending = service.render(req());
      await flush();
      finish(spawned[0], { code: 1 });
      const r = await pending;
      expect(r.ok).toBe(false);
      expect(r.error).toBe('Blender failed (exit 1) without a complete result; see logTail.');
      expect(r.facts).toMatchObject({ ok: true });
      expect(r.views).toBe('renders/chair_v1/views.png');
    });

    it('exit 0 with views.png missing is an incomplete result', async () => {
      const pending = service.render(req());
      await flush();
      finish(spawned[0], { files: ['model.glb'] });
      const r = await pending;
      expect(r).toMatchObject({ ok: false, views: null, glb: 'renders/chair_v1/model.glb' });
      expect(r.error).toContain('exit 0');
    });

    it('crash with no facts names the signal', async () => {
      const pending = service.render(req());
      await flush();
      finish(spawned[0], { facts: null, files: [], code: null, signal: 'SIGSEGV' });
      const r = await pending;
      expect(r).toMatchObject({ ok: false, facts: null, error: 'Blender failed (exit SIGSEGV) without a complete result; see logTail.' });
    });

    it('unparsable facts are an incomplete result', async () => {
      const pending = service.render(req());
      await flush();
      finish(spawned[0], { facts: '{not json' });
      const r = await pending;
      expect(r).toMatchObject({ ok: false, facts: null });
    });
  });

  it('timeout kills the POSIX process group and wins over model-error facts', async () => {
    vi.useFakeTimers();
    const pending = service.render(req({ timeoutSec: 10 }));
    await vi.advanceTimersByTimeAsync(0);
    const s = spawned[0];
    await vi.advanceTimersByTimeAsync(10_000);
    expect(killSpy).toHaveBeenCalledWith(-s.child.pid, 'SIGKILL');
    finish(s, { facts: { ok: false, error: 'partial' }, files: [], code: null, signal: 'SIGKILL' });
    const r = await pending;
    expect(r).toMatchObject({ ok: false, error: 'Render timed out after 10s.' });
  });

  it('timeout on Windows uses taskkill on the tree', async () => {
    vi.useFakeTimers();
    service.platform = 'win32';
    const pending = service.render(req({ timeoutSec: 10 }));
    await vi.advanceTimersByTimeAsync(0);
    const s = spawned[0];
    expect(s.options.detached).toBe(false);
    expect(s.options.env['USERPROFILE']).toBe(s.options.env['TEMP']);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(mocks.spawn).toHaveBeenCalledWith('taskkill', ['/PID', String(s.child.pid), '/T', '/F'], expect.objectContaining({ windowsHide: true }));
    expect(killSpy).not.toHaveBeenCalled();
    finish(s, { facts: null, files: [], code: 1 });
    await expect(pending).resolves.toMatchObject({ error: 'Render timed out after 10s.' });
  });

  it('abort while running kills the tree and rejects', async () => {
    const controller = new AbortController();
    const pending = service.render(req({ abortSignal: controller.signal }));
    await flush();
    controller.abort();
    expect(killSpy).toHaveBeenCalledWith(-spawned[0].child.pid, 'SIGKILL');
    spawned[0].child.emit('close', null, 'SIGKILL');
    await expect(pending).rejects.toThrow(/aborted/i);
  });

  it('queues FIFO, caps waiting calls, and dequeues an aborted waiter without spawning', async () => {
    const first = service.render(req({ name: 'a' }));
    const controller = new AbortController();
    const second = service.render(req({ name: 'b', abortSignal: controller.signal }));
    const third = service.render(req({ name: 'c' }));
    const fourth = service.render(req({ name: 'd' }));
    const fifth = service.render(req({ name: 'e' }));
    await expect(service.render(req({ name: 'f' }))).rejects.toThrow('Blender renderer is busy; try again shortly.');
    await flush();
    expect(spawned).toHaveLength(1);
    controller.abort();
    await expect(second).rejects.toThrow(/aborted/i);
    finish(spawned[0]);
    await first;
    await flush();
    expect(spawned.map((s) => s.args.at(-1)?.split('/').at(-1))).toEqual(['a', 'c']);
    finish(spawned[1]);
    const r3 = await third;
    expect(r3.queueMs).toBeGreaterThanOrEqual(0);
    await flush(); finish(spawned[2]); await fourth;
    await flush(); finish(spawned[3]); await fifth;
    expect(spawned.map((s) => s.args.at(-1)?.split('/').at(-1))).toEqual(['a', 'c', 'd', 'e']);
  });

  it('writes the script inside the render slot, so same-name calls each render their own code', async () => {
    const first = service.render(req({ code: 'first' }));
    const second = service.render(req({ code: 'second' }));
    await flush();
    expect(readFileSync(scriptOf(spawned[0]), 'utf8')).toBe('first');
    finish(spawned[0]);
    const r1 = await first;
    await flush();
    expect(readFileSync(scriptOf(spawned[1]), 'utf8')).toBe('second');
    finish(spawned[1]);
    const r2 = await second;
    expect(r1.codeSha256).not.toBe(r2.codeSha256);
  });

  it('throws the install hint when the binary is missing', async () => {
    const pending = service.render(req());
    await flush();
    const err = Object.assign(new Error('spawn blender ENOENT'), { code: 'ENOENT' });
    spawned[0].child.emit('error', err);
    await expect(pending).rejects.toThrow('Blender is not installed. Install Blender 4.x and put it on PATH or set KALIO_BLENDER_PATH.');
    // The slot is released after a failure.
    const next = service.render(req({ name: 'next' }));
    await flush();
    finish(spawned[1]);
    await expect(next).resolves.toMatchObject({ ok: true });
  });

  it('refuses an output folder that is a symlink out of the VFS root', async () => {
    const outside = mkdtempSync(join(tmpdir(), 'blender-outside-'));
    mkdirSync(join(root, 'renders'), { recursive: true });
    symlinkSync(outside, join(root, 'renders/chair_v1'));
    await expect(service.render(req())).rejects.toThrow(/ACCESS_DENIED/);
    expect(spawned).toHaveLength(0);
    rmSync(outside, { recursive: true, force: true });
  });

  it('kills the active child and rejects waiters on module destroy', async () => {
    const first = service.render(req({ name: 'a' }));
    const second = service.render(req({ name: 'b' }));
    const secondRejected = expect(second).rejects.toThrow(/shutting down/i);
    await flush();
    service.onModuleDestroy();
    expect(killSpy).toHaveBeenCalledWith(-spawned[0].child.pid, 'SIGKILL');
    await secondRejected;
    spawned[0].child.emit('close', null, 'SIGKILL');
    await expect(first).rejects.toThrow(/shutting down/i);
  });
});
