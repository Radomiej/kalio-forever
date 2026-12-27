# Provider, runtime and integration UX

Status: accepted product direction; implementation slice deployed to local stable QA and browser-verified; production migration/release pending
Last updated: 2026-10-04
Source: user walkthrough of the local stable QA UI, followed by read-only inspection.

## Goal

### Decision engines and explanations — 2026-11-03

Tool supervision presents three explicit outcomes: automatic approval, manual review and rejection. Persist the actual engine/provider/model and distinguish a model-supplied explanation from a deterministic policy reason. Never infer the approver from the worker model or invent a post-hoc model explanation. Hard deny rules take precedence; unavailable, invalid or stale model output falls back to manual review.

Native local Ollama verdicts and Jev typed probability/choice decisions are separate protocols. Ollama's JSON reason must be bounded and treated as untrusted display text; it is not execution authority. Existing Jev responses do not automatically supply the same explanation field. Adding reason-bearing Jev choices requires its own validated contract; a generated confidence number or an unrelated second model must not stand in for it. The manager's model installation/readiness is not proof of a safe auto-approval policy. Goal routing remains separate from tool supervision.

Local tool decisions retain the validated model explanation only after the current-policy and one-use decision checks succeed. The existing resolution reason labels the verified model and verdict before the model explanation. Invalid, unavailable or stale responses retain a host fallback explanation instead; they never inherit an earlier model explanation. These text annotations do not constitute structured provider/model provenance or authorize tool execution. Jev retains its existing probability/threshold explanation rather than a fabricated natural-language reason.

When a policy requests manual review, its bounded explanation accompanies the one genuine confirmation request in runtime audit `data.message` and HITL notification audit `data.policyReason`. It is request context, never a later human response or approval. Pending confirmation socket fields and rich chat/F5 provenance are unchanged; their absence must not be presented as complete supervisor provenance UI.

On small screens, Settings uses one compact section selector so navigation does not consume half the viewport. Desktop retains the sidebar. Both control the same active panel and focus trap; no duplicate settings state or mobile-only API exists.

### IDE bridge compatibility — 2026-11-03

The installed GA VS Code LSP MCP Bridge 0.5.3 retains descriptor/health protocol 3 and the required read-only tools. Kalio now admits this exact release in addition to the existing 0.4.7–0.4.x range. Other unverified releases and malformed versions remain blocked. An installed newer release must not be described as outdated merely because Kalio's compatibility list is stale. Runtime health, workspace identity and MCP capability checks remain mandatory after the version gate; version admission alone is not an end-to-end IDE test.

Make it obvious which connected service will execute a chat/run, which model is selected, what access it has, and whether it is ready. The user chooses an agent persona for role/instructions and chooses an execution provider/runtime for the conversation or run. Kalio must not silently substitute a provider or model.

## Product decisions

1. Persona describes role, system instructions, and persona-scoped capabilities. It may also recommend a default provider/runtime + model pair. On a new chat, that recommendation preselects a fuzzy-searchable provider/model picker; the user can keep it or choose a different connected pair. Without a saved default or recommendation, the provider that is active in Settings is preselected. The chosen pair is persisted to the conversation/run and visible before and during execution.
2. Devin, Codex, cloud/hosted integrations, and configured custom providers should appear as usable execution choices only when connected/configured. Devin and Codex are first-class priorities. A mock provider is for development/test use and must not appear as an ordinary production/user choice.
3. A missing credential, disconnected integration, unavailable model, or failed readiness check is an explicit blocked/error state. No silent fallback to mock, environment credentials, or another model. Environment fallback is opt-in and its source is shown.
4. Integration connection/opt-in is a persisted user choice. Backend status refresh/reconnect follows that choice after startup; the UI shows pending, success, stale, and failure states promptly.
5. Integration cards represent a provider/service connection, not one card per model. Models are nested under that connection and explored in a searchable dialog/popover with counts and capability/readiness labels.
6. Consolidate duplicated provider health/active-provider summaries into one coherent status surface. Show configured, default, active-for-this-chat, and health as distinct concepts only where each distinction is useful.
7. Separate “Development environments” (VS Code, workspaces, projects and their bridge) from “Agent runtimes” (Devin CLI, Codex App Server, Claude Code, hosted agents). Use “Integration” for connection/authentication. These are Kalio UX terms, not claims that vendors share a universal taxonomy.
8. Version labels identify the component and owner, e.g. VS Code version vs Kalio bridge version. Explain whether a version is installed/current/update-available; do not use warning color without an actionable meaning.
9. Disabled permissions explain why, what state is missing, and how to resolve it. Do not render a bare unavailable toggle as though it were a user-controlled setting.
10. Run controls provide immediate pending/success/error feedback and show the project/workspace, persona, runtime/provider, and model that will be used. The selected provider/model remains legible through completion/reconnect.
11. Provider form actions use clear visual hierarchy: primary Add/Save action, visibly secondary Cancel action, with accessible focus/disabled states.
12. Desktop (viewport width >=1024px, `lg`) uses one creation screen with persona, provider/model and prompt visible together; there is no Next/Back navigation or step indicator. Mobile/tablet compact viewports (<1024px) alone use a sequential configuration -> prompt wizard. Back/Next preserves selections and the unsent draft. This is a viewport rule, not device detection.

