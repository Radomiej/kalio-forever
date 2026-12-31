# Kalio Project Spec

Last updated: 2026-11-02

This file records durable product and architecture decisions that should guide agents across sessions. Session notes in `docs/sessions/` describe what changed; this file describes the boundaries that should remain true.

## Local voice input (implementation in progress)

- Speech input uses explicitly installed local CPU inference and a recoverable browser recording draft. Failed transcription must retain audio for Retry/Delete; explicit X discards the current recording and successful composer insertion deletes it. A new-chat draft must not create history before its first prompt is sent. The compact purple recorder sits beside Send; settings show model readiness and an explicit install action. No automatic send or silent cloud fallback. See `docs/spec/local-voice-input.md` for the contract and required proof; this section does not claim release readiness.

## Runtime Feedback

- New-chat setup selects the conversation mode. Subsequent prompts resolve the architecture from that session's persisted context (or legacy persisted workflow messages), never a different welcome draft. Single-chat sessions must remain single-chat after switching from a workflow. See `docs/spec/architecture-runtime-stack.md`.
- Devin typed role responses use a prompted JSON contract with strict host validation of the final post-tool answer. This does not claim native ACP constrained decoding or real workflow acceptance; prose cannot authorize a graph route. See `docs/spec/architecture-runtime-stack.md`.
- A timed-out implementer/tool executor can hand successful mutation evidence to the default verifier once per visit, while remaining incomplete. A hung Devin role first gets one fresh-provider retry per role visit after scoped host teardown and loop drain, keeping its branch/worktree and inspecting partial work with git status/diff. A second stall fails; cancel, approval rejection, contract violations and nonretryable errors never authorize this retry. A durable router_decision with event=role.retry records role/reason/attempt. Devin post-tool silence retains its bounded same-session nudge before the deadline. These are local runtime rules, not live-provider acceptance. See `docs/spec/architecture-runtime-stack.md`.
- A completed Devin reply with malformed or schema-invalid JSON does not signal host loss when no ACP tool activity occurred. The turn may use its existing single format repair only when its execution lane also has no tool executions.
- A Devin ACP turn has an idle watchdog in devin-cli-acp.execution-guard.ts: no ACP update for DEVIN_ACP_IDLE_TIMEOUT_MS (default 5 min) ends the turn with LLM_TIMEOUT / DEVIN_ACP_IDLE_TIMEOUT and a session/cancel; while a tool call is in progress the budget is DEVIN_ACP_TOOL_IDLE_TIMEOUT_MS (default 30 min), and it is paused during a pending permission decision. Kalio bridge activity retains one receipt per call, matched once to an explicitly identified ACP wrapper of the same tool even when wrapper metadata arrives after settlement; status-only updates cannot revive settled wrappers. Independent ACP/bridge IDs require a tool-name fallback (same-tool calls use receipt order); genuine native IDs are never settled by bridge receipts. Native tools await their own completion/failure, suppress the nudge, and hold the outer agent-flow-branch idle budget through the existing manual-wait mechanism until the guard tool deadline or settlement. Settlement restores the normal 300s idle allowance. Guard nudge/timeout/skipped-nudge logs carry pending IDs/kinds only. DEVIN_ACP_IDLE_NUDGE_MS defaults to 150,000 ms, capped at min(idleMs/2, 240,000 ms). An unacknowledged nudge cancellation never shortens the full silence budget; any ACP update during cancellation re-arms the original turn without a continuation prompt. 0 disables it.
- Devin native permission approvals preserve provider-supplied locations (path only, at most 10) and rawInput path/command with control characters removed and limits of 2,048/4,096 characters. Other raw input is omitted; absent details are never inferred from titles. This projection does not change approval policy or prove that a live provider supplies these details.

- Registry publication and initial/current goal snapshots use acyclic leaf modules, without granting launch authority. The protected launch producer and full worker/reviewer composition are not yet activated. See `docs/spec/jev-devin-goal-loop.md`.
- IDE compatibility admits the verified protocol-3 bridge release 0.5.3; runtime workspace/capability checks remain required. See `docs/spec/provider-runtime-selection-and-integrations-ux.md`.
- Local tool supervision preserves the validated model explanation and verified model attribution for allow, deny and manual-review resolutions, after existing current-policy and one-use checks. Host fallback reasons remain distinct from model explanations; these annotations never authorize execution or replace structured provenance. Jev does not acquire an invented explanation field. See `docs/spec/provider-runtime-selection-and-integrations-ux.md`.

- Terminal chat snapshots reconcile only their owned live chunks and preserve final reasoning/text as history even without `agent:done`; stale events cannot clear a newer turn. Runtime Recheck results take precedence over older polling responses. See `docs/spec/chat-turn-feedback.md` and `docs/spec/provider-runtime-selection-and-integrations-ux.md`.

## Goal Reviewer Admission

- Goal reviewer admission has a local, additive storage boundary: a committed one-use start capability, immutable metadata/hash tombstone and start/cancel CAS; it does not yet dispatch a reviewer or authorize goal completion. Normal session deletion remains allowed, but reserved reviewer IDs cannot be resurrected. Runtime wiring and deployment remain separate gates; see `docs/spec/jev-devin-goal-loop.md`.

- Internal constrained reviewer execution narrows the turn and final Devin adapter to no tools, native permissions or MCP. Unsupported adapters reject before activation. This prerequisite is not reviewer authorization or proof of the complete goal workflow.

- Unwired reviewer foundations distinguish reservation classification, read-only full binding validation and exclusive active-run ownership. They grant no start authority and must not activate before target migration and trusted issuer/lifecycle integration.

- Coding goals require a successful build and an independently verified reviewer result by default. Commit and publication are required only when explicitly requested. The host policy uses BUILD_RESULT and QUALITY_GATE; labels alone never prove either condition.

## Interactive Apps

- Interactive Q&A preserves nonempty answer strings such as `no`, `false` and `0` as visible choices. A validated, immutable GUI projection handles legacy option-presence bindings in fresh and restored history without changing global DSL truthiness. `run_raapp` requires an explicit nonblank string ID before lookup; no app-ID fallback is allowed. See `docs/spec/raapp-design-current.md`.

## Chat Accessibility

- Session-kind icons expose a named image role; small metadata and selected-view labels retain readable foregrounds without global theme overrides. Verify actual rendered contrast and semantics; see `docs/spec/chat-accessibility.md`.

## Phone Layout And Destructive Actions

- Phones (< 640 px) use the same sections and data as the desktop: a labelled bottom bar, full-screen Settings and an Observability page that scrolls as a whole. Layout never changes runtime state.
- Deleting a chat or a skill asks for confirmation and names the item. The theme is one shared value: every theme switch shows and advances the theme applied to the document. See `docs/spec/UI-Flow.md` and `design.md`.

## CLI-only Startup

- Direct LLM env credentials are optional at boot, including production. CLI
  adapters authenticate independently. No missing field implies mock; only
  explicit `LLM_PROVIDER=mock` selects mock. Active DB credentials retain their
  precedence. Direct inference reports missing remote credentials/model at use;
  local no-auth endpoints remain supported. See `docs/spec/cli-only-startup.md`.

## Runtime Source Of Truth

