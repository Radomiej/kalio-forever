# Workflow final answer order in Host Talk (T-14) — fix model

Status: IMPLEMENTED 2026-12-13 (§8); ACCEPTED rev 2 (judge round 2: ACCEPT with 4 notes; §7 supersedes conflicting rows in §3 and §5). Date: 2026-12-13. Mission: bug. Primary layer: Frontend (render order only). User decision D-19: "Final answer last".

## 1. Cause (verified)

- **The DB order is correct.** In the QA DB, host projection rows for a run: `### Router … Designer paused for human input.` (event 14, createdAt N) comes before `### Finalizer` (event 67, createdAt N+1) (`architecture-parent-chat-projection.ts:71-80`, keeps event order).
- **The web order is wrong.**
  - `AgentTurnBubble.tsx:262-281` renders `ArchitectureRunTimeline` and then `FinalAnswerCard` **before** `visibleItems.map(...)` (`:298`).
  - The pause router message has no `architectureRun` (only the last text row carries it, projection `:78`), so it is not hidden by `isArchitectureTextOutput` (`:378`). It renders as a `WorkflowTraceCard` from the items list (`:385-391`), which is below the final answer.
  - The user reads it as the current status (screenshot `310-talk-host.png`).

## 2. Fix

Render `FinalAnswerCard` after `visibleItems.map(...)`, still before the turn error indicator and the continuation actions. The timeline stays at the top. No data or backend change.

## 3. States

| State | What the user sees | How |
|---|---|---|
| Running, no final artifact | timeline, then live items; no final card | `architectureFinalAnswer` undefined |
| Paused for HITL | timeline, then router pause card (current, last item) | pause event, run waiting |
| Completed | timeline, then historical router cards in order, then **Final answer** | final artifact present |
| Completed after F5 | same as completed (hydrated rows, same order) | `buildTurnsFromHistory` |
| Failed with final artifact | items, then final card, then the error indicator | `turn.error` |
| Continuation actions | items, then final, then actions | `turnContinuationActions` |
| Duplicate finalizer markdown | still hidden (`:387-388`) | unchanged |

## 4. Diagrams

```mermaid
stateDiagram-v2
  [*] --> Running
  Running --> PausedHitl: router pause card is last item
  PausedHitl --> Running: approval resumes branch
  Running --> Completed: final artifact
  Completed --> Completed: F5 rehydrate, same order
  Completed --> [*]
  note right of Completed
    timeline, router cards, final answer last
  end note
```

```mermaid
sequenceDiagram
  participant API as ArchitectureRuntimeChatProjection
  participant DB as messages
  participant UI as AgentTurnBubble
  API->>DB: user, tool calls, router text (event 14), finalizer text (event 67)
  UI->>DB: load turn rows (or socket)
  UI->>UI: timeline, then visibleItems (router pause card), then FinalAnswerCard
```

```mermaid
classDiagram
  class AgentTurnBubble {
    +render timeline
    +render visibleItems
    +render FinalAnswerCard last
  }
  class WorkflowTraceCard
  class FinalAnswerCard
  class ArchitectureRunTimeline
  AgentTurnBubble --> ArchitectureRunTimeline
  AgentTurnBubble --> WorkflowTraceCard
  AgentTurnBubble --> FinalAnswerCard
```

```mermaid
erDiagram
  CHAT_SESSION ||--o{ MESSAGE : host_turn
  MESSAGE {
    string id "architecture:run:text:event"
    string content "### Router or ### Finalizer"
    json architectureRun "only on last text row"
  }
```

```mermaid
journey
  title Supervising a workflow in Host Talk
  section User
    Approves the designer image: 4: User
    Sees the run complete in the timeline: 4: User
    Reads the final answer as the last card: 5: User
```

## 5. Edge cases

| # | Case | Expected | Covered by |
|---|---|---|---|
| G1 | completed run with a historical pause card | pause card above the final answer | `AgentTurnBubble.test` "T-14 …" |
| G2 | existing duplicate router/finalizer hiding | unchanged | existing tests at `AgentTurnBubble.test.tsx:1086-1176` |
| G3 | turn error with a final answer | final answer above the error indicator | existing order (error rendered after) + full suite |
| G4 | running run, no final answer | no final card; items unchanged | existing "does not mark reconstructed in-flight…" test |
| G5 | F5 | same order from hydrated rows | the test uses persisted rows |
| G6 | real browser | completed Accessibility Sprint shows the final answer last | live screenshot in T-11 retest 3 / next run |