## Scope from the walkthrough

- Devin settings: capability switches reflect persisted state; token generation/save/fallback report outcomes without exposing the secret; recheck shows progress and result; large dynamic model catalog is collapsed and searchable.
- LLM settings: remove duplicate active/health presentation and hide mock from ordinary choices; show configured integrations/providers and explicit credential source/fallback behavior.
- Integrations: group multiple models/identities by service; clarify bridge version and permission availability; persist opt-in and refresh status on startup.
- Development environments: present VS Code and its projects/workspaces together, with per-project bridge readiness and actionable permission explanations.
- Chat/Run: let the user select persona and execution provider/model independently; use the persona's recommendation as the initial choice, persist the user's final selection, reject unavailable selections explicitly, and expose execution progress/errors.

## Compatibility and architecture constraints

- Devin model discovery reads the ACP session model selector directly in an isolated metadata-only configuration. It omits `agent.model` and never sends a prompt; CLI `models list` is not a prerequisite. Metadata retains empty MCP and default-denied native tools. Conversation configuration still requires an explicit nonblank model, and failed or stale discovery never admits a different model. Existing cache TTL, request deduplication and stale/error reporting remain in force.
- Backend remains the source of truth for persisted selection and runtime state; UI is a projection.
- Background status GETs must not overwrite a newer explicit Recheck result. Order reads and actions per integration, discard stale publishers, and abort pending reads when the panel unmounts. Polling remains a cached read; it must not introduce extra CLI discovery.
- Treat provider + model as one validated execution pair and persist a run/session snapshot. A later settings change must not rewrite the identity of an already-started run.
- A persona recommendation seeds a new conversation only. Persist the user's explicit conversation choice; if there is no valid recommended or saved choice, require selection. An invalid chosen pair blocks execution and does not fall through to another target.
- At run acceptance, persist an immutable resolved execution snapshot before dispatch. Retry/resume/reconnect use that snapshot, not current persona recommendations or provider defaults. A one-run override, if later introduced, must not mutate the conversation choice.
- Keep existing `ExecutionProfile` and persona-bound fields readable while introducing the new selection. Define a deterministic legacy migration/default and preserve old conversations; do not silently reinterpret history.
- Mock is an explicit provider selection only. The provider factory returns `MockLLMProvider` solely for `provider=mock`; placeholder `mock` values in `apiKey`/`baseUrl`/`model` must not override a named provider. When `LLM_PROVIDER` is unset, the env fallback defaults to `openai` only if a real API key is present, otherwise `mock`.
- Existing Devin ACP, Codex App Server, hosted Devin, direct LLM providers, MCP policy, credentials, HITL, and project/workspace isolation remain separate boundaries. Do not conflate an LLM API provider with an agent host/runtime.
- Never expose local tokens/secrets in status responses, UI text, screenshots, or logs. Token generation is a credential mutation and needs explicit user action.
- “Comet” in the walkthrough is ambiguous: resolve whether this means CometAPI (an OpenAI-compatible LLM provider) or another product before exposing a named choice. Do not treat a browser/assistant product as a model provider by assumption.

## Evidence ledger

### User-reported observations

- Bridge capability switch did not visibly turn green; token generation appeared to do nothing; recheck gave delayed/unclear feedback.
- Devin model list displayed a small inline sample plus hundreds of “more” entries.
- Mock appeared in LLM settings; provider health and provider list looked duplicative.
- Cloud/Claude appeared as many cards, one per model/identity.
- VS Code/project/bridge concepts were mixed with agent integrations; version color and unavailable workspace permission were unclear.
- Selecting a persona and pressing Run sometimes appeared to do nothing or showed errors; mock worked while the user expected Devin.
- Persona should represent personality/role, with provider/model chosen in the chat/run.

These are reports from the walkthrough and are not all independently reproduced.

