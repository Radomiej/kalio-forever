# Workflow timeline uses the latest step of each node (T-18)

Status: AS-BUILT rev 3. Judge round 1: REVISE. Round 2: ACCEPT WITH CONDITIONS; its 3 blocking points are closed by F6–F8 and the rule changes below. Date: 2026-12-13.

## 1. Problem and evidence

In a COMPLETED Accessibility Sprint run, the host Talk timeline shows the Designer row as `router · route to frontend-2 · waiting`. Seen in retest 3 (host `mcD83…`) and retest 5 (run `6opvNzzAmHMzlFJE5M5e3`).

The run's own data says otherwise:
- `GET /api/architecture-runs/6opvNzz…/graph`: node `designer-1` (role) is `completed`, with `eventIds` `event:9 … event:19` in event order.
- Its trace steps:
  - `event:14 router_decision`: status `waiting_on_orchestrator`, `reasonCode: runtime_pause` (the HITL pause for `image_generate`);
  - `event:18 participant_output`: routed to `frontend-2`.
- Events 15–17 are the resumed work.

Cause: `findTraceStepForNode` returns the **first** matching trace step, which is the pause. `statusForStep` maps a typed `waiting_on_orchestrator` to `waiting` before it looks at the graph status.

## 2. Facts the rule relies on (checked in code)

- **F1 — Trace order.** The trace is append-only and in event order. The backend projection (`architecture-parent-chat-projection.ts`) maps the filtered run events in order, one step per `participant_output`, `router_decision`, `final_artifact` or `run_stopped` event. No step is updated in place.
- **F2 — When `participant_output` is written.** It is written once, when a role execution ends (`architecture-role-executor.ts`), with its stream snapshot. While a resumed role is still streaming, **no new trace step exists yet**. Its latest trace step is still the pause.
- **F3 — Graph `eventIds`.** A graph node's `eventIds` are **all** of that node's events, in event order. An inferred cancellation or failure event is appended last.
- **F4 — Graph node status.**
  - Paused and resumed nodes are both `running`: `human_gate`, `tool_call` and `agent_started` count as running, and only terminal events end it.
  - A paused node in a stopped run gets an inferred `node_failed` with status `cancelled`, so it is `cancelled` (`inferredRunFailureEventForNode`).
  - A node with `participant_output` or `node_completed` as its latest terminal event is `completed`.
- **F6 — Real event order (run `6opvNzz…`, from the audit snapshot).**
  - Designer events are: `node_started` 9, `agent_started` 10–11, `tool_call` 12 (the `image_generate` request), `human_gate` 13, `router_decision` 14 (pause), `tool_call` 15–17, `participant_output` 18, `node_completed` 19.
  - The pause is pushed at the wait site (`architecture-graph-runtime.context.ts:320`) after the gate. Nothing node-scoped is written between the pause and the resume: the first later event is resumed work.
  - A second pause in the same visit writes a new gate and a new pause, so the newest pause is again last.
- **F7 — Where the step fields come from.** The timeline's trace is built on the FE (`architectureChatSummary.ts:61-89`):
  - `status`, `reasonCode` and `lifecycle` come from the event (`event.status`); the pause event has `status: 'waiting_on_orchestrator'` and `reasonCode: 'runtime_pause'`;
  - `nodeId` comes from `message.route?.fromNodeId`. The pause message has **no route**, so the real pause step has **no `nodeId`**. It matches its node only by `eventId`.
- **F8 — `incompleteReason`.** It comes only from `event.data.incompleteReason`, written by recoverable-error paths. The pause event's data has none (`reasonCode`, `pendingNodeIds`, `visitCounts`, wait fields), so a pause never sets `incompleteReason`. Its existing precedence in `statusForStep` stays.
- **F5 — Parity.** The Execution Graph already maps a completed run to `success` before any trace-level waiting (`executionGraphArchitectureRun.ts`). Only `ArchitectureRunTimeline` (Talk and Canvas) uses this lookup.

## 3. Rule (rev 2)

For a graph node `N`, with expected speaker `E` (`role` → participant, `artifact` → finalizer, otherwise router):

1. **Candidates** (judge R2 condition 1; required by F7): steps where `step.nodeId === N.id`, **or** `step.nodeId` is undefined and `step.eventId` is in `N.eventIds`, kept in trace order. A step carrying another node's `nodeId` is never a candidate (case I). A two-pass rule would hide the real, nodeless pause.
2. **`latest`** = the last candidate in trace order (F1). It is found with a backward loop; the web lib is ES2022, so there is no `findLast`.
3. **`identity`** = the last candidate whose speaker is `E`, or `latest` if there is none (fixes gap 4). The row takes speaker, content, stream, sessionId, eventId (focus), nextNodeId and evidence from `identity`.
4. **Status fields** (`status`, `reasonCode`, `errorCode`, `failure`, `incompleteReason`) come from `latest`. One override applies, **only when `latest.status === 'waiting_on_orchestrator'`**:
   - `N.status` is terminal (`completed`, `failed`, `cancelled`) → `done`, `failed` or `cancelled`.
   - Otherwise, if the run status is terminal (`completed`, `failed`, `cancelled`) → `done`, `failed` or `cancelled`. This is judge condition 4: a stopped run without a run-failure event.
   - Otherwise, if `N.status === 'running'` and `i = N.eventIds.indexOf(latest.eventId)` satisfies `0 <= i < N.eventIds.length - 1` (F3, F6) → `running` (case D). Ids are never parsed; `-1` means waiting.
   - Otherwise it stays `waiting` (cases B and B2).
