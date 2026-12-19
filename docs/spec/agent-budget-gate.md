# Agent tool-budget gate: visible + timeout block (T-43b)

Status: IMPLEMENTED 2026-12-18 (local, unit-verified; not live-verified). User decision D-43 "Visible + timeout block".

## 1. Problem

Live run `qi7q9mImpHuRPsvCC5zOK`: the judge sub-agent reached 30/30 tool iterations at 20:13:39 and asked for more budget. `SubagentRuntimeService.onIterationLimitReached` paused the sub-agent wall-clock budget and awaited `AgentBudgetApprovalService.requestAdditionalBudget`. That wait was an in-memory promise with no timeout, no log line, no audit entry and no `hitl_requests` row. Only the socket event `agent:budget_required` was sent. Nobody answered, so the run waited 26 min until the user pressed Stop. A provider stream did not hang (see `docs/sessions/2026-12-18-agent-t43-stream-idle-timeout.md`).

## 2. Behaviour

1. **Logged and audited.** A budget request writes a warn log line and a runtime audit entry `agent.budget.requested` (`type=runtime_event`, status `waiting_for_human`). The entry has the session, run (journal run id), node, turn, request id, used iterations, limit, runtime kind and timeout. Each end writes `agent.budget.resolved` with `outcome`:
   - `granted`: status `running`, with the decision and approved limit.
   - `denied`: status `cancelled`.
   - `aborted`: status `cancelled`.
   - `timed_out`: status `failed`.

   Seeded test-support approvals (`synthetic`) are not audited.
2. **Visible after F5 (existing path, one gap closed).** While the backend runs, `/api/sessions/runtime-watchlist` marks the root session with `pending_budget` when any session in its tree has a pending gate. The FE identifies that root, and the gateway replays `agent:budget_required` for every session in the tree. The request goes into `agentStore.pendingBudgetApprovals`, which `HomeHitlInbox` (Home), Talk and the Session panel read. The Execution Graph gets the gate as a `human_gate` architecture event ("requested more tool budget"), and reload hydration projects it back into the store. **Gap closed:** that hydration used to re-add every historical gate, including granted, denied and timed-out ones. `agent:budget_invalidated` is now also projected as a `tool_call` architecture event (`data.event='agent:budget_invalidated'`, `status=<reason>`), and the FE projection skips request ids that have it.
3. **Timeout block (sub-agents only).** `SubagentRuntimeService` passes `timeoutMs = AGENT_BUDGET_APPROVAL_TIMEOUT_MS` (10 min, a named constant in `agent-budget-approval.service.ts`; it is not configurable because no existing setting pattern makes that trivial). When the timeout fires, the service:
   - removes the pending gate;
   - emits `agent:budget_invalidated` with reason `cancelled` (the shared contract has no `timed_out` reason, and `@kalio/types` was not changed);
   - writes the audit entry;
   - rejects with `WorkflowError('TIMEOUT', "Budget extension was not answered within 10 min; the agent stopped at <n>/<limit> tool iterations.", { source: 'agent-budget-approval', retryable: false })`.

   The sub-agent turn then fails through its normal catch path: `chat:error` with that message, `subagent:error` audit, failed run journal, and a fallback assistant message. `ArchitectureRoleExecutorService` rethrows errors whose source is `agent-budget-approval`, even when the branch has partial tool evidence. Without that, such errors would become a "recoverable branch error" `participant_output`, which the graph shows as `completed`. The node therefore fails through the existing graph error path (`node_failed`, `errorCode=TIMEOUT`).
4. **Unchanged.** Grant and deny keep their limits and resolution. The main chat budget gate (`chat.service.ts`) passes no timeout and still waits until a decision or Stop.

```mermaid
stateDiagram-v2
  [*] --> pending: iteration limit reached / warn log + agent.budget.requested
  pending --> granted: allow_one / allow_ten / allow_unlimited
  pending --> denied: block
  pending --> aborted: user Stop / parent abort
  pending --> timed_out: 10 min without a decision (sub-agent only)
  granted --> [*]: loop continues with new limit, wall-clock budget re-armed
  denied --> [*]: loop ends exhausted (max_steps)
  aborted --> [*]: run cancelled
  timed_out --> [*]: sub-agent turn fails, node_failed TIMEOUT
```

