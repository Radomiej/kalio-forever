# Execution Graph: run story view (T-20261217-37) — rev 2

Status: judge round 1 (Fable): ACCEPT WITH CONDITIONS; conditions applied in §9 (they override §2–§6 where they differ). v1 implemented in `apps/kalio-web` (2026-12-17); §10 is the as-built record and overrides earlier sections where they differ.

## 1. Problem

The Execution Graph (`apps/kalio-web/src/features/chat/graph/*`) draws one node per prompt, turn, tool group, tool result and file. For a multi-agent run (e.g. the Blender modeler ⇄ judge loop, run `RYEOUKkAT-ylUyFQG5xVQ`) the user observed (D-37): "tools and so on, it all runs away, it is not readable".

Evidence from a QA-stack screenshot of a judge branch:
- each branch session is a separate vertical strip (prompt → turn → "4 calls collapsed" → file nodes), repeated per visit, far down the canvas; the board zooms out to 58 % and the reader scrolls to find the latest visit;
- edges from a tool group fan out to file nodes on the right, so the eye follows wires, not the story;
- what matters for a review loop — which round we are in, what the judge decided, why it sent the work back, what the newest render looks like — is not on the canvas; it is inside node inspectors or the chat;
- the header shows approval chips (`image_generate` × 2) from unrelated old sessions (T-27), adding noise;
- live runs grow the canvas downwards and the viewport does not follow the active step.

Goal: make the graph the main tool for watching an agent workflow, readable at a glance during a live run and after F5.

## 2. Decision (proposal)

Add a **Story** mode for architecture/AgentFlow runs, next to today's graph (kept as **Detail**). Story is a swimlane × round grid:

- **Lanes (columns)** = schema nodes in topological order (e.g. `Modeler`, `Judge`, `Final`). Lane header: role label, persona, model, provider badge.
- **Rounds (rows)** = one pass through the flow, closed by a route-back (see §9 C1).
- **Cell = one visit card**, fixed size, never a sub-graph:
  - status (queued / running / waiting for approval / done / failed), duration, tokens and estimated cost;
  - a **tool strip**: one icon per tool name with a count (`blender_render ×2`, `vfs_read ×3`), failed calls in red; click opens the existing inspector list, nothing expands on the board;
  - **key output**, chosen by a small registry of output renderers:
    - image produced or viewed last (thumbnail of the newest `renders/<name>/views.png`, or any `image_view` result);
    - router/judge verdict when the visit is a router: accept/route-back badge, score, number of blocking fixes, the first blocking fix in one line;
    - final artifact: first line + "open";
    - otherwise: the last assistant sentence (≤ 140 chars).
- **Edges** only between cards: hand-over (`modeler → judge`, solid) and route-back (`judge → modeler` of the next round, dashed, labelled "sent back: 2 blocking"). No edges to tools or files.
- **Live behaviour:** the active card pulses; the viewport follows the active round unless the user scrolled away ("Follow live" toggle in the header, auto-off on manual scroll, on again by click). New rounds append below; existing cards never move.
- **Header:** run status, round *k* of max visits, total cost, elapsed time, and only the approvals that belong to this run's sessions.
- **Compare drawer (later):** pick two cards with images to compare side by side with the reference (useful for the 3D judge loop).

```mermaid
flowchart LR
  subgraph R1[Round 1]
    M1[Modeler v1\nblender_render x2\nthumb v2] --> J1[Judge\nREJECT 7/10\n1 blocking]
  end
  subgraph R2[Round 2]
    M2[Modeler\nthumb v4] --> J2[Judge\nACCEPT 9/10]
  end
  J1 -. sent back .-> M2
  J2 --> F[Final\nreport]
```

## 3. Data (backend is the source of truth)

Story is a pure projection; no new backend state.

| Need | Source (existing) |
|---|---|
| lanes, order | run graph `GET /api/architecture-runs/:id/graph` (schema nodes, edges) |
| rounds, visit status, timings | run events `GET /api/architecture-runs/:id/events` (`node_started`, `node_completed`, `router_decision`, `final_artifact`) and live socket architecture events |
| tools per visit | branch session turns (`runs/history` + messages) already hydrated for Detail mode, keyed by branch session + turn id |
| verdicts | router output (`routerOutput`) on `router_decision`; for judges whose JSON verdict is in the response text, parse `accept`/`pass`, `scores`/`score`, `fixes`/`blocking_issues` defensively |
| thumbnails | VFS paths from tool args/results (`image_view`, `blender_render` result `views`) served by the existing `GET /api/sessions/:id/vfs/serve-path/*path` (root session of a shared-VFS run) |
| tokens / cost | audit usage already used by Observability |

