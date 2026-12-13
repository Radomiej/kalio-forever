# Tool image vision (T-11b) — state model

Status: IMPLEMENTED 2026-12-13 (as-built notes in §11); ACCEPTED rev 3 (judge round 2: ACCEPT; §9–§10 supersede §2.2, §2.7–2.8, §2.10 and any conflicting row in §3–§4). Date: 2026-12-13. Follows slice 1 `docs/spec/tool-image-references.md` (T-08, commit 1e10107f).

## 0. Route

- **Kind:** behaviour change (the model gets pixels it does not get today). Full path.
- **Layer line:** primary layer 2 (APIs/backend: LLM turn runtime). Touched layers: 1 (settings switch), 3 (one `app_settings` key), 12 (log/audit event on rejection). Root-cause layer: 2. `sanitizeToolResultContentForLLM` (`modules/chat/llm-history.utils.ts:313-337`) turns every native image result into a text marker, and nothing else attaches the image.
- **User decision D-16 (2026-12-13):** "Retry once without the image if the provider refuses, user can manually disable image support."

## 1. Facts (file:line, from read-only research)

| Fact | Evidence |
|---|---|
| No model or provider vision flag exists. The only gate is per execution-profile kind, in the web composer. `direct-llm` has no check. | `kalio-web/.../composerImages.tsx:15-25`; `claude-agent-sdk.llm-source.ts:54-56` |
| History is reloaded from the DB on every loop iteration. `request.turnId`, `promptMessageId` and `vfsSessionId` are available there. | `llm-turn-runtime.service.ts:67,95-121` |
| Compaction anchors the active turn on `lastIndexOf('user')`. A synthetic user message inside the compacted array would make the real prompt and the current tool calls droppable. | `llm-history.utils.ts:360-444` (378, 419-424) |
| Precedent: the structured-output repair message is appended after `prepareHistoryForLLM`, at stream time. | `llm-turn-runtime.service.ts:255-258` |
| Native runtimes (codex, claude-agent-sdk, devin-*) treat the latest user message as their prompt or images; Claude SDK throws on images. They already get tool pixels through MCP/dynamic tools via `readToolImage`. | `latest-prompt-images.ts:4-7`, `codex-app-server.llm-source.ts:218-226`, `devin-cli-acp.prompt.ts:32-41`, `kalio-mcp-bridge.service.ts:343` |
| The mock provider matches scenarios on the last user message text. | `mock.provider.helpers.ts:53-61` |
| Provider ordering: a user message placed after all tool messages of the last assistant tool_calls is valid in OpenAI Chat (separate user turn), Anthropic (merged after the `tool_result` blocks) and Responses (after the `function_call_output` items). | `base-openai-compatible.provider.ts:398-427`, `anthropic-message-mapper.ts:38-95`, `openai-responses.mapping.ts:33-60` |
| There is no repair of orphan tool calls. A durable HITL continuation can leave sibling calls of the same assistant message without results. | `chat-resumed-worker.ts:103-137` |
| `ImageHydratorService` resizes to ≤1568 px, caps at 5 MB and throws `ImageHydrationError`. | `image-hydrator.service.ts` |
| `llm-turn-runtime.service.ts` is 499 LOC, at the 500 LOC limit. | `wc -l` |

## 2. Target behaviour