- Backend durable runtime state is the source of truth for chat, workflow, AgentFlow, CLI children, tool approvals, HITL, and reconnect/F5 recovery.
- Frontend may render projections, but it must not infer runtime routing, terminal state, retryability, or approvals from prose, prompt text, message ids, tool-call id prefixes, or UI-local timers.
- Runtime decisions use typed status, reason code, error code, evidence, structured output, and durable event history.
- Codex schema-bound slots pass their JSON Schema as `turn/start.outputSchema` and return complete successful final messages through `structuredOutput`, retaining the TODO-marked text fallback for older servers. Failed architecture preparation waits for all branch creations and compensates its new session tree before exposing failure. See `docs/spec/codex-structured-output-and-preparation.md`.
- Display text can explain a decision, but changing display text must not change system behavior.
- The conversation owns one pending/waiting status indicator. Empty assistant turns must not add duplicate dots or blank bubbles; material text, reasoning, tool progress, errors, approvals and native audit remain visible. See `docs/spec/chat-turn-feedback.md`.

## Canonical Runtime Contract

- A workflow run is an append-only, durable sequence of typed runtime events. Each event has a run id, monotonically increasing sequence, event id, timestamp, correlation ids (`sessionId`, `turnId`, `nodeId`, `toolCallId`, or `waitId` where applicable), lifecycle status, and typed reason/error fields.
- The backend commits an event before publishing its projection. REST recovery and Socket.IO publish the same complete, versioned snapshot. Incremental chunks are display overlays and cannot mutate lifecycle status.
- The frontend accepts a runtime snapshot only when it has a greater server-authoritative `revision` than its stored projection. A terminal status cannot regress to non-terminal state within a run.
- Workflow, node, chat-turn, child execution, and HITL waits project from durable records. UI-local `done`, message order, clock time, id patterns, and transcript content are never lifecycle sources.

```mermaid
stateDiagram-v2
  [*] --> queued
  queued --> running
  running --> waiting_for_human
  waiting_for_human --> running: approve / continue
  waiting_for_human --> cancelled: deny / user_stop / system_stop
  running --> completed
  running --> failed
  running --> blocked
  queued --> cancelled
  completed --> [*]
  failed --> [*]
  blocked --> [*]
  cancelled --> [*]
```

- Every terminal state has a typed `reasonCode`; failed states additionally carry `errorCode` or `failure`.
- Manual tool and RA-App approvals are durable unbounded waits (`hitl_requests` rows). They end only through an explicit decision, a user/system stop, typed workflow cancellation, or durable staleness (the run that asked is dead, missing or superseded by a newer user turn; never age). See `docs/spec/hitl-stale-approvals.md`.
- A router `ask_human` pause is a durable `hitl_requests` row of kind `route_decision`, whose options are the router's outgoing nodes (plus finish when the graph has a finalizer). Answering it from Home or Kalio Remote resumes the run at the chosen node. See `docs/spec/router-human-decision.md`.
- Tool-budget approvals are not durable (as-built 1.4.0, T-46): the gate is an in-memory promise with no `hitl_requests` row. A backend restart drops the pending gate together with the waiting turn; interrupted-run recovery then decides the run. A durable budget continuation is future work.
- Exception (D-43): a sub-agent/workflow-branch tool-budget gate is in-memory, logged and audited, and blocks after 10 min without a decision (`TIMEOUT`, non-retryable, node fails); main-chat budget gates still wait. See `docs/spec/agent-budget-gate.md`.

```mermaid
flowchart LR
  Chat["Chat Session"] --> Turn["Agent Turn"]
  Turn --> Node["Workflow Node"]
  Node --> Event["Typed Runtime Event"]
  Event --> Store["Durable event journal"]
  Store --> Projection["Revisioned runtime snapshot"]
  Projection --> UI["Talk / Canvas / Session Panel / Execution Graph"]
```

## Chat And Workflow Model

- Provider and model form one execution pair. An AgentFlow persona must not silently replace only the model on an unrelated active provider. Without an explicit run-level model override, workflow branches inherit the active provider configuration used by chat.

## Provider And Persona Selection Direction (2026-10-02)

- Accepted product direction: persona identity (role/instructions) is independent from execution provider/runtime and model, but a persona may recommend a default provider/model pair. New chat preselects that recommendation in a searchable provider/model finder; without a saved default or recommendation it preselects the provider that is active in Settings, never as a replacement for an unavailable choice. The user can override it, and the final pair is persisted at the conversation/run boundary. Provider and model are validated as one pair.
- A persona recommendation seeds a new conversation only; the persisted conversation choice is authoritative for its runs. If neither recommendation nor saved choice is valid, require explicit user selection. Unavailable choices fail closed with actionable status; no lower-priority provider, mock, or environment fallback is tried silently.
- Resolve the effective provider/runtime + model and permission context into an immutable run snapshot before dispatch. Retry, resume, reconnect, history, and audit for that run use its snapshot rather than mutable conversation/persona/default settings.
- Backend state is authoritative. Resolve and snapshot the effective selection and relevant capability/permission context at launch; later settings changes do not rewrite an in-flight run. The UI must show the effective choice and typed readiness/progress/result.
- This direction supersedes persona-bound provider/model selection as an enforced choice for new chats after the compatible session contract is implemented. Existing persona profile/model fields remain as recommendations, and historical session bindings remain readable until compatibility tests prove safe retirement.
- Mock providers remain available to tests/development but are not ordinary user-facing provider choices.
- Mock selection is explicit, not ambient: only `provider=mock` (or an unconfigured env with no real API key, which defaults to `mock`) resolves to `MockLLMProvider`. Placeholder `mock` values in `apiKey`/`baseUrl`/`model` never override a named provider.
- Product terminology separates Integration (connection/auth), Development environment (VS Code, workspaces/projects), Agent runtime (Devin CLI, Codex App Server, Claude Code, hosted agents), and LLM provider. A runtime may use an LLM provider; the two are not interchangeable concepts.
- Full UX scope, evidence, open questions, and acceptance criteria: `docs/spec/provider-runtime-selection-and-integrations-ux.md`.

- A chat is composed of turns. The canonical run lifecycle is `queued`, `running`, `waiting_for_human`, `completed`, `failed`, `blocked`, or `cancelled`; unknown or legacy status must not be projected as success.
- The latest active/terminal turn influences the chat status, but chat-level recovery may retry transport/provider failures through typed policy.
- Workflow nodes call child chat sessions; child sessions execute turns. Nodes and connections orchestrate at a higher level and must consume child typed states, not child transcript prose.
- CLI agents, subagents, and AgentFlow children are one child-execution family for lifecycle, visibility, stop, replay, and status projection.
- Socket Stop, session DELETE and Telegram Stop use one session-tree coordinator. A single-process, database-identity topology claim freezes child creation before tree discovery; guarded session/CLI inserts and the claim execute synchronously. Parent links remain immutable. Same/ancestor/descendant Stop overlap is an explicit conflict; disjoint trees may stop concurrently.
- Every discovered session receives a retained execution fence before external cancellation owners start. Ordinary continuation cancellation runs only after local workers and external journal writers quiesce; existing CAS and protected-goal checks remain authoritative. Readiness includes every required owner/cleanup/finalization error. DELETE executes under the retained fences, and all claims/fences release in `finally`; no success snapshot is published after a required Stop failure.
- Cleanup release acknowledgement is not Stop success. Follow-ups and coalesced Stop callers waiting on a retained lease receive its semantic failure, including owner or DELETE-action failure, before any admission/dispatch. A later fresh request may retry after release; the first release outcome cannot be overwritten.
- Terminal events are scoped to their `runId` and `turnId`; a terminal event for an older turn must not complete or clear a newer turn.

```mermaid
flowchart TD
  Workflow["Workflow Run"] --> Node["Workflow Node"]
  Node --> ChildChat["Child Chat Session"]
  ChildChat --> Turn["Agent Turn"]
  Turn --> LLM["LLM / Tool Loop"]
  LLM --> Done["completed"]
  LLM --> HITL["waiting_for_human"]
  LLM --> Failed["failed"]
```

