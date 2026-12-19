# Tool image vision (T-11b) — state model

> **2026-12-19 (T-77, D-79):** placement and cap changed: each tool-result block that returned images gets its own synthetic message right after it, and it is never moved while the turn lasts (pure append); the cap is 8 images per turn (`limit of 8 images`); "Not shown now" lines go in a separate trailing text message. Rows below that say "one message", "≤2" or "newest 2" describe rev 5.
>
> **2026-12-18 (T-42):** the budget in §10.2, §12.3, §12.5 and the L1/L2 rows of §13 is superseded by `docs/spec/tool-image-context-budget.md` (measured image tokens, recompaction with an image reserve, downscaling, and a no-re-request note for budget drops). L1's "this did not bite" was disproved by a judge turn whose compacted history left < 6 600 tokens of slack.

Status: IMPLEMENTED rev 5 2026-12-13 (§12–§14, user decision D-21; judge round 2: ACCEPT with 8 notes, all folded in, §14). Rev 3 ACCEPTED and IMPLEMENTED earlier (§9–§11); §12–§14 supersede §2.2 selection and the trailing-run guard. Date: 2026-12-13. Follows slice 1 `docs/spec/tool-image-references.md` (T-08, commit 1e10107f).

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
   **As-built T-77 (2026-12-19):** the message is not appended at the end of each request any more. It sits right after the tool-result block of the newest attached image, so requests that only add non-image tool calls keep the previous request as an exact prefix (OpenAI and Anthropic prompt caches match prefixes). The rejection note uses the same position.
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

## 12. Revision 4: images persist for the whole turn (D-21)

### 12.1 Evidence (T-11 retest 4, 2026-12-13, build 2f50dcb1)

- API log: `Attached 1 tool image(s) to the model request (session arch-…-frontend_2, turn rSskx…): ["images/design/mockup.png"]`. It appears exactly once for the frontend.
- Frontend iterations:
  1. `vfs_list`, `vfs_read`;
  2. `image_view`;
  3. `vfs_write index.html`, the only request with pixels;
  4. `vfs_write styles.css`;
  5. final message.
- The final message says: "image_view … returned the image as omitted binary data, and I can't see its contents". Iterations 4–5 saw only the `[inline binary omitted; path=…]` marker.
- Cause: the §2.2 rule "trailing run only". The next assistant message ends the image's life, so a slot that views an image and then writes several files loses sight after one call. In plain chat the answer came right after `image_view`, which is why the plain-chat check passed.

### 12.2 Design (replaces §2.2 selection; the protocol guard is kept)

1. **Protocol guard, unchanged.** Images are appended only when the raw history ends with a **complete** tool run of the current turn: the last assistant row has toolCalls, `turnId` matches, and every call has a row. The synthetic user message then follows tool results, an ordering already proven for Anthropic, Responses and OpenAI-compatible. If the history ends with anything else (a user message, a partial run), nothing is added, as today.
2. **Selection: the whole current turn.**
   - Rows: every `tool_result` row answering a native image tool call (`image_generate`, `image_edit`, `image_view`) of **any** assistant row with `turnId === request.turnId`.
   - Each row must be a success image result (`output_type` image, same VFS), and its call must still be present in the prepared, compacted history.
   - Duplicate paths keep the newest only. Take the newest `MAX_TOOL_IMAGES = 2`.
3. **Every iteration re-decides.** The budget fit (`floor(budget / 3300)`, newest first), the rejection memory, the `off` setting and the retry stay per request, as today. A rejected model gets the note every iteration, as today.
4. **Label instead of a marker change** (D-21 "+ marker"):
   - The shared marker `[inline binary omitted; path=…]` stays. It is also the truthful text for older turns, legacy rows and images that do not fit, and the T-08 spec relies on it.
   - The current-turn label becomes: `[Kalio tool output, not a user message] Pixels of images returned by tools in this turn: <tool> (call "<id>"): "<path>" …. Tool results above show these as "[inline binary omitted; …]"; the attached images below are those files. Use them to continue the task.`
   - So the model, in every iteration of the turn, sees both the pixels and the link to the marker text.
5. **Cost:** at most 2 × 3,300 reserved tokens per iteration, only in turns that viewed or generated an image, and only while they fit. The info log `Attached …` fires per iteration (observability, D-20).