### Observed in local QA before implementation

- Stable QA UI `http://localhost:5288/` and API `http://127.0.0.1:3316` were available at the time of inspection.
- LLM settings showed a mock environment fallback and a second provider/health presentation; effective `/api/llm/config` at the last recorded stack check was `mock/mock`, source `env` (see QA run 24; re-check before relying on it).
- Devin card reported 773 discovered models and rendered an inline sample with `+765 more`.
- Integrations showed five Claude cards.
- Home Site showed `Waiting / Bridge not ready`; the permission control showed `Unavailable` and was disabled.
- Token UI showed `Settings`; generation was not clicked because it could rotate local credentials. Thus whether token creation fails is not proven.
- This inspection did not start a Devin run and did not prove current Devin execution readiness.

### Verified after implementation (2026-10-02)

- Rebuilt stable local QA at `http://localhost:5288/` with API at `http://127.0.0.1:3316`; persistent QA data stayed at `C:\Users\<USER>\AppData\Local\kalio-forever-qa`.
- One explicit Devin Recheck reported `Online`, `Logged in`, `ACP available`, and `773 discovered` models. The new-chat model picker dynamically included exact `swe-2`, `swe-2-high`, `swe-2-medium`, and `swe-2-max` options.
- Selecting exact `swe-2` displayed it in the composer and showed: “SWE-2 is free in Devin Desktop and CLI on Pro or higher through October 16, 2026.” This is a conditional promotion, not proof that the account is on an eligible plan.
- QA settings now separate Agent runtimes from Development environments, do not offer mock as a selectable LLM provider, and identify the QA mock environment fallback explicitly. No token was generated and no Devin run was started.
- Focused frontend tests (68), frontend typecheck/lint, backend session tests (43), backend typecheck/build, and fixed-port QA build passed. QA report: `docs/raports/qa-run-25/report.md`.

## Acceptance criteria

### Live QA additions (run 26)

- UX-12: Below 1024px, conversation selection and the conversation/creation surface are sequential, not simultaneous panes. Creation uses configuration then prompt, with Back/Next preserving all selections and draft. At >=1024px, persona, provider/model and prompt are simultaneously visible on one screen, without Next/Back or a step indicator.
- UX-13: One owner renders pending activity. Once assistant text/thinking is materialized, do not duplicate its contents in a placeholder. A historical thinking section stops animating when answer text starts and remains manually collapsible.
- UX-14: Chat lists provider-owned and Kalio MCP tool activity with explicit provenance, requested/running/waiting/completed/failed states and approval outcome. ACP completion is not automatically Kalio execution success. Timeline and sidebar must agree with durable run state after F5/reconnect.
- UX-15: Host loss/reboot cannot leave a run silently thinking forever or count an unfinished homepage build as success. Recovery must distinguish cancelled, interrupted and safe resumable work and must not replay writes without fresh confirmation.

Run 26 dispatched exact swe-2 through Devin ACP against E:/Projekty/home-site. Bridge reads and an approved App.jsx write were observed. Reboot interrupted the CSS approval/build phase; the homepage is not yet QA-complete. These facts supersede only the previous live-execution boundary, not the earlier UI-selection evidence.

| ID | Acceptance |
|---|---|
| UX-01 | Each connected execution choice identifies service, runtime/profile, model, credential source, connection/readiness and permission boundary; no silent substitution. |
| UX-02 | Persona and provider/model are independently selectable; a persona's recommended pair is preselected, the user can override it in a provider+model fuzzy finder, and the final pair is persisted with the conversation/run and survives reload/reconnect. Legacy conversations remain readable. |
| UX-02a | Persona recommendation is only a new-chat seed, and the provider active in Settings seeds a new chat only when no default, recommendation or chat choice exists; a missing/invalid explicit selection does not silently inherit a lower-priority target. Each accepted run snapshots the resolved target/model before side effects; retry/resume keeps it immutable. |
| UX-03 | Missing/unavailable provider or model blocks launch with actionable feedback; mock is absent from ordinary choices. |
| UX-04 | Integration opt-in and connection state persist; refresh/reconnect visibly reports pending, success, stale or error. |
| UX-05 | Models are grouped under one service/connection and searchable in a dialog; no unbounded inline catalog. |
| UX-06 | LLM provider state is not duplicated; default, active-for-chat, and health are clearly distinct where shown. |
| UX-07 | VS Code/project/workspace bridge is in Development environments; Devin/Codex/Claude/hosted executor connections are in Agent runtimes. |
| UX-08 | Version badges identify component, installed version, and update/readiness meaning; unavailable permissions explain cause and next action. |
| UX-09 | Run shows immediate progress and actionable errors and visibly names project, persona, provider/runtime, and model. |
| UX-10 | Add/Save and Cancel controls have accessible, unambiguous primary/secondary styling and keyboard behavior. |
| UX-11 | Focused FE/BE tests, API/web typechecks and builds pass; stable QA is rebuilt and browser-verified at 5288/3316. Devin model discovery and SWE-2 selection are browser-verified; actual task execution through Devin remains a separate gate and must use an approved project after local gates. |