1. **Only the direct-LLM path.** Applies when `!request.providerCompletesTurn` and `request.executionProfile?.kind` is undefined or `direct-llm`. Native runtimes are unchanged.
2. **Which images: the trailing tool run.** Take the newest assistant message with tool calls in the raw (pre-compaction) history. Attach images only if **every** one of its tool calls has a `tool_result` row (a complete run, so HITL-pending, orphaned or cancelled siblings mean no image). Among those results, take the native image tools (`image_generate`, `image_edit`, `image_view`, judged by the assistant tool call name, not the row) with status success. That is "results not yet followed by an assistant message", which is the current iteration's results. The next iteration's assistant message ends it automatically, so no positional user-message rule is needed.
3. **Budget:** newest **2** images at most. Each one is hydrated by `ImageHydratorService` (≤1568 px, ≤5 MB). Older ones keep the existing marker.
4. **Trusted source:** the path comes from the stored result's `path`. The VFS session is **the runtime's** `request.vfsSessionId ?? request.sessionId`. If the stored `vfs_session_id` differs from it, skip (no cross-session reads). Reads go through `VFSService.readBinary` (path-traversal sandbox).
5. **Placement:** one synthetic message is appended **after** `prepareHistoryForLLM`, at stream time like the repair message, so compaction never sees it: `{ role: 'user', content: [ {type:'text', text:'[Kalio tool output, not a user message] Images returned by <tool> (call <id>): <path>. Use them to continue the task.'}, ...imageParts ], syntheticToolImages: true }`. Its tokens are not in the compaction budget. The cap of 2 × resized images bounds that, and the risk is noted.
6. **Mock provider and helpers** skip messages with `syntheticToolImages` when they look for "the last user message", so mock scenarios are unchanged.
7. **Gate (D-16):**
   - `app_settings.tool_image_input`: `'auto'` (default) or `'off'`. With `'off'` nothing is attached.
   - The switch sits in Settings → LLM runtime settings (`LLMPanel.RuntimeSettings.tsx`), next to the context window, with the label "Send tool images to the model (auto, retries without images if the model refuses)".
   - **Optimistic send.** If the attempt with images fails with an **image rejection** before any chunk was processed (`chunkCount === 0`, `!lane.hasExecutions`, not aborted), Kalio retries **once** with the plain history.
   - It then remembers `provider+model` as image-rejecting **in memory**, so later iterations skip images (cleared on restart or when the model changes).
   - It logs a warning and writes an audit event `tool_image_input_rejected` with `{provider, model, errorCode, httpStatus}` and no payload.
8. **Image rejection classifier:**
   - It must be an `LLMProviderError` whose code is not `LLM_AUTH`, `LLM_QUOTA`, `LLM_RATE_LIMIT`, `LLM_PROVIDER_DOWN` or `LLM_TIMEOUT`.
   - Its message must include an HTTP 400, 415 or 422 status.
   - Its message must match `/image|vision|multimodal|image_url|input_image|content type|unsupported content/i`.
   - Anything else is rethrown unchanged, so real failures are never hidden.
9. **Hydration failure** (missing file, too large, bad mime) skips that image with a warning. The turn continues and the marker stays.
10. **File size:** the logic lives in a new `modules/chat/llm-turn-tool-images.ts` (selection, hydration, message build, classifier, rejection memory). `llm-turn-runtime.service.ts` only calls it. To stay ≤500 LOC, `structuredOutputRepairMessage` moves into `llm-turn-structured-output.utils.ts`.

## 3. States

| # | State | Trigger | Model receives | UI / log |
|---|---|---|---|---|
| V1 | Image result in a complete trailing run, setting auto, model accepts | iteration after `image_view` / `image_generate` | marker in the tool message + synthetic message with ≤2 images | none |
| V2 | Provider rejects images | 4xx image-related error, no chunks yet | retry once: marker only | warn + audit `tool_image_input_rejected`; later iterations skip images for that model |
| V3 | Provider fails for another reason (429/5xx/auth/quota/other 400) | any | error surfaces as today | as today |
| V4 | Setting off | any | marker only | none |
| V5 | Native runtime (codex / claude-agent-sdk / devin-*) | any | unchanged (MCP/dynamic tools already carry pixels) | none |
| V6 | Incomplete run (HITL pending, orphan or cancelled sibling) | durable continuation | marker only | none |
| V7 | Image already followed by an assistant message | next iteration | marker only | none |
| V8 | More than 2 images in the run | e.g. 3 × image_view | newest 2 attached, the rest marker | none |
| V9 | `vfs_session_id` ≠ runtime VFS session, or a non-native tool name | crafted or foreign row | marker only | debug log |
| V10 | Hydration failure | file deleted, >5 MB, bad mime | marker only | warn |
| V11 | Structured-output slot (workflow) with images | router/judge | images attached. A structured repair retry reuses the same attachment decision (images kept unless V2 happened) | as today |
| V12 | Stop/abort during the image attempt | user Stop | no retry (aborted) | as today |

## 4. Edge cases

