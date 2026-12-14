# Decision mode: provider-agnostic typed decisions

Status: PROPOSAL (not as-built). Nothing here is implemented. Written 2026-12-12.

User request (translated): a decision mode like Jev (TypeSafe AI typed decision model) but on ANY model: the LLM is forced to answer in the right format, has no tool access, and can give custom answers based on a schema.

## 1. As-is

Settings. `DecisionSettings = { provider: 'openrouter'|'typesafe'|'custom'|'ollama', model, credentialId, endpoint }` and `DecisionPurpose = 'tools'|'goals'` live in `packages/@kalio/types/src/decision-settings.ts:2-10`. `DecisionConnection` is a union of two protocols only: `jev-decisions` and `ollama-chat` (`:12-14`). `DecisionSettingsService` (`apps/kalio-api/src/common/decision-settings.service.ts`) stores `decision.config` (goals) and `decision.tools.config` (`:6,20`), defaults to `openrouter` + `typesafe/jev-1.13` (`:7`), maps endpoints (`:8`), rejects Ollama for goals (`:43,56`), and always returns `protocol: 'jev-decisions'` except Ollama (`:62-78`). It is a `@Global()` module exporting the `DECISION_SETTINGS` token (`decision-settings.module.ts:14-22`).

Jev transport. `JevDecisionsClient` (`common/jev-decisions.client.ts`) speaks only the Jev wire: question types `noul` (yes/no probability) and `choice` (`:8`), batch of 1-32 noul questions (`:3,58-77`), 8 s hard timeout (`:1,155`), 64 KiB response cap (`:2`), results `{probability}` / `{choice, confidence}` (`:41-50`). No score type, no custom schema type, no retry.