After F5 the projection is rebuilt from the endpoints above; live events only append. Visits are keyed by `(runId, nodeId, visitIndex)` so replayed socket events are idempotent.

## 4. States

| Card state | Shown when | Visual |
|---|---|---|
| queued | node scheduled, no `node_started` | grey outline |
| running | `node_started`, no `node_completed` | pulse, live timer |
| waiting | a pending approval belongs to the branch session | amber, approval button inline |
| done | `node_completed` | solid |
| failed | node failed or run failed while running | red, error first line |
| skipped | run ended before the node ran | dashed, muted |

## 5. Edge cases

- Run with fan-out (parallel nodes in one round): lanes stay per node; a round row shows all cards of that round side by side.
- Nested runs (`sub_agentflow`, child sessions): a card shows a "child run" badge; click drills into that run's Story (breadcrumb back).
- Plain chat sessions (no run): Story is not offered; Detail stays the default.
- Very long runs (> 20 rounds): rounds collapse to a compact row ("rounds 1–15 collapsed, 3 rejects") with expand.
- Missing verdict JSON: card shows "decision: route back / finish" from `router_decision` only.
- Approvals from other sessions: never shown in a run's header (filter by the run's session ids).
- Thumbnails missing (render failed): placeholder with the error line.

## 6. Implementation outline

- New modules, not edits to oversized files: `executionGraphStory.model.ts` (projection, pure, unit-tested), `ExecutionGraphStoryBoard.tsx` (grid), `ExecutionGraphStoryCard.tsx`, `storyOutputRenderers.ts` (registry). `executionGraphModel.ts` (844 LOC) and `ExecutionGraphView.tsx` (500 LOC) only gain a mode switch import.
- Mode switch `Story | Detail` in `ExecutionGraphHeader`; default Story for architecture runs, persisted per user.
- Tests: projection unit tests from recorded event fixtures (stool loop: 2 rounds, reject then accept; failed run; fan-out); FE Playwright on the QA stack: open a finished run, F5, the same rounds/verdicts/thumbnails render; live run: follow-live keeps the active card in view.

## 7. Not in scope

Editing schemas from the graph; the "office" view with agents as characters (not present in this repo, see T-38); cost accuracy beyond the existing audit numbers.

## 8. Questions for the reviewer

1. Is round = visit index the right row model for loops with more than two nodes or uneven visit counts?
2. Is a fixed-size card with one key output enough, or should a card show the full blocking-fix list?
3. Would a timeline (horizontal time axis) read better than rounds for long-running parallel runs?

## 9. Judge round 1 conditions (applied, rev 2)

Reviewer: Fable, read this file only. Verdict ACCEPT WITH CONDITIONS.

- **C1 Row model.** A round is one pass, closed by a route-back decision. A node visited several times inside one pass (inner loop) stacks its visits in one cell ("×3", newest on top). Cells may be empty. `visitIndex` is a key, not the row. Fixture: A→B→C where C routes back to B twice, then to A.
- **C2 Visit identity from the backend.** Visits are keyed by a backend-carried visit index/sequence, never by counting events on the client. `ArchitectureChatTraceStep.visitIndex` exists (`packages/@kalio/types/src/index.ts:388`); before implementation, verify that `/architecture-runs/:id/events` and the live socket events carry it (or an event sequence). If not, adding it is a contract change in `@kalio/types` and goes through PR review.
- **C3 Turn-to-visit mapping.** A branch session is reused across visits. Map each turn to a visit by the backend link from the visit's `node_started` event to the branch turn id (verify it exists; otherwise add it in the same contract change). Tools, tokens and cost are attributed per turn, then summed per visit. No time-window heuristics.
- **C4 Immutable thumbnails.** The card image is keyed by the render name the agent handed over (`RENDER:`/`PART:` lines, versioned `<object>_v<n>`) and the tool result path of that visit. If a later visit overwrote the same path (file modified after the visit ended), the card shows an "overwritten later" badge instead of the newer image.
- **C5 Verdicts never guessed.** One parser module (`storyVerdict.ts`) for router outputs and JSON verdicts. States: accepted / sent back / "verdict not parsed" (shows the router decision only). A score is always shown with its scale ("7/10").
- **C6 States complete.** Add `stopped` (cancelled by user/driver) and `interrupted` (run no longer live after reload or crash: shown as "interrupted", never "running"). Precedence for a card: failed > waiting (approval) > interrupted > running > stopped > done > queued > skipped. A card is `running` only while the backend says the run is live.
- **C7 File limits.** The mode switch lives in a new wrapper component (`ExecutionGraphModeSwitch.tsx`) that renders the existing view or the Story board; `ExecutionGraphView.tsx` and `executionGraphModel.ts` get no new logic (extract first if any change is needed).
- **C8 Tests.** Playwright adds: reconnect mid-run (cards continue without duplicates), stop during a running card (card becomes stopped), approval waiting after F5 (card shows waiting with the inline button).

