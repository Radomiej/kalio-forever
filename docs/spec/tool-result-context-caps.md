# Tool result context caps (T-13) — fix model

Status: IMPLEMENTED 2026-12-13 (§13); ACCEPTED rev 3 (judge round 3: ACCEPT with 5 binding conditions in §12.3; §12 supersedes §11.2–§11.3 and §2). Date: 2026-12-13. Mission: bug. Primary layer: APIs & backend logic (chat history → LLM request).

## 0. Report

- In T-11 retest 2 the workflow frontend said it "read only the first ~834 chars" of `design/design-notes.md`, because the tool truncated it.
- The user approved the fix on 2026-12-13 ("Oki go", D-17).

## 1. Cause (verified in code)

1. `vfs_read` returns the whole file as `{ filePath, content }` (`modules/tool/tools/vfs-read.tool.ts:30-35`), with no offset or limit, so the model cannot page.
2. On **every** loop iteration the runtime rebuilds history from the DB (`llm-turn-runtime.service.ts:119` → `session-manager.service.ts:83-112`). Each `tool_result` row goes through `sanitizeToolResultContentForLLM` (`session-manager.service.ts:249-254`).
3. `sanitizeToolResultContentForLLM` (`llm-history.utils.ts:313-334`) does three things to the JSON:
   - it caps every string at 1,500 chars (`MAX_INLINE_STRING_CHARS`, `truncateText`, `sanitizeJsonValue`);
   - it then caps the serialized row at 4,000 chars (`MAX_TOOL_RESULT_PREVIEW_CHARS`);
   - it caps non-JSON content at 4,000 chars.

   So the call the model has just made gets a cut answer in the very next request, even when the context window has room.
4. Compaction (`compactLLMHistory`, `llm-history.utils.ts:360-444`) already protects the budget: it drops historical tool pairs first. It never drops the active turn; for that case it throws `ActiveTurnContextBudgetError`. The caps in (3) therefore duplicate a budget guard for the active turn, and they are what destroys the evidence.

**Population (QA DB, 141 tool_result rows):**

| Tool | Rows | Rows with a string > 1,500 chars |
|---|---|---|
| `vfs_read` | 24 | 20 |
| `run_subagent` | 27 | 22 |

So the parent orchestrator also gets only the first 1,500 chars of each sub-agent report.

## 2. Target behaviour

1. **Active turn: full content.** Tool results whose `turnId` equals the running turn's `turnId` are built "full" by `sanitizeToolResultContentForLLM(content, { full: true })`. In that mode:
   - inline `data:` strings and VFS image references still become the `[inline binary omitted; path=…]` marker (T-08/T-11b unchanged);
   - web-search payloads keep their summary, and AgentFlow payloads keep `summarizeAgentFlowToolResultPayload`. Both are semantic summaries by design; the AgentFlow `summary` field is kept whole;
   - there is **no** per-string 1,500 cap and **no** 4,000 row cap. Non-JSON content is passed whole.