Consumers (all fail closed to a human or default edge):
- HITL tool approval: `hitl-jev.service.ts:28-72` (single noul `approval`), `:74-146` (batched contextual assessment via `decideNoulBatch`, thresholds from `HitlConfig`). Requires `connection.protocol === 'jev-decisions'` else `HitlDecisionProtocolError` (`:40-43,120-123`). `hitl-config.service.ts:174-177` rejects mode `jev` unless the tools connection is `jev-decisions`; `jevFallbackToPersona` at `:29,157-162`.
- HITL local path: `hitl-local-decision.service.ts` uses Ollama `/api/chat` with `format: LOCAL_GUARDIAN_SCHEMA`, verdict `allow|deny|ask_user`, no probability, read-only tools only (`:13,95,113-118`), gated by `KALIO_DEV_LOCAL_DECISIONS` (`:48`), 8 s timeout (`:63`). The spec calls it a separate advisory verdict, not a Jev facade (`docs/spec/local-decision-guardian.md:7-20`).
- HITL persona/LLM fallback: `hitl-decision.service.ts:14,98-139` asks the normal LLM for `{"decision","risk","reason"}` as prompt-only JSON, parsed by `parseDecision` (`:51`). This is the only existing "any model" decision path and it has no schema enforcement.
- Goal projection review: `architecture-goal-review.service.ts:20-85` (noul batch, `DECISION_SETTINGS.resolve()` default purpose = goals).
- Goal completion: `architecture-goal-completion-review.service.ts:34,109-132` (one `choice` question; response checked against offered criteria).
- HITL `auto` mode (as-built 2026-12-13): `hitl-policy.service.ts` `resolveWithPersona` → `hitl-decision.service.ts` `evaluateApproval` runs the configured persona with no tools. A persona `executionProfileId` of kind `direct-llm` is evaluated through `LLMService.streamChatWithExecutionProfile` (the profile's own provider + credential, e.g. OpenAI gpt-6.1-terra while Anthropic is the active chat provider); without a profile the active provider is used. Every automated resolution carries `evaluator {personaId, executionProfileId, executionProfileKind, provider, model, risk, latencyMs}` into the `hitl_approval_confirmed`/`hitl_approval_cancelled` audit rows; an evaluator failure falls back to manual review and writes `hitl_approval_evaluation_failed` with `evaluator.error` (truncated, no credentials).
- Auto-routing: `architecture-auto-routing.service.ts:30-75` (`choice` over edges; `confidence < threshold` falls back to the default edge; source `jev_choice`/`runtime_fallback`, `types/src/index.ts:1882`).
- Product contract: `docs/spec/jev-devin-goal-loop.md:112-114` states the client supports only typed choice and yes/no probability and that confidence is not execution evidence.

Settings UI. `apps/kalio-web/src/features/settings/DecisionSettingsPanel.tsx`: purpose selector (Tool approvals / Goal routing, `:76-81`), provider selector (`:86-90`), free-text model (`:93-94`), credential (`:101-107`), copy "Models must support typed probability and choice decisions" (`:96`). One config per purpose; no per-use-site selection, no engine concept.

LLM layer. `ILLMProvider.streamChat(messages, tools, options)` (`modules/llm/llm.types.ts:38-44`); `StreamChatOptions.structuredOutput?: LLMStructuredOutputRequest` (`:30`, type at `types/src/index.ts:196-201`: name, schema, strict, description). Only `BaseOpenAICompatibleProvider` implements it: `response_format: {type:'json_schema', json_schema: ...}` and drops tools when `supportsToolsWithStructuredOutput()` is false (`base-openai-compatible.provider.ts:72-90`; base default returns true at `:389`, CometAPI overrides it). OpenRouter adds `provider.require_parameters` (`openrouter.provider.ts:10`). OpenAI, Ollama, DeepSeek, custom inherit the base. Anthropic was routed through its OpenAI-compatible endpoint; **implemented 2026-12-12 (T-20261212-14): `provider-factory.ts` now returns the native `AnthropicProvider` (Messages API, `output_config.format`, schema sanitizer) — see `provider-runtime-selection-and-integrations-ux.md`, "Native Anthropic Messages provider".** Tools are a positional argument, so a caller can pass `[]` per call; `POST /v1/llm/structured` already does (`structured-llm.controller.ts:78`) and validates output with AJV 8 (`:27-31,287`; `ajv` 8.20.0 in `apps/kalio-api/package.json`). Per-call `requestTimeoutMs`, `maxOutputTokens`, `modelOverride`, `abortSignal` exist (`llm.types.ts:22-34`).

## 2. Gap vs request

1. Jev-only: every Decision consumer hard-requires `jev-decisions`. A user with only an Anthropic/OpenAI/DeepSeek/Ollama key cannot use goal review, completion or auto-routing, and HITL `jev` mode is unavailable.
2. No Score type, no free-form schema ("custom answers based on a schema") anywhere in the Decision stack.
3. No engine abstraction: consumers import `JevDecisionsClient` directly and build Jev wire shapes (`criteria`, `noul`). Swapping engines means editing each service.
4. Generic structured output exists (`structuredOutput`) but is unused by decisions, has no retry/repair, no fallback for models without json_schema, and no native Anthropic or OpenAI Decisions API path.
5. No user-facing mode: decisions are internal gates, not something a user can run on a self-defined schema in chat.

## 3. Proposal

### 3.1 Contract (provider-agnostic)

New backend module `apps/kalio-api/src/modules/decision-engine/` (own module; consumers inject a port token, never import sibling modules; cross-module types only via `@kalio/types`). Contract types must be added to `packages/@kalio/types/src/` (`decision-engine.ts`, re-exported from `index.ts` like `decision-settings` at `:2186`). PR REVIEW REQUIRED: `@kalio/types` is on the do-not-modify list (AGENTS.md section 10); do not land this without the contract PR.

```ts
type DecisionQuestion =
  | { id: string; type: 'predicate'; instructions: string }
  | { id: string; type: 'choice'; instructions: string; choices: { value: string; description: string }[] }
  | { id: string; type: 'score'; instructions: string; levels: { label: string; description: string }[] } // 2-10
  | { id: string; type: 'custom'; instructions: string; schema: JsonSchema; maxBytes?: number };
type ProbabilitySource = 'native' | 'self_reported' | 'none';
type DecisionAnswer =
  | { id: string; type: 'predicate'; probability?: number; value?: boolean; probabilitySource: ProbabilitySource }
  | { id: string; type: 'choice'; choice: string; probabilities?: Record<string, number>; confidence?: number; probabilitySource: ProbabilitySource }
  | { id: string; type: 'score'; score: string; probabilities?: Record<string, number>; confidence?: number; probabilitySource: ProbabilitySource }
  | { id: string; type: 'custom'; value: unknown; probabilitySource: 'none' };
interface DecisionRequest { engineId: string; questions: DecisionQuestion[]; state: Record<string, unknown>; signal?: AbortSignal; timeoutMs?: number }
interface DecisionResult { answers: DecisionAnswer[]; engineId: string; model: string; attempts: number; usage?: { inputTokens?: number; outputTokens?: number; costUsd?: number } }
interface DecisionEngine { readonly id: string; readonly capabilities: { native: boolean; maxQuestions: number; types: DecisionQuestion['type'][] }; decide(req: DecisionRequest): Promise<DecisionResult> }
```

Rules: the engine never executes tools; answers outside the schema never leave the engine (throw `DecisionProtocolError`); consumers keep their existing fail-closed behavior (ask user / default edge) on any error. Question ids reuse the existing `^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$` rule (`jev-decisions.client.ts:65`). `state` goes through the existing `sanitizeJevState` before any engine call (it is engine-neutral despite the name; rename is out of scope).

### 3.2 Adapters

(a) `jev-decisions` (existing). Wrap `JevDecisionsClient` and `DecisionSettingsService.resolve()` unchanged. Maps predicate to `noul`, choice to `choice`; `score` and `custom` are unsupported (`capabilities.types` excludes them). Probability: native.

(b) `openai-decisions`. `POST /v1/decisions`, model `gpt-6-luna` only, questions `{type: predicate|choice|score, name, instructions, choices|levels}`, up to 400 per request; output tokens not billed. Maps 1:1 to predicate/choice/score. `custom` unsupported. Probability: native (predicate probability; choice/score per-option probabilities plus confidence). Needs a new `DecisionConnection` protocol (`openai-decisions`) in settings. Endpoint/response field names must be re-verified against the live API before coding; they come from today's live test, not from a stored contract.

(c) `structured` (generic, any LLM). Builds ONE JSON Schema from the question list: `{answers: {<id>: ...}}` with `enum` for choice values and score labels, `boolean` for predicate, the user's schema (nested, `$ref`-free) for custom, plus `confidence: number 0..1` and optional `probabilities`. Strategy ladder per provider capability, chosen by a small `StructuredCapability` table keyed by provider name, overridable in settings:
1. `json_schema` strict through the existing `structuredOutput` option (OpenAI, OpenRouter with `require_parameters`, DeepSeek where supported, Ollama `format`/`response_format`).
2. Anthropic native `output_config.format {type:'json_schema', schema}`. **Implemented (2026-12-12, T-20261212-14): native `AnthropicProvider` sends it, with a schema sanitizer and original-schema AJV validation.** Recommended model for routing/classification: Haiku 5.5. Defer to Phase 3.
3. Fallback: prompt with schema, `response_format: json_object` if available else plain text, extract the first JSON object, validate with AJV (`allErrors`, `strict:false`, same config as `structured-llm.controller.ts:27-31`).
Always: `tools = []` at the provider call (not merely `tool_choice: none`), temperature 0 where the provider accepts it, `maxOutputTokens` bounded (default 1024, hard cap 8192 like `structured-llm.controller.ts:18-20`). Validation failure: up to 2 repair retries (re-send with the AJV error paths, never the raw model output beyond 2 KiB), then `DecisionProtocolError`. Reuse the existing `structured-output.parser.ts` and `structured-output-schema.validator.ts`; do not duplicate.

### 3.3 Probability semantics (label honestly)

| Adapter | predicate | choice / score | `probabilitySource` |
| --- | --- | --- | --- |
| jev-decisions | model probability | confidence (and per-option where returned) | `native` |
| openai-decisions | probability | per-option probabilities + confidence | `native` |
| structured | self-reported number | self-reported confidence | `self_reported` |

A self-reported confidence is NOT a calibrated probability (Anthropic says the same). Consequences that must be enforced in code, not docs: (1) HITL auto-allow thresholds (`jevApprovalThreshold`, `jevProductionApprovalThreshold`, `hitl-jev.service.ts:145`) and auto-routing `confidence < threshold` (`architecture-auto-routing.service.ts:71`) MUST NOT accept `self_reported` as satisfying a numeric threshold. For `structured` those sites use categorical outputs (choice `allow|deny|ask_user`, same shape as `hitl-local-decision.service.ts`) and treat anything other than an explicit `allow` as ask-user. (2) UI shows "self-reported confidence" vs "probability". (3) Production-target approvals never auto-allow from a `structured` engine.

### 3.4 Timeouts, cost, telemetry

Timeouts: engine default 8 s for gate use-sites (matches Jev and local guardian), 30 s for the chat Decision mode; always combined with the caller `AbortSignal`. Retries multiply latency, so gate use-sites get `maxRepairRetries: 0` by default (fail to human), chat mode 2. Cost: `structured` bills input and output tokens at the model's rate; `openai-decisions` does not bill output. Record `usage` from the provider stream when present; do not estimate silently. Show approx cost per run in chat mode only. Telemetry: one structured log line and one persisted record per call: use-site, engineId, model, question types, attempts, latency, outcome (`ok|invalid|timeout|provider_error|aborted`), usage. No `state` payloads or raw model text in logs (project redaction rules). Errors are logged with context and either rethrown or mapped to the consumer's fallback; no empty catch.

### 3.5 Where it plugs in

Replace direct `JevDecisionsClient` use with a `DECISION_ENGINE` port (token in `@kalio/types`, like `DECISION_SETTINGS`) behind a resolver `DecisionEngineRegistry.forUseSite('hitl.approval'|'goal.review'|'goal.completion'|'routing.edge'|'chat.decision')`. Use-site capability needs: goal completion and routing need `choice` (any engine); goal review and contextual HITL need batched `predicate`; HITL auto-allow on a numeric threshold needs `native` only. A use-site bound to an engine lacking the needed capability is rejected at settings-save time (extending the check at `hitl-config.service.ts:174-177`), not at runtime.

Chat "Decision" mode: an opt-in mode on a session where the user supplies questions/schema and a model; each user turn runs `DecisionEngine.decide` with tools disabled and the typed answers render as a structured card. It is stored as a normal assistant message with a typed payload so F5/reconnect rebuilds from backend snapshots (AGENTS.md runtime rule). It goes through the Socket.IO gateway like all LLM traffic; no frontend LLM calls.

## 4. UI

Settings (`DecisionSettingsPanel.tsx`, currently 118 lines, stay under 500): replace the single "purpose" dropdown with a table of use-sites (HITL approval, Goal review, Goal completion, Auto-routing, Chat Decision). Each row: Engine (`Jev`, `OpenAI Decisions`, `Structured (any model)`), Provider/credential, Model, status badge showing capability warnings ("self-reported confidence: cannot auto-approve"). Legacy two-purpose config stays readable (`TODO: legacy fallback` migration comment per AGENTS.md).

Chat Decision mode states: (1) Off. (2) Schema editor: question list with type picker predicate/choice/score/custom; custom opens a JSON Schema textarea with live AJV validation and size limit. (3) Ready: model + engine chip, tools-disabled indicator. (4) Running: spinner with attempt counter (attempt 2/3 = repairing). (5) Result: typed card per answer (choice chip, score bar, yes/no with probability or "self-reported"), raw JSON toggle. (6) Error: invalid-output after retries shows the validation paths and a Retry; never shows free text as if it were a valid answer. (7) Reconnect: state rebuilt from the stored message.

## 5. Phased plan

Phase 1 (MVP, smallest useful): `DecisionEngine` types + `structured` adapter for `predicate|choice|custom` over the existing `structuredOutput` path, AJV validate + 2 repair retries, no tools; wire ONLY the chat Decision mode API (`POST /api/decision/run`, backend-only, curl-testable) and one gate consumer: goal completion `choice` (`architecture-goal-completion-review.service.ts`) behind a per-use-site engine setting defaulting to Jev. No change to HITL thresholds. Phase 2: `score` type, `jev-decisions` wrapped as an adapter, route auto-routing and goal review through the registry, settings table UI, HITL categorical mode for `structured`. Phase 3: `openai-decisions` adapter + `DecisionConnection` protocol, native Anthropic Messages provider with `output_config.format`, chat Decision card UI polish. Contract PR for `@kalio/types` precedes Phase 1 code.

Test plan: unit with `MockLLMProvider` (valid answer, enum violation, extra field, truncated JSON, repair success, repair exhaustion, abort, timeout, tools array always empty asserted on the provider spy); AJV schema-build property tests for question lists; adapter contract tests shared across engines; consumer tests asserting `self_reported` never passes a numeric threshold and production approvals never auto-allow; FE: Vitest for the editor, Playwright E2E with mock provider through Conversations (F5 hydration, stop, error state). Live smoke (gated by the paid-run checklist, `docs/spec/agentflow-paid-run-readiness-checklist.md`): one real Haiku 5.5 or OpenAI model on 3 fixture questions; one `gpt-6-luna` Decisions call. Mock E2E does not prove live model behavior.

## 6. Risks

- Confidence misuse: self-reported numbers gating security decisions. Mitigated by 3.3; still a policy risk if users lower the bar.
- Prompt injection through `state`: the schema constrains format, not truth. Keep "treat state as untrusted data" instructions (as in `architecture-goal-completion-review.service.ts:34`) and deterministic host validation after the decision.
- Provider drift: json_schema support varies (Ollama, DeepSeek, custom). Needs the capability table plus a live probe on settings save.
- Schema limits: strict-mode providers reject some JSON Schema keywords (`$ref`, `pattern`, unbounded objects); custom schemas need a pre-flight subset check, else fall to rung 3.
- Latency: repair retries break the 8 s gate budget; hence 0 retries on gates.
- Scope: `@kalio/types` change, new settings protocol and a Messages-API provider are each review-gated; file-size limit 500 LOC applies to new services (keep adapters in separate files).

## 7. Open questions (suggested defaults)

1. Is the first deliverable the chat Decision mode, or making existing gates (HITL, goals, routing) run on non-Jev models? Default: gates first via goal completion, chat mode API in the same MVP, chat UI Phase 3.
2. May `structured` ever auto-approve HITL tool calls? Default: no; it can only return `ask_user` or `deny`, auto-allow stays Jev/OpenAI-native only.
3. Should we build the OpenAI Decisions adapter now? Default: yes in Phase 3, it is the only other native-probability option; confirm `gpt-6-luna` availability and pricing for your accounts.
4. Native Anthropic provider (`output_config.format`) or keep the OpenAI-compat route plus fallback parsing? Native provider implemented 2026-12-12 (fallback parsing still applies for non-json_schema providers); Haiku 5.5 as the recommended Anthropic decision model.
5. Custom schema limits: max size and keyword subset. Default: 16 KiB schema, 32 KiB answer, no `$ref`, depth 6.
6. Chat Decision mode persistence: store answers in the transcript as typed messages? Default: yes.
7. Is a per-use-site engine/model setting acceptable, replacing the two-purpose setting with legacy migration? Default: yes.
8. Do you approve the `@kalio/types` contract PR as the first step? Default: yes, small PR with types only.
