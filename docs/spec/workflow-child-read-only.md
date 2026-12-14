# Workflow child sessions are read-only (T-17)

Status: AS-BUILT rev 3. Date: 2026-12-13.
- User decision: D-20261213-23 "Read-only child".
- Judge round 1: REVISE (13 gaps). Round 2: ACCEPT with 11 conditions, folded in below.
- The Playwright gate result is in §11.

## 1. Problem and evidence

T-11 retest 3 (2026-12-13): a user typed a follow-up into the composer of a workflow branch session (`arch-…-frontend_2`). It started a **new** Accessibility Sprint run (`arch-WDjzsLNh…`). That run had an empty VFS, its `image_view` failed, and the host showed "Running · 1 active".

Cause:
- `useChatComposerActions.handleComposerSend` reads `architectureContext.schemaId`. Branch and root sessions carry it, so the child's composer called `launchWorkflowPrompt` with the child as host.
- The backend accepted both the run launch and a plain `chat:send` to a child.

## 2. Decision

Workflow child sessions show their history but **no composer**. A notice takes its place, with **Open host chat** and (while busy) **Stop**. Every user entry point refuses sends to a child.

Unchanged:
- `run_subagent` children (`runtimeKind: 'subagent'`) keep their composer. They always send plain chat and never launch a workflow.
- Nested runs started by the `run_sub_agentflow` tool run in process (`AgentFlowRuntimeService` → adapter → `ArchitectureRuntimeService`). They never reach the guarded HTTP controllers.
- HITL approve/cancel, budget approve, stop and resume are not new user turns and are unchanged.

## 3. Predicate (FE and BE copies, with a sync note in each)

`isWorkflowChildRuntimeContext(runtimeContext)`:
1. An explicit `runtimeKind` wins:
   - `agent-flow-branch` or `agent-flow-root` → child;
   - any other kind (`chat`, `subagent`, `cli-agent`, …) → not a child.
2. When no `runtimeKind` is set (legacy rows; `TODO: legacy fallback`), it is a child if any of these is present:
   - a non-empty `architectureSlotId`, `architectureContext.architectureRunId` or `architectureContext.roleSlotId`;
   - `sessionSurface` equal to `conversation-branch` or `technical-node`.

Files:
- BE: `apps/kalio-api/src/common/utils/workflow-child-session.util.ts`. It is a shared util, so it adds no new module edge.
- FE: `apps/kalio-web/src/features/sessions/architectureSessionContext.ts`.

Why a host is never classified as a child:
- Public writes (`POST /api/sessions`, `PATCH /api/sessions/:id`) force `runtimeKind: 'chat'` and strip run fields (`sanitizePublicRuntimeContext`).
- The only other writer of an existing session's context is the RA-App intent strip in `chat.service.ts`, which keeps the kind.
- Covered by the `sessions.controller.spec.ts` test "a public write cannot turn a host into a workflow child".

FE composer access is three-valued, via `workflowComposerAccess(activeSessionId, sessions)`:

| Value | Meaning |
|---|---|
| `host` | the record is loaded and is not a child |
| `child` | the record is loaded and is a child |
| `unknown` | the record is not loaded yet (the F5 window) |

New sessions are added to the store before they are activated, so they are never `unknown`.

## 4. States

```mermaid
stateDiagram-v2
    [*] --> Classify: session becomes active
    Classify --> Unknown: record not loaded (F5 window)
    Unknown --> Classify: session list loads
    Classify --> HostComposer: runtimeKind chat or subagent or none without child fields
    Classify --> ChildReadOnly: agent-flow-branch or agent-flow-root or legacy child fields
    HostComposer --> HostComposer: send or workflow launch
    ChildReadOnly --> HostOpen: Open host chat (host resolved)
    ChildReadOnly --> ChildReadOnly: host missing, button hidden
    HostOpen --> HostComposer
    ChildReadOnly --> Rejected: any other user send path
    Unknown --> Rejected: send attempt
    Rejected --> ChildReadOnly: error shown, nothing persisted
```

