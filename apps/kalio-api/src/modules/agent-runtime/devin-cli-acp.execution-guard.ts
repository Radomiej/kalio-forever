import { methods, type ClientConnection, type PromptRequest, type StopReason } from '@agentclientprotocol/sdk';
import { types } from 'node:util';
import type { DevinAcpPromptInput, DevinAcpToolActivity } from './devin-cli-acp.host';
import type { KalioMcpBridgeActivity } from '../../common/kalio-mcp-bridge-context';
export { DevinAcpSessionNewTimeoutError } from './devin-cli-acp.request-guard';

export type ExecutionCurrentCheck = () => void;
const unavailable = (): never => { throw new Error('EXECUTION_CURRENT_UNAVAILABLE'); };

/** Captures one callback/signal before awaits. Success is a point-in-time check,
 * never a permission or lease. Do not inspect/call arbitrary thenable methods. */
export function captureExecutionCurrent(raw: unknown, signal?: AbortSignal): ExecutionCurrentCheck | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'function' || types.isAsyncFunction(raw)) return unavailable();
  const callback = raw;
  return () => {
    if (signal?.aborted) return unavailable();
    let result: unknown;
    try { result = callback(); } catch { return unavailable(); }
    if (result !== undefined) {
      // Quarantine a native rejected Promise without awaiting or adopting it.
      // Non-native thenables remain untouched and rejected as a bad contract.
      if (types.isPromise(result)) {
        try { void Promise.prototype.then.call(result, undefined, () => undefined); } catch { return unavailable(); }
      }
      return unavailable();
    }
    if (signal?.aborted) return unavailable();
  };
}

export async function guardedAcpRequest<T>(check: ExecutionCurrentCheck | undefined, request: () => Promise<T>): Promise<T> {
  check?.();
  const result = await request();
  check?.();
  return result;
}

export interface ActiveDevinTurn extends DevinAcpPromptInput {
  rejectConnection(error: Error): void;
  /** Any other ACP session update (plan, non-text chunk, session info...): proof of life, re-arms the idle watchdog. */
  onActivity?(kind: string): void;
}

export interface DevinAcpIdleLimits {
  /** No ACP update while nothing is pending. 0 disables the watchdog. */
  idleMs: number;
  /** No ACP update while a tool call is in progress (bridge HITL approvals can be slow). */
  toolMs: number;
  /** After session/cancel, how long to wait for the old session/prompt to settle before the ACP session is treated as poisoned. */
  cancelSettleMs: number;
  /** Deadline for session/new; non-positive values use the bounded request deadline. */
  sessionNewMs: number;
  /** Silence after a tool result before the one same-session continuation. 0 disables it. */
  nudgeMs?: number;
}

const DEFAULT_IDLE_MS = 5 * 60_000;
const DEFAULT_TOOL_MS = 30 * 60_000;
const DEFAULT_CANCEL_SETTLE_MS = 10_000;
const DEFAULT_SESSION_NEW_MS = 60_000;

export function resolveDevinAcpIdleLimits(env: NodeJS.ProcessEnv = process.env): DevinAcpIdleLimits {
  const read = (name: string, fallback: number): number => {
    const value = Number(env[name]);
    return Number.isFinite(value) && value >= 0 ? Math.floor(value) : fallback;
  };
  return { idleMs: read('DEVIN_ACP_IDLE_TIMEOUT_MS', DEFAULT_IDLE_MS), toolMs: read('DEVIN_ACP_TOOL_IDLE_TIMEOUT_MS', DEFAULT_TOOL_MS), cancelSettleMs: read('DEVIN_ACP_CANCEL_SETTLE_MS', DEFAULT_CANCEL_SETTLE_MS), sessionNewMs: read('DEVIN_ACP_SESSION_NEW_TIMEOUT_MS', DEFAULT_SESSION_NEW_MS), nudgeMs: read('DEVIN_ACP_IDLE_NUDGE_MS', 90_000) };
}

