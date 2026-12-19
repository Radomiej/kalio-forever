import type { ChatRunStatus } from '@kalio/types';
import { isProtectedGoalRequest } from '../common/goal-launch-request-family';
import type { HitlRequestRow } from './schema';

/** T-27 staleness rule (docs/spec/hitl-stale-approvals.md §4). Pure: callers load the facts. */
export type ApprovalStaleCode = 'session_missing' | 'run_unbound' | 'run_missing' | 'run_terminal'
  | 'turn_superseded' | 'process_restarted' | 'unresumable';

/**
 * `bootstrap` enables the restart-only rules; `read` is the side-effect-free list filter (J5);
 * `stop` judges only the run, so Stop's own batch still cancels every row it can (with its tool_result);
 * `approve` additionally treats a row that the caller cannot resume as stale (§6).
 */
export type ApprovalClassificationMode = 'bootstrap' | 'runtime' | 'read' | 'stop' | 'approve';

export interface ApprovalFacts {
  row: HitlRequestRow;
  sessionExists: boolean;
  /** Null when `row.runId` is null or names no `chat_runs` row. */
  runStatus: ChatRunStatus | null;
  /** A newer user-admitted turn exists in the run's session (J4). */
  superseded: boolean;
}

export interface ApprovalClassificationOptions {
  mode: ApprovalClassificationMode;
  liveWaiterIds: ReadonlySet<string>;
  /** Approve mode only: the chat side found no way to resume this row. */
  resumable?: boolean;
}

export type ApprovalVerdict =
  | { kind: 'live' }
  | { kind: 'exempt_waiter' }
  | { kind: 'protected_stale'; code: ApprovalStaleCode }
  | { kind: 'stale'; code: ApprovalStaleCode; status: 'expired' | 'cancelled' };

const CURRENT_RUN_STATUSES: ReadonlySet<ChatRunStatus> = new Set(['active', 'waiting_for_human', 'interrupted_needs_retry']);
const RESUMABLE_KINDS = new Set(['approved_tool_then_resume_turn', 'codex_native_approval']);

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function hasHostConfirmationRequirement(row: Pick<HitlRequestRow, 'continuation'>): boolean {
  return record(row.continuation) && Object.hasOwn(row.continuation, 'hostConfirmationRequirement');
}

/**
 * J8: a run-unbound row can still be resumed today only as a child approval. Mirrors
 * `readApprovedContinuation` plus `ChatService.resumeContinuation`, which refuses chat rows without a run.
 */
export function isResumableWithoutRun(row: HitlRequestRow): boolean {
  const cursor = row.continuation;
  const payload = row.payload;
  return record(cursor) && !hasHostConfirmationRequirement(row)
    && cursor['kind'] === 'approved_tool_then_resume_turn' && cursor['executionState'] === 'pending'
    && (cursor['runtimeKind'] === 'subagent' || cursor['runtimeKind'] === 'agent-flow-branch')
    && Boolean(row.turnId) && Boolean(row.toolCallId) && typeof cursor['promptMessageId'] === 'string'
    && typeof cursor['iteration'] === 'number' && typeof cursor['currentLimit'] === 'number'
    && record(payload) && typeof payload['toolName'] === 'string' && record(payload['args']);
}

function staleCode(facts: ApprovalFacts, options: ApprovalClassificationOptions): ApprovalStaleCode | null {
  const { row } = facts;
  const bootstrap = options.mode === 'bootstrap';
  // The read filter is keyed by existing sessions and never judges continuation shape (J5).
  if (options.mode !== 'read' && !facts.sessionExists) return 'session_missing';
  if (row.runId === null) {
    if (bootstrap && !isResumableWithoutRun(row)) return 'run_unbound';
  } else {
    if (facts.runStatus === null) return 'run_missing';
    // Any non-current status (completed, failed, cancelled, interrupted, or an impossible queued) is dead.
    if (!CURRENT_RUN_STATUSES.has(facts.runStatus)) return 'run_terminal';
    if (facts.superseded) return 'turn_superseded';
  }
  if (options.mode === 'read' || options.mode === 'stop') return null;
  const cursor = row.continuation;
  if (bootstrap && (hasHostConfirmationRequirement(row) || (record(cursor) && cursor['kind'] === 'codex_native_approval'))) {
    return 'process_restarted';
  }
  if (!record(cursor) || !RESUMABLE_KINDS.has(String(cursor['kind']))) return 'unresumable';
  if (options.mode === 'approve' && options.resumable === false) return 'unresumable';
  return null;
}

/** Scope is `kind='tool_confirmation'` rows with `status='pending'`; anything else is reported live. */
export function classifyPendingApproval(facts: ApprovalFacts, options: ApprovalClassificationOptions): ApprovalVerdict {
  const { row } = facts;
  if (row.kind !== 'tool_confirmation' || row.status !== 'pending') return { kind: 'live' };
  if (options.liveWaiterIds.has(row.id)) return { kind: 'exempt_waiter' };
  const code = staleCode(facts, options);
  if (!code) return { kind: 'live' };
  // Q1 (D-39): the goal family keeps its own authority; report only.
  if (isProtectedGoalRequest(row)) return { kind: 'protected_stale', code };
  // resolve('expired') refuses host rows; keep that invariant and cancel them instead.
  return { kind: 'stale', code, status: hasHostConfirmationRequirement(row) ? 'cancelled' : 'expired' };
}