| # | State | UI | Backend |
|---|---|---|---|
| S0 | Unknown | the composer may render, but a send is refused with "Session is still loading. Try again in a moment." A pending auto-send message (quick chat, RA-App, CLI steer) waits; it is not cleared. | — |
| S1 | HostComposer | `ChatInput` as before | as before |
| S2 | ChildReadOnly | `WorkflowChildComposerNotice` instead of `ChatInput`: "**Step of workflow <schemaName> (read-only).** Follow the run and send new messages in the host chat." Stop is shown while busy, plus the queued depth. | — |
| S3 | HostOpen | the host joins the store if it was fetched by id, then `activateConversationSession(host)` | — |
| S4 | Rejected | the chat error banner: "This is a workflow step. Send messages in the host chat." | socket: `chat:error {code:'QUEUE_DROPPED', hadContent:false}` to the initiator only; remote: `session_not_found`; HTTP: 400 `WORKFLOW_CHILD_READ_ONLY`. No user message, run journal row, run or session is created. |

Existing codes are reused because the `chat:error` code union and the remote result union live in `@kalio/types`, which may not be changed without PR review. The FE already rolls back an optimistic bubble on `hadContent: false`.

## 5. Triggers and guards

```mermaid
flowchart LR
    A[Talk composer in child] -->|ChatComposerSlot renders the notice| X[blocked]
    K[keyboard send, retry, pending auto-send] -->|handleComposerSend: child or unknown| X
    B[graph launch via launchWorkflowPrompt / launchSingleChatPrompt] -->|helper guard returns false| X
    C[socket chat:send] -->|gateway rejectWorkflowChildSend| Y[chat:error to initiator]
    D[remote relay prompt] -->|adapter guard| R[session_not_found]
    E[POST architecture-runs, architecture-runs/async, agent-flows/runs] -->|assertLaunchHostIsNotWorkflowChild| Z[400 WORKFLOW_CHILD_READ_ONLY]
```

```mermaid
flowchart LR
    T[run_sub_agentflow tool inside a branch] -->|in process, no HTTP controller| N[nested run created as before]
    H[HITL, budget approve, stop, resume] --> OK[unchanged]
```

| Path | Guard (file) |
|---|---|
| Talk composer, workflow run button | `ChatInterface.Composer.tsx` renders the notice; `useChatComposerActions.handleComposerSend` checks first |
| Keyboard send / `handleSendRef`, retry banner, pending auto-send | `handleComposerSend`; `useChatSessionActivation` keeps a pending message until the record is known |
| Graph prompt launch | `sessionLaunchShared.launchWorkflowPrompt` (refuses a child and a `subagent` session) and `launchSingleChatPrompt` (refuses a child) |
| Socket `chat:send` | `chat.gateway.ts` → `workflow-child-send-guard.ts`; checked before `pipeline.submit` |
| Remote relay prompt | `remote-supervision.chat-adapter.ts`; logs a warning and does not delete anything |
| HTTP run launch | `architecture-runs.controller.ts` (`create`, `createAsync`) and `agent-flow-runs.controller.ts` (`create`) → `workflow-launch-host-guard.ts`; checked before any runtime call |
| Architect page (`architect-ui`) | synthetic host: the lookup gets a 404, which passes |