| State | Socket event | Audit `outcome` / status | Agent result |
|---|---|---|---|
| pending | `agent:budget_required` | `agent.budget.requested` / `waiting_for_human` | paused (wall-clock budget paused) |
| granted | `agent:budget_invalidated` `approved` | `granted` / `running` | continues with the new limit |
| denied | `agent:budget_invalidated` `cancelled` + `decision=block` | `denied` / `cancelled` | `failed`, `reasonCode=max_steps` (unchanged) |
| aborted | `agent:budget_invalidated` `aborted` | `aborted` / `cancelled` | cancelled by Stop (unchanged) |
| timed_out | `agent:budget_invalidated` `cancelled` | `timed_out` / `failed` | throws `TIMEOUT` (non-retryable); node fails |

### Block inside a workflow (as-built 1.4.0, T-45, policy choice)

A user **Block** ends the sub-agent like a normal iteration limit (`max_steps`). Unlike the timeout, its error is not tagged `source=agent-budget-approval`, so `ArchitectureRoleExecutorService` (`architecture-role-executor.ts`) treats it like any sub-agent error: with partial tool evidence it becomes a recoverable `completed` node output, the router sees that evidence and decides the next step; with no tool evidence the node fails. This is intended: Block means "stop spending on this agent", not "fail the whole workflow". Only the 10-minute timeout fails the node outright.

## 3. Edge cases

| Case | Result |
|---|---|
| Grant at 9:59 | The decision wins. The timer is cleared, nothing fires at 10:00, and the audit shows `granted`. |
| Late grant/deny after the timeout | No-op. `resolveApproval` returns `not_found`, so the gateway replies with the existing `agent:budget_invalidated` `not_found` and the FE removes the card. The service logs a warn line and writes `agent.budget.late_decision_ignored` (`previousOutcome=timed_out`). It remembers the last 200 timed-out request ids per process. |
| Stop during the wait | The abort listener resolves `null` immediately, clears the timer and audits `aborted`. Stop behaviour is unchanged. |
| Paused wall-clock budget | The gate timer is a separate `setTimeout` owned by the approval service, so pausing the sub-agent execution budget cannot hold it back. |
| F5 during the wait | The gate is still pending in memory. The watchlist and gateway replay show it again in Home, Talk and the Graph. The timer keeps running from the original request time; F5 does not restart it. |
| Backend restart during the wait | The pending gate and its timer live only in memory. The restarted process has no pending gate, so replay shows nothing and a click answers `not_found`. What happens to the workflow run is decided by the existing interrupted-run recovery, which this change does not alter and did not verify. The gate itself is not durable: no `hitl_requests` `tool_budget` row is written. |
| Gate from an older run (before this change) | Its architecture events have no `agent:budget_invalidated` entry, so reload hydration can still re-add it. A click answers `not_found` and clears it. |

## 4. Files

- `apps/kalio-api/src/modules/chat/agent-budget-approval.service.ts`: audit, log, timeout, and late-decision handling.
- `apps/kalio-api/src/modules/chat/subagent-runtime.service.ts`: passes `runId` and `timeoutMs`.
- `apps/kalio-api/src/modules/architecture/architecture-role-executor.ts`: rethrows budget-gate timeouts.
- `apps/kalio-api/src/modules/architecture/architecture-graph-branch-events.utils.ts`: projects `agent:budget_invalidated`.
- `apps/kalio-web/src/features/chat/architectureBudgetApprovalProjection.ts`: skips settled gates on reload.
- Tests: `__tests__/agent-budget-gate.timeout.spec.ts`, `architecture-role-executor.spec.ts`, `architecture-graph-branch-events.utils.spec.ts`, `session-runtime-watchlist.service.spec.ts`, `architectureBudgetApprovalProjection.test.ts`.

Emitter failures (2026-12-18): `emitInvalidated` runs inside abort listeners and timers. A run emitter that throws (a stopped architecture run throws "Architecture run was stopped by the user.") is logged as a warning and swallowed there; before this, stopping a run with an open budget gate crashed the API process. The gate still settles (`null` on abort, timeout error on timeout). Regression: `agent-budget-gate.emit-failure.spec.ts`.
