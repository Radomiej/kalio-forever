import { randomInt } from 'node:crypto';
import variant from '@jitl/quickjs-singlefile-cjs-release-sync';
import { newQuickJSWASMModuleFromVariant, shouldInterruptAfterDeadline, type QuickJSContext, type QuickJSHandle, type QuickJSWASMModule } from 'quickjs-emscripten-core';

const MEMORY_LIMIT_BYTES = 32 << 20;
const STACK_LIMIT_BYTES = 256 << 10; // 512 KB overflows Node's own stack before the engine notices
const MAX_RESULT_CHARS = 8 << 20;

/**
 * Runs before the guest code: loads the data, seeds random numbers (a fresh engine context seeds from the clock, so
 * quick runs would repeat) and returns the function that packs the result. Everything it needs is captured first, so
 * guest code cannot replace it.
 */
const PRELUDE = `(() => {
  const { parse, stringify } = JSON;
  const PromiseType = Promise;
  const data = parse(__data);
  let seed = data.seed;
  Math.random = () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  delete globalThis.__data;
  Object.assign(globalThis, data.globals);
  const before = stringify(data.globals);
  return (value) => {
    if (value instanceof PromiseType) throw new TypeError('Async code is not supported');
    const after = stringify(data.globals);
    return stringify({ value, globals: after === before ? undefined : parse(after) });
  };
})()`;

export interface GuestScript {
  /** Trusted helper code, run before `code`. */
  helpers?: string;
  /** Code whose completion value is the result. */
  code: string;
  /** Copied in as global variables. */
  globals?: Record<string, unknown>;
  timeoutMs: number;
}

export interface GuestResult {
  value: unknown;
  /** The globals after the run, present only when the code changed them in place. */
  globals?: Record<string, unknown>;
}

export class GuestScriptError extends Error {}

/**
 * Runs model-written JavaScript in QuickJS compiled to WebAssembly. Only JSON copies cross the border, so the code has
 * no way to reach Node (docs/spec/raapp-script-sandbox.md). `node:vm` is not a security boundary.
 */
export class GuestScriptEngine {
  private module: Promise<QuickJSWASMModule> | null = null;

  async run(script: GuestScript): Promise<GuestResult> {
    const pending = (this.module ??= newQuickJSWASMModuleFromVariant(variant));
    const quickjs = await pending;
    try {
      return this.runIn(quickjs, script);
    } catch (err) {
      // A limit or an engine abort can leave the module unusable; the next runs share one new module.
      if (!(err instanceof GuestScriptError) && this.module === pending) this.module = null;
      throw err;
    }
  }

  /** Throws a GuestScriptError when the script itself failed and any other error when the engine cannot be reused. */
  private runIn(quickjs: QuickJSWASMModule, script: GuestScript): GuestResult {
    const data = JSON.stringify({ seed: randomInt(2 ** 32), globals: script.globals ?? {} });
    const runtime = quickjs.newRuntime();
    runtime.setMemoryLimit(MEMORY_LIMIT_BYTES);
    runtime.setMaxStackSize(STACK_LIMIT_BYTES);
    runtime.setInterruptHandler(shouldInterruptAfterDeadline(Date.now() + script.timeoutMs));
    const context = runtime.newContext();

    context.newString(data).consume((handle) => context.setProp(context.global, '__data', handle));
    const failures: GuestScriptError[] = [];
    let packed: string | null = null;
    const handles: QuickJSHandle[] = [];
    const evaluate = (code: string): QuickJSHandle | null => {
      const result = context.evalCode(code);
      const handle = result.error ?? result.value;
      handles.push(handle);
      if (!result.error) return handle;
      failures.push(this.readError(context, handle, script.timeoutMs));
      return null;
    };

    const pack = evaluate(PRELUDE);
    const ready = pack !== null && (!script.helpers || evaluate(script.helpers) !== null);
    const value = ready ? evaluate(script.code) : null;
    if (pack && value) {
      const result = context.callFunction(pack, context.undefined, value);
      const handle = result.error ?? result.value;
      handles.push(handle);
      if (result.error) failures.push(this.readError(context, handle, script.timeoutMs));
      else if (context.typeof(handle) === 'string') packed = context.getString(handle);
    }

    for (const handle of handles) handle.dispose();
    context.dispose();
    runtime.dispose();
    if (failures.length > 0) throw failures[0];
    if (packed === null || packed.length > MAX_RESULT_CHARS) throw new GuestScriptError('The script result is too large');
    return JSON.parse(packed) as GuestResult;
  }

  /** Limits throw a plain Error, before anything is released: releasing after an engine error can abort the module. */
  private readError(context: QuickJSContext, handle: QuickJSHandle, timeoutMs: number): GuestScriptError {
    const dumped: unknown = context.dump(handle);
    const { name, message } = typeof dumped === 'object' && dumped !== null
      ? dumped as { name?: unknown; message?: unknown }
      : { name: 'Error', message: dumped };
    if (name === 'InternalError') {
      throw new Error(message === 'interrupted'
        ? `Script stopped: it ran longer than ${timeoutMs} ms`
        : `Script stopped: ${String(message)}`);
    }
    return new GuestScriptError(`${String(name)}: ${String(message)}`);
  }
}

export const guestScripts = new GuestScriptEngine();