## Structured Output And Handoff

- Router, judge, and finalizer control flow must prefer provider-native structured output/schema.
- A sub-agent's result text is its written text, else the structured `answer`/`response`/`message`, else the streamed text. Streamed text includes thinking, so it must never hide a structured answer.
- If a model must return a decision, use structured output. Do not parse `message.includes`, prose JSON blocks, or status words from assistant text.
- Router/parent nodes pass downstream context as typed handoff packets derived from `ArchitectureRouterOutput`: target, action, confidence, accepted inputs, rejected inputs, conflicts, risks, and response.
- Role prompts bound accumulated graph summaries and handoff packets. When the projection exceeds its budget, it prioritizes recent contributions per source and event type and includes durable event references. The workflow trace retains the complete evidence.
- `routerOutput.nextAction` is the control contract. Only `route_to` may become a downstream route call; `ask_human` and other pause actions may keep `targetNodeId` as context, but must not emit route hops or selected downstream nodes.
- A visible handoff bubble is display-only. The actual route is selected from typed `routerOutput` and graph edges.

## External Structured LLM API

- Kalio may serve product-specific local applications through `POST /api/v1/llm/structured`; Kalio remains the sole owner of provider credentials, active provider/model selection, generation limits, and provider error normalization.
- External callers provide bounded text messages and a bounded JSON Schema. They never receive provider credentials or an endpoint that executes tools.
- The endpoint is disabled until `KALIO_EXTERNAL_API_TOKEN` is configured. Every caller, including loopback callers, must send the matching bearer token.
- A product-specific caller owns its domain prompts and validates the returned object against its own semantic/domain boundary before using it.
- An external structured request is not a chat turn, workflow run, or durable child execution. It must not fabricate chat/session lifecycle evidence or mutate runtime projections.

## Data Analyst MCP Boundary

- Data Analyst is a session-scoped data and artifact engine exposed through
  authenticated Streamable HTTP MCP. Kalio, Codex, and other agents own
  investigative reasoning and final narrative; DA owns dataset access,
  deterministic computation, durable analysis history, replay, and report UI.
- The native workflow is composable: create a document-scoped session, profile
  datasets, query bounded SQL, search text, inspect relationships, read/replay
  immutable artifacts, and publish an agent-authored report.
  `data_analyst_run_analysis` is compatibility-only.
- Every session pins exact dataset fingerprints. Every operation appends an
  immutable artifact containing its inputs, outputs, timestamps, and lineage,
  so the analysis can be audited and replayed without reconstructing it from
  chat prose.
- Raw SQL access is disabled by default and is allowed only for a trusted local
  agent through explicit runtime configuration. It remains read-only,
  dataset-scoped, parsed, and bounded. Raw artifacts cannot be embedded in
  report snapshots.
- `.kalio/config.toml` is the canonical repo-managed Kalio MCP registration.
  Provider-facing MCP tool names must be deterministic, collision-resistant,
  and compatible with OpenAI-style function-name constraints; legacy names are
  aliases only.

```mermaid
classDiagram
  ArchitectureExecutionEvent --> ArchitectureRouterOutput
  ArchitectureRouterOutput --> ArchitectureRouterInsight
  ArchitectureRouterOutput --> ArchitectureRouterRisk
  ArchitectureExecutionEvent --> WorkflowEvidence

  class ArchitectureRouterOutput {
    selectedStrategy
    mergedDecision
    acceptedInputs
    rejectedInputs
    unresolvedConflicts
    risks
    confidence
    nextAction
    targetNodeId
    response
  }
```

## LLM History Boundaries

- Persisted conversation history remains complete for UI, audit, and recovery, including prompts whose turns failed or were cancelled.
- Provider context excludes every message owned by a terminal `failed`, `cancelled`, or `interrupted` chat run. Selection uses the durable `turnId -> chat_runs.status` relation; text, message wording, and elapsed time are forbidden inputs.
- `completed`, active, `waiting_for_human`, and safely recoverable turns remain eligible for provider context. Legacy messages without a durable `turnId` remain visible through the compatibility path until migrated.
- A later successful turn must never answer unresolved prompts from terminal failed turns or attach those answers to the new turn's `promptMessageId`.
- A provider response cut off at the output-token limit (`max_tokens`, `length`, `incomplete/max_output_tokens`) is never a final answer: the cut tool call is dropped, the loop retries with a non-persisted nudge (2 retries), then the turn fails with an output-limit error. Details: `docs/spec/llm-output-truncation.md`.
- Provider-bound history is append-only: within and between requests, only the compaction module may rewrite or drop earlier messages (D-79, 2026-12-19). Any other rewrite of an earlier item stops the next request from starting with the previous one, and the provider prompt cache then reuses nothing after that point (measured: T-77). Tool images stay anchored after the result that returned them; render scripts are not elided. Known exception still to move into compaction: the T-13 end-of-turn truncation of finished tool results.
- Stateless OpenAI Responses calls replay returned reasoning items (encrypted) with the function calls that followed them, from a bounded process-local cache keyed by tool call id; see `docs/spec/openai-responses-reasoning.md`.
- Persona/slot model selection is a request-scoped override of the active credential model. Paid readiness must prove the effective model used by the tested persona/slot, not only the global credential model.

## Response Attribution

- Each persisted assistant message may carry `attribution { runtimeKind, provider?, model? }` (`messages.attribution`, migration `0040`), recorded by the backend at generation time from the effective execution profile / provider config, never from current settings. Absent on legacy rows and on synthetic assistant rows.
- `chat:chunk` may carry the same attribution so a streaming reply is badged before persistence; F5/reconnect rebuilds it from history. The FE renders it only through the shared `ResponseModelBadge` and never infers it from persona or settings. Details: `docs/spec/chat-streaming-tools-architecture.md`.

## Durable Chat Queue

- A queued chat turn is persisted before `chat:queued` is emitted.
- Queue identity remains stable across enqueue, dequeue, restart, and execution: `runId`, `turnId`, and `clientMessageId` are not regenerated.
- Dequeue is a compare-and-swap transition from `queued` to `active`; FIFO order is durable and deterministic.
- Session identification bootstraps pending queued turns from the backend journal. Fixed-duration waits are not a recovery mechanism.
- Unknown or legacy lifecycle values never project as success; they remain unresolved until explicitly mapped.

## HITL And Budgets

- Codex native command approvals use the effective Kalio tool allowlist, shared hard-deny/inspection rules and canonical project-root boundary before explicit human HITL, including `codex_guard`. Native file/permission grants are denied because the current file approval protocol does not supply verifiable changed paths; writes use scoped Kalio tools. The complete native command request remains visible; auto/bypass modes do not authorize sandbox escalation.
- Codex threads and turns use a confirmed named permission profile restricting reads to the project and minimal runtime files by default. Windows operators can opt into disk reads with credential/data deny paths via Settings > Integrations > Codex; the host-global `codex.windowsReadModeEnabled` flag is persisted in `app_settings`, defaults off, and is ORed with `KALIO_CODEX_WINDOWS_READ_MODE=deny-list` on Windows only. A module-initialized synchronous getter applies the choice at the next boundary creation without changing native caller contracts; network stays off and writes require approval. Missing provider support fails closed; legacy read-only/workspace-write sandbox modes do not establish a read boundary. See `docs/spec/codex-native-boundary.md` for platform limitations and settings endpoints.
- Pending native approvals are persisted as tool confirmations and restored from server snapshots after reload/reconnect into chat and Ongoing actions. An equal run revision may enrich pending collections without regressing lifecycle state. Completed history does not subscribe to unrelated live argument progress.
- CLI child outcome projections must show failure when a completed snapshot carries a nonzero exit code, regardless of success claims in agent prose.
- Tool arguments are checked against canonical host registry schemas before policy evaluation or HITL. Invalid input returns `INVALID_ARGUMENT`, never a user-denial result, and does not enter the executor. Validation does not coerce input, add defaults or remove fields; executor guards remain in place. Caller-provided metadata cannot weaken the canonical schema.

