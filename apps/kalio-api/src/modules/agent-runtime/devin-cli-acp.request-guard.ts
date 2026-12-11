import type { ExecutionCurrentCheck } from './devin-cli-acp.execution-guard';

export type DevinAcpPhase = 'initialize' | 'session/new' | 'session/resume' | 'session/load' | 'model-bind' | 'queue';

export class DevinAcpPhaseTimeoutError extends Error {
  readonly code = 'LLM_TIMEOUT';
  readonly retryable = true;
  constructor(readonly phase: DevinAcpPhase, readonly ms: number) {
    super(`DEVIN_ACP_${phase.toUpperCase().replace('/', '_').replace('-', '_')}_TIMEOUT: no response within ${ms}ms; retry with a fresh ACP session.`);
    this.name = 'DevinAcpPhaseTimeoutError';
  }
}

export class DevinAcpSessionNewTimeoutError extends DevinAcpPhaseTimeoutError {
  constructor(ms: number) { super('session/new', ms); this.name = 'DevinAcpSessionNewTimeoutError'; }
}

export function devinRequestTimeoutMs(): number {
  const value = Number(process.env['DEVIN_ACP_REQUEST_TIMEOUT_MS']);
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : 30_000;
}

/** Deadline and cancellation belong to the attempt, including checks after late replies. */
export async function guardedDevinPhase<T>(phase: DevinAcpPhase, request: (check: ExecutionCurrentCheck) => Promise<T>,
  options: { check?: ExecutionCurrentCheck; signal?: AbortSignal; invalidate?: () => void; ms?: number } = {},
): Promise<T> {
  let live = true;
  const check = () => {
    options.check?.();
    if (!live || options.signal?.aborted) throw new DOMException('Devin ACP request cancelled.', 'AbortError');
  };
  check();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort = () => undefined;
  try {
    const interrupted = new Promise<never>((_, reject) => {
      const fail = (error: Error) => { live = false; options.invalidate?.(); reject(error); };
      abort = () => {
        try { check(); }
        catch (error) { fail(error instanceof Error ? error : new Error('Devin ACP request cancelled.')); }
      };
      options.signal?.addEventListener('abort', abort, { once: true });
      const ms = options.ms && options.ms > 0 ? options.ms : devinRequestTimeoutMs();
      timer = setTimeout(() => fail(phase === 'session/new'
        ? new DevinAcpSessionNewTimeoutError(ms) : new DevinAcpPhaseTimeoutError(phase, ms)), ms);
      timer.unref?.();
    });
    const result = await Promise.race([request(check), interrupted]);
    check();
    return result;
  } finally {
    live = false;
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', abort);
  }
}
