# Stale pending tool approvals (T-27)

Status: IMPLEMENTED (local, uncommitted) 2026-12-17 against rev 2 and D-39; as-built deviations in §13. API/web unit and integration tests only; the §9 Playwright E2E is not written yet. Owner: Claude. TODO: T-20261217-31 (T-27). It also covers T-20261214-27 (rows left `pending` when a cancel fails to persist).

## 1. Problem

Pending `tool_confirmation` rows in `hitl_requests` outlive the turn that created them. They keep showing in Home "Ongoing actions", in Talk "Active agent runs" and as chips on the Execution Graph. Observed on 2026-12-17: two `image_generate` approvals from an old "New Chat" session, days old, whose run was no longer waiting. Approving such a row can resume a dead turn.

Evidence (`apps/kalio-api/src/` unless noted):

| # | Fact | Where |
|---|---|---|
| E1 | Every surface lists rows with `status='pending'` and checks nothing else: no run, turn or session check. | `modules/hitl/hitl-request.service.ts:73-107` |
| E2 | Those rows feed the runtime snapshot (Home, Talk, Graph) and the replay on `session:identify`. | `modules/chat/chat.runtime-snapshot.ts:436-444`, `modules/chat/chat.gateway.ts:139-150` |
| E3 | Approving with no live waiter goes to `approveAndResumeTool`. It checks only `status='pending'` and the session id, then flips the row to approved. The worker claims it, dispatches the tool and runs `runAgentLoop` for the old `turnId`. Nothing checks that the run is still waiting or that its turn is still the newest. | `modules/chat/chat.service.ts:63-82`, `modules/chat/chat-resumed-worker.ts:74-115` |
| E4 | Admission (`continuationAdmission.run`) checks only that no reservation is active and no Stop happened. It has no turn-currency check. | `modules/chat/session-execution-admission.ts:22-26` |
| E5 | On restart only `active` runs become `interrupted_needs_retry`. A `waiting_for_human` run and its rows are left as they are. | `modules/chat/run-journal.service.ts:10-11,414-446` |
| E6 | `startRun` inserts a new run and does not close an older `waiting_for_human` run. After a restart (no live slot), a new message therefore leaves the old run waiting and its rows pending for good. | `modules/chat/run-journal.service.ts:61-84` |
| E7 | Codex native rows (`continuation.kind='codex_native_approval'`) can only be resolved by the in-memory `nativeApprovals` waiter. After a restart, Approve returns `false`; `hasPendingToolConfirmation` is still true, so the click silently does nothing (no invalidation). | `modules/chat/runtime-provider-callbacks.ts:30-48`, `modules/chat/chat.runtime-hitl.ts:55-62` |
| E8 | A failed cancel persist only logs "requires durable reconciliation", so the row stays `pending` (T-20261214-27). | `modules/chat/tool-confirmation-wait.ts:196-222` |
| E9 | Stop and delete fail when a stale row exists, because the ordinary cancellation batch must select every pending row with a *current* run. A stale row with a terminal or superseded run fails `registerRun`, which raises `ORDINARY_CANCELLATION_CONFLICT`. Session delete goes through this (`withStoppedTree` → `acquireStopLease` → `cancelPendingContinuations`). This is inferred from the code; a red test must prove it (§9). | `database/ordinary-continuation-cancellation.ts:96,111-113`, `modules/chat/chat.service.ts:109-135`, `modules/chat/session-pipeline.service.ts:284-291`, `modules/chat/sessions.controller.ts:131-136` |
| E10 | `hitl_requests.session_id` and `chat_runs.session_id` have no foreign key. `SessionsService.delete` removes only the `sessions` row, so the rows become orphans. | `database/schema.ts:119-121,305-320`, `modules/chat/sessions.service.ts:139-142` |
| E11 | The watchlist marks a session `pending_confirmation` whenever its current run is `waiting_for_human`, even if no live row remains. | `modules/chat/session-runtime-watchlist.service.ts:39-47` |

## 2. Decision