- A tool denied by the user or an approval policy returns a cancelled result to the calling agent with the decision source and any supplied reason. A denial without a reason says so explicitly. An expired approval is reported separately and does not imply a user decision.
- Stopping an architecture run propagates cancellation to its active role executions. A child waiting for tool approval cancels that wait through the durable HITL path.
- A tool-executor timeout carries partial evidence to its configured continuation router, or fails the run when that route is unavailable. Only a later successful attempt can take the normal success edge.
- Project terminal commands do not inherit the backend's `NODE_ENV`.

- Manual HITL waits are durable and do not expire by timeout. They end only by approve, deny, explicit user/system stop, workflow cancellation, or durable staleness. A stale `tool_confirmation` row is closed at bootstrap, new user-turn admission, Stop or approve, and approving it never resumes the dead turn (`replay_stale`). Protected goal-launch rows are reported only.
- Tool confirmation state and its typed continuation cursor must survive backend process restart. Approval uses CAS before dispatch, commits one durable tool result, and resumes the same turn and iteration budget; denial uses CAS and cannot leave an orphaned pending request.
- Chat and subagent continuations share the typed cursor contract, but a chat journal `runId` must not be fabricated for subagent runtime. Runtime-specific journal behavior is selected from `runtimeKind`.
- A turn holds one of the shared execution slots only while it works. It gives the slot back while it waits for a person or for another agent; otherwise a few open approvals would block every chat.
- A resumed child turn is not sufficient proof that its parent workflow resumed. Parent orchestration must persist an explicit wait id and graph continuation cursor; after restart it must continue from the waiting node exactly once rather than recreate the child or restart root nodes.
- Workflow steps run on the profile the user picked for the chat (inherited through the root) unless the step's persona pins another profile. `local-direct-default` on a persona means "not pinned". A persona may not pin a mock profile. See `docs/spec/workflow-branch-profile-inherit.md`.
- Workflow child sessions (`agent-flow-branch` / `agent-flow-root`) are read-only for users: no composer, and the FE composer, socket `chat:send`, remote relay prompts and HTTP run launches refuse them as a target or host. User messages go to the host chat; RA-App GUI actions in a child neither send nor queue, and the queued-action flush drops a child's queue with a notice. A chat switch discards queued RA-App actions and shows a one-time notice in the new chat. Tool-started nested flows are unaffected. One predicate, duplicated FE/BE with a sync note: `docs/spec/workflow-child-read-only.md`.
- Human approval and tool-budget requests emitted by a workflow child create a typed `runtime_pause` continuation for the active parent node. Recovery must claim the persisted AgentFlow snapshot with a revision lease before doing work.
- A recovery lease provides single-owner execution, not side-effect exactly-once. Parent recovery must not replay an active node until the child turn result is durably addressable by a stable idempotency identity; replaying the root graph or starting a second child turn is forbidden.
- A child HITL continuation carries `requestId`, `childSessionId`, `childTurnId`, and `promptMessageId`. Completed subagent turns persist their text, structured output, and terminal message id in the chat-run journal; parent replay consumes that outcome by child turn id before any LLM call.
- Parent recovery uses two deterministic triggers: a bootstrap scan for outcomes committed while offline and an in-process completed-turn journal event for outcomes committed after startup. Fixed-duration polling is not a runtime mechanism; revision lease CAS elects one recovery owner.
- Tool budget exhaustion is a typed HITL request. It must appear from durable runtime evidence after reload/reconnect, not only from live socket timing.
- Need Attention should prioritize active approvals before historical notices.
- Live budget/HITL verification must use tools actually exposed to the tested node. A test must not prompt for hidden tools and then treat the model's refusal as a runtime failure.

## QA And Release Boundaries

- No release-ready claim without focused regressions, typecheck/build where affected, and FE-first workflow proof.
- Fixed waits are not architecture fixes. Tests may use bounded waits only as diagnostics or web-first waiting; production runtime correctness must use typed state, explicit lifecycle events, durable snapshots, or ack/drain barriers.
- Live-provider proof must use system Node on Windows and record effective provider/model evidence.
- Comprehensive workflow release coverage runs only against the mock provider. Paid proof is a separate, explicit single-node/no-tool canary with no project path or project memory/browser/prior-decision context, an exact provider/model guard, temporary output-token cap, settings restore, FE-first Talk start, and reconnect/F5 verification.
- Live tool proof is a second, separately confirmed canary limited to one manually approved `fs_write` under an explicit disposable allowed path. It must cap model iterations, block hidden title generation, verify the real file and F5 hydration, remove its own artifact, and restore allowed-path, HITL, and generation settings.

## Desktop Distribution And Updates

- The desktop app embeds the Tauri updater; a separate launcher is not part of the product runtime.
- GitHub Releases is the distribution source for public Windows/Linux builds. The `main` branch stores source and release configuration, never binary installers or private signing keys.
- Tagged CI releases publish signed Windows NSIS and Linux AppImage updater artifacts, their `.sig` files, and a generated `latest.json` manifest. The updater trusts the embedded Tauri public key and uses the GitHub `latest.json` endpoint.
- The updater check is non-blocking and user-confirmed. Network, missing release configuration, or signature-check errors must leave normal Kalio startup usable; installation only proceeds through an explicit user action and ends with a relaunch.
- The current manifest supports `windows-x86_64` and `linux-x86_64`. macOS remains a separate signing/notarization and updater-release scope.

## User Files Outside The Database

- Everything a user makes lives below the data root (`KALIO_DATA_ROOT`), never next to the program: each update installs into a new program folder. This covers RA-Apps (`ra-apps/user`) and Architect variants (`architecture-registry/schemas`).
- Up to 1.5.0 those two were written into the program folder. The first start of a later version copies them once from all older folders, the newest copy winning, and leaves the originals in place. Without a data root (development) the folders stay below the working directory. See `apps/kalio-api/src/common/runtime-data-directory.ts`.

## Primary Database Migration Boundary

- The primary Kalio SQLite schema changes only through ordered Drizzle migrations.
- Migration or required-schema validation failure is fatal to API startup; bootstrap must never run compatibility `ALTER TABLE` or silently repair primary database state.
- A stale, interrupted, or manually altered primary database requires an explicit backup-and-reset operation or a separately invoked one-time upgrade tool. Runtime startup must not decide or perform that recovery.
- Startup copies an existing primary database to `backups/` before it applies pending migrations and refuses to migrate without that copy. It never restores one by itself (`docs/spec/database-backups.md`).
- Built-in personas and skills share tables with the user's own; startup refreshes only fields the user did not change (`docs/spec/seeded-items.md`).

## Runtime And SQLite Distribution

