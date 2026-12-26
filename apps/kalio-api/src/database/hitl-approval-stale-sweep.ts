import { createHash } from 'node:crypto';
import { and, eq, or, sql } from 'drizzle-orm';
import { hasNewerUserAdmittedTurnSince } from './chat-run-admission.sql';
import {
  classifyPendingApproval, type ApprovalClassificationMode, type ApprovalStaleCode, type ApprovalVerdict,
} from './hitl-approval-staleness';
import { chatRuns, hitlRequests, messages, sessions, type HitlRequestRow } from './schema';
import type { KalioDrizzleDatabase } from './sqlite-runtime';

type Tx = Parameters<Parameters<KalioDrizzleDatabase['transaction']>[0]>[0];
type Reader = Pick<Tx, 'select'>;

export const APPROVAL_STALE_RUN_MESSAGE = 'The approval this turn was waiting for is no longer valid.';
export const STALE_TOOL_RESULT_MESSAGE = 'Closed as stale: the turn that asked for this approval is no longer active, so the tool did not run.';

/** Texts for a row the user denied while no worker waited for it (after a restart). */
export interface ApprovalCloseTexts { runErrorCode: string; runMessage: string; toolMessage: string }
const STALE_TEXTS: ApprovalCloseTexts = { runErrorCode: 'APPROVAL_STALE', runMessage: APPROVAL_STALE_RUN_MESSAGE, toolMessage: STALE_TOOL_RESULT_MESSAGE };

export interface StaleApprovalClose {
  requestId: string; sessionId: string; runId: string | null; toolCallId: string | null;
  code: ApprovalStaleCode; status: 'expired' | 'cancelled';
}
export interface StaleProtectedReport { requestId: string; sessionId: string; runId: string | null; code: ApprovalStaleCode }
export interface StaleApprovalSweepResult {
  closed: StaleApprovalClose[];
  protectedStale: StaleProtectedReport[];
  interruptedRunIds: string[];
}
export interface StaleApprovalSweepInput {
  mode: Exclude<ApprovalClassificationMode, 'read' | 'approve'>;
  /** Omit for the whole database (bootstrap). */
  sessionId?: string;
  liveWaiterIds?: ReadonlySet<string>;
  /** Turns whose pipeline slot is held by a running worker; their runs are never closed (J2). */
  heldTurnIds?: ReadonlySet<string>;
}

/** Reads the durable facts the pure classifier needs. Safe inside or outside a transaction. */
export function classifyRow(db: Reader, row: HitlRequestRow, mode: ApprovalClassificationMode,
  liveWaiterIds: ReadonlySet<string>, resumable?: boolean): ApprovalVerdict {
  if (liveWaiterIds.has(row.id)) return { kind: 'exempt_waiter' };
  const sessionExists = mode === 'read' ? true
    : Boolean(db.select({ id: sessions.id }).from(sessions).where(eq(sessions.id, row.sessionId)).get());
  const run = row.runId === null ? undefined
    : db.select({ status: chatRuns.status, superseded: hasNewerUserAdmittedTurnSince(row.createdAt.getTime()) })
      .from(chatRuns).where(eq(chatRuns.id, row.runId)).get();
  return classifyPendingApproval({ row, sessionExists, runStatus: run?.status ?? null, superseded: Boolean(run?.superseded) },
    { mode, liveWaiterIds, ...(resumable !== undefined ? { resumable } : {}) });
}

/** CAS on (id, pending, revision); returns false when a concurrent writer won. */
export function writeStaleClose(tx: Tx, row: HitlRequestRow, code: ApprovalStaleCode, status: 'expired' | 'cancelled',
  now: Date, fromStatus: 'pending' | 'approved' = 'pending'): boolean {
  const changed = tx.update(hitlRequests).set({ status, outcome: { reason: 'stale', staleCode: code },
    revision: sql`${hitlRequests.revision} + 1`, updatedAt: now, resolvedAt: now,
  }).where(and(eq(hitlRequests.id, row.id), eq(hitlRequests.status, fromStatus), eq(hitlRequests.revision, row.revision))).run();
  return changed.changes === 1;
}

/**
 * J1/J2: close a `waiting_for_human` run only when nothing still holds it: no pending row of any
 * HITL kind and no approved row whose tool result is not committed yet. Codex native rows have no
 * commit step after approval, so an approved native row is not a hold. CAS on status and revision.
 */
export function closeRunIfUnheld(tx: Tx, runId: string, now: Date, heldTurnIds: ReadonlySet<string>,
  texts = STALE_TEXTS): boolean {
  const run = tx.select().from(chatRuns).where(eq(chatRuns.id, runId)).get();
  if (!run || run.status !== 'waiting_for_human' || heldTurnIds.has(run.turnId)) return false;
  const hold = tx.select({ id: hitlRequests.id }).from(hitlRequests).where(and(eq(hitlRequests.runId, runId), or(
    eq(hitlRequests.status, 'pending'),
    and(eq(hitlRequests.status, 'approved'),
      sql`COALESCE(json_extract(${hitlRequests.continuation}, '$.kind'), '') <> 'codex_native_approval'`,
      sql`COALESCE(json_extract(${hitlRequests.continuation}, '$.executionState'), '') <> 'tool_result_committed'`),
  ))).get();
  if (hold) return false;
  const changed = tx.update(chatRuns).set({ status: 'interrupted', phase: 'interrupted', revision: sql`${chatRuns.revision} + 1`,
    safeResume: false, errorCode: texts.runErrorCode, errorMessage: texts.runMessage,
    updatedAt: now, lastHeartbeatAt: now, completedAt: now,
  }).where(and(eq(chatRuns.id, runId), eq(chatRuns.status, 'waiting_for_human'), eq(chatRuns.revision, run.revision))).run();
  return changed.changes === 1;
}