Answers to §8: (1) rows per C1; (2) fixed card with the first blocking fix plus "+N more"; the full list in a pinned side panel on selection; (3) rounds stay primary; a thin Gantt strip in the header comes later for parallel runs.

**Adopted from the reviewer's proposals**
- v1 **Now line**: one header sentence, e.g. "Round 3/5 · Judge reviewing render v5 · last: REJECT 7/10, legs too thick · $1.42 · nothing waiting on you", plus a score sparkline per round.
- v1 **Fix carry-over (minimal)**: the next modeler card says "addressing 2 fixes from Judge r1", expandable. Later: resolved/open/new per fix, only once the judge schema gives fixes stable ids (no text matching).
- v1 **Filmstrip** replaces the compare drawer: reference + one key image per round, pinned; clicking two images blinks between them (blink later).
- v1 **Attention counter** ("needs you", also in the tab title): pending approval of this run, budget ≥ 80 %, or no backend event for several times the median step duration (thresholds from backend timestamps, conservative). Later: "not converging" (flat score for two rounds), max visits approaching.
- Later: **roll-up** for nested runs and fan-out (> 4 parallel cards collapse to "6 workers: 4 done, 1 running, 1 failed"); attention bubbles up from children in v1.

**Risks kept in view:** stale running after a crash (C6), wrong thumbnails (C4), mis-parsed verdicts (C5), cost per visit (C3); dynamic fan-out (N instances of one node per round) uses the roll-up; follow-live auto-off ignores programmatic scrolls; long runs fetch events incrementally and lazy-load thumbnails.

## 10. As built (v1, 2026-12-17)

**Files** (`apps/kalio-web/src/features/chat/graph/`): `ExecutionGraphModeSwitch.tsx` (C7 wrapper, mounted in `App.tsx` by a one-line import alias; `ExecutionGraphView.tsx`, `ExecutionGraphHeader.tsx` and `executionGraphModel.ts` unchanged), `ExecutionGraphStoryBoard.tsx` (container), `ExecutionGraphStoryHeader.tsx`, `ExecutionGraphStoryGrid.tsx`, `ExecutionGraphStoryCard.tsx`, `ExecutionGraphStoryPanel.tsx`, `useExecutionGraphStoryData.ts`, pure modules `executionGraphStory.{types,lanes,visits,model,summary,geometry}.ts`, `storyVerdict.ts`, `storyOutputRenderers.ts`. Fixtures: `__fixtures__/story-*.json` (trimmed real events of runs `r8-5l9-oxqZOJFHxK7app`, `IyKxshdpoz44dIeQx3JVf`, `wU0reYGmPrbsWS1PCaS-v`).

**Where Story is offered.** The active session is a run root (`runtimeContext.architectureContext.architectureRunId`, e.g. opened from an "open graph" action), or a host chat whose messages carry `architectureRun` (latest run). Default Story; the Story/Detail choice persists in `localStorage` key `kalio.executionGraph.runMode`. Plain chats get Detail only. In Detail a thin "Run view" strip above the existing view switches back.

**Data (no backend change, no `@kalio/types` change).**
- `GET /api/architecture-runs/:id` (status, `reasonCode`, root/branch session ids, prompt, `context.maxArchitectureNodeVisits`), `/events`, `/graph` (404 tolerated: inline schemas such as `blender-harness` are not in the registry; lanes then come from `node_started` order), and `GET /api/sessions/:root/vfs` for file `updatedAt` (C4). Graph and VFS load once, and once more when the run turns terminal.
- Live: there is no Socket.IO channel for `ArchitectureExecutionEvent`. The board subscribes the run's sessions to the existing runtime-snapshot channel (`identifyWatchedSession(..., 'execution-graph-story', { sticky: true })`) and refetches `/events` when their runtime snapshots, pending approvals or session `updatedAt` change. A bounded 5 s poll runs only while the backend reports the run live (`TODO: legacy fallback` in `useExecutionGraphStoryData.ts`). Events merge by backend `sequence`, so replays are idempotent; `/events` has no `since` cursor, so a refetch returns the full list.

**C1 rows.** A round closes on a route-back to the *outer loop target*: the lowest-lane target of the schema's back-edges (DFS over the run graph), or of observed route-backs when the graph is missing. Other route-backs are inner loops: the cell stacks its visits (`n/N ×N`, newest shown, arrows cycle). Lanes are schema nodes in topological order over forward edges (ties keep schema order). Fixture A→B→C, C→B twice, C→A: round 1 = A, B×3, C×3.