| Edge | Handling | Test |
|---|---|---|
| Parallel calls: image_view plus vfs_read in one assistant message | one synthetic message after both tool messages | unit + mapper ordering |
| Same image viewed twice in the run | both count toward the cap of 2 (no dedup; cheap) | unit |
| Legacy row with inline `data:` | parse the row's `path`; hydrate from VFS like any other (bytes in the row ignored) | unit |
| Context compaction dropped the trailing tool messages | selection uses raw history, but attach only if the trailing tool messages are still present in the prepared history (check by `toolCallId`) | unit |
| Retry with structured output | the image-rejection retry and the structured repair retry are independent; each fires at most once | unit |
| `mock` provider E2E | synthetic message skipped by mock helpers | unit on helpers |
| Anthropic / OpenAI chat / Responses / Ollama (OpenAI-compatible) | mapper ordering tests with tool, tool, then synthetic user | 3 mapper tests |

## 5. Shared-module table

| Logic | Today | Owner after | Variant diff |
|---|---|---|---|
| VFS → image part | `ImageHydratorService` (user attachments) | the same service | label text |
| "last user message" lookup | `mock.provider.helpers.ts:53-61`, `latest-prompt-images.ts` (native only) | mock helper skips `syntheticToolImages` | native runtimes never see the message (gate 2.1) |
| post-compaction appended message | structured repair (`llm-turn-runtime.service.ts:255-258`) | the same "append at stream time" pattern | — |

## 6. Layer impact

| Layer | Touched | Risk |
|---|---|---|
| 1 FE | switch in LLM runtime settings | default must be auto; F5 shows the saved value |
| 2 BE | runtime + new helper | retry must not double-execute tools: retry only before any chunk is processed or any execution occurs |
| 3 Storage | `app_settings` key | missing key = auto |
| 6 Compute | resize per iteration (≤2 images) | bounded |
| 12 Logs | warn + audit event | no image bytes or prompt in the event |
| 4/8 Security | VFS session from runtime only; native tool names only | V9 test |

## 7. Diagrams

```mermaid
stateDiagram-v2
  [*] --> Select: iteration starts, history loaded
  Select --> NoImages: native runtime / setting off / model remembered as rejecting / incomplete run / no native image results
  Select --> Hydrate: complete trailing run with image results
  Hydrate --> NoImages: all hydrations failed
  Hydrate --> SendWithImages: ≤2 image parts
  SendWithImages --> Streaming: provider accepts
  SendWithImages --> Rejected: image rejection, 0 chunks
  SendWithImages --> Failed: other error
  Rejected --> SendPlain: remember model, audit, retry once
  NoImages --> SendPlain
  SendPlain --> Streaming
  Streaming --> [*]
  Failed --> [*]
```

```mermaid
sequenceDiagram
  participant RT as LLM turn runtime
  participant SM as SessionManager
  participant TI as llm-turn-tool-images
  participant VFS
  participant P as Provider
  RT->>SM: loadHistoryForLLM (raw rows + prepared history)
  RT->>TI: select(rawRows, prepared, runtime vfs, setting, memory)
  TI->>VFS: readBinary via ImageHydrator (≤2)
  TI-->>RT: synthetic message | null
  RT->>P: stream(prepared + synthetic)
  alt image rejection before any chunk
    P-->>RT: 400 image not supported
    RT->>TI: remember(provider, model) + audit
    RT->>P: stream(prepared)
  end
```

```mermaid
classDiagram
  class LlmTurnToolImages {
    +selectToolImages(rows, prepared, ctx) ToolImageRef[]
    +buildToolImageMessage(refs) ContextManagedLLMMessage
    +isImageInputRejection(error) boolean
    +rememberRejection(provider, model)
  }
  class ImageHydratorService { +hydrate(vfsSessionId, refs) }
  class LLMTurnRuntimeService
  LLMTurnRuntimeService --> LlmTurnToolImages
  LlmTurnToolImages --> ImageHydratorService
```

```mermaid
erDiagram
  APP_SETTINGS { string key "tool_image_input" string value "auto|off" }
  MESSAGE ||--o| VFS_FILE : "native image result path (runtime VFS session)"
```

```mermaid
journey
  title Frontend slot uses the mockup
  section Designer
    Generates mockup (HITL): 4: User
  section Frontend
    Calls image_view: 4: Agent
    Next request carries the image: 5: Agent
    Page follows the mockup: 4: Agent
  section Text-only model
    Provider rejects, retry without image: 3: Agent
```

## 8. Proof plan

1. Unit: selection (V1, V6–V10, cap, legacy row, compaction-dropped), classifier (V2 vs V3 cases), rejection memory, setting off, native-runtime gate, mock helper skip, 3 mapper ordering tests, runtime retry (once, no tool double execution, abort → no retry), file sizes ≤500.
2. Web: switch renders, saves, reloads.
3. Live (built QA stack, FE-first): Accessibility Sprint, where the frontend calls `image_view` and the next LLM request carries an image part (provider audit/receipt). Its answer names the mockup and describes visible content. One image max.