## Open questions / explicit boundaries

### QA80 layout evidence — 2026-10-03

Existing QA80 screenshots were reviewed against `apps/kalio-web/src/features/chat/launch/NewChatScreen.tsx` and the parent-owned `apps/e2e/tests/qa-live-launch-wizard.spec.ts`. The source uses `hidden lg:contents` to restore both groups on desktop and `lg:hidden` for step navigation/indicators. The supplied breakpoint is `lg` = 1024px.

- Desktop: `docs/raports/qa-run-80/assets/launch-desktop-1440.png` (1440x900) shows all three fields together and no Next/Back. The provider/model field is empty in this capture; selected desktop SWE-2 is not proven by this image.
- Compact configuration: `docs/raports/qa-run-80/assets/launch-config-320.png`, `launch-config-390.png`, `launch-config-820.png` in the same assets directory show configuration and Next, with `Default` persona and `Devin CLI · swe-2`.
- Compact prompt: `docs/raports/qa-run-80/assets/launch-prompt-320.png`, `launch-prompt-390.png`, `launch-prompt-820.png` in the same assets directory show Back, an unsent QA80 draft and Run. Each compact capture is 900px high.

The parent reports PASS in 3.6s on fixed local QA `http://localhost:5288/`; this sidecar inspected the test and all seven PNGs but did not rerun it. The test asserts desktop field visibility and Next/Back absence, then compact SWE-2/header agreement, no document horizontal overflow, Run enabled, and model/draft retention through Back/Next. It reuses an empty session and never clicks Run. Persona retention after Back is not explicitly asserted; project retention, F5/reconnect, launch, and real Devin execution are outside this test. QA79 commit `8aad6e4` is prior narrow proof supplied in the handoff, not the revision of QA80's served bundle.

Verdict: CONDITIONAL for the reviewed launch-layout slice; no desktop layout discrepancy found. Exact 1023/1024/1025px transition, desktop selected-pair interaction, keyboard/touch/zoom, and served build revision remain unverified. Real Devin execution remains the parent's top-priority gate. See `docs/raports/qa-run-80/desktop-review.md`; this evidence does not close the full provider/runtime goal or establish production readiness.

- MCP approval waiting must not be cancelled by the proxy's ordinary request deadline. Transport progress is permitted only while an actual confirmation is pending; it is not approval or execution progress. Propagate cancellation end-to-end and retain normal timeout semantics outside the approval wait. Genuine Devin compatibility beyond 60 seconds remains a required acceptance gate (QA run 28).

- Resolve the intended product behind “Comet” before adding a named provider.
- Decide whether user-level default provider is separate from chat-level override; default must never override an explicit chat choice.
- Confirm which legacy persona profile/model fields remain editable during a migration period and when they can be retired.
- A healthy stable QA stack or mock E2E does not prove Devin ACP, Codex, hosted-agent, or production readiness.

## Codex file-read response contract (2026-11-27)

The App Server dynamic-tool response is a text channel. For `fs_read`, success returns raw file content, not a JSON-encoded `{ path, content, lines }` object. The Codex tool description declares this format so callers can count lines directly without probing or reading the file again to discover a serialization wrapper. Empty content is a valid success; failures preserve their error text and unsuccessful status. Other tools and image responses keep their existing serialization.

Kalio still persists the complete structured result for history/reconnect and emits one tool start/result pair per executed call. This is a provider-boundary format correction, not path-based caching or event suppression: intentional new calls against the same path remain visible and execute normally. Regression checks cover LF, CRLF, empty content, genuine repeated calls, errors/cancellation, image responses, and SQLite/live-event cardinality. Live model behavior and deployment remain separate verification boundaries.

## Related records

- `project-spec.md` — durable runtime contract and direction update.
- `docs/cto/provider-runtime-selection-and-integrations-ux.md` — CTO decision/risk brief.
- `docs/superpowers/plans/2026-10-02-provider-runtime-selection-ux.md` — implementation and proof plan.
- `docs/raports/qa-run-24/report.md` — prior stable QA / Devin SWE-2 evidence and limits.