5. A typed `failed` or `cancelled` on `latest` is never overridden. `incompleteReason` keeps its precedence (F8). Nodes with no candidates and the trace-only path are unchanged.
6. **Known limits:**
   - On a repeated node visit, `identity` can be the previous visit's output (this existed before).
   - On an overridden pause row the label still shows the pause text with the new status. The test pins this.

## 4. States of one timeline row

```mermaid
stateDiagram-v2
    [*] --> Pending: graph node, no candidate step
    Pending --> Running: participant stream started
    Running --> Waiting: latest step is a runtime_pause and no later node event
    Waiting --> Running: a node event after the pause (resume, F3) and node running
    Running --> Completed: participant_output (latest) or node completed
    Waiting --> Completed: node completed (terminal outranks pause)
    Waiting --> Cancelled: run stopped while paused (node cancelled, F4)
    Completed --> [*]
    Cancelled --> [*]
```

| # | Situation | `latest` | `identity` | Row | Before |
|---|---|---|---|---|---|
| A | no candidate | — | — | from the graph's planned status | same |
| B | paused, run running, no later node event | pause | none → pause | waiting | same |
| B2 | pause, resume, second pause | second pause | pause | waiting | same |
| C | output after pause, run completed | output@18 | output@18 | completed, participant, route frontend-2, focus `event:18` | **waiting, router (bug)** |
| D | resumed, streaming, no output yet | pause@14 | pause | running (later events 15–17) | **waiting (bug)** |
| E | one step | it | it | that step | same |
| F | router node, several decisions | newest decision | newest decision | newest decision | first decision (stale) |
| G | paused, run stopped | pause | pause | cancelled | **waiting (bug)** |
| H | later router step carrying the role `nodeId` after the output | router step | output | participant identity; status from router step (`done` → completed) | router identity |
| I | an unrelated step with a matching eventId but another `nodeId` | not a candidate | — | unaffected | could be picked |

## 5. Sequence

```mermaid
sequenceDiagram
    participant API as graph + trace projection
    participant S as stepFromGraphNode
    participant F as traceCandidatesForNode
    participant R as Timeline row
    API->>S: designer-1 (completed, eventIds 9..19), trace [pause@14, output@18]
    S->>F: node designer-1
    F-->>S: latest output@18, identity output@18
    S->>S: latest not waiting, no override
    S->>R: completed, participant, next frontend-2, focus event 18
```

## 6. Scope

- Code: `ArchitectureRunTimeline.stages.ts` only. `stepFromGraphNode` and a new `traceCandidatesForNode` helper; the file is 363 LOC.
- The T-14 history card "Router decision: Designer paused for human input" stays. It is the chronological record of the pause, not the node's current status.
- Parity claim, narrowed (gap 5): for **terminal** runs, Talk/Canvas rows now agree with the Execution Graph. For live runs, case D relies on F3 (an event after the pause). A resume that has written no node event yet shows `waiting` until its first event lands.

## 7. Proof

Test-first in `ArchitectureRunTimeline.test.tsx`, each red on the current code where it is a bug:

| Case | Assertions |
|---|---|
| C | completed; speaker participant; route `frontend-2`; summary from the output; opened session = participant session; focus eventId `event:18` |
| B | waiting |
| D | running |
| F | newest router decision's content and route |
| G | cancelled |
| H | participant identity, completed |
| I | a foreign-node step with a matching eventId is ignored |

Gates: web full suite and tsc.

Playwright seeded-run gate (non-blocking gap 7, on the built stack):
- open the retest 5 host if the QA DB still has it;
- otherwise run the mock workflow;
- check that a completed run's timeline has no `[data-status="waiting"]`, before and after F5.

### 7.1 Result (2026-12-13)

- `ArchitectureRunTimeline.latestStep.test.tsx`: 10 cases (C, B, B2, D, G, G2, H, H2, I, F). They fail 7/10 on the previous code; B, B2 and H2 already held. All 10 pass now.
- Web full suite: 2628 pass. tsc and lint are clean. `ArchitectureRunTimeline.stages.ts`: 386 LOC.
- Judge R2 conditions:
  - 1 (single candidate set): applied.
  - 4 (terminal run outranks the pause): applied.
  - 5 (pause text kept): pinned in G.
  - 6 (failed variant): H2.
  - 2 (inferred event id) and 3 (repeated visits): recorded as known limits in §3.6.
  - 7 (Playwright row-specific check): **PASS live, 2026-12-13** (the same `lab_a11y` run as the T-19 check). The Designer paused for HITL (`image_generate`) and then resumed, which is exactly the T-18 scenario. All 6 node rows, Designer included, are `data-status="completed"`, and none is waiting, before and after F5.