export class DevinAcpIdleTimeoutError extends Error {
  readonly code = 'LLM_TIMEOUT';
  constructor(readonly idleMs: number, readonly toolInProgress: boolean, readonly lastUpdate?: { kind: string; at: string }) {
    super(`DEVIN_ACP_IDLE_TIMEOUT: Devin sent no update for ${Math.round(idleMs / 1000)}s${toolInProgress ? ' while a tool call was in progress' : ''}`
      + (lastUpdate ? `; last ACP update: ${lastUpdate.kind} at ${lastUpdate.at}` : '')
      + '; the turn was cancelled. Send a follow-up message to retry.');
    this.name = 'DevinAcpIdleTimeoutError';
  }
}

export class DevinAcpFirstUpdateTimeoutError extends Error {
  readonly code = 'LLM_TIMEOUT';
  readonly retryable = true;
  constructor(ms: number) {
    super(`DEVIN_ACP_FIRST_UPDATE_TIMEOUT: reused session sent no ACP or bridge activity within ${ms}ms; restart with a fresh ACP session.`);
    this.name = 'DevinAcpFirstUpdateTimeoutError';
  }
}

function isBridgeWrapper(activity: DevinAcpToolActivity): boolean {
  return /^Calling \S+ from kalio-runtime$/.test(activity.title ?? '')
    || /^(mcp|mcp_call_tool|kalio-mcp-bridge)$/i.test(activity.kind ?? '')
    || (activity.name === 'mcp_call_tool' && typeof activity.rawInput === 'object' && activity.rawInput !== null
      && 'server' in activity.rawInput && activity.rawInput.server === 'kalio-runtime');
}

/** Own only this active turn. Guarding is independent of onTurnStart, whose
 * failures must not strand an active entry or abort listener. */