## Current verification reconciliation — 2026-10-04

Earlier run-26/80 incomplete statements are historical, not the current HomeSite execution boundary. Real exact SWE-2 completed a manually approved HomeSite build (QA144, exitCode0); current preview was restored through one approved Kalio terminal_spawn (QA164) and the React demo passed responsive/keyboard/form checks (QA161). This does not make the fictional company/demo form a production site.

Devin queue/F5 (QA145), Stop/follow-up (QA138/141), command denial/follow-up (QA149), host reset with partial history/F5 and recovery (QA158), and historical user-only interruption display (QA163) are proven for their exact scenarios. ChatGPT/Codex queue (QA146), Stop (QA147), command denial (QA151), and post-backend-restart recovery plus warm follow-up (QA160) are likewise scenario-specific proof.

Desktop-to-compact draft retention was reproduced failing in QA154, then passed on rebuilt QA156, including 1024/1023 boundaries and selected SWE-2/draft. This supersedes the corresponding unverified QA80 transition, not all accessibility or launch-selection requirements.

QA162's unavailable processes coincided with confirmed Windows shutdown/start events, documented in QA164; it is not established as an application crash. QA uses the preserved AppData database. Credentials/settings/profile hashes were unchanged after the QA158 deployment. No autostart policy was added.

Full acceptance remains open. A bounded audited command count is not OS-wide proof against console spam. Settings token generation/opt-in/reconnect, all tool provenance/native policy boundaries, all required surfaces, complete release gates and owned runtime commits require separate evidence. Provider-neutral interruption wording is tested locally but has not yet been deployed. Consolidated scope/evidence matrix: `docs/raports/qa-run-165/report.md`.

## OpenAI Responses API transport for gpt-6.x (as-built, 2026-12-12, T-20261212-13)

`OpenAIProvider` (`apps/kalio-api/src/modules/llm/providers/openai.provider.ts`) routes to `POST {baseUrl}/responses` when `usesOpenAIResponsesApi(baseUrl, model)` is true (`openai-responses.mapping.ts`): hostname exactly `api.openai.com` AND model matches `/^gpt-6/i`. Everything else (older OpenAI models, any custom `baseUrl`, all other providers) keeps `/chat/completions`. Reason: gpt-6.x rejects function tools with reasoning on chat/completions (HTTP 400), and `reasoning_effort: "none"` is not accepted by every gpt-6 model (gpt-6.2-sol).

- Transport: `openai-responses.transport.ts` (`streamOpenAIResponses`) reuses the base class retry/timeout/abort/error mapping via `fetchStreamingResponse`, `buildHttpError`, `normalizeThrownError`, `parseStructuredOutput` (now `protected`) and `streamingEndpointPath()`.
- Request mapping: messages to `input` items (`system`/`user`/`assistant` messages, `function_call` with `call_id`, `function_call_output`); images to `input_image`; tools to `{type:'function', name, description, parameters, strict:false}` (strict is explicit because the Responses default is true and Kalio schemas are not closed); `maxOutputTokens` to `max_output_tokens`; structured output to `text.format` json_schema. Kalio tool-call ids are the Responses `call_id`.
- Stream mapping: `response.output_text.delta` to text (or structured-output buffer), `response.reasoning_summary_text.delta`/`reasoning_text.delta` to thinking chunks, `response.output_item.added/done` + `response.function_call_arguments.delta/done` to tool calls, `response.completed`/`incomplete` to usage + done, `error`/`response.failed` to `LLMProviderError` (quota/rate-limit/provider-down/LLM_ERROR). A stream that ends without a terminal event throws `LLM_PROVIDER_DOWN`.
- Privacy: `store: false` is always sent (the Responses API default is `store: true`, verified live 2026-12-13); history is replayed statelessly, so nothing depends on OpenAI-side storage.
- Not sent: `reasoning` settings (model default effort), `previous_response_id` (reasoning items are not carried across turns).
- Extending: add model prefixes to `OPENAI_RESPONSES_MODEL_PATTERN`.

## Native Anthropic Messages provider (as-built, 2026-12-12, T-20261212-14)