### 12.3 Edge cases (new or changed)

| # | Case | Expected | Test |
|---|---|---|---|
| W1 | `image_view` at iteration 2, then 2 `vfs_write` iterations | the image is attached at iterations 3, 4 and 5 | service spec (rows shaped like retest 4) |
| W2 | the same path viewed twice in the turn | 1 image (newest call) | service spec |
| W3 | 3 image results in the turn | newest 2 | existing max test adapted |
| W4 | image in an earlier turn | not attached | existing V-tests kept |
| W5 | history ends with a user message (in-turn approval) | nothing attached | service spec |
| W6 | trailing run incomplete | nothing attached (guard) | existing test kept |
| W7 | image row compacted away | skipped | existing test kept |
| W8 | budget fits 1 of 2 | newest kept, one warn `Dropped` | existing fit and log tests |
| W9 | provider rejected earlier in the turn | note only, every iteration | existing memory test |
| W10 | label text names the marker | label contains `inline binary omitted` and the path | service spec |
| W11 | the runtime calls `prepare` every iteration | integration: 2 iterations after `image_view` both carry the image part | runtime spec (fake source captures both requests) |

### 12.4 Proof

- Unit and runtime specs above, red without the change.
- Live: one more Accessibility Sprint (1 image). The `Attached` line must appear for every frontend iteration after `image_view`, and ≥ 3 of 5 "Mockup observations" must match the PNG and be absent from the notes.

## 13. Revision 5: judge round 1 on rev 4 (REVISE, 10 gaps)

| Gap | Verdict | Resolution |
|---|---|---|
| L1 budget after compaction | valid, partly accepted | Compaction stays unaware of images (a cross-module change to the history budget is out of scope). Mitigation: L2 tells the model why an image is missing and what to do. The frontend in retest 3/4 used ~9.9k of 32k, so this did not bite. Residual recorded. **Superseded 2026-12-18 (T-42): disproved live; see `tool-image-context-budget.md`.** |
| L2 silent "not attached" | **valid → fixed** | When the turn has eligible images that are **not** attached (budget, cap of 2, hydration failure), the synthetic message adds the line `Not shown now: "<path>" (<reason>). Call image_view again if you need it.` with reason `context budget`, `limit of 2 images` or `file unavailable`. The warn log keeps its current wording. A compacted-away call (W7) is not eligible: the model no longer sees that call either, so there is nothing to explain. |
| L3 guard contradicts "every iteration" | **valid → guard narrowed** | Skip only when the last assistant row with toolCalls has a call without a result row (an incomplete run, W6). A history ending with a user message (approval, follow-up, repair re-ask) **gets** the images. Consecutive user messages are valid on all three providers (Anthropic merges same-role turns; the ordering spec already merges text+image after tool results). The structured-output repair is appended after the synthetic message (`[...attemptMessages, repair]`), so its order is defined. |
| L4 call-id collisions / parent rows | **valid → fixed** | Walk rows in order and pair each `tool_result` with the **nearest preceding assistant row** that has that call id. Only rows whose `sessionId === ctx.sessionId` and `turnId === ctx.turnId` count, so parent rows of sub-agents are excluded. `vfs_session_id` becomes **required and equal** (every row since T-08 carries it); otherwise skip. Tests for both. |
| L5 path / overwrite / hydration | valid → partly fixed | Paths are normalized (`./` stripped) for dedupe, and the newest successful call per path wins. Hydration goes **newest first over all candidates** until `fit` parts are attached, so a failure falls back to the next older image. Overwrite mid-turn (pixels newer than the call): residual, accepted. Hydration reads the current file. |
| L6 turn boundaries | verified | HITL resume runs with the original `approved.turnId` (`chat-resumed-worker.ts:98-116`). Child continuation uses `child.parentTurnId` (`child-execution-continuation.service.ts:94-105`). Rows with a null turnId are never selected. |
| L7 rejection amplified | accepted residual | The memory stays per `provider\|profile\|model`. Retry happens only on the strict image classifier before any chunk or execution, at any iteration. A per-path memory is deferred. Test: rejection at iteration ≥2 retries once without images. |
| L8 prompt caching | verified not applicable | No `cache_control` breakpoints exist in `modules/llm` (grep). The synthetic message is the last element, so the cacheable prefix of the rest of the request is unchanged. VFS read + base64 per iteration is accepted (≤ 2 files). |
| L9 two-image mapping | **valid → fixed** | Content becomes `[label, caption₁, image₁, caption₂, image₂]`. Each caption reads `Image <n>: <tool> (call "<id>"): "<path>"`. The label lists only attached parts and says: "Tool results for these calls show the marker `[inline binary omitted; path=…]`; the images below are those files." |
| L10 tests/proof | **valid → added** | Tests: exactly one synthetic message per request and nothing persisted after several iterations (runtime spec); retry at iteration ≥ 2; newest result for a path is an error wrapper → the older success is kept. Log line adds `iteration <n>` (the runtime passes it). Live proof adds two checks: the final message makes **no** "omitted / can't see" claim, and `styles.css` reflects ≥ 1 mockup-only detail. |