**C2/C3 identity.** A visit is keyed `runId:nodeId:<node_started sequence>`; the per-node ordinal is display only. Every event for that node with a sequence between its `node_started` and its `node_completed`/`node_failed` belongs to the visit (sequence order, no time windows). Branch turns come from `agent_started` events with `data.kind === 'branch_stream'` (`turnId`, `sessionId`); a second turn in one visit shows "retry ×1". Tools are counted from `tool_call` `tool:result` events (failed when `status`/`toolStatus` ≠ `success`), plus unmatched `tool:start` by `callId` while the visit is open. Older runs without `branch_stream` data (e.g. `blender-harness` runs) still get tool counts from results but no turn ids.

**C4 thumbnails.** Render name per visit: last `RENDER:` line of the hand-over, else last `PART:` line, else the judge verdict's `render`, else the last `renders/<name>/views.png` in `toolEvidence.targetPaths`. Image = `renders/<name>/views.png` of the run root VFS via `serve-path`, lazy-loaded. "overwritten later" shows when the file's `updatedAt` is more than 1 s after the visit's `node_completed`; the check is skipped when the visit's backend timestamps do not cover at least half its reported `durationMs` (audit-reconstructed runs compress event times, e.g. run `IyKxshdpoz44dIeQx3JVf`).

**C5 verdicts** (`storyVerdict.ts`, the only parser). Candidates: `route.response` and `routerOutput.response` of the visit's `router_decision`/`router_output` events. Accepted / sent back only from an explicit `accept`/`pass`/`accepted` boolean; otherwise "verdict not parsed" with the routing decision. Scores: `scores{}` or `score`; scale = explicit `scale`/`maxScore`/`outOf`, else 10 when all values are in 0–10 (documented judge contract, `docs/spec/blender-render-tool.md`), else no score is shown. Card shows the lowest score ("REJECT 7/10"), blocking count, first blocking fix + "+N more"; the side panel lists all scores and fixes. `fixes[]` with `severity` and legacy `blocking_issues[]` are both read.

**C6 states.** Closed visit: done or failed (`node_failed`). Open visit: failed if the run failed, stopped if `run_stopped` was seen or the run is cancelled, running only while the run is `running`/`queued` and `reasonCode !== 'runtime_missing'`, otherwise interrupted; waiting is added when a pending approval of this run matches the visit's turn id (else its session's newest open visit). Precedence failed > waiting > interrupted > running > stopped > done > queued > skipped. Placeholders: un-started hand-over targets are queued while live, skipped otherwise; after a failure/stop, lanes to the right of the break in the last round show skipped.

**Cards, edges, header.** Fixed 260×240 cards on a fixed grid (cards never move when rounds append). Key output registry (`storyOutputRenderers.ts`): failure first line > verdict > final artifact first line > fan-out targets > lead sentence of the hand-over (≤ 140 chars; Kalio hand-overs lead with the outcome, so the first sentence is used rather than the last). Waiting cards have an inline "Review approval" button that opens the branch session in the conversation (approve/reject stays in the existing approval UI). Edges: hand-over (solid) and route-back (dashed, "sent back: N blocking", "×N" when repeated between the same cells); none to tools or files. Header: schema title, Chat/Graph switch, Story/Detail switch, lowest-score sparkline per round, attention badge ("needs you: N" = this run's pending approvals + a stall signal when no backend event arrived for max(2 min, 5 × median step duration) with ≥ 2 finished steps; also prefixes the tab title), Follow-live toggle (live runs only; turned off by user wheel/touch/keyboard/scrollbar gestures, never by programmatic scrolls), the Now line ("Round k[/max] · <active card or run outcome> · last: <verdict> · <approvals waiting / nothing waiting on you>") and a filmstrip (reference from the run prompt's `REFERENCE:` line + one render per round, the judged one if any; click opens the image). Card click opens a pinned side panel (full fixes, tools, turn ids, hand-over text, "Open session"); next-round target cards show "addressing N fixes from <judge> r<k>" (blocking fixes if any, else all).

**Not in v1 (remaining).** Tokens/cost per visit (no per-turn usage on the FE; needs audit usage join); lane header persona/model/provider; budget ≥ 80 % attention; collapsing > 20 rounds and > 4-way fan-out roll-up; nested `sub_agentflow` drill-down badge; filmstrip blink-compare; sticky round labels on horizontal scroll; `/events?since=` cursor; C8 Playwright specs (reconnect mid-run, stop during a running card, approval waiting after F5) on the mock stack — v1 covers these states with unit/component tests and a read-only Playwright F5 check of three finished runs.