D1. **One staleness rule, one owner.** A new pure module, `database/hitl-approval-staleness.ts`, decides whether a pending row is live or stale. It sits next to `ordinary-continuation-cancellation.ts` because the HITL service imports from `database/` and must not import chat code. It reuses the admission-order predicate: `hasNoNewerAdmittedTurn` moves from `modules/chat/run-journal-recovery.helpers.ts` to `database/chat-run-admission.sql.ts`, and the old path re-exports it.

D2. **Reads filter; writes happen only at defined points.** `listPendingToolConfirmations` and `listPendingForSessions` hide stale rows without writing, so snapshot building stays read-only. Stale rows are written as resolved at four points: bootstrap, approve, new-turn admission and Stop (§5).

D3. **Approving a stale row never resumes.** The approve CAS (compare-and-swap) and the staleness check run in one SQLite transaction. A stale row is closed and the user gets a clear invalidation. Nothing is dispatched.

D4. **No contract change.** `ToolConfirmationInvalidated.reason` already has `'replay_stale'` (`packages/@kalio/types/src/index.ts:1033`), and nothing uses it today. We use it, so `@kalio/types` is not touched.

D5. **No time-based expiry.** Staleness comes only from durable run, turn and session state plus the process boot. Age is never a reason; per the runtime guard, manual approvals are durable waits.

## 3. Lifecycle

```mermaid
stateDiagram-v2
    [*] --> pending: waiter persists row
    pending --> approved: approve, row live (CAS)
    pending --> denied: deny
    pending --> cancelled: user reject or Stop or abort
    pending --> expired: manual review timeout
    pending --> stale_check: list, approve, admission, bootstrap, Stop
    stale_check --> pending: live
    stale_check --> expired: stale, ordinary or codex native
    stale_check --> cancelled: stale, terminal_spawn host row
    stale_check --> pending: protected goal row, report only
    approved --> claimed: claimApprovedContinuation
    claimed --> tool_result_committed: tool result saved
    tool_result_committed --> [*]
    denied --> [*]
    cancelled --> [*]
    expired --> [*]
```

`stale_check` is a decision, not a stored state. The diagram was validated with the Mermaid validator.

| From | Event | Guard | To | Writer |
|---|---|---|---|---|
| pending | approve (live waiter) | waiter exists | approved → claimed | `ToolDispatchService` (unchanged) |
| pending | approve (no waiter) | row live (§4) | approved | `approveIfLive` transaction (new) |
| pending | approve (no waiter) | row stale | expired or cancelled | same transaction |
| pending | reject, Stop, abort | — | cancelled | unchanged paths |
| pending | review timeout | non-host, non-protected | expired | `tool-confirmation-wait.ts` (unchanged) |
| pending | sweep | row stale, not protected | expired or cancelled (§4) | `reconcileStalePendingApprovals` (new) |
| pending | sweep | protected goal row | unchanged + `runtime_event` | none |

## 4. Staleness rules

Scope: `kind='tool_confirmation'` only. `raapp_native` and `tool_budget` are out of scope.

A row is **exempt** (never stale in this pass) when:
- its id has a live in-memory waiter (`toolDispatch.getPendingConfirmations` or `nativeApprovals`). Chat-side callers pass these ids in; the bootstrap passes an empty set.
- `isProtectedGoalRequest(row)` is true. It is reported (`runtime_event` `hitl.approval.stale_protected`, with request and run ids) and left `pending`. The goal family keeps its own authority.

Otherwise the first matching rule decides:

| Code | Condition | When it can fire |
|---|---|---|
| `session_missing` | no `sessions` row for `session_id` | always |
| `run_unbound` | `run_id` is null | bootstrap only (no journal to judge; no waiter can survive a restart) |
| `run_missing` | `run_id` has no `chat_runs` row | always |
| `run_terminal` | run status is `completed`, `failed`, `cancelled` or `interrupted` | always |
| `turn_superseded` | a newer admitted turn exists in the session (`hasNoNewerAdmittedTurn` is false for the row's run) | always |
| `process_restarted` | continuation kind is `codex_native_approval`, or it has a `hostConfirmationRequirement` (non-protected, i.e. `terminal_spawn`) | bootstrap only (these need in-memory state) |
| `unresumable` | continuation kind is neither `approved_tool_then_resume_turn` nor `codex_native_approval`, or it is not an object | always |

**Live:** none of the above, and the run is `active`, `waiting_for_human` or `interrupted_needs_retry`. This matches the "keep" rule.

**Status written:**
- host-requirement (`terminal_spawn`) rows get `cancelled`, because `resolve('expired')` refuses host rows (`hitl-request.service.ts:110-113`) and we keep that invariant;
- all other stale rows get `expired`;
- outcome: `{ reason: 'stale', staleCode: <code> }`;
- the write is a CAS on `id`, `status='pending'` and `revision`, with `revision + 1` and `resolvedAt`.

**Run side, same transaction:** if a run is `waiting_for_human` and has no `pending` `tool_confirmation` row left after the sweep (protected rows count as pending), it becomes:
- `status='interrupted'`, `phase='interrupted'`;
- `errorCode='APPROVAL_STALE'`, `completedAt=now`.

This closes E6/E11, and `interrupted` keeps the dead turn out of provider history, as Stop does. The sweep does not insert tool_result messages into old turns. How such a turn renders after F5 belongs to T-36 (open question Q3).

## 5. Who decides, and when

| Point | Scope | Writes? | Live UI effect |
|---|---|---|---|
| `listPendingToolConfirmations`, `listPendingForSessions` (snapshot, identify replay, remote supervision) | rows read | no; stale rows are filtered out | next snapshot replaces the session's pending list (`agentRuntimeStore.helpers.ts:114-118` deletes the key when it is empty) |
| Bootstrap (the reconciler's `onApplicationBootstrap`, after `RunJournalService.onModuleInit`; it must also run before `ChildExecutionContinuationService.onApplicationBootstrap` resumes runs, or classify identically) | all pending rows; includes bootstrap-only rules | yes | none needed; clients reconnect and receive snapshots |
| New turn admitted (after `startRun` or `claimQueuedRun` commits, same session) | that session | yes | `tool:confirmation_invalidated` (`replay_stale`) per closed row, sent to session subscribers |
| Approve without waiter | that row | yes, in the approve transaction | invalidation to the caller and subscribers (§6) |
| Stop and delete (`cancelPendingContinuations`, before building the batch) | that session | yes | as for admission; the batch then sees only live rows, so E9 goes away |

Chat-side orchestration lives in a new `modules/chat/stale-approval-reconciler.ts`. It collects waiter ids, calls the database function and emits events. `chat.service.ts` (455 LOC) only calls it.

## 6. Approving a stale row

New `HitlRequestService.approveIfLive(id, revision, sessionId, liveWaiterIds, outcome)`. In one `immediate` transaction it:
1. classifies the row;
2. if stale: writes the stale status (and the run side, §4) and returns `{ status: 'stale', staleCode }`;
3. if live: does today's approved CAS and returns `{ status: 'approved', row }`.

`approveAndResumeTool` uses it as the `approve` callback. The worker gains no new checks; it only sees `null` and returns.

`resolveToolConfirmation` (`chat.runtime-hitl.ts:39-69`) learns the stale result. It emits `tool:confirmation_invalidated` with:
- `reason: 'replay_stale'`;
- message `This approval belongs to a run that is no longer waiting, so nothing was run. Start a new message to try again.`

The silent return at line 62 is replaced: a row that is still pending but cannot be resumed (E7 before a bootstrap sweep, malformed continuation) is closed by `approveIfLive` and invalidated the same way. Lost races (the CAS fails because the sweep won) re-read the row. If the row is now `expired`/`cancelled` with `outcome.reason='stale'`, they also send `replay_stale`; otherwise they keep today's `not_found`.

Remote supervision `decide` keeps returning `stale` (already true without a waiter). Its listing gets the read filter.

## 7. UI behaviour

- **After F5:** Home, Talk and Graph rebuild from snapshots and the identify replay. Both now exclude stale rows, so the chips are gone without any FE state change.
- **Live:** the existing `onToolConfirmationInvalidated` handler (`apps/kalio-web/src/features/chat/hooks/useChatSocketEvents.ts:226-257`) removes the pending entry and marks the tool activity `expired` with the message.
- **Gap to check:** that handler lives in `useChatSocketEvents`, mounted by `ChatInterface`. If Home can be shown without `ChatInterface` mounted, approving from Home gets no handler, and the card stays until a snapshot arrives. The red FE test in §9 decides this. If it fails, the handler moves to the app-level socket bootstrap; it is not duplicated.
- **Home message:** when a card disappears with `replay_stale`, the inbox shows a short inline notice with the message for that session. Keep the existing `HomeHitlInbox` size budget (265 LOC).
- The FE `settledConfirmationRequestIds` filter stays as it is. The backend is the source of truth.

## 8. Edge cases

| Case | Result |
|---|---|
| Restart while waiting, run `waiting_for_human`, not superseded, ordinary row | live; Approve resumes as today (durable wait kept) |
| Restart, then the user sends a new message | admission sweep: `turn_superseded`, row `expired`, run `interrupted`/`APPROVAL_STALE`, chip disappears live |
| Restart with a codex native row | bootstrap: `process_restarted`, `expired`, run interrupted if no other pending row |
| Restart with a `terminal_spawn` host row | bootstrap: `cancelled` (`process_restarted`) |
| Protected goal row with a terminal run | stays pending, reported each sweep (deduped per boot), hidden from the ordinary lists as today; Q1 |
| Session deleted (orphan rows) | `session_missing`, closed at bootstrap; never visible, since lists are keyed by existing sessions |
| Cancel persistence failed earlier (E8) | run usually terminal, so `run_terminal`; closed at next admission/Stop/bootstrap, hidden at once on read |
| Approve and sweep at the same time | both CAS on `(id, pending, revision)` in `immediate` transactions; one wins. Approve losing → `replay_stale`; sweep losing → row skipped |
| Live waiter row during an admission sweep | exempt via waiter ids; not reachable in practice, because the pipeline queues new turns while a turn holds the slot |
| Row with `run_id` null while the process runs | live until the next bootstrap (child runtimes can lack a journal); Q2 |
| Child (subagent/branch) row, parent run finished | judged by the child's own `run_id`. A child run left `waiting_for_human` under a finished parent stays live; this is T-26, not this rule. |

## 9. Tests (red first)

API (Vitest, real in-memory SQLite like the existing `hitl-request.service.spec.ts`):
- **`database/hitl-approval-staleness.spec.ts`** (new): one case per rule code and per run status; exempt waiter id; protected row; status mapping (host → cancelled); the run-side close only when no pending row is left; bootstrap-only rules are inactive outside bootstrap.
- **`modules/hitl/hitl-request.service.spec.ts`**:
  - `listPendingToolConfirmations` hides a row whose run is `completed` (red today: E1);
  - `approveIfLive` stale → no approved CAS and the row is `expired`;
  - race: sweep first, then approve → `stale`.
- **`modules/chat/chat.runtime-hitl.spec.ts`**:
  - approving a superseded row emits `replay_stale` and never calls `dispatchApproved` (red: E3);
  - a codex native row after restart emits an invalidation instead of returning silently (red: E7).
- **`modules/chat/chat-resumed-worker.spec.ts`**: an `approve` callback returning null → no `runAgentLoop` (guards current behaviour).
- **`modules/chat/chat-stop-continuations.spec.ts`**: Stop with a stale row plus a live row commits; today it raises `ORDINARY_CANCELLATION_CONFLICT` (red: E9). `database/ordinary-continuation-cancellation.spec.ts` stays green unchanged.
- **`modules/chat/sessions.controller.spec.ts`**: deleting a session that has a stale row succeeds (red if E9 holds).
- **`modules/chat/run-journal.service.spec.ts`**: bootstrap sweep after `recoverStaleActiveRuns` closes the native, host and unbound rows and interrupts the run.
- **`modules/chat/session-runtime-watchlist.service.spec.ts`**: after an admission sweep, the old session is no longer `pending_confirmation` (red: E6/E11).

Web (Vitest):
- **`features/landing/HomeHitlInbox.approval.test.tsx`**: a `replay_stale` invalidation removes the card and shows the notice, with no `ChatInterface` mounted.
- **`store/agentStore.spec.ts`**: a snapshot without the stale request clears Graph/Talk pending entries (guards current behaviour).

E2E (Playwright, mock provider, random ports):
- **`apps/e2e/tests/hitl-stale-approval.spec.ts`** (new):
  - seed a pending row whose run is `completed`; Home, Talk and Graph show no chip after F5;
  - seed a superseded live-looking row, approve it from Home → notice shown, no tool result in history;
  - FE-first, per AGENTS.md.

## 10. Migration and back-compat

- No schema change and no SQL migration. Existing stale rows are closed by the first bootstrap sweep. This is a one-time data change; it is logged as a count per `staleCode` and as `runtime_event` rows.
- `resolve()` and the ordinary cancellation batch keep their signatures. `approveAndResumeTool` keeps its boolean API; the stale case reaches the caller through a typed result internal to the chat module.
- The read filter holds back the new stale rows of old clients' lists at once. The FE already handles `replay_stale` as a generic non-cancel invalidation.
- Specs to update when this lands: `project-spec.md` (HITL durable-wait boundary: "durable until approve, deny, stop, workflow cancellation **or durable staleness**"), and the runtime guard line in `docs/agent-skills/kalio-architecture-runtime-guard.md`.

## 11. Open questions for the user

- Q1. Protected goal rows with a dead run: report only (this spec) or close them through the goal family's own cancellation?
- Q2. Rows with no `run_id`: close them only at bootstrap (this spec), or also when their session has a newer turn?
- Q3. A dead turn's tool call without a result after F5: is it enough to show it as "expired" from the run status (T-36 area), or should the sweep also write a cancelled tool_result message, as Stop does?

## 12. Judge conditions (rev 2, binding)

Fable review, 2026-12-17: ACCEPT WITH CONDITIONS. Implementation is not done until each condition has its test.

| # | Condition | Test (red first) |
|---|---|---|
| J1 | The run-side close counts every hold on the run: pending rows of every HITL kind (`tool_confirmation`, `tool_budget`, `raapp_native`, …) and rows `approved` or `claimed` but not yet `tool_result_committed`. | A run with one approved-unclaimed row and no pending rows survives the admission, Stop and bootstrap sweeps. |
| J2 | The run-side close is a compare-and-swap (`WHERE status='waiting_for_human'`) and skips runs with an in-memory waiter or a held slot. | A sweep between the run entering `waiting_for_human` and its row insert does not interrupt the run (or the two writes are proven to be one transaction). |
| J3 | `claimApprovedContinuation` re-checks liveness in its own transaction and fails closed: row to `expired`, `replay_stale` emitted, nothing dispatched. | Approve, admit a new turn, then claim: no tool runs. |
| J4 | Only user-admitted turns supersede. A queue drain of a follow-up queued *before* the approval (`claimQueuedRun` after restart) and system-initiated turns do not. | Restart with a queued message: the approval §8 row 1 keeps survives. |
| J5 | The read filter applies only bootstrap-independent rules that can never match a row with a live waiter; the HITL service receives live waiter ids where a rule needs them. | A row with a live waiter is never hidden. |
| J6 | Bootstrap order is fixed: the stale sweep runs before `ChildExecutionContinuationService`. | Bootstrap ordering test. |
| J7 | After a sweep, provider history is valid: the next provider request in a swept session has no tool call without a result, and the admission sweep commits before the new turn's first LLM call. If this fails, the sweep writes a cancelled tool_result as Stop does. | Provider-request inspection after sweep. |
| J8 | `run_unbound` rows are closed at bootstrap only if they cannot be resumed today; a null-`run_id` `approved_tool_then_resume_turn` child approval is exempt. | Restart with such a child approval: still resumable. |

Non-blocking, adopted: run the admission sweep inside the `startRun`/`claimQueuedRun` transaction; close a session's rows in `SessionsService.delete`; log a per-`staleCode` count before the first bootstrap sweep; confirm `database/` may use `isProtectedGoalRequest` without a cross-module import (else move the predicate to `@kalio/types` via PR review); test approving under `interrupted_needs_retry`.

User decisions for §11 (D-39, 2026-12-17, accepted): Q1 report only, plus a test that Stop and delete succeed with a stale protected row and a follow-up TODO; Q2 bootstrap only, subject to J8; Q3 no synthetic message, subject to J7.

## 13. As built (2026-12-17)

Code: `database/hitl-approval-staleness.ts` (pure rule), `database/hitl-approval-stale-sweep.ts` (facts, CAS writes, run-side close, J7 fallback), `database/chat-run-admission.sql.ts` (moved `hasNoNewerAdmittedTurn`, re-exported from the old path, plus the J4 predicate), `HitlRequestService` (`listPendingForSessions`/`listPendingToolConfirmations` read filter, `reconcileStalePendingApprovals`, `approveIfLive`, `claimApprovedContinuation(..., { requireLive })`, `readStaleCode`), `modules/chat/stale-approval-reconciler.ts`, call sites in `ChatService`, `SessionPipelineService.runOne`, `chat.runtime-hitl.ts`, `chat-resumed-worker.ts`, and `HomeHitlInbox.staleNotices.tsx`.

Deviations from §2-§10, with reasons:

- **Classification modes.** The rule takes a mode. `bootstrap` adds the restart-only rules. `read` (the list filter) applies only `run_missing`, `run_terminal` and `turn_superseded`; lists are keyed by existing sessions and continuation shape is not judged there, which keeps J5 conservative. `stop` also applies only the run rules, so Stop's own batch still cancels every row it can, with its cancelled tool_result. `approve` additionally closes a row the chat side cannot resume (`unresumable`), which replaces the silent return of E7. `listPending` stays raw because Stop must see every row.
- **J4, user-admitted turn.** A turn supersedes only if its `chat_runs.runtime_kind` is NULL (the session pipeline never sets it; subagent and host-build turns always do) and, when it was queued, it was queued after the approval row was created. No schema change.
- **Run-side close** looks only at runs of rows closed in the same transaction. Holds (J1) are any `pending` row of any kind, and `approved` rows not yet `tool_result_committed`. Approved `codex_native_approval` rows are not holds, because they never reach a commit step. A run whose turn holds a pipeline slot is skipped (J2). A `waiting_for_human` run with no rows at all is never touched.
- **J7 fallback (Q3).** The J7 test found that when a closed row's turn stays replayable, its tool call has no result in the next provider request. This happens when the run is `completed`, when the run is missing, or when the row has no run. Anthropic rejects such a request, and the message mapper does not repair it. In that case only, the sweep writes a cancelled tool_result, as Stop does: `{"status":"cancelled","errorMessage":"Approval expired: the run that asked for it is no longer waiting."}`, timestamped 1 ms after the assistant call. The main case (a superseded turn whose run is interrupted, so the turn leaves history) writes nothing, per D-39 Q3.
- **J3.** Only the resumed worker (no waiter) claims with `requireLive`. The live-waiter claim in `tool-confirmation.service.ts` is unchanged, because a waiter-backed turn holds its slot.
- **Admission sweep placement.** It runs in `SessionPipelineService.runOne` after `startRun`/`claimQueuedRun` commits and before `handleTurn`, so it commits before the first LLM call. It is not inside the journal transaction (a non-blocking suggestion, not adopted): the invalidation events are chat-side, and `run-journal.service.ts` was at the 500 LOC limit. The gap between the two is safe because the new turn holds the slot, so `continuationAdmission.run` refuses any approval resume. A sweep failure is logged and the turn continues.
- **Stop** emits no live invalidation. The gateway sends runtime snapshots after Stop, and delete removes the session.
- **Q1.** `commitOrdinaryContinuationCancellationBatch` tolerates an *unselected* protected row that classifies as `protected_stale` (stop mode). Selected or live protected rows still conflict. Its spec is unchanged and green. Follow-up needed: let the goal family cancel dead protected rows.
- **Not adopted:** closing rows in `SessionsService.delete` (the file is at 500 LOC; orphans are hidden at once and closed at the next bootstrap as `session_missing`). The per-`staleCode` count is logged after the bootstrap sweep (logger warn plus `runtime_event` `hitl.approval.stale_bootstrap`), not before it.
- **J6.** The bootstrap sweep runs in `StaleApprovalReconciler.onModuleInit`, after `RunJournalService.ensureRecovered()`. Nest finishes every `onModuleInit` before any `onApplicationBootstrap`, so the order does not depend on provider order.
- **`isProtectedGoalRequest`** lives in `common/` and was already used from `database/`, so there is no cross-module import.
- **§7.** The gap check found no gap: `App.tsx` always mounts `ChatInterface`, so its `onToolConfirmationInvalidated` handler is live while Home shows. The handler was not moved. Home shows the stale notice through `HomeHitlInbox.staleNotices.tsx`, which adds 2 lines to the inbox (now 267).
- **Test locations.** The `chat.runtime-hitl` cases are in `chat-resumed-worker.spec.ts` (real SQLite and ChatService). The session-delete case is in `session-runtime-stop.lease.spec.ts` (real controller delete). The bootstrap and J6 cases are in `stale-approval-reconciler.spec.ts`. The watchlist and J7 cases are in `stale-approval-history.spec.ts`. The rule and the sweep have `database/hitl-approval-staleness.spec.ts` and `database/hitl-approval-stale-sweep.spec.ts`. The Playwright E2E in §9 is not done.

## 14. Correction (2026-12-17, after the first QA-stack bootstrap)

§1 said the two observed `image_generate` approvals belonged to a run that was "no longer waiting". That was wrong. On the QA database both runs (`odsmr6ejbTH7V4CBMRCVk`, `Y1DGr6sEtP9anLapWOxR7`) are `waiting_for_human` and are the only turn in their sessions, so they are live durable waits. The bootstrap sweep correctly leaves them pending: this spec has no time-based expiry. They are closed only by the user (approve, reject, Stop) or by a newer user turn. If old live waits should age out, that is a new product decision, not a T-27 bug.

## 15. D-41: one display for stale approvals (2026-12-17, supersedes D-39 Q3)

User: "Jeśli jakiś approval będzie stale to pokaż go jako canceled czy właśnie stale i tyle, zostaw wpis w audycie."

- Every closed stale row whose tool call has no result gets a durable cancelled tool_result (`Closed as stale: the turn that asked for this approval is no longer active, so the tool did not run.`), as Stop writes. This replaces the J7-only fallback in §13: the tool card reads **cancelled** with the stale reason live and after F5. Dead turns (failed/cancelled/interrupted runs) stay out of provider context by run status, so the extra row only fills the UI record.
- Live: `tool:confirmation_invalidated` with `reason: 'replay_stale'` sets the activity to `cancelled` (not `expired`, whose text says "timed out").
- The row itself keeps `expired`/`cancelled` with `outcome { reason: 'stale', staleCode }`; the audit keeps `hitl.approval.stale_closed` (and `stale_bootstrap`, `stale_protected`).
- Tests: `stale-approval-history.spec.ts` (durable cancelled result in the main, run_terminal and run_unbound cases), `ChatInterface.test.tsx` "D-41: a replay_stale invalidation shows the tool call as cancelled with the stale reason".