`provider: 'anthropic'` now resolves to `AnthropicProvider` (`modules/llm/providers/anthropic.provider.ts`), not the OpenAI-compatible base. It POSTs `{baseUrl}/messages` (default `https://api.anthropic.com/v1`) with `x-api-key` and `anthropic-version: 2023-06-01` (headers from `buildProviderCompatHeaders`, which also sends a harmless `Authorization: Bearer`; `/models` listing and the credential Test keep using it unchanged). `max_tokens` is required by the API: `maxOutputTokens` or a 32000 default. `thinking_delta` events are streamed as `thinking` chunks. **T-86 (as-built 2026-12-20):** for models that always think (`claude-fable-*`, `claude-mythos-*`, `claude-opus-5*`, `claude-sonnet-5*`) the request sends `thinking: {type: "adaptive", display: "summarized"}`; their default display is `omitted`, which streams one empty thinking delta, so a long thinking phase emitted nothing and the sub-agent idle budget (5 min, AgentFlow branches) killed the Fable 5.2 modeler with `SUBAGENT_TIMEOUT`. Measured with a direct API probe: `omitted` = 1 empty thinking delta; `summarized` = 34 thinking deltas, first text after 2 s. The idle budget still fires only when the model returns nothing. Other models get no `thinking` parameter (sending it would switch thinking on for Opus 4.7/4.8). The same models get a 128000 `max_tokens` default instead of 32000: thinking counts against `max_tokens`, and a live Fable 5.2 modeler turn spent all 32000 tokens thinking (24k chars of summary, no text, no tool call, `stop_reason: max_tokens`) before the truncation retry got through. Older models keep 32000 because some cap output at 64k; an explicit `maxOutputTokens` still wins.

Split into `anthropic-message-mapper.ts` (system lifted to top-level `system`; tool calls to `tool_use`; tool results merged into one user turn with `tool_result` blocks first; ids sanitized to `[a-zA-Z0-9_-]`; data-URL images to base64 sources; tools as `{name, description, input_schema}`), `anthropic-stream.ts` (SSE accumulator for message_start, content_block_*, message_delta stop_reason/usage, message_stop, error), and `anthropic-schema-sanitizer.ts`. Usage maps to `promptTokens = input + cache_creation + cache_read`. `cache_read` is also reported as `cachedPromptTokens` (T-56); the OpenAI Responses adapter reports `input_tokens_details.cached_tokens` the same way. `cachedPromptTokens` is an optional, additive field on `LLMStreamChunk.usage` (`@kalio/types`), carried through the runtime `usage` chunk into the `llm_response` and `llm.turn.completed` audit entries; it is the cache-hit share already counted in `promptTokens`, so consumers that ignore it keep their old totals.

**Prompt caching per provider (T-65, as-built 2026-12-18).** Anthropic caches only marked prefixes: the request now sends the system prompt as one text block with `cache_control: {type: "ephemeral"}` (covers tool definitions + system) and a top-level `cache_control: {type: "ephemeral"}` (automatic breakpoint at the end of the growing conversation), both 5-minute TTL. Before T-65 Kalio sent no marker, and the Anthropic bill for 2026-12-01..18 shows every input line as `input_no_cache`. OpenAI caches prefixes automatically (no request change); chat/completions providers (OpenAI-compatible, OpenRouter, CometAPI) now report `prompt_tokens_details.cached_tokens` as `cachedPromptTokens`, like the Responses adapter. Known prefix breakers measured from captured request bodies: end-of-turn truncation of the finished turn's tool results (T-13), and the synthetic tool-image message being re-inserted after the newest tool row on each iteration. The first costs one partial cache miss per turn. The second was assumed to cost the same and left as it was; a measured Sol cat run (2026-12-19, T-77) showed otherwise: OpenAI reused only a request that was an exact prefix of the next one, so every request ending in the image message was never reused, and cached input stayed at the last image-free request (10 of 22 modeler calls cached only the 4K system prompt, 54% cached overall). **As-built T-77/D-79:** each image message is anchored right after the tool results that returned it and never moves; the superseded `blender_render` elision (T-59/T-65), another rewrite of older items, was removed. Only compaction rewrites history. Diagnosis: `KALIO_LLM_PREFIX_DEBUG=true` logs per-part hashes of each Responses request (no contents). Transient statuses (408/429/5xx/529) retry up to 3 attempts; per-attempt timeout and abort behave like the base provider.

**Provider request timeout is an inactivity limit (T-66, as-built 2026-12-18).** `providerRequestTimeoutMs` (Settings → LLM request timeout, default 120 s) is no longer a total deadline. `idle-timeout.ts` starts the window before `fetch` and restarts it on every response-body chunk, in both the Anthropic provider and the OpenAI-compatible base (chat/completions and Responses). A reply fails with `LLM_TIMEOUT` only when the provider sends nothing for that long, so long-thinking turns that keep streaming events (Anthropic `ping`, reasoning deltas) are not cut off. Before this, the 120 s total limit cut a Claude Fable 5.2 sign-off turn off twice in harness run R12. Retry, user abort and error mapping are unchanged.