## 14. Revision 5 as-built (judge round 2: ACCEPT with 8 notes)

| Note | Resolution in code | Test |
|---|---|---|
| 1 retry loop when zero images fit | `Call image_view again` only for `limit of 2 images`, or for `context budget` when ≥ 1 image is attached. With zero attached, the line says `Pixels are unavailable in this context; work from the text in tool results.` `file unavailable` gives no advice. With zero attached, exactly one text-only synthetic message is sent and there is no fallback. | `sends exactly one text-only message …` (2 cases), `falls back to the next older image …` |
| 2 guard tests, provider order | W5 inverted (a history ending with an in-turn user message gets images). Order specs on Anthropic, Responses and OpenAI-compatible with a trailing user follow-up and with a structured-output repair after the images. | `attaches images when the history ends with an in-turn user message`, `tool-image-message-order.spec.ts` (9) |
| 3 incomplete-run check scoped | The guard looks at the last assistant row of **this session and turn** with toolCalls, and counts only results paired to **that** row (nearest-preceding pairing). | `incomplete later run whose call id collides …` |
| 4 placement after a user message | `plan.insertAt` puts the synthetic message (and the plain-retry note) before trailing real user messages, so a user correction stays last. | `places the images before a trailing real user message …` |
| 5 trailing assistant row | Skipped: if this session's last raw row is an assistant row, nothing is added. | `a history ending with an assistant row` |
| 6 `sessionId` scoping | Only rows with `sessionId === ctx.sessionId` (the runtime's own session; `historySessionId` rows are excluded). | `ignores parent-session rows …` (parent excluded, child selected) |
| 7 rejection vs "Not shown now" | The remembered-rejection note stands alone (no "Not shown now" lines); `off` adds nothing. | memory test asserts no `Not shown now` |
| 8 new turn after stop/follow-up | Residual, accepted with L1: the image belongs to the earlier turn; the marker remains (W4). | `image of an earlier turn (W4)` |

Code:
- `selectToolImageRefs` now returns every eligible image of the turn, oldest first. `vfs_session_id` is required and must be equal. Paths are normalized (`./` stripped) and the newest successful call per path wins.
- `prepare` caps the count at 2, hydrates newest first with fallback, and builds `[label, caption₁, image₁, caption₂, image₂]`. The label names the `[inline binary omitted; path=…]` marker.
- The log line is `(session, turn, iteration n)`. The runtime passes `iteration`.

Proof:
- `tool-image-input.service.spec.ts` (47);
- `__tests__/llm-turn-runtime.tool-images.spec.ts` (2). The new test is red on the rev 3 code. It shows the image re-attached at iterations 3 and 4 with one synthetic message per request, a plain retry at a later iteration, and nothing persisted.
- `tool-image-message-order.spec.ts` (9).
- API full: 8436 pass.
- Live retest 5: **PASS** (2026-12-13, built QA stack @338ea04b, anthropic claude-sonnet-5-5, Accessibility Sprint, 1 image).
  - The frontend ran 4 iterations: `image_view`, index.html, styles.css, final. Each iteration after `image_view` logged `Attached 1 tool image(s) … iteration 2/3/4`; no `Dropped`, retry or rejection lines.
  - Mockup observations: 5/5 match the PNG and appear in no notes.
  - The final message makes no "cannot see" claim.
  - styles.css reflects mockup-only details (pill button, cream rounded card, Name and Email side by side).
  - The DB holds no `data:image` and no persisted synthetic message. The final answer is the last card before and after F5.