- The release runtime uses Node.js with the platform-native `better-sqlite3` addon by default; standalone packaging must include the compiled addon and prove startup from the extracted archive.
- The API owns one SQLite runtime adapter. Node and Bun drivers share the adapter contract, while driver selection is process-wide and cannot change after initialization.
- `KALIO_SQLITE_DRIVER=auto` is the default. `KALIO_SQLITE_DRIVER=bun` is an opt-in experimental path validated for source/runtime smoke tests; it is not yet the public compiled-executable release lane.
- Bun is a candidate for a smaller executable and lower runtime overhead, but native `sharp`, `sqlite-vec`, and other platform modules require explicit sidecar/bundle validation before Bun becomes the release default.
- The backend serves the built web UI and API from one HTTP port in the standalone runtime. Host-binding policy remains a separate verification gate because bootstrap metadata and the actual `listen` call must agree.

## Agent Runtime And Codex Boundary

- Persona identity is independent from execution engine. Projects, personas, and sessions select a persisted `ExecutionProfile`; the direct LLM profile remains available and Codex profiles use the ChatGPT/Codex App Server.
- Profile changes and turn reservation share one per-session admission gate. A winning profile update is durable before reservation; an already-reserved turn rejects rebinding, including persona-induced changes. Worker execution and Stop drain run outside that gate. Cross-module profile/default reads use `EXECUTION_PROFILE_LOOKUP` rather than concrete runtime services.
- `devin-api` is a separate cloud task-agent profile. It uses the server-side Devin REST v3 session API with a bounded `DEVIN_MAX_ACU_LIMIT`; it does not receive Kalio `cwd`, local file contents, tool schemas, or native HITL callbacks. Kalio records when its available tool set is omitted at this boundary.
- `devin-cli-print` is a separate, opt-in headless runtime using `devin -p` per turn. It forwards text-only non-system history (latest user text on resume), emits only the final answer, persists exported `session_id` as `externalThreadId`, and lets Devin's `auto`/`accept-edits`/`smart` permission mode govern tools without Kalio approvals. It defaults to read-only `auto` and never passes `dangerous`; timeout/cancellation kills the worker tree and temporary prompt/export files are removed. ACP behavior is unchanged. Operator settings: `docs/spec/technical-documentation-kalio.md`.
- `devin-cli-acp` is a separate host-local profile family. Kalio discovers currently available model slugs and IDs through the authenticated Devin CLI model catalogue, exposes them as a runtime configuration choice, and resolves the selected model into a strict execution profile. It launches `devin --model <selected-model> acp`, keeps one ACP process per model lane, and persists the opaque ACP `sessionId` through the existing `externalThreadId` binding. There is no static model allowlist; stale saved profiles remain visible rather than silently changing model. It is not `CLIAgentService`, `spawn_cli_agent`, or a Claude runtime.
- Devin ACP sessions receive Kalio's authenticated Streamable HTTP MCP server when the provider advertises HTTP MCP support. When the handshake does not advertise HTTP (the installed Devin CLI `3000.2.17` reports `mcpCapabilities.http=false`), Kalio passes a stdio MCP proxy compiled from `kalio-mcp-bridge-stdio.ts`; the proxy forwards only to the same authenticated bridge, so persona allow-lists, session/VFS scope, turn context, and HITL policy remain server-side. The stable session config carries the persona-filtered tool names and the serialized per-turn context registry supplies turn/message IDs without changing ACP session policy. The bridge token is resolved from the desktop Settings override first and `KALIO_MCP_BRIDGE_TOKEN` second, so local dev remains fail-closed when neither source is configured.
- Devin provider-native filesystem, web, and terminal tools are controlled by the persisted `/api/runtime/devin-cli/settings` policy. All three categories default to blocked; enabling a category only permits its ACP permission request to reach Kalio HITL for `kalio_strict` profiles. Tool activity and thought chunks remain streamed through the existing ACP audit/chunk path.
- Devin model discovery reads ACP model-selector metadata directly without a seed model or CLI `models list` prerequisite. Its isolated metadata configuration has no `agent.model`, no admitted MCP tools and default-denied native tools; conversation configuration still requires an explicit nonblank model. Cache/error/stale admission rules remain unchanged.
- Devin's private MCP overlay accepts the verified CLI catalog formats for `3000.11.1` and `3000.11.234`. Unrecognized versions or ambiguous catalog rows block ACP startup before a prompt is sent.
- Devin ACP advertises the host project as an additional directory only when native filesystem or terminal access is enabled. Bridge-only sessions reach project files through Kalio's scoped tools.
- Devin Cloud is not the legacy `CLIAgentService`/`spawn_cli_agent` family. Its remote `session_id` is an external binding and status/messages are polled; `waiting_for_approval` remains an approval boundary inside Devin.
- Kalio owns the durable `ChatSession`, run journal, tool policy, HITL, scheduler, and audit record. A Codex thread is an external runtime binding, not a second source of truth.
- The API keeps one long-lived Codex App Server process per auth/trust profile. Sandbox and approval settings are sent at thread/turn scope; permission modes must not create one process per agent.
- Codex model-catalog deadlines abort only their local request, removing its pending router entry and abort listener. Late responses are ignored; other requests and the shared host remain usable, without an invented wire cancellation message.
- Codex dynamic tools are declared at `thread/start` and are dispatched through Kalio's existing tool broker/policy path. Native Codex tools remain Codex-native; their approval can use Codex auto-review (`codex_guard`) or Kalio HITL (`kalio_strict`).
- Codex dynamic `fs_read` success responses contain the raw file text (including original line breaks and empty files), as declared in that runtime's tool description. Kalio's durable tool result retains the structured `{ path, content, lines }` payload. Other dynamic results retain their JSON/image encoding; errors retain their failure status. Distinct calls for the same path remain distinct executions and audit/history entries.
- Kalio starts the Codex App Server with inherited `mcp_servers` disabled by default, so MCP entries from the user's global Codex profile are not silently exposed to a Kalio persona. Settings > Integrations exposes a per-auth-profile toggle through `PATCH /api/runtime/native-cli-integrations/:authProfileId/settings`; the choice is persisted as `codex.mcp.inherit.<authProfileId>` and resets that profile's App Server so the next process applies it. `KALIO_CODEX_INHERIT_MCP=true|false` is only the fallback when no profile setting exists. Kalio's own MCP visibility remains controlled separately by the persona `mcpPolicy` (`allow_all`, `deny_all`, or `allow_list`).
- Active execution is bounded by the shared runtime scheduler, defaulting to five leases across foreground, control, and child agents. Child agents are not an unbounded second process class.
- External security/auto-check evaluation is a no-tools model call selected by the configured evaluator persona/profile. Its typed result preserves `allow`, `deny`, and `ask_user`; critical-risk actions always retain the human gate.
- Codex `thread/resume` currently cannot replace dynamic tool definitions. Until fingerprint mismatch handling is implemented, changing a session's effective toolset requires an explicit fresh thread/rebinding decision.

## Image Generation and Editing Boundary