Structured output sends `output_config: { format: { type: 'json_schema', schema } }` with a sanitized copy of the caller's schema. The sanitizer removes `minimum/maximum/exclusiveMinimum/exclusiveMaximum/multipleOf`, `minLength/maxLength/pattern`, `maxItems`, `minItems > 1`, `uniqueItems`, unsupported `format` values and unsupported combinators (`patternProperties`, `if/then/else`, `not`, ...), appends the dropped constraints to the node `description`, converts `oneOf` to `anyOf`, and forces `additionalProperties: false` on every object. `$ref`/`$defs`, `enum`, `const`, `default` values pass through. Recursive schemas are not rewritten (the API rejects them). The response is validated with `parseStructuredOutputResponse` against the ORIGINAL schema, so dropped bounds are still enforced client-side. Any `stop_reason` other than `end_turn`/`stop_sequence` (`max_tokens`, `refusal`) throws `LLM_BAD_STRUCTURED_OUTPUT`, the same code existing callers already retry on.

Verification boundary: unit tests (sanitizer, mapper, SSE fixtures, factory, truncation) plus a live smoke against `claude-haiku-5-5` (tool_use streaming, tool-result round trip, structured output with number min/max, forced truncation). Not exercised live: images, thinking-enabled models, AgentFlow end to end through the Kalio UI.

## LLM provider settings: server truth and activation clarity (as-built, 2026-12-12, T-20261212-16)

Source: `docs/QA/settings-ux-review-2026-12-12.md`. FE-only slice; no backend contract changed.

- **Server truth.** `LLMPanel.InUseStatus.tsx` renders `In use now: <provider> · <model> · saved provider | server environment` from `GET /api/llm/config` (`provider`, `model`, `source: db|env`), re-fetched after every activation/removal. A saved credential is marked `In use` only when the effective config matches it. If a credential is selected (`GET /credentials/active`) but the effective config has `source=env` or another provider, the card shows `Selected but not in use` (red) and a banner `provider-not-in-use-banner` appears. The banner states the observed mismatch; it does not claim a cause (the API does not say why). Badge text `active` is now `In use`.
- **Activation.** Inactive or not-in-use cards have an explicit `Use this provider` button; the round header control remains the first button in the card and keeps `provider-activate-<id>`. The server default row has `Use server default`.
- **Add form.** Primary `Save and use` (`add-provider-submit-use`, also Enter) saves then activates; secondary `Save only` keeps the legacy `add-provider-submit` and never changes the active provider. Cancel is a neutral ghost button.
- **Server default row** (`provider-row-env`): label `Server default (from environment)`, helper `Used when none of your own providers is selected`, badge `In use` or `Available`. Known limitation: the env provider identity is only known after `/llm/config` reported `source=env` in this session (no endpoint exposes it while a saved provider is in use), so after a page load with a saved provider already in use the row stays hidden until then; it is also never shown for the test-only `mock` provider.
- **Connection check card removed.** Per-card chip `provider-test-chip-<id>` shows `Not tested` / `Verified HH:MM · N models` / `Test failed` from the card's own Test Connection result (FE state only, not persisted).
- **Model picker (Runtime Settings).** Ids matching image/tts/transcribe/whisper/realtime/audio/embedding/moderation/search-api/live/healthcare (`llm-model-filter.ts`) are hidden by default; `Show all models` (`model-show-all`) reveals them; the current model is always kept; API order (newest first) is preserved; type-to-filter is the existing combobox filter. `Models from: <provider>` (`model-source-provider`) reflects the effective provider. (Finding 2 resolved in T-20261212-19, see the follow-up section below.)
- **Talk picker.** `ExecutionProfileCombobox` additionally lists saved API credentials (`GET /api/credentials`) as `<provider> · <model>` options with an `API provider` badge (`api-provider-badge`); selecting one resolves a direct-llm profile through the existing `POST /api/runtime/profiles/direct/resolve`. Credentials that already have a matching direct profile are not duplicated.
- Not done here (see follow-up below for what shipped later): merged add/test/model flow, Runtime tab read-only provider, persisted test results, moving Connected agents out of the providers section.

## LLM provider settings: fluent follow-up (as-built, 2026-12-12, T-20261212-19)

Backend (`apps/kalio-api/src/modules/llm`) and FE (`apps/kalio-web/src/features/settings`).