/**
 * D-41 (supersedes the D-39 Q3 J7-only fallback): every closed stale row whose tool call has no result gets a
 * durable cancelled tool_result, as Stop writes, so the call shows as cancelled ("closed as stale") live and after
 * F5. Dead (failed/cancelled/interrupted) turns stay excluded from provider context by the run status, so this only
 * fills the UI record there; replayable turns also keep a valid provider history (J7).
 */
export function closeDanglingToolCall(tx: Tx, row: HitlRequestRow, now: Date, texts = STALE_TEXTS): boolean {
  const callId = row.toolCallId;
  if (!callId || !row.turnId || typeof row.payload?.['toolName'] !== 'string') return false;
  const answered = tx.select({ id: messages.id }).from(messages).where(and(eq(messages.sessionId, row.sessionId),
    eq(messages.role, 'tool_result'), eq(messages.toolCallId, callId))).get();
  if (answered) return false;
  const call = tx.select({ createdAt: messages.createdAt }).from(messages).where(and(eq(messages.sessionId, row.sessionId),
    eq(messages.role, 'assistant'), sql`EXISTS (SELECT 1 FROM json_each(${messages.toolCalls}) AS call
      WHERE json_extract(call.value, '$.id') = ${callId})`)).get();
  if (!call) return false;
  const prompt = row.continuation?.['promptMessageId'];
  tx.insert(messages).values({
    id: 'stale-approval-' + createHash('sha256').update(JSON.stringify([row.id, row.sessionId, callId]), 'utf8').digest('hex'),
    sessionId: row.sessionId, role: 'tool_result', toolCallId: callId, turnId: row.turnId,
    promptMessageId: typeof prompt === 'string' ? prompt : null,
    content: JSON.stringify({ status: 'cancelled', errorMessage: texts.toolMessage }),
    // History is ordered by created_at; keep the result next to its call, not after later turns.
    createdAt: new Date(Math.min(call.createdAt.getTime() + 1, now.getTime())),
  }).run();
  return true;
}

/** Run-side close plus the J7 fallback, shared by the sweep, approve and claim paths. */
export function settleClosedRow(tx: Tx, row: HitlRequestRow, now: Date, heldTurnIds: ReadonlySet<string>,
  texts = STALE_TEXTS): boolean {
  const interrupted = row.runId ? closeRunIfUnheld(tx, row.runId, now, heldTurnIds, texts) : false;
  closeDanglingToolCall(tx, row, now, texts);
  return interrupted;
}

/** Writes stale pending rows and their unheld runs in one immediate transaction (§4, §5). */
export function sweepStalePendingApprovals(db: KalioDrizzleDatabase, input: StaleApprovalSweepInput): StaleApprovalSweepResult {
  const liveWaiterIds = input.liveWaiterIds ?? new Set<string>();
  const heldTurnIds = input.heldTurnIds ?? new Set<string>();
  return db.transaction(tx => {
    const result: StaleApprovalSweepResult = { closed: [], protectedStale: [], interruptedRunIds: [] };
    const rows = tx.select().from(hitlRequests).where(and(eq(hitlRequests.kind, 'tool_confirmation'), eq(hitlRequests.status, 'pending'),
      ...(input.sessionId !== undefined ? [eq(hitlRequests.sessionId, input.sessionId)] : []))).all();
    const now = new Date();
    const touchedRuns = new Set<string>();
    const closedRows: HitlRequestRow[] = [];
    for (const row of rows) {
      const verdict = classifyRow(tx, row, input.mode, liveWaiterIds);
      if (verdict.kind === 'protected_stale') {
        result.protectedStale.push({ requestId: row.id, sessionId: row.sessionId, runId: row.runId, code: verdict.code });
      }
      if (verdict.kind !== 'stale' || !writeStaleClose(tx, row, verdict.code, verdict.status, now)) continue;
      result.closed.push({ requestId: row.id, sessionId: row.sessionId, runId: row.runId, toolCallId: row.toolCallId,
        code: verdict.code, status: verdict.status });
      if (row.runId) touchedRuns.add(row.runId);
      closedRows.push(row);
    }
    for (const runId of touchedRuns) {
      if (closeRunIfUnheld(tx, runId, now, heldTurnIds)) result.interruptedRunIds.push(runId);
    }
    // After every run-side close, so an interrupted turn (excluded from history) gets no message.
    closedRows.forEach(row => closeDanglingToolCall(tx, row, now));
    return result;
  }, { behavior: 'immediate' });
}

/** Read filter (J5): no writes; rows with a live waiter are never hidden. */
export function filterLivePendingRows(db: KalioDrizzleDatabase, rows: readonly HitlRequestRow[],
  liveWaiterIds: ReadonlySet<string>): HitlRequestRow[] {
  const runIds = [...new Set(rows.flatMap(row => row.runId && row.kind === 'tool_confirmation' ? [row.runId] : []))];
  if (runIds.length === 0) return [...rows];
  // One read transaction gives every row the same snapshot of the journal.
  return db.transaction(tx => rows.filter(row => {
    const verdict = classifyRow(tx, row, 'read', liveWaiterIds);
    return verdict.kind !== 'stale' && verdict.kind !== 'protected_stale';
  }));
}