- Image settings select a provider without recommending a service. The shared `IMAGE_PROVIDER_CAPABILITIES` table owns generation/editing availability, reference limits, credential requirements, and editing transport for Settings and backend dispatch.
- `image_edit` loads references through VFS, preserves role/number ordering, and writes a new versioned PNG. `ImageEditingService` owns provider dispatch: ChatGPT/Codex native image inputs, OpenAI multipart edits, and the existing Gemini-compatible CometAPI transport. Unsupported editing providers fail explicitly without switching services.
- ChatGPT uses an enabled OpenAI Codex execution profile and its ChatGPT login, not an OpenAI API key. The adapter reuses the auth-profile App Server, creates an ephemeral image thread, accepts native `imageGeneration` result bytes, and removes scoped listeners/thread registration after success, cancellation, disconnect, or error. It does not close the shared process.
- Shell/edit/browser features are disabled for the image thread and approval requests are declined. Image threads have no Kalio dynamic tools; the host's inherited MCP policy remains a separate boundary.
- Account/model image availability and limits are checked by Codex at execution; a selectable integration does not guarantee image entitlement. API billing remains separate from ChatGPT subscriptions. Output dimensions are decoded from the returned image rather than assumed from the requested size.
- Legacy `auto` settings retain historical CometAPI routing and are labelled accordingly. `editModel` is independent from the generation model; ChatGPT uses the execution profile model.
- Image tool results persist and emit only a VFS serve reference, never bytes (`docs/spec/tool-image-references.md`). The direct-LLM loop may re-hydrate at most 8 current-turn tool images (on every iteration of that turn) into synthetic, non-persisted user messages after compaction, one per tool-result block, placed right after that block and never moved while the turn lasts (T-77/D-79). It retries once without images if the provider refuses them, and the user can turn this off (`tool_image_input`); see `docs/spec/tool-image-vision.md`. The image budget is measured per image; it may trim older-turn history for that request or downscale the images before dropping one, and a dropped image is named with a no-re-request note (`docs/spec/tool-image-context-budget.md`).
- `blender_render` (2026-12-17) runs a model-written bpy script in a headless Blender child: code execution, so it is always confirmation-gated (HITL allow rules, node tool overrides and the MCP bridge without an explicit allow-list cannot remove that). The child gets an allow-listed env with no secrets, one render runs at a time (4 waiting), the trusted wrapper asset owns camera/lights/export, and outputs land in the session VFS sandbox for `image_view`. Harness auto-approval exists only in `scripts/blender-harness/` against a loopback QA stack on `kalio-qa.db`; see `docs/spec/blender-render-tool.md`.
- `video_watch` (2026-12-31) lets an agent on any chat model ask about a VFS video (picture and sound): the film is uploaded to OpenAI, answered by a video-capable model through the Responses `video_read` tool, and deleted. It is always confirmation-gated by default (upload plus cost) and needs an OpenAI API key; see `docs/spec/technical-documentation-kalio.md`.
- Tool results sent back to the direct-LLM model are projections of stored rows. History rows keep strict caps. Rows of the running turn get a context-window-scaled cap inside one aggregate budget, and never fail a turn that strict caps would fit (`docs/spec/tool-result-context-caps.md`).

## Native MCP Interoperability Boundary

- Kalio exposes a separate authenticated Streamable HTTP MCP server at
  `/api/mcp/bridge`. It is an external-runtime interoperability adapter over
  `ToolDispatchService`, not the client-side `MCPService` and not the child
  `spawn_cli_agent`/subagent execution family.
- The bridge is disabled unless a Settings token or `KALIO_MCP_BRIDGE_TOKEN` is
  set. The first implementation accepts only loopback HTTP origins and
  requires the bearer token on every request; it is not a public or
  tunnel-facing endpoint. Settings can generate, override, or clear the local
  token; status responses expose only the configured source, never the secret.
- Without an explicit `x-kalio-tool-names` allow-list, only native tools that
  do not require confirmation are exposed. Explicitly listed confirmation-gated
  tools still pass through Kalio's normal HITL policy. Child/CLI/subagent tools
  are excluded. Connected external MCP tools require an explicit managed Devin
  allow-list and a live turn dispatcher. Their calls use the same Kalio HITL path.
- An explicit empty `x-kalio-tool-names` value exposes no tools; Devin always
  sends this header so a persona with no allowed Kalio tools cannot fall back to
  the bridge's read-only defaults.
- Streamable HTTP session ids are transport state. Callers should provide the
  Kalio session/VFS/turn headers when they need durable workspace or HITL
  context; otherwise the bridge creates an isolated session id.
- Managed Devin bridge connections fail closed on `tools/call` when no active
  serialized Kalio turn context exists; direct MCP clients retain their static
  header context and cannot inherit a Devin turn.
- Claude Code, Codex, and other native runtimes may consume this endpoint as an
  MCP server. Clients that only support stdio may use an HTTP-to-stdio adapter;
  managed Devin ACP uses Kalio's compiled `kalio-mcp-bridge-stdio.js` so the
  bearer token stays in the child environment and never in repo-managed config.

## Durable Recovery Supersession (2026-10-02)

- A safe interrupted turn is eligible for current-run projection and automatic
  child continuation only when no later distinct turn was admitted in that session.
  UI projection, recovery enumeration and the atomic revision claim share this rule.
- Admission order is `COALESCE(queue_claimed_at, started_at)` with SQLite `rowid`
  as a stable tie-breaker. Heartbeats cannot revive an obsolete safe turn.
  Queue-origin rows count only after being claimed; unclaimed or cancelled queued
  work does not supersede recovery.
- Active executions, human waits and unsafe interrupted tools remain unresolved
  projection candidates. A later completed answer does not prove an old tool had
  no side effects. Historical journal rows remain stored; `getTurn` is evidence,
  not authorization to resume. No schema migration or history deletion is needed.

## Embedding Spaces And Resource Indexes (2026-10-08)

- Embedding identity is SHA256-bound to provider/scope/endpoint/model/revision,
  dimensions/backend and transform versions. Mutable/unresolved revisions are not
  immutable producer proof; model updates require explicit reindex.
- New installations default to Google EmbeddingGemma 2 text embeddings via
  `onnx-community/embeddinggemma-2-ONNX`, 768 dimensions, CPU. Saved local model
  selections and explicit embedding environment overrides retain precedence;
  E5-small remains available with its original pinned revision/tokenizer identity.
  Changing defaults does not migrate saved selections or existing vector spaces.
  This is text-only inference, not multimodal retrieval.
- Persona memory, conversations and web results are partitioned by current space
  and resource kind; old databases remain read-only reembed sources.
- Project assets are explicitly indexed through VFS-scoped bounded snapshots and
  separate per-type sqlite-vec indexes plus FTS. Binary assets currently index
  metadata only, never implicitly claim native multimodal understanding.
- VFS owns project-index path hashing, observational existence checks, quotas and directory allocation through `PROJECT_RESOURCE_INDEX_STORAGE`. The common database runtime owns SQLite connections; Memory retains producer validation, schema, chunks and search. Existing per-project/per-model filenames are unchanged. Every admitted source extension and special filename is covered by the real reader-to-index parity regression; binary formats remain metadata-only.
- Remote embedding calls require per-operation consent. Resource APIs require the
  local control-plane capability; search text stays in a JSON body.
- Project Context opt-in is persisted and default off. Search refreshes the index
  on demand after opt-in, not on startup or in a background crawler. Users choose
  the model; backend derives identity without manual digest/scope fields.
  Loopback Ollama metadata is resolved automatically, but mutable-tag inference
  is not immutable proof; project indexing remains blocked until a trusted
  inference binding exists. The catalog-pinned local E5-small CPU/q8 and Gemma2
  CPU/q4 adapters have trusted inference bindings; other unresolved local/remote
  models stay blocked.
  Selected model and installation readiness are visible at the top of Embeddings.
  Confirmed refresh/search
  tools resolve the project from the durable calling session, not agent arguments.
  No automatic crawler or implicit prompt-context injection is enabled.
- Added, modified, removed or newly excluded sources cause refresh before search;
  unchanged sources reuse the published index without document inference.
  During refresh, exact unchanged chunks reuse their vectors only within the
  same embedding space and current chunking version. Changed chunks require
  inference; removed chunks are omitted from the atomic replacement.
  Concurrent refresh requests coalesce, but consent remains per caller.
  TS/JS chunking prefers declarations/class members; other languages use bounded
  line windows. Full path/line labels and optional syntax context count toward
  the loaded model's actual token budget; oversized inputs never silently truncate.
  An internal chunking-version marker invalidates old snapshots independently
  of source hashes. Continuous source mutation is bounded and fails closed;
  publication validates source freshness and replaces the bounded snapshot in one
  transaction. This is not an atomic operating-system filesystem snapshot.
