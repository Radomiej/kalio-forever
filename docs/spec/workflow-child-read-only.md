# Workflow child sessions are read-only (T-17)

Status: MODEL rev 1 (user decision D-20261213-23 "Read-only child"; awaiting judge). Date: 2026-12-13.

## 1. Problem and evidence

T-11 retest 3 (2026-12-13): a follow-up typed into the composer of a workflow branch session (`arch-…-frontend_2`) started a **new** Accessibility Sprint run (`arch-WDjzsLNh…`). That run had an empty VFS, its `image_view` failed, and the host showed "Running · 1 active".

Cause (code):
- `useChatComposerActions.handleComposerSend` reads `session.runtimeContext.architectureContext.schemaId`. Any value other than `single-chat` calls `launchWorkflowPrompt`, which runs `POST /api/architecture-runs/async` with `parentSessionId = hostSessionId = <active session>`.
- Branch and root sessions are created by `architecture-run-preparation.service.ts` with `createArchitectureBranchSessionRuntimeContext` / `createArchitectureRootSessionRuntimeContext`. Both carry `architectureContext.schemaId`, with `runtimeKind` `agent-flow-branch` / `agent-flow-root`. So the composer of a child treats it like the host.
- The backend accepts both the run launch and a plain `chat:send` to a child. Nothing checks the runtime kind on these user entry points.

## 2. Decision (D-20261213-23)

Workflow child sessions (`runtimeKind` `agent-flow-branch` or `agent-flow-root`) show their history but **no composer**. In its place a notice reads: "Step of workflow <schemaName> — reply in the host chat", with an **Open host chat** button. The backend also rejects user sends to these sessions.

Out of scope:
- Plain `run_subagent` children (`runtimeKind` `subagent`) keep their composer; that is existing behaviour, not reported.
- Nested `sub_agentflow` started by a tool inside a branch slot stays allowed.

## 3. States

```mermaid
stateDiagram-v2
    [*] --> Classify: session becomes active
    Classify --> HostComposer: runtimeKind chat or none or subagent
    Classify --> ChildReadOnly: runtimeKind agent-flow-branch or agent-flow-root
    HostComposer --> HostComposer: send or workflow launch
    ChildReadOnly --> HostOpen: Open host chat (host session known)
    ChildReadOnly --> ChildReadOnly: host unknown, button hidden
    HostOpen --> HostComposer
    ChildReadOnly --> Rejected: any other user send path (graph, socket, remote, HTTP)
    Rejected --> ChildReadOnly: error shown, nothing persisted
```

| # | State | Entry | UI | Backend | Exit |
|---|---|---|---|---|---|
| S1 | HostComposer | active session is not a workflow child | `ChatInput` as today | sends and launches as today | another session is selected |
| S2 | ChildReadOnly | active session `runtimeKind` ∈ {agent-flow-branch, agent-flow-root} | `WorkflowChildComposerNotice` instead of `ChatInput`; history, HITL cards, stop of a running run (Talk header) unchanged | — | button / another session is selected |
| S3 | HostOpen | button clicked and the host is in the session list | `setActiveSession(hostSessionId)` | — | S1 |
| S4 | Rejected | a send reaches a guard (FE launch helper, `chat:send`, run launch) | error text: "This is a workflow step. Reply in the host chat." | `chat:error` `WORKFLOW_CHILD_READ_ONLY` / HTTP 400 `WORKFLOW_CHILD_READ_ONLY`; no user message, no run journal row, no run | back to S2 |

## 4. Triggers

```mermaid
flowchart LR
    A[Composer send in child] -->|FE guard: no ChatInput rendered| X[blocked]
    B[launchWorkflowPrompt / launchSingleChatPrompt with child session] -->|FE guard returns false + error| X
    C[socket chat:send to child] -->|SessionPipelineService.submit guard| Y[chat:error WORKFLOW_CHILD_READ_ONLY]
    D[remote supervision submitPrompt to child] --> C
    E[POST architecture-runs or agent-flows/runs with host = child and no parentToolCallId] -->|preparation guard| Z[400 WORKFLOW_CHILD_READ_ONLY]
```

```mermaid
flowchart LR
    T[Tool run_sub_agentflow inside a branch slot] -->|context.parentToolCallId set| P[preparation guard passes]
    P --> N[nested run created as today]
    H[HITL approve / child continuation / resume] -->|not chat:send, not run launch| OK[unchanged]
```

## 5. Sequence (child composer and host link)

```mermaid
sequenceDiagram
    actor U as User
    participant CI as ChatInterface
    participant N as WorkflowChildComposerNotice
    participant S as sessionStore
    participant P as SessionPipelineService
    U->>CI: open arch-…-frontend_2
    CI->>CI: isWorkflowChildSession(session) = true
    CI->>N: render (schemaName, hostSessionId)
    U->>N: Open host chat
    N->>S: setActiveSession(hostSessionId)
    Note over U,P: Any stray socket send still reaches the guard
    U-->>P: chat:send {sessionId: child}
    P-->>U: chat:error WORKFLOW_CHILD_READ_ONLY (nothing persisted)
```