export async function runGuardedDevinPrompt(connection: ClientConnection, session: { active?: ActiveDevinTurn; poisoned?: boolean; prompted?: boolean },
  sessionId: string, prompt: string, input: DevinAcpPromptInput, check?: ExecutionCurrentCheck,
  limits: DevinAcpIdleLimits = resolveDevinAcpIdleLimits(),
): Promise<StopReason> {
  check?.();
  if (input.signal?.aborted) return 'cancelled';
  let rejectConnection!: (error: Error) => void;
  const connectionFailure = new Promise<never>((_, reject) => { rejectConnection = reject; });
  const turnAbort = new AbortController();
  let endPermissionWait!: (value: 'cancel') => void;
  const permissionCancelled = new Promise<'cancel'>(resolve => { endPermissionWait = resolve; });
  const abortHandler = (): void => {
    void connection.agent.notify(methods.agent.session.cancel, { sessionId }).catch(error => { rejectConnection(error instanceof Error ? error : new Error('Devin ACP cancellation failed.')); });
    endPermissionWait('cancel');
    turnAbort.abort();
    rejectConnection(new DOMException('Devin ACP prompt cancelled.', 'AbortError'));
  };
  // Idle watchdog: any ACP update re-arms it; it is paused while Kalio waits for a human permission decision.
  const toolsInProgress = new Set<string>();
  const bridgeWrappers = new Set<string>();
  const settledBridgeTools = new Set<string>();
  const bridgeApprovals = new Set<string>();
  const bridgeTools = new Set<string>();
  let live = true;
  let observedActivity = false;
  let observedToolResult = false;
  const nudgeState = input.idleNudgeState ?? { sent: false };
  // Leave time for cancellation and continuation before the architecture branch's 300s idle limit.
  const nudgeMs = Math.min(limits.nudgeMs ?? 90_000, limits.idleMs / 2, 240_000);
  let resolveNudge!: () => void;
  const nudge = new Promise<'nudge'>(resolve => { resolveNudge = () => resolve('nudge'); });
  const firstUpdateMs = Number(process.env['DEVIN_ACP_FIRST_UPDATE_TIMEOUT_MS']);
  const firstUpdateLimit = Number.isFinite(firstUpdateMs) && firstUpdateMs > 0 ? Math.floor(firstUpdateMs) : 30_000;
  const revisit = session.prompted === true;
  let lastUpdate = { kind: 'none (since prompt sent)', at: new Date().toISOString() };
  let lastActivityAt = Date.now();
  let lastUpdateAt = lastActivityAt;
  const touch = (kind: string): void => { observedActivity = true; lastActivityAt = lastUpdateAt = Date.now(); lastUpdate = { kind, at: new Date(lastUpdateAt).toISOString() }; };
  const hasPendingTool = (): boolean => toolsInProgress.size > 0 || bridgeTools.size > 0;
  const idleTimeout = (): DevinAcpIdleTimeoutError => new DevinAcpIdleTimeoutError(Math.max(0, Date.now() - lastUpdateAt), hasPendingTool(), lastUpdate);
  let promptSettled = false;
  let timedOut = false;
  let cancelSettleMs = limits.cancelSettleMs;
  let cancelDeadline: number | undefined;
  let pendingPermissions = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const arm = (): void => {
    if (!live || session.active !== active) return;
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    const pendingTool = hasPendingTool();
    const firstUpdate = revisit && !observedActivity;
    const budget = firstUpdate ? firstUpdateLimit : pendingTool ? limits.toolMs : limits.idleMs;
    const remaining = budget - (Date.now() - lastActivityAt);
    const canNudge = observedToolResult && !nudgeState.sent && nudgeMs > 0 && !pendingTool;
    if (pendingPermissions > 0 || bridgeApprovals.size > 0 || budget <= 0) return;
    const ms = Math.max(0, canNudge ? Math.min(nudgeMs, remaining) : remaining);
    timer = setTimeout(() => {
      if (canNudge && remaining > 0) { nudgeState.sent = true; resolveNudge(); return; }
      timedOut = true;
      void connection.agent.notify(methods.agent.session.cancel, { sessionId }).catch(error => { rejectConnection(error instanceof Error ? error : new Error('Devin ACP cancellation failed.')); });
      rejectConnection(firstUpdate ? new DevinAcpFirstUpdateTimeoutError(budget) : idleTimeout());
    }, ms);
    timer.unref?.();
  };
  const active: ActiveDevinTurn = {
    ...input,
    rejectConnection,
    onActivity: (kind) => { if (live) { touch(kind); arm(); } },
    onText: (text) => { if (live) { touch('agent_message_chunk'); arm(); input.onText(text); } },
    onThought: (text) => { if (live) { touch('agent_thought_chunk'); arm(); input.onThought(text); } },
    onToolActivity: (activity) => {
      if (!live) return;
      touch(`tool_call:${activity.status ?? 'unknown'}`);
      if (activity.status === 'completed' || activity.status === 'failed') { observedToolResult = true; toolsInProgress.delete(activity.toolCallId); }
      else {
        if (isBridgeWrapper(activity)) bridgeWrappers.add(activity.toolCallId);
        if ((activity.status === 'in_progress' || activity.status === 'pending') && !settledBridgeTools.has(activity.toolCallId)) toolsInProgress.add(activity.toolCallId);
      }
      arm();
      input.onToolActivity?.(activity);
    },
    onPermission: async (request) => {
      if (!live) return 'cancel';
      touch('request_permission');
      pendingPermissions += 1;
      arm();
      try { return await Promise.race([input.onPermission(request), permissionCancelled]); }
      finally {
        pendingPermissions -= 1;
        // Resume with a full budget; the local decision is not an ACP update.
        if (live) lastActivityAt = Date.now();
        arm();
      }
    },
  };
  const onBridgeActivity: KalioMcpBridgeActivity = ({ callId, state }) => {
    if (!live || session.active !== active) return;
    touch(`bridge:${state}`);
    if (state === 'started') bridgeTools.add(callId);
    if (state === 'waiting') bridgeApprovals.add(callId);
    if (state === 'resolved' || state === 'settled') bridgeApprovals.delete(callId);
    if (state === 'settled') {
      observedToolResult = true;
      bridgeTools.delete(callId);
      settledBridgeTools.add(callId);
      toolsInProgress.delete(callId);
      // TODO: legacy fallback: bridge IDs are independent of ACP wrapper IDs, which may never complete.
      // Wait for all bridge work to end before settling identified wrappers; retain native tool IDs.
      if (bridgeTools.size === 0) {
        for (const id of bridgeWrappers) { toolsInProgress.delete(id); settledBridgeTools.add(id); }
        bridgeWrappers.clear();
      }
    }
    arm();
  };
  let releaseTurn: (() => void) | undefined;
  let failed = false;
  let failure: unknown;
  let outcome!: StopReason;
  session.active = active;
  try {
    arm();
    releaseTurn = input.onTurnStart?.(onBridgeActivity, turnAbort.signal) || undefined;
    input.signal?.addEventListener('abort', abortHandler, { once: true });
    const send = (blocks: PromptRequest['prompt']) => {
      promptSettled = false;
      const request = guardedAcpRequest(check, () => connection.agent.request(methods.agent.session.prompt,
        { sessionId, prompt: blocks }, input.signal ? { cancellationSignal: input.signal } : undefined));
      // A locally rejected/cancelled SDK request is not an acknowledgement from Devin.
      void request.then(() => { promptSettled = true; }, () => undefined);
      return request;
    };
    let request = send([{ type: 'text', text: prompt }, ...(input.images ?? [])]);
    session.prompted = true;
    let response = await Promise.race([request, connectionFailure, nudge]);
    if (response === 'nudge') {
      check?.();
      input.onIdleNudge?.();
      timedOut = true;
      arm(); // Keep the original silence deadline while cancellation is pending.
      cancelSettleMs = Math.min(limits.cancelSettleMs, Math.max(0, limits.idleMs - (Date.now() - lastActivityAt)));
      cancelDeadline = Date.now() + cancelSettleMs;
      void connection.agent.notify(methods.agent.session.cancel, { sessionId }).catch(error => {
        session.poisoned = true;
        rejectConnection(error instanceof Error ? error : new Error('Devin ACP cancellation failed.'));
      });
      const acknowledged = await Promise.race([waitForPromptAcknowledgement(request, cancelSettleMs), connectionFailure]);
      if (!acknowledged) { session.poisoned = true; throw idleTimeout(); }
      check?.();
      if (input.signal?.aborted || session.active !== active) throw new DOMException('Devin ACP continuation cancelled.', 'AbortError');
      if (pendingPermissions > 0 || bridgeApprovals.size > 0 || hasPendingTool()) throw idleTimeout();
      arm(); // Keep the original silence deadline; sending our prompt is not provider progress.
      request = send([{ type: 'text', text: 'Continue from the last tool result; if the task is done, reply with a short summary' }]);
      timedOut = false;
      cancelDeadline = undefined;
      response = await Promise.race([request, connectionFailure]);
    }
    check?.();
    outcome = response.stopReason;
  } catch (error) {
    live = false;
    clearTimeout(timer);
    endPermissionWait('cancel');
    turnAbort.abort();
    if (input.signal?.aborted) outcome = 'cancelled';
    else { failed = true; failure = error instanceof Error ? error : new Error('Devin ACP prompt failed.'); }
    // session/cancel was sent; Devin must answer the old session/prompt (stopReason cancelled) before it can serve another one.
    // If it does not, the ACP session is wedged: mark it so the next turn starts a fresh ACP session.
    if ((timedOut || input.signal?.aborted) && !promptSettled && !session.poisoned) await waitForPromptSettle(() => promptSettled,
      cancelDeadline === undefined ? cancelSettleMs : Math.max(0, cancelDeadline - Date.now()), () => { session.poisoned = true; });
  } finally {
    live = false;
    endPermissionWait('cancel');
    turnAbort.abort();
    if (timer) clearTimeout(timer);
    try { releaseTurn?.(); } catch (error) { if (!failed) { failed = true; failure = error; } }
    finally {
      input.signal?.removeEventListener('abort', abortHandler);
      if (session.active === active) session.active = undefined;
    }
  }
  if (failed) throw failure;
  return outcome;
}

async function waitForPromptSettle(isSettled: () => boolean, ms: number, onTimeout: () => void): Promise<void> {
  const deadline = Date.now() + ms;
  while (!isSettled()) {
    if (Date.now() >= deadline) { onTimeout(); return; }
    await new Promise<void>((resolve) => { const t = setTimeout(resolve, Math.min(50, Math.max(deadline - Date.now(), 1))); t.unref?.(); });
  }
}

async function waitForPromptAcknowledgement<T>(request: Promise<T>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([request.then(() => true, () => false), new Promise<false>(resolve => {
      timer = setTimeout(() => resolve(false), ms); timer.unref?.();
    })]);
  } finally { if (timer) clearTimeout(timer); }
}
