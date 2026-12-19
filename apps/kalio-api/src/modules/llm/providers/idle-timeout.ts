// Inactivity timeout for streaming provider requests (T-66). The limit restarts on every
// received chunk, so long thinking turns that keep streaming events are not cut off, while
// a connection that goes silent still fails with a TimeoutError (mapped to LLM_TIMEOUT).

export interface IdleTimeout {
  signal: AbortSignal;
  /** Restart the inactivity window; call on each received chunk. */
  touch(): void;
  /** Stop the timer once the attempt is finished or abandoned. */
  clear(): void;
}

export function createIdleTimeout(idleMs: number): IdleTimeout {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const clear = () => clearTimeout(timer);
  const touch = () => {
    if (controller.signal.aborted) return;
    clear();
    timer = setTimeout(
      () => controller.abort(new DOMException(`No data from provider for ${idleMs} ms`, 'TimeoutError')),
      idleMs,
    );
    timer.unref?.();
  };
  touch();
  return { signal: controller.signal, touch, clear };
}

/** Wrap a response so each body chunk restarts the idle timer and the end of the body stops it. */
export function withIdleTimeoutBody(response: Response, idle: IdleTimeout): Response {
  // TODO: legacy fallback — a body that is not a web ReadableStream (hand-rolled fetch stubs) cannot be
  // piped, so its body runs without an idle limit. Node's fetch always returns a ReadableStream.
  if (!(response.body instanceof ReadableStream)) {
    idle.clear();
    return response;
  }
  const body = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      idle.touch();
      controller.enqueue(chunk);
    },
    flush() {
      idle.clear();
    },
  }));
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
}