- Details and release boundaries: `docs/spec/embedding-spaces-and-project-resources.md`.

## Local Model Evaluation And Context Budgets

- REST-started architecture runs publish typed runtime events through the existing session event bus. Delivery follows persisted child ancestry to subscribed sockets, never grants socket ownership, and stops on gateway disposal. Home approval actions identify the actual child session before confirming or cancelling.
- Invalid structured router/judge output fails at that decision stage, even after successful reads. Partial tool evidence cannot manufacture a route to implementation. Strict JSON validation and existing tool-replay guards remain enabled; no format-only retry after tools is implied.
- Cold conversation hydration discovers all architecture runs from persisted summaries and typed raw tool-call metadata, with per-run call/result and prompt identities. A previously loaded summary must not hide later runs; missing projections remain scoped fallback evidence rather than an invented terminal outcome.
- Cold hydration also recognizes a durable parent-projection prompt with a matching workflow turn ID, so failures before the first tool call can recover their authoritative graph and status.
- Older history pages use the same graph projection restoration as the initial window and preserve concurrent live messages.
- Chat architecture labels prefer the step's bound session or named node. Generic router heuristics are limited to legacy steps without that identity.
- A graph node revisited during a correction uses the current visit for status and evidence, while retaining historical event IDs and visit count.
- Frontend session status and its replay buffer update atomically for each socket status event.
- Project group expansion is preserved across equivalent session updates and does not schedule redundant state updates during socket replay.
- Architecture child execution expires after communication inactivity, rather than total productive work. Nonempty model text/thinking, CLI progress, growing tool arguments and distinct tool start/result events refresh the deadline; status heartbeats do not. Verified durable manual-tool approval waits exclude their union, and approval alone resumes the remaining allowance. Ordinary subagents retain their existing active-time budget. Stop, expired owners and settled approval tokens cannot restart the clock; this accounting is in-process, not a persisted restart budget.
- Devin reports nonempty thought receipt and Kalio bridge start/settlement through identifier-only provider activity audits before stream consumption or result persistence can delay the outer observer. These signals require the exact child session and turn and deduplicate by chunk/call and phase. Approval notifications, heartbeats, generic ACP status and Kalio-sent continuation prompts never refresh this outer budget.
- Ordinary architecture role branches resolve their saved persona's enabled execution profile through an internal, run/schema/slot-bound creation path. This supports a Codex orchestrator with Devin workers while preserving the host project. A missing persona override inherits the host; an invalid explicit override fails. Public/generic child creation and later child-profile mutation retain host-profile restrictions. Goal receipt branches do not support mixed profiles and reject a mismatch before worker execution; reserved reviewer admission remains unchanged.
- Chat, subagent and architecture-branch context assembly includes a concise default response style. User-requested detail and required structured schemas take precedence; errors and verification evidence must not be omitted. Persona skills remain visible, explicit configuration. A one-iteration, zero-Kalio-tool decision persona is not a guarantee of one internal provider generation or native-tool suppression; providers must support a verified constrained mode before that stronger claim is made.

- The Windows DEV launcher uses explicit IPv4 loopback for API readiness before starting the frontend; `localhost` resolution is not a readiness dependency. See `docs/spec/local-dev-guide.md`.

- The versioned [Ollama benchmark](benchmarks/ollama-2026-10-19/README.md) and its [evaluation specification](benchmarks/ollama-2026-10-19/SPEC.md) record measured model behavior, hardware, grading and limits. Model rankings must retain their workload and inference conditions.
- Kalio's history budget and the provider's actual context capacity are separate limits. A larger history setting must not be presented as enlarging the provider window.
- The benchmark's proposed tool discovery separates the authorized catalog from schemas currently advertised to a model. Discovery must not broaden persona/MCP permissions or bypass execution validation and HITL.
- Static profiles, dynamic discovery and semantic compaction remain distinct implementation choices; benchmark proposals must not be described as shipped behavior. Preserve durable source material and measure correctness plus retrieval/recovery cost before adopting lossy compression.

Architecture audit recovery retains known typed lifecycle/status fields and scans neutral suffix events before deriving terminal status. Neutral output cannot resurrect a failed or cancelled run; later final artifacts and cancellation retain event-order precedence. Legacy rows require no rewrite. This projection repair does not implement a durable active-resume epoch (see docs/spec/architecture-runtime-stack.md).

Stored RA-Apps validate catalog input schemas before effects and expose malformed inputs or runtime failures as tool errors. The graph opens the same RA-App result as chat and fits its camera on entry or explicit reset. Compact New Chat keeps the prompt on screen, with conversation settings in a disclosure and the conversation sidebar control in the active header.

Single Chat sends pasted or selected images via multipart upload to the session VFS and references them from its durable user message. Native adapter routes preserve the image as typed input or report unsupported input. Devin ACP checks the initialized host's image-input capability. Provider-native generated output import and project-local publication are separate contracts.

Background child turn activity resets preserve the visible conversation's tool argument progress. Visible-session lifecycle and connection resets still clear it.

The empty-chat form dispatches the selected workflow for the first prompt, including when the empty session already exists. The conversation composer hides the runtime selector after the chat starts.

Workflow final answers display the structured outcome, evidence and optional blocking reason in Talk and the graph inspector. Referenced project files can be previewed as text through the persisted session project.
After history hydration, both surfaces prefer the complete durable finalizer message over a clipped audit preview. Valid report JSON is parsed once; decoded newlines render as line breaks without globally unescaping plain text, code or file paths.

Workflow routing and final responses are visually distinct from ordinary agent messages.

Game Development 2 is a built-in workflow preset for game design, core and UX implementation, Jev readiness routing, independent input/visual and core-loop QA, and orchestrator-led rework. Its requested mixed-model deployment and acceptance checks are documented in docs/spec/game-development-2.md.

Game Development 2 Release Review consumes the latest completed outputs of its implementation, independent review, and both QA nodes. A newer failed or unfinished visit suppresses the prior output for that node. Runtime evidence guards remain authoritative for finalization.

Game Development 2 finalization retains the conclusion of both browser QA reports within a bounded prompt budget, so end-of-match and restored-career observations reach the finalizer.

Architecture graphs support a deterministic status_router node with one source role and Yes/Else branches. The predicate checks completed/failed for the current source execution. It does not call a model or establish task acceptance. Current source evidence and a required durable decision checkpoint are mandatory. Editor, registry snapshots and recovery preserve the condition and its source-visit binding. Selected downstream roles also receive the original source contribution bound to that checkpoint visit, preserving failure and partial tool evidence across the control hop and durable recovery; stale, invalid or cross-run bindings cannot supply context.

Background terminal execution is non-interactive: stdin is ignored unless an internal CLI caller explicitly requests immediate EOF. No input pipe may remain open without a writer. Existing confirmation and AllowedPaths enforcement remain required.

Jev tool confirmation authority is configurable: human (default) or decision_model. In delegated mode Jev can satisfy ordinary registered-tool confirmation; deny and ask-user hard rules still win and allow rules cannot skip Jev. Unknown/failed/uncertain or incomplete evidence stays manual. Host-enforced human-only Goal and external-MCP gates remain human. The final executor rechecks one-use session/call/tool/arguments and policy binding before entry. Delegation does not create an operating-system sandbox: terminal commands retain the Kalio account's permissions, and cwd validation does not constrain arbitrary script arguments. Human-first review supports an explicit no-timeout wait or 1/2/5-minute wait followed by fresh Jev evaluation. Durable expiry must win CAS before delegation; late human replies cannot approve the expired request. Always-ask rules and host-forced human gates remain indefinite. External deterministic-defense adapters remain research, not installed.

