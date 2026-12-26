import { describe, expect, it } from 'vitest';
import { GuestScriptEngine, GuestScriptError } from './guest-script-engine';

const engine = new GuestScriptEngine();
const run = async (code: string, globals?: Record<string, unknown>, timeoutMs = 1000) => (await engine.run({ code, globals, timeoutMs })).value;

describe('GuestScriptEngine', () => {
  it('has nothing of the host in scope', async () => {
    const names = ['process', 'require', 'module', 'fetch', 'Buffer', 'setTimeout', 'WebAssembly', '__data'];
    expect(await run(`[${names.map((name) => `typeof ${name}`).join(',')}].filter((type) => type !== 'undefined')`)).toEqual([]);
  });

  it.each([
    'this.constructor.constructor("return typeof process")()',
    'input.constructor.constructor("return typeof process")()',
    'input.list.constructor.constructor("return typeof process")()',
    'Math.max.constructor("return typeof process")()',
    '(() => { try { null.x } catch (e) { return e.constructor.constructor("return typeof process")() } })()',
  ])('cannot climb out through %s', async (code) => {
    expect(await run(code, { input: { list: [1] } })).toBe('undefined');
  });

  it('returns copies and reports in-place changes', async () => {
    const input = { list: [1] };
    const result = await engine.run({ code: '(input.list.push(2), input.list)', globals: { input }, timeoutMs: 1000 });
    expect(result).toEqual({ value: [1, 2], globals: { input: { list: [1, 2] } } });
    expect(input).toEqual({ list: [1] });
    expect(await engine.run({ code: 'input.list.length', globals: { input }, timeoutMs: 1000 })).toEqual({ value: 1 });
  });

  it('maps values that JSON does not have', async () => {
    expect(await run('undefined')).toBeUndefined();
    expect(await run('[NaN, new Date(0), () => 1]')).toEqual([null, '1970-01-01T00:00:00.000Z', null]);
    expect(await run('input', { input: 'zażółć 🎉 \u0000 "quote"\u2028' })).toBe('zażółć 🎉 \u0000 "quote"\u2028');
  });

  it('gives different random numbers in quick runs', async () => {
    const values = await Promise.all(Array.from({ length: 20 }, () => run('Math.random()')));
    expect(new Set(values).size).toBe(20);
    for (const value of values) expect(value).toSatisfy((n: number) => n >= 0 && n < 1);
  });

  it('reports script errors', async () => {
    await expect(run('input.a +')).rejects.toThrow(GuestScriptError);
    await expect(run('missing.x')).rejects.toThrow(/ReferenceError/);
    await expect(run('(() => { throw "plain text" })()')).rejects.toThrow('plain text');
    await expect(run('Promise.resolve(1)')).rejects.toThrow('Async code is not supported');
    await expect(run('"x".repeat(9_000_000)')).rejects.toThrow('too large');
  });

  it.each([
    ['endless loop', '(() => { while (true) {} })()', 'longer than 200 ms'],
    ['slow pattern', '/(a+)+$/.test("a".repeat(40) + "b")', 'longer than 200 ms'],
    ['memory bomb', '(() => { const a = []; while (true) a.push(new Array(1e6).fill(1)) })()', 'Script stopped'],
    ['deep recursion', '(function f() { return f() + 1 })()', 'Script stopped'],
    ['loop while packing the result', '({ toJSON() { while (true) {} } })', 'longer than 200 ms'],
  ])('stops a %s and works again afterwards', async (_name, code, message) => {
    const settled = await Promise.allSettled([run(code, {}, 200), run('1 + 1'), run('2 + 2')]);
    expect(settled[0]).toMatchObject({ status: 'rejected', reason: { message: expect.stringContaining(message) } });
    expect(settled.slice(1).map((item) => item.status === 'fulfilled' && item.value)).toEqual([2, 4]);
    expect(await run('3 + 3')).toBe(6);
  });
});