2. **Earlier turns: unchanged caps.** Rows without `turnId`, or from another turn, keep today's strict sanitize (1,500/4,000). This is memory and context economy, and it is what "history" means to the model.
3. **Budget fallback instead of failure.** In `compactLLMHistory`, after historical removal and assistant truncation and before throwing `ActiveTurnContextBudgetError`, a new step runs:
   - shrink the **largest** active-turn `tool` message to its strict form (`sanitizeToolResultContentForLLM(content)` with no options; strict-sanitizing the full JSON gives exactly today's cap);
   - only messages whose content changes count;
   - repeat. Throw only if nothing is left to shrink. The model then sees today's `...[truncated N chars for context safety]` markers, never a silent cut.
4. **Order of sacrifice**, unchanged except for the new step 6:
   1. historical tool pairs;
   2. standalone historical tool rows;
   3. historical plain assistant messages;
   4. later user messages;
   5. assistant text truncation;
   6. **NEW:** active-turn tool results, largest first;
   7. throw.
5. **Wiring.** `loadHistoryForLLM` gains `activeTurnId?: string`, and the runtime passes `request.turnId`. `loadHistory`/`toLLMMessages` pass the flag per row. `loadPreviewHistoryForLLM` (the context meter, before a turn) passes nothing, so everything there is historical, as today.
6. **No storage change.** DB rows, audit, socket payloads and replay are unchanged. This is a read-time projection only.

Out of scope, recorded as follow-ups (not part of this fix):
- `vfs_read` paging (offset/limit);
- the next turn seeing earlier reads capped again: the model can re-read, as today.

## 3. Screens and roles

| Screen | Role | Where it gets the data |
|---|---|---|
| Talk / chat bubble (tool card) | signed-in local user | `tool:result` socket + DB row (unchanged) |
| Workflow slot child session (Conversations, Execution Graph) | user supervising workflow | same rows; slot model behaviour changes |
| Context meter (composer) | user | `loadPreviewHistoryForLLM` (unchanged: all historical) |
| The model itself | LLM (direct-LLM path, Devin ACP path) | `loadHistoryForLLM` → provider request |

## 4. States table

| State | What the user/model sees | How we get there |
|---|---|---|
| S0 default: small result (≤ caps) | same as today | any tool, content short |
| S1 active large result fits budget | model gets the full file/report; the answer reflects the whole document | `vfs_read`/`run_subagent` this turn, total ≤ safe target |
| S2 active large result, over budget, historical removable | older history dropped, full active result kept | long session plus big read |
| S3 active large result, over budget after history gone | largest active result shrunk to strict form with a `[truncated N chars…]` marker | huge file vs small window |
| S4 still over budget after every active result shrunk | `ActiveTurnContextBudgetError` (as today) | system prompt + tools alone exceed the window |
| S5 next turn | earlier results strict-capped again (today's behaviour) | new user message, new turnId |
| S6 legacy row without turnId | strict caps | old sessions |
| S7 image result in active turn | marker text (+ T-11b image parts), never base64 | `image_view` etc. |
| S8 HITL resume / approval inside the turn | same turnId → full | approval then the tool runs |
| S9 Devin ACP path | full active `fs_read`; `compactEarlierDevinReads` still trims reads older than the last 5 when over budget | devinAcp profile |
| S10 network/provider error | unchanged (retry paths unchanged) | provider 5xx |

## 5. Diagrams

### 5.1 State

```mermaid
stateDiagram-v2
  [*] --> Load: iteration starts
  Load --> Project: sorted raw rows
  Project --> Strict: other turn, no turnId, Devin ACP or bad window
  Project --> Tier: active row, newest first
  Tier --> Wide: widest tier fits remaining budget
  Tier --> Strict: no tier fits
  Wide --> Budget
  Strict --> Budget
  Budget --> Send: compaction fits
  Budget --> StrictReload: ActiveTurnContextBudgetError and wide rows exist
  StrictReload --> Send: strict history fits
  StrictReload --> Error: still over budget
  Budget --> Error: over budget with no wide rows
  Send --> [*]
  Error --> [*]: ActiveTurnContextBudgetError
```

### 5.2 Sequence

```mermaid
sequenceDiagram
  participant M as Model
  participant R as LLMTurnRuntime
  participant S as SessionManager
  participant H as llm-history utils
  participant DB as messages table
  M->>R: tool call vfs_read design-notes.md
  R->>DB: save tool_result (full JSON, turnId T)
  R->>S: loadHistoryForLLM(activeTurnId T)
  S->>DB: load rows
  S->>H: projectActiveToolResults(rows, T) then sanitize per row
  H-->>S: wide tiers for T within one budget, strict for older
  S->>H: compactLLMHistory
  alt fits
    H-->>R: history with whole notes
    R->>M: request with whole file
  else wide projection over budget
    S->>H: reload all rows strict and compact again
    H-->>R: strict history with truncation markers
    R->>M: request with truncated marker (visible to model)
  else strict also over budget
    H-->>R: throw ActiveTurnContextBudgetError
    R-->>M: turn fails (as today, visible in Talk as error)
  end
```

### 5.3 Class

```mermaid
classDiagram
  class LLMTurnRuntimeService {
    +runAgentLoop(request)
  }
  class SessionManagerService {
    +loadHistoryForLLM(sessionId, options with activeTurnId)
    -loadHistory(sessionId, options)
    -toLLMMessages(sessionId, msg, full)
  }
  class LlmHistoryUtils {
    +sanitizeToolResultContentForLLM(content, stringCap)
    +projectActiveToolResults(rows, input)
    +compactLLMHistory(messages, window, tools, devinAcp)
  }
  class ToolImageInputService {
    +prepare(ctx)
  }
  LLMTurnRuntimeService --> SessionManagerService : activeTurnId = request.turnId
  SessionManagerService --> LlmHistoryUtils : full flag per row
  LLMTurnRuntimeService --> ToolImageInputService : budget from compacted history
```

Rule owners:
- `SessionManagerService` decides full versus strict (turnId match).
- `LlmHistoryUtils` owns caps, markers and budget order.
- The runtime only passes `turnId`.

### 5.4 ER

```mermaid
erDiagram
  CHAT_SESSION ||--o{ MESSAGE : has
  MESSAGE ||--o{ TOOL_CALL : "assistant tool_calls JSON"
  TOOL_CALL ||--|| MESSAGE : "tool_result by tool_call_id"
  MESSAGE {
    string id
    string role
    string content "full tool JSON (unchanged)"
    string turn_id "drives full vs strict"
    string tool_call_id
  }
  AUDIT_LOG {
    string event "unchanged, no content"
  }
  CHAT_SESSION ||--o{ AUDIT_LOG : logs
```

No record changes. The projection is built in memory per iteration and never persisted.

### 5.5 User journey

```mermaid
journey
  title Workflow frontend reads the design notes
  section User
    Starts Accessibility Sprint: 4: User
    Watches frontend slot in Conversations: 4: User
    Final page follows all notes: 5: User
  section Frontend slot model
    Calls vfs_read on design notes: 4: Model
    Receives whole notes this turn: 5: Model
    Next turn sees capped history and re-reads if needed: 3: Model
  section Orchestrator
    Gets full run_subagent report: 5: Model
```

## 6. Extra diagrams

### 6.1 Architecture (memory / IO shape changes)

```mermaid
flowchart LR
  DB[(SQLite messages full JSON)] --> SM[SessionManager projection per iteration]
  SM -->|active turn full| HU[compactLLMHistory budget]
  SM -->|history strict 1500/4000| HU
  HU --> TI[ToolImageInputService budget]
  TI --> P[Provider request]
```

Facts found:
- The projection is rebuilt every iteration (`llm-turn-runtime.service.ts:119`).
- The DB already holds full JSON (the `vfs_read` rows in the QA DB exceed 4,000 chars).
- Memory per iteration grows by at most the active turn's raw result size. That is already loaded as `rawMessages` (T-11b), so the change adds one string copy per active row.

### 6.2 Requirement

```mermaid
requirementDiagram
  requirement full_active {
    id: R1
    text: active turn tool results reach the model uncut when within budget
    risk: high
    verifymethod: test
  }
  requirement strict_history {
    id: R2
    text: earlier turns keep 1500 and 4000 caps
    risk: medium
    verifymethod: test
  }
  requirement shrink_before_throw {
    id: R3
    text: over budget active results shrink largest first before error
    risk: high
    verifymethod: test
  }
  requirement no_binary {
    id: R4
    text: full mode still strips data and image references
    risk: high
    verifymethod: test
  }
  element history_spec {
    type: "unit test"
  }
  history_spec - verifies -> full_active
  history_spec - verifies -> strict_history
  history_spec - verifies -> shrink_before_throw
  history_spec - verifies -> no_binary
```

Facts found:
- R4 matters because `sanitizeJsonValue` is the only place that strips `data:` from tool JSON (`llm-history.utils.ts:41-66`). Full mode must reuse it with no cap, not skip it.

## 7. Edge cases

| # | Case | Expected | Covered by |
|---|---|---|---|
| E1 | `vfs_read` of a 6,000-char file this turn, 32k window | the model gets all 6,000 chars | `llm-history.utils.spec`: full mode keeps long strings; session-manager spec: activeTurnId row is full |
| E2 | same row in the next turn | strict-capped (1,500) | session-manager spec: other-turn row strict |
| E3 | row without turnId (legacy) | strict | session-manager spec |
| E4 | full mode with `data:` / serve reference | marker, no bytes | utils spec |
| E5 | web search payload in the active turn | still summarized | utils spec |
| E6 | AgentFlow payload in the active turn | still summarized; `summary` field uncapped | utils spec |
| E7 | non-JSON active content of 10k chars | whole | utils spec |
| E8 | 2 active results of 60k chars each, 32k window | largest shrunk first, then the next; no throw | compaction spec |
| E9 | active results already strict-sized and still over | throw `ActiveTurnContextBudgetError` | compaction spec (existing test kept) |
| E10 | history removal suffices | active results stay full | compaction spec |
| E11 | Devin ACP active `fs_read` | full; `compactEarlierDevinReads` semantics unchanged | existing devin compaction specs + full run |
| E12 | HITL approval user message inside the turn, then the result | same turnId → full | session-manager spec (row after approval) |
| E13 | the context meter preview | unchanged numbers (no activeTurnId) | existing context-preview specs |
| E14 | T-11b image budget | computed from the compacted history (now larger) | existing tool-image-input specs |
| E15 | sub-agent child session (`historySessionId`) | child rows carry the child's turnId, and the runtime passes the child request's turnId | runtime passes `request.turnId`; integration spec |
| E16 | parallel tool calls in one iteration | all rows carry the same turnId → all full | session-manager spec |

## 8. Layer impact

| Layer | Touched? | How it can hide or break the fix |
|---|---|---|
| Frontend | no | nothing to render; QA must read the slot model's answer, not the tool card (the card already showed full content) |
| APIs & backend logic | **yes** | wrong turnId wiring hides the fix (everything stays strict): E1/E15 tests |
| Database & storage | no | read-only projection |
| Auth & permissions | no | — |
| Caching | no | no cache of projections; rebuilt every iteration |
| Error tracking & logs | yes (indirect) | fewer `ActiveTurnContextBudgetError`; existing compaction warn log still fires |
| Availability | no | no restart, no migration |
| Rate limiting / cost | yes | bigger requests mean more input tokens per iteration; bounded by the safe target (80% of the window) |

## 9. Requirements

| Requirement | Verifying test |
|---|---|
| R1 full active result within budget | utils spec "full mode keeps long strings"; session-manager spec "active turn row is full" |
| R2 strict history | session-manager spec "other turn / legacy strict" |
| R3 shrink before throw | compaction spec E8 |
| R4 no binary in full mode | utils spec E4 |
| R5 runtime passes turnId | runtime spec (loadHistoryForLLM called with activeTurnId) |

## 10. Proof plan

- Unit tests above, first failing without the fix (stash check).
- Full API suite, tsc, lint, and a `wc -l` check (`llm-history.utils.ts` is 444 LOC; if it would pass 500, extract the compaction helpers to `llm-history.compaction.ts`).
- Live check: T-11 retest 3 (Accessibility Sprint). The frontend must not report truncated notes; its page must follow notes beyond char 1,500.

## 11. Revision 2 — judge round 1 (REVISE) and the new design

### 11.1 Gap verification (orchestrator, against code and the QA DB)

| Gap | Verdict | Evidence / resolution |
|---|---|---|
| J1 834 ≠ 1500 | **resolved: cause proven** | The retest `design/design-notes.md` is 2,334 chars (QA DB, session `arch-xL-HRDJMGEdSvtEYg…`): 2,334 − 1,500 = **834**, which is exactly the `[truncated 834 chars…]` marker the model quoted. The other runs read files of 1,871–2,406 chars, all cut. Proof adds a runtime test asserting the provider request payload holds the whole file. |
| J2 window ≤ 0 / NaN | valid | `getContextWindowSize` returns `parseInt(row.value)` (`credentials.service.ts:282-289`), which can be NaN. New rule: a non-finite or ≤ 0 window → strict caps. |
| J3 two meanings of "active" | valid, accepted as is | The projection uses turnId; compaction uses `activeStart`. Same-turn rows before an in-turn user message are dropped as historical pairs, today and after this fix. The shrink step (below) works on `body.slice(activeStart)` and does not need turnId on LLM messages. Test E12 now covers rows before and after an approval. |
| J4 history evicted before a large active row | valid → fixed by the bounded cap + step order | |
| J5 cliff + re-read livelock | valid, bounded | The cap is generous (the whole file for normal docs). A file over the cap shows the marker with the omitted count. A re-read is bounded by `maxIterations`, as today. `vfs_read` paging → follow-up **T-15**. |
| J6 largest-first targets the newest read | valid → **oldest first**, newest batch last | |
| J7 4 chars/token underestimates dense text | valid → the cap uses **2 chars/token** | |
| J8 raw base64 / binary without `data:` | valid → base64-looking strings keep the 1,500 cap | |
| J9 turnId provenance | **verified** | All 27 `run_subagent` rows and all `vfs_read` design-notes rows have `turn_id` equal to their assistant call's `turn_id` (QA DB). |
| J10 Devin ACP | valid → **Devin ACP out of scope**: `devinAcp` keeps strict caps everywhere | |
| J11 strict is not idempotent | valid → the shrink step keeps a `Set` of shrunk `toolCallId`s, and each row is shrunk at most once | |
| J12 image budget | accepted: text first | T-11b `prepare` fits `floor(budget/3300)` images and drops the rest. Text tool evidence outranks images. Test asserts an image is still attached when 1 active capped read fits (32k window). |
| J13 context meter | accepted, documented | The meter estimates the next message, which starts a new turn with every row strict, so after a turn it matches. During a turn (F5) it under-reports the running request; it is a pre-send estimate. No FE change. |
| J14 cost | valid → bounded | Each active row ≤ the cap. Documented in the layer table. |
| J15 process | valid | Grep of `apps/*/src`: `sanitizeToolResultContentForLLM` is used only in `session-manager.service.ts:252`; `loadHistoryForLLM` is called only by `llm-turn-runtime.service.ts:119`. Updates: `project-spec.md` and `technical-documentation-kalio.md`. LOC check covers all touched files. Local gate before the live retest. |

### 11.2 Design rev 2 (replaces §2.1, §2.3, §2.4)

1. **Active-turn cap, not "full".** For a tool_result row with `turnId === activeTurnId` and `!devinAcp`:
   - per-string cap = `activeCap`; row cap = `activeCap + 4000` (JSON overhead);
   - `activeCap = clamp(floor(getSafeContextTarget(window) × 0.25 × 2), 1500, 48_000)`, i.e. a quarter of the safe target at a dense 2 chars/token;
   - examples: 32k window → 12,800 chars; 128k → 48,000 (clamped); 4k window → 1,600; invalid window → 1,500 (strict).
   - `data:` strings and VFS serve references still become the marker. Strings ≥ 1,000 chars matching `/^[A-Za-z0-9+/=\r\n]+$/` (base64-like) keep the 1,500 cap. Web-search and AgentFlow summaries use the same functions, with `activeCap` instead of 1,500 for AgentFlow strings.
   - Non-JSON content: `truncateText(content, activeCap + 4000)`.
2. **History and Devin:** strict, as today.
3. **Compaction step (new)**, placed **before removing the first user message**:
   - shrink the **oldest** not-yet-shrunk `tool` message in `body.slice(activeStart)` to strict (`sanitizeToolResultContentForLLM(content)`), only if that makes it shorter, and record its `toolCallId` in a `Set`; repeat.
   - New order: historical tool pairs → standalone historical tools → historical assistants → later historical users → **active tool rows, oldest first** → first user → assistant truncation → throw.
4. **Wiring:**
   - `loadHistoryForLLM(..., { activeTurnId })`; the runtime passes `request.turnId`;
   - `toLLMMessages` gets `activeCap | undefined` per row, computed once per load from the window;
   - preview passes nothing.
5. **Truncation marker** unchanged (`...[truncated N chars for context safety]`), so the model knows what it is missing.

### 11.3 Edge cases added or changed

| # | Case | Expected | Test |
|---|---|---|---|
| E1' | 2,334-char notes in the active turn, 32k window | whole notes in the provider request | runtime spec (captured request) + session-manager spec |
| E8' | 3 active reads of 40k chars, 32k window | oldest shrunk first, newest stays at its cap, first user kept, no throw | compaction spec |
| E12' | same-turn rows before and after an approval user message | after: active cap; before: historical (dropped first when over budget) | compaction spec |
| E17 | window NaN / 0 | strict caps | session-manager spec |
| E18 | base64-like 10k string in the active turn | 1,500 cap | utils spec |
| E19 | `devinAcp` active row | strict | session-manager spec |
| E20 | a shrunk row is never shrunk twice; the loop terminates | `Set` by toolCallId | compaction spec |
| E21 | active cap and T-11b image | 1 image still attached with 1 capped read (32k window) | tool-image-input spec, or runtime spec |

### 11.4 Layer impact changes

- Cost: per iteration, active rows add at most `activeCap + 4000` chars each (≈ 25% of the safe target in dense text), not 80% of the window.
- Error logs: the compaction warn log is unchanged. No new error path.

## 12. Revision 3 — judge round 2 (REVISE) and the final design

Round 2 closed J1, J2, J9–J15. The open gaps were K1–K6. Root of K1 and K2: rev 2 cut in two places (projection, then compaction on already-projected text). Rev 3 decides the whole active budget **once, from raw rows, at projection time**, and leaves `compactLLMHistory` **unchanged**.

### 12.1 Design (replaces §11.2)

Inputs: the raw rows (already loaded), `activeTurnId`, the window, `devinAcp`.

1. `safeTarget = getSafeContextTarget(window)`. If the window is not finite or is ≤ 0, or `devinAcp` is set, or there is no `activeTurnId` → every row is strict (today).
2. `activeCap = clamp(floor(safeTarget / 2), 1500, 48_000)` chars per string. This is a quarter of the safe target at a dense 2 chars/token.
3. `activeBudget = safeTarget` chars for **all** active tool rows together. That is half of the safe target at 2 chars/token, and a quarter of it in the compaction estimator's 4 chars/token. History therefore keeps ≥ 50% of the safe target even in dense text, which closes K2 and K4.
4. Walk the active-turn `tool_result` rows **newest → oldest**:
   - `wide = sanitizeToolResultContentForLLM(raw, { stringCap: activeCap })`. In wide mode there is **no row cap**: the JSON stays valid and every field survives with strings ≤ activeCap.
   - If `wide.length ≤ remaining`, use `wide` and set `remaining -= wide.length`.
   - Otherwise use `strict = sanitizeToolResultContentForLLM(raw)`, today's exact bytes (K1), and set `remaining -= strict.length` (floored at 0).
   - The newest read is kept widest. An older active read falls back to strict only when the aggregate does not fit.
5. Wide mode keeps every other rule:
   - `data:` strings and serve refs become the marker;
   - strings of ≥ 1,000 chars matching `/^[A-Za-z0-9+/=_\-\r\n]+$/` (base64 and base64url) keep the 1,500 cap. This applies in JSON strings **and** in non-JSON content (K5);
   - web search keeps its summary; AgentFlow strings use `stringCap`;
   - other non-JSON content is `truncateText(content, activeCap)`.
6. Compaction is unchanged. History is dropped only if `active (≤ 25% of the estimator budget) + history` exceeds the target, the same path as today with today's history.
7. **turnId continuity (K3), verified in code.**
   - HITL resume runs `runAgentLoop` with `approved.turnId`, the original turn (`chat-resumed-worker.ts:98-116`).
   - The child-execution continuation uses `child.parentTurnId` (`child-execution-continuation.service.ts:94-105`).
   - The recursive retry in the runtime reuses the request.
   - Test: a runtime-level spec with an approval user message inside the turn, before and after which the rows carry the same turnId, asserts the captured provider request holds both reads wide.
8. Provider context-length errors (K4) still surface as today (S10). Rev 3 bounds the actual token use of active rows to ≤ 50% of the safe target even at 1–2 chars/token, so the old caps' safety margin is kept by construction. No retry is added.
9. Accepted trade-off: when a later read in the same turn no longer fits the aggregate, an earlier active read may switch tier on the next iteration (not monotonic: a freed budget can widen it again). This is deterministic and visible to the model via the markers. It changes the prompt prefix, as compaction already does today.

### 12.2 Edge cases (replace §11.3)

| # | Case | Expected | Test |
|---|---|---|---|
| F1 | 2,334-char notes, active, 32k window | whole notes in the captured provider request | runtime spec |
| F2 | 20k-char string, active, 32k window (activeCap 12,800) | cut at 12,800 with the true count `[truncated 7200 chars…]`; the row parses as JSON; later fields kept | utils spec |
| F3 | 4 active reads of 12k chars, 32k window (budget 25,600) | newest 2 wide, older 2 strict and byte-equal to `sanitizeToolResultContentForLLM(raw)`; a prior-turn user and assistant survive compaction | session-manager spec + compaction via `prepareHistoryForLLM` |
| F4 | prior-turn row | strict | session-manager spec |
| F5 | window NaN / 0 | all strict | session-manager spec |
| F6 | `devinAcp` | all strict | session-manager spec |
| F7 | base64 and base64url 10k strings, JSON and non-JSON | 1,500 cap | utils spec |
| F8 | `data:` / serve ref in wide mode | marker | utils spec |
| F9 | rows before and after an approval user message, same turnId | both wide | runtime spec (captured request) |
| F10 | preview (context meter) | all strict, unchanged | existing context-preview specs |
| F11 | T-11b image with one wide read, 32k window | image still attached | runtime spec |
| F12 | non-JSON 20k text, active | `truncateText(content, activeCap)` | utils spec |

### 12.3 Binding conditions (judge round 3, ACCEPT)

1. **Strict fallback instead of a new fatal error.** `loadHistoryForLLM` catches `ActiveTurnContextBudgetError` from the wide projection, re-projects every row strict from raw, and compacts once more. It rethrows only if that also fails. Test F13.
2. **Intermediate tiers per row.** Try `stringCap = activeCap, activeCap/2, activeCap/4, …` while it is > 1,500, and take the first output whose length ≤ remaining. Otherwise use strict. Test F14: a `run_subagent` payload with 3 × 10k fields on a 32k window gets a tier above 1,500.
3. **Deterministic order.** The walk follows the sorted raw list (`createdAt`, source index, message index), so repeated loads give the same projection. Test.
4. **Wording.** The tier of an earlier row is not monotonic (§12.1 item 9).
5. **The F3 fixture asserts on computed lengths**, not on assumed escape sizes.

## 13. As-built (2026-12-13)

- `tool-result-projection.utils.ts`: `activeToolResultCap(window)` and `projectActiveToolResults(rows, { activeTurnId, contextWindowSize, devinAcp })`. Walks newest → oldest over the sorted raw rows with one budget (`getSafeContextTarget` chars) and tiers `cap, cap/2, …` above 1,500; otherwise strict.
- `llm-history.utils.ts`: `sanitizeToolResultContentForLLM(content, { stringCap })` is wide mode (no row cap). Base64/base64url-looking strings ≥ 1,000 chars keep the 1,500 cap in JSON and in plain text. Strict mode is byte-identical to before.
- `session-manager.service.ts`: `loadHistoryForLLM({ activeTurnId })` projects the active rows. On `ActiveTurnContextBudgetError` with wide rows it reloads strict and compacts again (condition 1). `compactLLMHistory` is unchanged.
- `llm-turn-runtime.service.ts` passes `activeTurnId: request.turnId`.
- Tests:
  - `tool-result-projection.utils.spec.ts` (11): F2, F3, F5–F8, F12, F14, determinism;
  - `__tests__/session-manager.active-tool-results.spec.ts` (3): F1/F4 and F13, including the strict rethrow. F13 fails with the fallback disabled;
  - `__tests__/llm-turn-runtime.active-tool-results.spec.ts`: F1/F9, the captured provider request holds both whole reads across an approval message;
  - `tool-image-input.service.spec.ts` F11.
  - Two existing runtime specs now expect `activeTurnId` in the `loadHistoryForLLM` call.
- Follow-up: T-15 `vfs_read` offset/limit paging.