- **Env default endpoint.** `GET /api/llm/env-default` -> `{provider, model, baseUrl, available}` from `LLMService.getEnvDefault()`; independent of the effective provider, never contains the key. `available` = the server could use it if selected (model set and key present or local provider; `mock` is always available). The FE loads it with the rest of the panel, so after F5 the `Server default (from environment)` row (`provider-row-env`) is visible even while a saved provider is in use: badge `In use` (`provider-badge-in-use-env`) when `/llm/config` says `source=env`, else `Available` (`provider-badge-available-env`). Hidden when `available=false`. For the test-only `mock` provider there is never a row; while it is effective the non-selectable notice `provider-env-mock` asks the user to add or choose a provider, and it is hidden once a saved provider is in use. Older servers (404) fall back to the previous session-based inference.
- **Active models are provider-scoped.** `GET /api/llm/active/models` now returns `{models, provider, source}` for the effective provider (same resolution as `/llm/config`). Root cause of the QA finding: the backend already listed the effective provider's models; the Runtime tab described the SELECTED credential (Anthropic) while the server was running the env provider (OpenAI), so label and list disagreed. Fixes: (1) the FE labels the list with the `provider` the backend returned (`model-source-provider`); (2) when a credential is selected but not in use (`isSelectionNotInUse`), `buildActiveRuntimeConfig` describes the effective config instead of the selected credential, so provider, model and list agree; the `Selected but not in use` banner still explains the mismatch. Regression tests: `llm.service.spec.ts` (provider scoping), `LLMPanel.test.tsx`, `llm-panel.utils.test.ts`.
- **Test exercises the real agent path.** `ProviderAgentCheckService` (`provider-agent-check.service.ts`) runs: `/models` with the real auth headers (`keyValid`, `modelAvailable`; a 404/405/501 `/models` is `skipped` for gateways without it), then ONE streamed chat request carrying a dummy tool `kalio_check_tool` through `LLMService.streamChatWithConfig` (the same provider class used at runtime: Responses API for gpt-6.x, native Messages for Anthropic) with `maxOutputTokens=1024` (reasoning models spend output budget before the tool call) (`chat`, `toolCalling`; tool calling passes only if the model actually returned the tool call). Provider error text is returned per failing item; later items are `skipped`. Response: `{ok, latencyMs, modelCount?, error?, checks:{keyValid,modelAvailable,chat,toolCalling}}` with each item `{ok, skipped?, error?}`. Endpoints: `POST /api/credentials/test` (draft, key in body; same `{ok,latencyMs,error}` fields as before plus `checks`) and `POST /api/credentials/:id/test-agent` (saved credential; replaces the FE use of `POST /credentials/:id/test`, which remains for compatibility). Response types are local to the API/FE because `@kalio/types` is contract-protected.
- **Checklist UI.** `ProviderCheckList` renders four lines (`API key valid`, `Model available`, `Chat request`, `Tool calling`) with `data-status=ok|failed|skipped`: in the add form (`add-provider-check-<key>`) and on cards (`provider-check-<id>-<key>`); the card chip `provider-test-chip-<id>` reuses the result (`Verified HH:MM · N models` only when everything passed).
- **Per-card model edit.** Every card (in use or not) shows `ProviderModelEditor`: `ModelCombobox` fed by `GET /api/credentials/:id/models` with the chat-model filter and `Show all models`; `Save model` calls the existing `PATCH /api/credentials/:id/model`. The save is optimistic with rollback and toast; if the card is the one in use the effective config is re-fetched. The old `provider-edit-<id>` link on cards is removed (the server-default row keeps `provider-edit-env` -> Runtime tab).
- **Fluency.** Skeletons (`provider-list-skeleton`, `provider-in-use-skeleton`) replace the loading text; activation (`handleActivate`, `handleUseEnvFallback`) is optimistic (card shows `In use` immediately) with rollback and an error toast; success/error toasts (`llm-panel-toast`, 3s) on activate, add and model save; the API key field is focused when the add form opens; Escape closes the form.
- **Not done:** Runtime tab still has its own editable `Active Model` combobox (read-only provider+model with a link to LLM settings was not a small change: it affects env-backed runtimes and several tests); merged add/test/model flow; persisted test results.
- **Verification boundary:** Vitest (api + web), tsc, eslint, vite build, live smoke of the check service against `claude-haiku-5-5` (Anthropic) and `gpt-6-luna` (OpenAI Responses). Not exercised: Playwright against a real non-mock env provider (the E2E stack env provider is mock), the QA stack UI.
