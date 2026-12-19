# Router `ask_human` as a pickable decision (T-74)

Status: SPEC (not implemented). User request 2026-12-19: "Pozwól by ten ask a human wyskoczył też jako decyzja do wybrania, może być w HITL i Kalio Remote". The user's decision (D-71) is to resume the run with the chosen option.

## 1. Today (as-built 1.4.0)
- When a router returns `nextAction="ask_human"` (or the fallback router hits unresolved conflicts), `pushRouterRuntimePause` (`architecture-graph-runtime.routing.ts`) emits a `human_gate` with `reasonCode=runtime_pause` and stops routing.
- The payload has the question (`routerOutput.response ?? mergedDecision`) and the context (`unresolvedConflicts`, `risks`), but no options.
- Nothing is written to `hitl_requests`, so the Home HITL inbox and Kalio Remote never show it.
- The user can only resume through the AgentFlow "Continue." action, and the run continues without a routing choice.

## 2. Target
| Step | Behaviour |
|---|---|
| Pause | The `human_gate` data gains `humanDecision {question, options[]}` and `pendingNodeIds: []`. The options are one per outgoing edge of the router node (`{id: targetNodeId, label: node label}`) plus `{id: "__finalize", label: "Finish with current results"}`. |
| Persist | A listener on live architecture events writes one `hitl_requests` row: `kind=route_decision`, `sessionId` = the run's root/parent session, `runId` = the AgentFlow or architecture run id, and `payload {question, options, routerNodeId, architectureRunId, flowRunId?}`. It is idempotent per (run, router node, visit). |
| Show (web) | Home HITL inbox card: the question plus one button per option. It is loaded from the pending-rows API and refreshed by the socket event `hitl:route_decision_required`. |
| Show (Remote) | The Remote snapshot lists the row as an approval with `kind=route_decision`, `question` and `options`. The Kalio Remote card renders one button per option. The decision message carries `optionId`, which the relay allows and forwards. |
| Answer | `resolve()` with compare-and-swap on `revision`, `status=approved`, `outcome {optionId}`. The run then resumes through the existing AgentFlow resume path with `input = "Human decision: <label>"`. For a node option it also sends `continuation {reason:'runtime_pause', waitingNodeId: routerNodeId, pendingNodeIds:[optionId], visitCounts}`. `__finalize` resumes with the finalizer node as the pending node. |
| Stale | Stop or cancellation of the run cancels the pending row. A second answer gets a `409` revision conflict. The staleness sweep keeps treating non-`tool_confirmation` rows as live. |

## 3. Non-goals
- No change to the router JSON schema. The options come from graph edges, not from the model.
- No free-text answer in v1. A typed chat follow-up still works as before.
- Budget gates stay in memory (T-46). They are a separate feature.

## 4. Files (planned; files over 500 LOC only get one-line hooks)
- API:
  - `architecture-graph-runtime.routing.ts`
  - a new `architecture/architecture-human-decision.service.ts`
  - `hitl-request.service.ts` and `database/schema.ts` (kind enum; no SQL migration, because the column has no CHECK)
  - a small gateway/controller for the answer
  - `chat/remote-supervision.chat-adapter.ts`
  - `remote-relay/remote-relay.service.ts`
- Types: `packages/@kalio/types` additive fields (`route_decision` kind, `options`, `question`, `optionId`). This needs the user's approval because the types package is review-gated.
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