## 6. Classes and data

```mermaid
classDiagram
    class architectureSessionContext {
      +isWorkflowChildSession(session) boolean
      +workflowChildHostSessionId(session) string?
    }
    class WorkflowChildComposerNotice {
      +session ChatSession
      +render() notice + Open host chat
    }
    class sessionLaunchShared {
      +launchWorkflowPrompt() guard
      +launchSingleChatPrompt() guard
    }
    class SessionPipelineService {
      +submit(payload, emit) guard first
    }
    class ArchitectureRunPreparationService {
      -assertHostIsNotWorkflowChild(dto)
    }
    WorkflowChildComposerNotice ..> architectureSessionContext
    sessionLaunchShared ..> architectureSessionContext
```

```mermaid
erDiagram
    CHAT_SESSION ||--o| RUNTIME_CONTEXT : has
    RUNTIME_CONTEXT ||--o| ARCHITECTURE_CONTEXT : has
    CHAT_SESSION {
      string id
      string kind
      string parentSessionId
    }
    RUNTIME_CONTEXT {
      string runtimeKind "agent-flow-branch | agent-flow-root = read-only"
    }
    ARCHITECTURE_CONTEXT {
      string schemaId
      string schemaName
      string hostSessionId "target of Open host chat"
    }
```

## 7. Journey

```mermaid
journey
    title User inspects a workflow step
    section Before
      Open Frontend child: 3: User
      Type a follow-up: 3: User
      New unrelated run starts: 1: User
    section After
      Open Frontend child: 4: User
      Sees "Step of workflow, reply in host": 4: User
      Clicks Open host chat and replies there: 5: User
```

## 8. Edge cases

| # | Case | Expected | Test |
|---|---|---|---|
| E1 | branch child (`agent-flow-branch`) active | notice, no textbox | FE component/ChatInterface test |
| E2 | root (`agent-flow-root`) active | notice | FE unit (predicate) |
| E3 | host (`architectureContext` with schemaId, runtimeKind absent/chat) | ChatInput, workflow launch works | existing tests + predicate test |
| E4 | `run_subagent` child (`subagent`) | ChatInput unchanged | predicate test |
| E5 | `hostSessionId` missing or not in the session list | notice without button | component test |
| E6 | `launchWorkflowPrompt`/`launchSingleChatPrompt` called with a child (graph path) | returns false, error set, no message added, no API call | FE unit |
| E7 | socket `chat:send` to child | `chat:error` `WORKFLOW_CHILD_READ_ONLY`, `chat.handleTurn` not called, no journal row | pipeline spec |
| E8 | `chat:send` to an unknown session id | unchanged (guard passes on not-found; existing behaviour creates/ensures the session) | pipeline spec |
| E9 | remote `submitPrompt` to child | refused (code in the admission-rejection set) | adapter spec |
| E10 | HTTP run launch with host = child, no `parentToolCallId` | 400 `WORKFLOW_CHILD_READ_ONLY`, no sessions allocated | preparation spec |
| E11 | nested launch from a branch slot (`parentToolCallId` set) | allowed | preparation spec |
| E12 | stop button / HITL approval in a child | unchanged | existing tests |
| E13 | F5 on a child | notice is rebuilt from the backend session snapshot (`runtimeContext` is durable) | Playwright gate |

## 9. Layers

| Layer | Change | File |
|---|---|---|
| Web predicate | `isWorkflowChildSession`, `workflowChildHostSessionId` | `features/sessions/architectureSessionContext.ts` |
| Web UI | `WorkflowChildComposerNotice` replaces `ChatInput` for children | new `features/chat/WorkflowChildComposerNotice.tsx`; `ChatInterface.tsx` (575 LOC, over limit: extract the title helpers to `chatSessionTitle.utils.ts` in the same change so the file shrinks) |
| Web launch | guard in `launchWorkflowPrompt` and `launchSingleChatPrompt` | `features/chat/launch/sessionLaunchShared.ts` |
| API chat | guard at the top of `SessionPipelineService.submit` (reads the session, optional `SessionsService`) | `session-pipeline.service.ts` (488 LOC: guard in a helper file) |
| API remote | add `WORKFLOW_CHILD_READ_ONLY` to the admission-rejection codes | `remote-supervision.chat-adapter.ts` |
| API architecture | guard in preparation: host/parent session is a workflow child and `context.parentToolCallId` is absent → `BadRequestException('WORKFLOW_CHILD_READ_ONLY')` | `architecture-run-preparation.service.ts` |
| Specs | this file, `technical-documentation-kalio.md`, `project-spec.md` boundary line | docs |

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

## 11. Proof plan

- Test first: FE predicate, notice and launch guards; BE pipeline, preparation and remote guards. Each must be red before the change.
- Gates: web and API full suites, tsc, lint, LOC check.
- Playwright (built QA stack, mock provider, no LLM):
  - Run a workflow, open a branch child. The notice shows with no textbox.
  - Open host chat switches to the host.
  - F5 on the child still shows the notice.
  - The host composer still launches.