Guard internals:
- A session that is not found passes, as before. Any other lookup error is logged and rethrown.
- The HTTP guard checks `context.hostSessionId ?? context.parentSessionId` (the runtime's own resolver) and `context.parentSessionId`. For agent-flows it also checks `dto.parentSessionId`.
- `historySessionId` and `hydrateFromSessionId` are read-only sources, so they are not checked.
- A context that is not an object is rejected later by `validateArchitectureCreateRunDto` (400).

## 6. Sequence

```mermaid
sequenceDiagram
    actor U as User
    participant CI as ChatInterface
    participant N as WorkflowChildComposerNotice
    participant API as GET /api/sessions/:id
    participant S as sessionStore
    participant G as ChatGateway
    U->>CI: open arch-…-frontend_2
    CI->>N: ChatComposerSlot: child → notice
    N->>N: resolveWorkflowHostSession (hostSessionId then parent, max 3 hops)
    alt host not in the store
      N->>API: fetch by id (404 → hide button)
    end
    U->>N: Open host chat
    N->>S: addSession(host) if fetched, then activateConversationSession
    Note over U,G: A stray socket send still reaches the gateway guard
    U-->>G: chat:send {sessionId: child}
    G-->>U: chat:error QUEUE_DROPPED (initiator only, nothing persisted)
```

## 7. Classes and data

```mermaid
classDiagram
    class architectureSessionContext {
      +isWorkflowChildRuntimeContext(ctx) boolean
      +workflowComposerAccess(id, sessions) host|child|unknown
      +resolveWorkflowHostSession(child, lookup) ChatSession?
    }
    class ChatComposerSlot
    class WorkflowChildComposerNotice
    class workflow_child_session_util {
      +isWorkflowChildRuntimeContext(ctx) boolean
    }
    class workflow_child_send_guard {
      +rejectWorkflowChildSend(sessions, id, reply, logger)
    }
    class workflow_launch_host_guard {
      +assertLaunchHostIsNotWorkflowChild(sessions, context, extraIds)
    }
    ChatComposerSlot ..> WorkflowChildComposerNotice
    ChatComposerSlot ..> architectureSessionContext
    workflow_child_send_guard ..> workflow_child_session_util
    workflow_launch_host_guard ..> workflow_child_session_util
```

```mermaid
erDiagram
    CHAT_SESSION ||--o| RUNTIME_CONTEXT : has
    RUNTIME_CONTEXT ||--o| ARCHITECTURE_CONTEXT : has
    CHAT_SESSION {
      string id
      string parentSessionId "host fallback hop"
    }
    RUNTIME_CONTEXT {
      string runtimeKind "agent-flow-branch or agent-flow-root = read-only"
      string architectureSlotId "legacy child signal"
    }
    ARCHITECTURE_CONTEXT {
      string schemaName "notice copy"
      string hostSessionId "Open host chat target"
      string architectureRunId "legacy child signal"
    }
```

## 8. Journey

```mermaid
journey
    title User inspects a workflow step
    section Before
      Open Frontend child: 3: User
      Type a follow-up: 3: User
      New unrelated run starts: 1: User
    section After
      Open Frontend child: 4: User
      Sees read-only notice: 4: User
      Clicks Open host chat and replies there: 5: User
```

## 9. Edge cases

| # | Case | Expected | Test |
|---|---|---|---|
| E1 | branch or root child active | notice, no textbox | `WorkflowChildComposerNotice.test.tsx` |
| E2 | host (`chat` + `schemaId`), also after a run | composer; workflow launch works | predicate tables, `sessions.controller.spec.ts`, existing composer tests |
| E3 | `subagent` session with an inherited `schemaId` | plain chat send, no run launch | `useChatComposerActions.test.tsx`, `sessionLaunchShared.test.ts` |
| E4 | legacy child without `runtimeKind` | treated as a child | predicate tables |
| E5 | host not in the list | fetched by id, added, activated | notice test |
| E6 | host 404, missing id, cycle, more than 3 hops | button hidden; "Open it from the host conversation in the session list." | notice test, resolver tests |
| E7 | child busy | Stop calls `handleStop`; queued depth shown | notice test |
| E8 | F5 window (record not loaded) | send refused with the loading message; a pending message waits | `useChatComposerActions.test.tsx`, `ChatInterface.test.tsx` |
| E9 | graph launch with a child | helper returns false; no API call, no message | `sessionLaunchShared.test.ts` |
| E10 | socket `chat:send` to a child | `chat:error` to the initiator, `submit` not called | `chat.gateway.spec.ts`, `workflow-child-send-guard.spec.ts` |
| E11 | remote prompt to a child | `session_not_found`, no submit, no emit | `remote-supervision.chat-adapter.spec.ts` |
| E12 | HTTP launch with a child host or parent (forged `parentToolCallId` too) | 400, runtime not called | `workflow-launch-host-guard.spec.ts`, controller specs |
| E13 | unknown or synthetic host id; lookup error | passes; error rethrown | guard specs |

## 10. Requirements

```mermaid
requirementDiagram
    requirement R1 {
      id: R1
      text: "A workflow child session never shows a composer"
      risk: medium
      verifymethod: test
    }
    requirement R2 {
      id: R2
      text: "No user path creates a run or a turn from a child"
      risk: high
      verifymethod: test
    }
    requirement R3 {
      id: R3
      text: "Nested tool-started flows and host sends are unchanged"
      risk: high
      verifymethod: test
    }
    element T_FE {
      type: "unit test"
    }
    element T_BE {
      type: "unit test"
    }
    element T_E2E {
      type: "playwright gate"
    }
    T_FE - verifies -> R1
    T_BE - verifies -> R2
    T_BE - verifies -> R3
    T_E2E - verifies -> R1
```

## 11. Proof

- **Test first.** Each new test was red before its change:
  - gateway and remote adapter;
  - both controllers (guard removed → 2 failures);
  - composer hook (3 failures);
  - launch helpers (3 failures);
  - composer slot (forced `ChatInput` → 4 failures).
- **Gates, 2026-12-13:**

  | Gate | Result |
  |---|---|
  | API full suite | 8470 pass |
  | Web full suite | 2619 pass |
  | API and web tsc | clean |
  | Lint on touched files | clean |
  | `chat.gateway.ts` | 499 LOC |
  | `ChatInterface.tsx` | 575 → 538 LOC; title helpers moved to `chatSessionTitle.utils.ts`, composer choice to `ChatInterface.Composer.tsx` |

- **Playwright gate (built QA stack @6ab75589, mock provider, scratch data root), 2026-12-13: PASS.**
  - Workflow `strategic-decision-council`: host `DkXCWNp…`, run `4ozx2lM…`, 1 root and 7 branches.
  - (a) The Session Panel branch shows the notice and no textbox.
  - (b) A branch opened from the Execution Graph's "Open child chat" shows the notice. Talk timeline route cards do not navigate.
  - (c) Open host chat activates the host, and its composer is back.
  - (d) After F5 on the child the notice is rebuilt, with no textbox even while loading.
  - (e) The host composer after completion starts a new run with no error.
  - (f) A raw socket `chat:send` returns `chat:error QUEUE_DROPPED` and the child's message count is unchanged.
  - (g) `POST /api/architecture-runs(/async)` with the child as `hostSessionId` or `parentSessionId` returns 400 `WORKFLOW_CHILD_READ_ONLY`, and no sessions are created. A control launch returns 201.
  - (h) Stop while a child streams was not attempted: the mock run ends in seconds. It is covered by the notice unit test.

### 11.1 Residuals

- R-6: what a host message does while its run is waiting (resume or new run) is existing behaviour; a separate task.
- R-12: no e2e drives a nested `run_sub_agentflow` under the mock provider. The in-process path does not touch the guarded controllers.
- R-13: closed by T-20 (2026-12-13). `ChatInterface.tsx` is down to 444 LOC: three hooks moved to `hooks/useChatInterfaceSetup.ts` and `hooks/useQueuedUserActionFlush.ts`.
- Contract: dedicated codes (`WORKFLOW_CHILD_READ_ONLY` on socket and remote) need a `@kalio/types` change with PR review.

## 12. Follow-up T-21: queued RA-App actions (AS-BUILT rev 2)

Problem (found during T-20): RA-App GUI actions reached `eventBus.sendMessage` without the composer guard (§5), on two paths:
- the queued path: `useQueuedUserActionFlush` sends queued actions when streaming stops;
- the direct path: `RAAppRenderer.handleGuiAction` sends at once when the session is idle.

For a workflow child the gateway still refuses (`chat:error QUEUE_DROPPED`, `hadContent: false`), but the FE has already added an optimistic user bubble, rolls it back, and the action is lost with no explanation.

**Direct path (`RAAppRenderer`).** A click in a workflow child neither queues nor sends. The child composer notice already points to the host chat, so no extra notice is added.

**Queued path (`useQueuedUserActionFlush`).** Order, on every streaming true→false edge:
1. Offline check (unchanged; it notices even on an empty queue and keeps the queue).
2. Empty queue → `host` (as today; no notice). A workflow child ends a turn on every step, so this check prevents a notice on every stop.
3. `workflowComposerAccess(activeSessionId, sessions)` and the branch below.

| Access | Behaviour |
|---|---|
| `host` (a `subagent` session included, as in §3) | as today: dequeue all, add each message, send |
| `child` | dequeue and discard all; no message, no send; one notice "Queued action was not sent: this is a workflow step. Send it in the host chat." |
| `unknown` | keep the queue in order, send nothing; notice "Queued action is waiting for the session to load." |

```mermaid
stateDiagram-v2
    [*] --> Streaming
    Streaming --> Flush: streaming stops
    Flush --> Offline: backend disconnected (queue kept, notice)
    Flush --> Idle: queue empty (no notice)
    Flush --> Unknown: record not loaded (queue kept, notice)
    Flush --> Child: workflow child (queue dropped, notice)
    Flush --> Send: host (messages added and sent)
    Offline --> [*]
    Idle --> [*]
    Unknown --> [*]
    Child --> [*]
    Send --> [*]
```

Behaviour change and limits:
- `unknown` used to drop the actions silently (the loop found no session). It now keeps them. Nothing re-flushes when the record loads: the queue waits for the next streaming stop and is then judged against the session active at that time, like the offline branch. `pendingUserActions` is in-memory, so the realistic case is a session removed from `sessions` while active, not the F5 window.
- Known limit (pre-existing, corrected after T-22 check): the queue is global, but `setActiveSession` clears it in the same store update as the switch, before the stop edge renders. Switching from a streaming chat A to chat B therefore sends nothing to B; A's queued actions are discarded and, since T-23 (§13), a notice in the new chat says so. A per-session queue would keep them, but A would then need its own flush trigger while inactive. Proof: `useQueuedUserActionFlush.test.ts` "across a chat switch".
- Pre-existing, out of scope: with no active session id, access is `host` and the loop drops one action silently.

Tests: `useQueuedUserActionFlush.test.ts` (child drop with exact notice, unknown keeps order, empty queue sets no notice, subagent flushes, offline check first) and `RAAppRenderer.test.tsx` (child click neither queues nor sends). Red on HEAD: 3 tests.

## 13. Follow-up T-23: notice when a chat switch discards queued clicks (AS-BUILT rev 2)

Decision D-27 (user, option B): when switching chats discards queued RA-App clicks, say so. The clicks are still not sent (no per-chat queue). Judge R1: ACCEPT WITH CONDITIONS; all 5 blocking items applied.

Facts checked:
- One `ChatInterface` is mounted (`App.tsx`, no `key`), so a switch does not remount it and its `recoveryNotice` state persists across chats.
- Other `setRecoveryNotice` writers: `useQueuedUserActionFlush` (same commit as a switch) and socket handlers (reconnect states, an interrupted run in the active session). The socket writers run on later events, not in the switch commit. The only clearing effect is the reconnect-text check in `ChatInterface`. The notice is one slot: a later socket notice replaces this one, as for every other notice.

Rule:
- `setActiveSession(id)` clears `pendingUserActions` (§12) and adds the cleared length to `discardedUserActionCount`. It never lowers the count, so two quick switches in one tick keep it.
- `useDiscardedUserActionNotice(setRecoveryNotice)` runs in `ChatInterface` **after** `useQueuedUserActionFlush`, so its notice wins over the offline flush notice set in the same commit.
  - When the count is above 0, it shows the notice and subtracts the count it showed (consume once; at least 0).
  - On a later switch with nothing to show, it clears the recovery notice only if the notice is its own text (functional setter). Other notices stay.
- Copy (`discardedUserActionsNotice`): "1 queued action from the previous chat was not sent. Repeat it there if still needed." / "N queued actions from the previous chat were not sent. Repeat them there if still needed."

```mermaid
sequenceDiagram
    participant U as User
    participant S as sessionStore
    participant F as useQueuedUserActionFlush
    participant H as useDiscardedUserActionNotice
    participant V as ChatInterface notice
    U->>S: click while A streams (enqueueUserAction)
    U->>S: setActiveSession(B)
    S->>S: queue cleared, discardedUserActionCount += 1
    F->>V: offline? "waiting for backend reconnect" (empty queue)
    H->>V: "1 queued action ... was not sent ..." (runs last, wins)
    H->>S: count -= 1
    U->>S: setActiveSession(C)
    H->>V: clear, only if the notice is still the discard text
```

| Case | Result |
|---|---|
| switch with an empty queue | count unchanged; no notice |
| switch with N queued clicks | one notice with N in the new chat; queue empty; nothing sent |
| switch while offline | the discard notice replaces the offline notice in the same commit |
| re-select the active chat | no-op (existing guard) |
| two switches in one tick | counts add up; one notice in the final chat |
| a later switch | the discard notice is cleared; other notices stay |
| `setActiveSession(null)` with a queue | count recorded; notice shows in the empty chat view |
| active chat deleted (`removeSession`) | unchanged: queue not cleared there (pre-existing, §12) |

Tests: `sessionStore.test.ts` (count adds, `null` target, kept on empty switch and same-chat re-select) and `useDiscardedUserActionNotice.test.tsx`. The second file covers:
- copy;
- a harness with the real store and both hooks in `ChatInterface` order: switch while A streams gives the exact notice, an empty queue and no send;
- offline ordering;
- the later-switch clear keeps foreign notices;
- a count pending before mount is shown once under StrictMode, and not again after a remount.

All red before the change.