## 6. Layer impact

| Layer | Touched? | How it can hide or break the fix |
|---|---|---|
| Frontend | yes | a stale built `dist` serves the old order: rebuild before the live check |
| Backend, storage, auth, logs | no | — |

## 7. Revision 2 — judge round 1 (REVISE)

| Gap | Verdict | Evidence / resolution |
|---|---|---|
| H1 pause hidden while current | **valid, and it sharpens the cause** | `isArchitectureTextOutput` returns `hasRunMetadata` (`AgentTurnBubble.tsx:486-488`). While paused, the pause row is the last text row and carries `architectureRun`, so it is hidden; the timeline shows the waiting state. After completion the metadata moves to the Finalizer row and the pause card shows **for the first time, already historical**. The user chose to keep it as history (D-19), so position is the fix. "Paused for HITL" in §3: the card is hidden and the timeline shows the wait. Test: a paused fixture (pause row last, with metadata) shows no router card. |
| H2 stale final on a re-running run | accepted, out of scope | The final card is gated on `architectureFinalAnswer`, which today shows regardless of status; this fix only moves it. No path was found where a run resumes inside the same turn after `final_artifact` (continuations are new turns). Recorded as a residual. |
| H3 run_stopped / failed | verified | `run_stopped` is formatted as `### Run stopped` (`architecture-parent-chat-projection.ts` `formatRunStoppedText`). `readWorkflowTrace` matches only Router/Finalizer. A stop row after `final_artifact` is the last row and carries metadata, so it is hidden; the timeline shows the status. Final stays last. |
| H4 guard | valid | The card stays inside `turnArchitectureRun &&`. Test: no-run turn has no final card (existing tests render plain turns). |
| H5 turn grouping | verified | Screenshot `310-talk-host.png`: the pause card and the Final answer are in the same host bubble. |
| H6 live without F5 | accepted, unchanged | The dedupe logic is not touched; only position. |
| H7 multiple finals | documented | Earlier Finalizer rows render as trace cards above; the newest becomes the final card, last. |
| H8 F5 proof | valid → gate | After rebuilding the web dist, Playwright opens the real retest-2 host session from the QA DB (no LLM, no cost), reloads (F5), and asserts DOM order and takes a screenshot. The unit fixture puts `architectureRun` only on the last row. |
| H9 order-dependent tests | verified | E2E use `architecture-final-answer` presence and `nth()` across bubbles only (`architecture-coding-review-launch.spec.ts:24-45`, `architecture-follow-up-stability.spec.ts:65`), not position inside a bubble. The full web suite runs. |
| H10 parity + spec | verified | The only other `FinalAnswerCard` consumer is `ExecutionGraphInspector` (node inspector, no ordering issue). `technical-documentation-kalio.md` gets a line. |
| H11 non-architecture items above the final | intended | Tools, thinking and text all precede the final card. Covered by the G1 fixture (router card) and by the order rule. |
| H12 present-tense wording | accepted residual (D-19) | |
| H13 LOC | constraint | The change is net ≤ 0 lines; the file stays ≤ 488. |

## 8. Judge round 2 notes and as-built (2026-12-13)

- K1, stop after final: test "renders the final answer once when a run stop follows the finalizer". It shows one final card and no finalizer trace card. The timeline's finalizer node also repeats the text, which is by design.
- K2, residual: a `### Run stopped` row that is not the last row would render as plain markdown. No path was found.
- K3, residual: the paused-state test covers hydrated rows. Before hydration, live rows may lack `architectureRun`, so a live pause card can show while waiting. That is acceptable: it is current then.
- K4: the Playwright F5 check is a one-off acceptance run against the QA DB, not a committed E2E spec. Refresh `dist/runtime-config.js` from the stack state, then assert the order inside the host bubble before and after reload.
- Code: `AgentTurnBubble.tsx` renders `FinalAnswerCard` after `visibleItems`, guarded by `turnArchitectureRun &&` (net −1 line, 487 LOC).
- Tests: 3 T-14 cases in `AgentTurnBubble.test.tsx`. The order case is red before the fix. Web suite 2,593 pass; tsc clean.

