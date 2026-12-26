# Router `ask_human` as a pickable decision (T-74)

Status: IMPLEMENTED 2026-12-19 (unit/integration tested; not yet live-verified with a real LLM router). User request 2026-12-19: "Pozwól by ten ask a human wyskoczył też jako decyzja do wybrania, może być w HITL i Kalio Remote". The user's decision (D-71) is to resume the run with the chosen option.

## 1. Today (as-built 1.4.0)
- When a router returns `nextAction="ask_human"` (or the fallback router hits unresolved conflicts), `pushRouterRuntimePause` (`architecture-graph-runtime.routing.ts`) emits a `human_gate` with `reasonCode=runtime_pause` and stops routing.
- The payload has the question (`routerOutput.response ?? mergedDecision`) and the context (`unresolvedConflicts`, `risks`), but no options.
- Nothing is written to `hitl_requests`, so the Home HITL inbox and Kalio Remote never show it.
- The user can only resume through the AgentFlow "Continue." action, and the run continues without a routing choice.

## 2. Target
| Step | Behaviour |
|---|---|
| Pause | The `human_gate` data gains `humanDecision {routerLabel, question, options[], finalizeNodeId?}` (`architecture-route-decision.utils.ts`). The options are one per outgoing edge of the router node (`{id: targetNodeId, label: node label}`) plus `{id: "__finalize", label: "Finish with current results"}` only when the graph has a finalizer node outside the router's edges. |
| Persist | `ArchitectureRouteDecisionRecorder.onEvent` (called from the runtime's live-event hook) writes one `hitl_requests` row with id `route-<pause event id>` (idempotent): `kind=route_decision`, `sessionId` = the run's root session, `runId` = the architecture run id, `payload {question, options, finalizeNodeId?, routerNodeId, routerLabel, architectureRunId, pauseEventId, pauseSequence}`, `continuation {kind, run}` (a copy of the run, so the decision survives an API restart; see `restart-recovery.md`). It then emits `hitl:route_decision_changed` through `SessionEventsService`, which reaches sockets watching that session or one of its ancestors (not every client). |
| Show (web) | Home HITL inbox card (`HomeHitlRouteDecisionCard`) with the question and one button per option. `useRouteDecisions` loads `GET /api/hitl/route-decisions` on mount, socket reconnect, window focus and `hitl:route_decision_changed`, so the state is rebuilt from the backend after F5. |
| Show (Remote) | The Remote snapshot lists the row as an approval with `kind=route_decision`, `question` and `options`. The Kalio Remote card renders one button per option. The decision message carries `optionId`, which the relay allows and forwards. |
| Answer | `POST /api/hitl/route-decisions/:id/answer {revision, optionId}` (web) or Remote `approve`+`optionId` → `ArchitectureRouteDecisionService.answer`. It checks the option and liveness, then `resolve()` with compare-and-swap on `revision` (`status=approved`, `outcome {optionId, source}`). It calls `ArchitectureRuntimeService.resumeRun` directly with `input = "Human routing decision at <router>: <label>"` and `continuation {reason:'runtime_pause', pendingNodeIds:[target], visitCounts, lastCompletedNodeId: router}`, so the run continues at the chosen node and the router does not run again. `__finalize` targets the finalizer node. Results: 200 `resumed`, 400 invalid option, 404 not found, 409 `ROUTE_DECISION_STALE`. The chat-side Remote adapter reaches the service through `RouteDecisionAnswerRegistry` (hitl module), because chat cannot import architecture. |
| Stale | A row is live while its run is `running` and no event other than the router's own `node_completed` follows the pause. Listing or answering a dead row closes it as `cancelled` (lazily, no Stop hook), and a second answer gets `stale`. A run resumed some other way (for example the AgentFlow "Continue." action) makes the row stale. |

## 3. Non-goals
- No change to the router JSON schema. The options come from graph edges, not from the model.
- No free-text answer in v1. A typed chat follow-up still works as before.
- Budget gates stay in memory (T-46). They are a separate feature.

## 4. Files (as-built)
- API:
  - `architecture-graph-runtime.routing.ts`
  - a new `architecture/architecture-human-decision.service.ts`
  - `hitl-request.service.ts` and `database/schema.ts` (kind enum; no SQL migration, because the column has no CHECK)
  - a small gateway/controller for the answer
  - `chat/remote-supervision.chat-adapter.ts`
  - `remote-relay/remote-relay.service.ts`
- Types: `packages/@kalio/types` additive fields (`route_decision` kind, `options`, `question`, `optionId`, `RouteDecision*`, the socket event). Shipped in the combined 1.4.0 PR on the user's instruction (D-73). SDK: `onRouteDecisionChanged`.
- Relay: `apps/kalio-relay/src/device.rs` (optional `optionId`).
- Remote: `apps/kalio-remote` `protocol.ts`, `RelayClient.ts`, `RunDetails.tsx`, `App.tsx`.
- Web: a new `HomeHitlRouteDecisionCard.tsx`, a projection or hook file, and a one-line hook in `HomeHitlInbox.tsx`.

## 5. Verification
- Unit:
  - the pause carries the options
  - the row is created once per visit
  - the answer resumes with the right cursor and a second answer gets a `409`
  - the Remote adapter maps and decides with `optionId`
  - the relay test passes `optionId`
  - the web card renders and emits
- E2E (mock LLM): a router that returns `ask_human` shows the card in Home. Clicking an option resumes the run to that node, and the Execution Graph shows the route. The card is still there after F5 and gone after the answer.