## 9. Revision 2 — judge round 1 findings

| # | Finding | Resolution (binding) |
|---|---|---|
| J1 | The trailing-run rule re-attaches old images | **Selection rule:** let `A` be the **last assistant row** in raw history (`loadHistory` rows, before compaction). Attach only if all hold: (a) `A.toolCalls` is non-empty; (b) `A.turnId === request.turnId`; (c) every row after `A` is a `tool_result` whose `toolCallId` belongs to `A.toolCalls` (any user row, or any other row, means no images); (d) J2 holds. A text-only final answer is then the last assistant row, so (a) fails, and a new prompt fails (b) and (c). The durable HITL continuation keeps the original `turnId`, so it works if (d) holds. Tests: text-only answer then new turn → none; HITL continuation with a complete run → images; with a missing sibling → none. `loadHistoryForLLM` additionally returns the raw rows it already loaded (no extra query). |
| J2 | Cancelled siblings undefined | Verified: cancelled, rejected and stopped calls write a `tool_result` row (`serializeToolResultContent` status `cancelled`; `chat.service.ts:109-135`). **Rule:** every call in `A.toolCalls` has a row of any status (protocol completeness); only image rows with status success (no `status`/`errorCode` wrapper) are hydrated. Test: a cancelled sibling plus a successful image_view → that image attaches. |
| J3 | Rejection memory poisoned by false positives | `LLMProviderError` has no structured status field (codes only), so the classifier parses the message. **Classifier:** code not in {AUTH, QUOTA, RATE_LIMIT, PROVIDER_DOWN, TIMEOUT}; message has HTTP 400/404/415/422; message matches `/\b(vision|multimodal|image_url|input_image|image input|images? (?:are|is) not supported|does not support images?)\b/i` (`image_generate`, `image_edit`, `image_view` and "content type" no longer match); message does **not** match `/context|token|too long|maximum length|max_tokens/i`. **Memory:** remember only when the plain retry **succeeds**; if the plain retry fails, rethrow the **original** error. Key = `provider + baseUrl + model` (from the request's attribution/config). Entries expire after 1 h and are cleared when `tool_image_input` is saved. A provider save changes the key (baseUrl/model), so no cross-module hook is needed. |
| J4 | Tokens outside compaction | Reserve `IMAGE_TOKEN_RESERVE = 1_600` per image (≥ OpenAI high-detail 1568 px; Anthropic ~ w·h/750 for the downscaled ≤1568 px long side is budgeted by the same constant, documented as an estimate). Attach `k ≤ 2` images only if `estimateTokens(prepared history) + k × 1_600 ≤ 0.8 × contextWindowSize` (the same safe ratio as compaction); otherwise reduce `k`, down to 0. Test: small window → 0 images and no request change. |
| J5 | Isolated sub-agent | **V13:** sub-agents run the same `runAgentLoop` (`subagent-runtime.service.ts:297-329`) with `vfsSessionId` = the child VFS (isolated) or the parent VFS (shared). The native `image_view` in the child reads from that same `request.vfsSessionId`, so hydration from the runtime VFS is consistent. Test: isolated child with an image_view row whose `vfs_session_id` equals the runtime VFS → attached. |
| J6 | False negatives (404/500) | 404 is accepted when the image regex matches. 500 is not (real outages must surface). Documented: a gateway that answers 500 to images keeps failing image turns until the user sets the switch to off. |
| J7 | V2 silent | Plain retry, and later iterations skipped by memory, append a text-only synthetic note: `[Kalio tool output, not a user message] This model rejected image input; the images at ["images/x.png"] were not shown to you. Do not describe their content.` Setting `off` adds no note (the marker already says the bytes are omitted). |
| J8 | Order with structured repair | Message order: prepared history, then the image message (or rejection note), then the structured repair message. The image-rejection retry and the structured repair retry are separate one-shot flags. Test: rejection then invalid structured output → both retries fire once, and the repair attempt carries the rejection note, not images. |
| J9 | Field on a shared type | `ContextManagedLLMMessage` is in `common/utils/context-managed-llm-message.util.ts`, not `@kalio/types`, so this is no contract change. Mappers build explicit request objects (`base-openai-compatible.provider.ts:398-427`, `anthropic-message-mapper.ts`, `openai-responses.mapping.ts`), so the flag never reaches the wire (pinned by a test). Never persisted (appended at stream time). Other "last user" consumers: `llm-history.utils.ts:378` (compaction, which never sees the message) and `mock.provider.helpers.ts:55` (skips it). Native `latest-prompt-images.ts` is out of path (gate 2.1). |
| J10 | `vfs_session_id` missing; label injection | Always read from the runtime VFS session. A row `vfs_session_id` that is present and different → skip. Absent (legacy) → read from the runtime session. Paths in labels are `JSON.stringify`-quoted. |
| J11 | Structure | New injectable `ToolImageInputService` (`modules/chat/tool-image-input.service.ts`) owns selection, budget, hydration (via `ImageHydratorService`), classifier, rejection memory (instance `Map` with TTL) and the setting read. The runtime calls `prepare()` once per iteration and `runWithFallback(streamModel, …)`. `structuredOutputRepairMessage` moves to a utils file so `llm-turn-runtime.service.ts` stays ≤500 LOC. |
| J12 | — | No change. |

## 10. Revision 3 — binding implementation conditions (judge round 2, ACCEPT)

1. **Retry preconditions (carried over from §2.7):** retry only when `chunkCount === 0`, `!lane.hasExecutions` and `!abortSignal.aborted`. Default `auto`; a missing `tool_image_input` key means `auto`. The audit event `tool_image_input_rejected` carries `{provider, model, errorCode}` only.
2. **Token reserve:** a flat `IMAGE_TOKEN_RESERVE = 3_300` per image (≈ 1568² / 750, the Anthropic formula; it over-reserves for OpenAI). `contextWindowSize` always resolves (`CredentialsService.getContextWindowSize`, default 32 000), so it is never unknown.
3. **"Plain retry succeeds"** = the plain stream completes without throwing. If the plain retry throws, rethrow the **original** error and log the second one at warn.
4. **Classifier fixtures** use the best-known real message shapes (OpenAI chat "Invalid content type. image_url is only supported by certain models.", Responses `input_image` unsupported, Anthropic "does not support images", Ollama/OpenAI-compatible "image input is not supported", a gateway 404 "vision not supported"), wrapped exactly as each provider's `buildHttpError` formats them (`[provider] LLM request failed: <status> <text> - <body>`). These are not recorded live captures, because no text-only model is available here. A provider whose message omits the status never triggers the retry: that fails safe and is documented with J6.
5. **The rejection note** carries `syntheticToolImages: true` and is added only when the trailing run would otherwise have attached images. Tests cover both.
6. **Legacy assistant rows without `turnId`** never get images (safe). Test.
7. **File size:** `llm-turn-runtime.service.ts` ≤ 500 LOC after the change, asserted in the proof (`wc -l`).
8. 1 h TTL kept.

## 11. As-built (2026-12-13)

- `ToolImageInputService` (`apps/kalio-api/src/modules/chat/tool-image-input.service.ts`): `selectToolImageRefs`, `isImageInputRejection`, `prepare` and `send`. Wired in `llm-turn-runtime.service.ts` (direct-LLM path only), after compaction. `loadHistoryForLLM` returns `rawMessages` for selection.
- Rejection memory key = `provider|executionProfileId|model` (in-memory, 1 h TTL; a newer `tool_image_input` save invalidates it). It is the execution-profile id rather than baseUrl: the profile pins the endpoint, so the effect is the same.
- Setting: `GET/PUT /api/credentials/settings/tool-image-input` (`{mode:'auto'|'off'}`), UI toggle "Show tool images to the model" in Settings → LLM runtime (`ToolImageInputSetting.tsx`).
- Proof: `tool-image-input.service.spec.ts` (35), `tool-image-message-order.spec.ts` (4, Anthropic, Responses and OpenAI-compatible wire order), `__tests__/llm-turn-runtime.tool-images.spec.ts` (runtime refusal → single plain retry; it fails without the wiring), plus controller, service and web toggle tests. Live proof in plain chat: PASS (the model read a code word from the pixels; with the setting off it could not).
- Observability (D-20): `prepare` logs `Attached N tool image(s) to the model request (session, turn): [paths]` at info and `Dropped N tool image(s) over the context budget …` at warn. Paths only, no bytes.