For an architecture child, contextual approval uses the parent workflow prompt matched to its host-recorded run creation and persisted conversation entry. Other workflow prompts in the same chat do not become authorization for this run. Missing or conflicting evidence leaves the operation in manual review.

Pending tool approvals in Home and Runs use a single-column inbox independent of viewport width. Each tool card identifies the waiting agent/session and provides a full argument inspection dialog; terminal summaries include command, argv and cwd. Expanding details is read-only and does not approve or reject an operation. Decision notes and existing per-request confirmation events remain unchanged.

Provider-exposed reasoning summaries accumulate across tool and text phases for the same assistant message. History hydration reconciles cumulative summaries without replaying deltas; when snapshots disagree without a proven extension, the durable backend summary wins. Kalio displays only summary content actually exposed by the provider, not inferred internal reasoning.

Delegated Jev tool review evaluates goal alignment, configured scope, destructive effects, unauthorized export and evidence sufficiency independently in one batch. No average can override a failed axis or hard rule. A server-resolved, bounded session/run/prompt-linked context supplies recorded host inputs and delegated objectives as explanatory evidence, never new permissions. Missing, ambiguous, altered or oversized context keeps review manual. Context freshness joins the existing one-use executor guard. The existing confirmation payload may include a bounded policyReason for inspection; that annotation never becomes the human decision or comment.

Tool approval safety floor: the versioned Kalio inspector catalog applies deny/manual restrictions before allow/bypass/Jev and human-timeout delegation. Catalog descriptions explain the hazard; no match never grants execution. Host KALIO_INSTALL_PROFILE identifies dev/qa/prod separately from NODE_ENV. Settings persist independently editable jevApprovalThreshold (DEV/QA) and jevProductionApprovalThreshold (production minimum, default .95); production targets and unknown host identity use the greater of these thresholds. The operator-selected QA values are .80/.95. Production hints in persisted goals or operation arguments can only raise scrutiny, never downgrade it. External targets/deploys remain restricted even from local DEV. These controls are not OS filesystem/network isolation.

Windows terminal transport: native executables receive literal argv without an outer shell. Batch .cmd/.bat and legacy bare package-manager shims retain shell transport; no ENOENT shell fallback is permitted. A shared pure transport policy drives spawn, audit, execution descriptors and Jev host metadata. Literal transport does not make an invoked interpreter safe. Production-target hints match whole prod/production words, not filenames beginning with producer.
Approval evidence axis: complete parameters and assigned scope are evaluated separately from harmful effects. A proposed read must not need successful output before it can run; all remaining risk axes, configured thresholds and hard controls remain mandatory.

Codex launch selection distinguishes an unchecked model catalog from a successfully checked catalog that excludes the model. Unknown catalogs show 'Models not checked yet' (or the existing probe error), while selection remains blocked until the existing model admission succeeds. This is a display correction, not an availability or authorization bypass.
Devin ACP continuation budgets count the rendered assistant text. Over-budget history may shorten earlier fs_read text previews while preserving their path, digest, line count and call linkage, the five latest tool results, and the full persisted evidence.

Contextual tool approval sends Jev the current operation, host environment and project scope, up to three recent user inputs and the bound delegated objective (2,000-character excerpts), up to five recent tool names and statuses from the current session, and tool names from prior denials. Prior tool arguments and results stay local. Freshness and production targeting still use the host-owned snapshot.

Reusing an architecture branch within the same run and role preserves its existing project execution paths if reconstructed context omits both. Explicit paths and the normal scope checks retain their existing behavior.

## Remote supervision boundary (2026-11-08)

The Android companion is a projection of paired Kalio instances with a narrowly authorized existing-request approval channel and, since 2026-12-12, a bounded chat-creation channel (new chat in chat or workflow mode, follow-up message; 8 KiB prompt, per-device rate limits, ids validated against the host's current options, normal pipeline and HITL). Desktop/backend durable snapshots and settlement remain authoritative; a relay receipt is not approval success. Device capabilities are instance-scoped, public transport is TLS, stale/offline/replayed decisions fail closed, and native approval families keep their own authorities. No conversation editing, direct tool execution, bulk/always-allow policies or generic remote shell is exposed. See [remote supervision MVP](docs/spec/remote-supervision-mvp.md) and [local speech candidates](docs/spec/local-tts-options.md) for scope and verification limits.

Remote session-detail snapshots and approval results are confined to the requesting paired device and excluded from relay replay history. The host keeps every relay frame under 1 MiB: long chats are shortened for Remote and approvals with oversized arguments are decided only in Kalio.

The Remote client presents readable approval arguments and existing tool results, with an edge-to-edge conversation and step list on narrow screens. Forgetting an instance removes the local device pairing after durable device storage confirms the update.
On reconnect, the relay hydrates devices from a fresh host overview and keeps overview snapshots out of event replay. Each authenticated device has at most one active session watch. Replaced watch replies are discarded, and correlated relay rejections clear the matching pending decision without indicating settlement.

## Who may use the API (2026-12-26)
- Kalio has no login. REST and Socket.IO accept only requests addressed to this computer or a configured host, and writes and sockets only from Kalio's own page or a configured origin. One rule for both: `docs/spec/request-origin-policy.md`. `CORS_ORIGIN=*` is not honoured.
- Files served from a workspace always open in an isolated origin.
- JavaScript written by a model for RA-Apps runs in QuickJS/WebAssembly with JSON copies only, never in `node:vm`: `docs/spec/raapp-script-sandbox.md`.
- A Telegram bot obeys one private chat, linked with a one-time code shown in Settings: `docs/spec/telegram-linking.md`.

## macOS source installation

The macOS source installer builds the existing Node.js runtime and exposes
start, stop, status, open and update through a local kalio CLI. Installation
keeps source and user data in separate directories. Updates follow the tracked
Git branch and preserve the credential encryption key and database. See
[macOS installation](docs/macos-installation.md).

## Release integration boundaries (2026-11-22)

Managed source stacks record the listener PID only after readiness confirms a
process launched by this invocation or its verified descendant. Status never
adopts a process found on a saved port. Stop/restart validates both recorded
listeners before terminating either; mismatched or unknown ownership fails
closed and preserves state for inspection. Unix source stacks require `lsof`.

After Stop, a late Jev checkpoint may remain in immutable event history, but
`createRun` returns the recorded cancelled run rather than an obsolete running
object. Accepted-goal activation remains disabled until trusted adapter,
durable visit, worker-attempt and terminal callbacks are composed and proven.
Owner decision (2026-11-29): ship 1.1.0 with activation disabled; the goal loop
is planned for 1.2. The four missing host callbacks are `goalProtocol`,
`persistGoalVisit`, `openGoalWorkerAttempt` and `commitGoalTerminal`. Public
`createRun` refuses an accepted goal with `CONTRACT_VIOLATION` and a readable
disabled-activation message, before starting a worker or producing execution
evidence. The positive worker integration test remains explicitly pending.

Native ChatGPT image generation rejects execution profiles that inherit MCP
servers before opening a provider connection. Image generation must not gain
the profile's unrelated MCP capabilities.

The 1.1.0 release workflow builds Windows/Linux artifacts and separately builds
and smoke-tests the macOS source runtime. macOS remains an experimental source
distribution, without a native DMG or notarization claim.
