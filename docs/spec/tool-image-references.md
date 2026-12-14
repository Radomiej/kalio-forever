# Tool image references (T-08) — state model

Status: ACCEPTED rev 3 for slice 1 (judge round 2: ACCEPT with required notes, folded into §10). **§2.4, the "LLM sees" column of §3, the §4 mapper rows, the §5 `saveToolResult` row and the vision parts of §7–§8 are SUPERSEDED by §9–§10** — they describe revision 1 and belong to slice 2 (T-11b). Date: 2026-12-13. Branch `claude/exciting-brown-jl2aea`.

## 0. Route

- **Kind:** behaviour change (storage + rendering + LLM vision), full path.
- **Layer line:** primary layer 3 (Database & storage); touched layers 1 (Frontend), 2 (APIs/backend: tool results, LLM history), 12 (logs/audit — verified unaffected); root cause in layer 2: `serializeToolResultContent` (`modules/chat/llm-turn-tool-execution.ts:151-165`) persists the tool result verbatim, including `image_url` as a base64 data URL.
- **Who:** orchestrator models; judge reviews; orchestrator implements (two small slices).

## 1. Report and cause

User (paraphrase, 2026-12-13): generated images should live only in the sandbox (session VFS or project) where they were generated; chat history and audit logs should keep only a reference, so memory and audit stay minimal.

Measured today (file:line):

| Copy of the bytes | Where | Evidence |
|---|---|---|
| VFS file (correct, the only intended copy) | `images/<name>.png` in the session VFS | `tool/tools/image-generate.tool.ts:100`, `image-edit.tool.ts:176` |
| `messages.content` row (role `tool_result`), ~1.3 MB per image, no size limit | SQLite | `llm-turn-tool-execution.ts:113-115` → `session-manager.service.ts:195-211` → `drizzle-message.repository.ts:159-182`; also `chat-resumed-worker.ts:106` |
| Socket.IO `tool:result` payload to every subscriber | live | `llm-turn-tool-execution.ts:136`, `chat-resumed-worker.ts:111`, `mcp-bridge/kalio-mcp-bridge.service.ts:293`; re-emitted on replay `subagent-result-replay.service.ts:55-75` |
| REST `GET /sessions/:id/messages` | on every F5 | `sessions.controller.ts:82-95` |
| `image_view` result (copies an existing VFS file into the DB again) | SQLite + socket | `image-view.tool.ts:85-90` |

Not affected: audit log (`audit-tool-data.ts:48-84` stores args + status only), architecture events, HITL records, host receipts (sha256 only).

**Second defect found while measuring (blocks T-11):** on the built-in provider loop the model never sees an image tool's pixels. `sanitizeJsonValue` (`llm-history.utils.ts:40-46`) replaces every `data:` string with `[inline binary omitted; path=…]` before the result reaches the provider, including in the same turn. So `image_view` ("Vision LLM can now analyze this image") gives the model a text marker only. Only MCP/Codex consumers get a real image part (`tool-image-content.ts:9-18`).

## 2. Target behaviour

1. Tools keep returning the data URL **in memory only** (live MCP/Codex consumers need it via `readToolImage`).
2. Before a tool result is **persisted** or **emitted**, `image_url` (when it is a `data:` URL) is replaced by a **reference URL** `serve_url = /api/sessions/<vfsSessionId>/vfs/serve?path=<path>`. The field name `image_url` stays, so the frontend extractors and old sessions keep one shape. `vfs_session_id` is added to the result.
3. Frontend resolves `image_url`: `data:` → as-is (legacy sessions, `TODO: legacy fallback`); `/api/...` → `getApiBaseUrl() + url`. On image load error it shows the path and a "file unavailable" note instead of a broken icon.
4. LLM history: for image tool results **after the latest user message** (the current turn), the backend reads the file from VFS through `ImageHydratorService` (already resizes to ≤1568 px, ≤5 MB) and adds one synthetic `user` message with the image parts right after the run of consecutive `tool` messages. Older image results stay as the text marker (no repeated image tokens).
5. Audit log unchanged (already reference-only); a regression test pins it.

## 3. States

| # | State | Trigger | Stored (`messages.content`) | Socket payload | FE card | LLM sees |
|---|---|---|---|---|---|---|
| S1 | Image generated (new session) | `image_generate` success | `image_url=serve_url`, path, vfs_session_id, no `data:` | same as stored | `<img src=base+serve_url>` | current turn: image part from VFS |
| S2 | Image edited | `image_edit` success | same as S1 | same | same | same |
| S3 | Image viewed | `image_view` success | same as S1 (no second copy) | same | same | current turn: image part |
| S4 | Next turn (user writes again) | new user message | unchanged | — | unchanged | text marker only |
| S5 | F5 / reconnect | REST history | unchanged | — | renders from serve_url | — |
| S6 | Legacy session (stored `data:`) | F5 on old session | legacy `data:` row untouched | — | renders data URL (fallback) | text marker (as today) |
| S7 | File deleted / VFS missing | user deletes `images/x.png` | unchanged | — | path + "file unavailable" | hydration failure → text marker + log warn, turn continues |
| S8 | HITL pending/rejected image_generate | approval card | no result yet / rejection text | — | approval card (unchanged) | — |
| S9 | Child slot (workflow, `vfsMode: 'shared'`) | designer/frontend child | child rows reference the shared VFS session | child stream | renders in Talk child, Canvas, Graph preview | frontend child sees mockup via image_view |
| S10 | Isolated sub-agent (`vfsMode: 'isolated'`) | sub-agent image | reference to child VFS session (kept on disk; copy-back also to `sub-agents/<id>/`) | — | renders from child VFS | — |
| S11 | Non-vision model with image result in current turn | e.g. text-only Ollama model | — | — | — | provider may reject images: same behaviour as user image attachments today (known limit, not widened) |

## 4. Edge cases

| Edge | Handling | Test |
|---|---|---|
| Result has `data:` but no path/vfs session | keep marker text `[inline binary omitted]` instead of bytes (never persist bytes) | unit: helper |
| `image_url` already http(s)/relative | untouched | unit |
| Multiple image results in one assistant turn | one synthetic user message after the whole tool run (OpenAI requires all tool messages to follow tool_calls contiguously) | unit: ordering |
| Anthropic mapper | user message merges into the tool_result user turn; tool_result blocks sorted first (`anthropic-message-mapper.ts:84-97`) | unit: mapper |
| Responses API | user item with `input_image` after `function_call_output` items | unit: mapping |
| Hydration > 5 MB / unsupported mime | skip image, keep marker, log warn | unit |
| Path traversal in stored path | `VFSService.readBinary` sandbox (unchanged) | existing |
| Context estimation | synthetic part counted by existing `IMAGE_PART_TOKENS` | existing |
| CLI-agent runtimes (`cli-agent-session-runtime.service.ts`) | central strip in `saveToolResult` covers them | unit |

## 5. Shared-module table (twin scan)

| Logic | Today (file:line per copy) | Shared owner after fix | Per-variant diff |
|---|---|---|---|
| strip bytes before persist | none; 2 writers + CLI runtime write raw | `SessionManagerService.saveToolResult` calls `toPersistedImageReference` (`common/utils/tool-image-content.ts`) | none |
| strip bytes before emit | 3 emit sites pass raw `result.data` | same helper at `llm-turn-tool-execution.ts:136`, `chat-resumed-worker.ts:111`, `kalio-mcp-bridge.service.ts:293` | MCP bridge still returns bytes to the external runtime |
| serve URL building | `MessageBubble.tsx:84` (FE attachments), tools build `download_url` | tools add `serve_url`; FE `resolveApiAssetUrl` in `services/apiClient.ts` | — |
| FE image src | `ImageResultRenderer.tsx:27,70`, `CanvasPanel.Parts.tsx:59-86,135`, `ExecutionGraphPreview.tsx:84-88` | `resolveApiAssetUrl` | — |
| VFS → LLM image part | `ImageHydratorService` (user attachments) | reused for tool images | text label differs |

## 6. Layer impact

| Layer | Touched? | How it can hide or break the fix |
|---|---|---|
| 1 Frontend | yes | relative URL without API base breaks on QA/prod random ports → resolver + Playwright check on built stack |
| 2 APIs/backend | yes | a missed emit/persist site keeps bytes → grep `image_url` writers; unit per site |
| 3 Storage | yes | old rows keep bytes (no migration, per user choice pending) |
| 4 Auth | no change | `serve` is unauthenticated like the rest of session VFS on loopback; no widening |
| 10 Caching | yes | `serve` sends `Cache-Control: no-store`; re-render refetches (acceptable, local) |
| 12 Logs/audit | verified | audit already reference-only; regression test pins no `data:` |
| others | no | — |

## 7. Diagrams

```mermaid
stateDiagram-v2
  [*] --> Requested: model calls image_generate/edit/view
  Requested --> PendingHITL: requiresConfirmation
  PendingHITL --> Rejected: user rejects
  PendingHITL --> Executing: user approves / auto
  Requested --> Executing: image_view (no confirmation)
  Executing --> InMemory: tool returns data URL + path + serve_url
  InMemory --> Referenced: strip before persist + emit
  Referenced --> RenderedTalk: FE img src = apiBase + serve_url
  Referenced --> VisibleToModel: current turn, hydrate from VFS
  VisibleToModel --> MarkerOnly: next user message
  RenderedTalk --> FileMissing: file deleted
  FileMissing --> [*]
  Rejected --> [*]
```

```mermaid
sequenceDiagram
  participant LLM
  participant Turn as LLM turn runtime
  participant Tool as image_generate
  participant VFS
  participant DB as messages (SQLite)
  participant FE
  LLM->>Turn: tool_call image_generate
  Turn->>Tool: execute
  Tool->>VFS: writeBinary images/x.png
  Tool-->>Turn: {image_url: data:, path, serve_url}
  Turn->>DB: saveToolResult(reference only)
  Turn->>FE: tool:result (reference only)
  FE->>VFS: GET /api/sessions/:vfs/vfs/serve?path=images/x.png
  Turn->>DB: loadHistoryForLLM
  Turn->>VFS: hydrate current-turn image
  Turn->>LLM: tool msg (marker) + user msg [image part]
```

```mermaid
classDiagram
  class ToolImageContent {
    +readToolImage(toolName, value)
    +toPersistedImageReference(value) value
  }
  class SessionManagerService {
    +saveToolResult(content)
    -toLLMMessages()
    -appendCurrentTurnToolImages()
  }
  class ImageHydratorService { +hydrate(vfsSessionId, refs) }
  class ImageResultRenderer
  class apiClient { +resolveApiAssetUrl(url) }
  SessionManagerService --> ToolImageContent
  SessionManagerService --> ImageHydratorService
  ImageResultRenderer --> apiClient
```

```mermaid
erDiagram
  SESSION ||--o{ MESSAGE : has
  SESSION ||--o{ VFS_FILE : owns
  MESSAGE {
    string role "tool_result"
    string content "JSON: image_url=serve_url, path, vfs_session_id"
  }
  VFS_FILE {
    string path "images/x.png"
    blob bytes "only copy of the image"
  }
  MESSAGE }o--|| VFS_FILE : "references by vfs_session_id + path"
```

```mermaid
journey
  title Designer mockup in a workflow
  section Generate
    Approve image card: 4: User
    Image appears in Talk child: 5: User
  section Reuse
    Frontend views mockup via image_view: 4: Agent
    Page follows mockup: 4: Agent
  section Later
    F5 shows the same image: 5: User
    DB row stays small: 5: Owner
```

## 8. Proof plan

1. Unit (API): helper; `saveToolResult` stores no `data:`; each emit site emits no `data:`; history hydration adds image only for the current turn, after the tool run; mappers (Anthropic, OpenAI chat, Responses) accept the sequence; hydration failure → marker.
2. Unit (web): resolver; renderer with `data:` (legacy) and `/api/...`; img error fallback.
3. Live (built QA stack, FE-first): generate one image → card in Talk, F5, Graph preview; DB row for that tool_result < 4 KB and contains no `data:image`; audit rows contain no `data:image`; workflow frontend slot calls image_view and its next LLM request contains an image part (provider log / receipt).

## 9. Revision 2 — scope split and judge findings

**Scope split.** Judge findings 1, 2, 3 (hydration part) and 6 concern LLM vision (target §2.4). Vision is moved to **slice 2 (T-11b)** with its own model; it is NOT implemented now. Slice 1 (this change) = storage and display only. Slice 1 does not worsen vision: today the built-in loop already gives the model only the text marker. §2.4, S1–S3/S9 "LLM sees" column and proof-plan item "next LLM request contains an image part" move to slice 2. Slice 2 must address: turn defined by durable `turn_id`/`prompt_message_id` plus "tool results not yet followed by an assistant message", newest-K/byte budget, vision-capability gate with marker fallback (S11 is a regression otherwise), hydrate only native tool names with the VFS session resolved from runtime context, every provider mapper enumerated with ordering tests, synthetic message labelled as tool output and added only after the whole tool run (none while a parallel call is HITL-pending), placed after missing-tool-result repair, isolated sub-agent image_view = S3.

**Slice 1 rules (replace §2.2 and §5 strip rows):**

| # | Rule | Answers |
|---|---|---|
| R1 | Strip only for native tool names `image_generate`, `image_edit`, `image_view` (MCP tools are namespaced `mcp__…`, so they never match). Other tools' `image_url` is untouched. | J5 |
| R2 | Helper `toStoredToolImageData(toolName, data)` in `common/utils/tool-image-content.ts` is **non-mutating** (returns a shallow clone); live MCP/Codex consumers keep reading the original `result.data` with bytes. | J5 |
| R3 | The reference URL is built **by the helper**: `/api/sessions/${encodeURIComponent(vfsSessionId)}/vfs/serve?path=${encodeURIComponent(path)}`. Any tool-supplied `serve_url` is ignored. `vfsSessionId` comes from the native tool's own `vfs_session_id` (set server-side from `request.vfsSessionId`, never from LLM args), or for legacy rows from the native `download_url` (`^/api/sessions/([^/]+)/vfs/download\?`). No VFS session → `image_url` replaced by the marker `[inline binary omitted; path=…]` (bytes are never kept). | J3 |
| R4 | Applied at: `serializeToolResultContent` (both DB writers: `llm-turn-tool-execution.ts:113`, `chat-resumed-worker.ts:106`); emit sites `llm-turn-tool-execution.ts:136`, `chat-resumed-worker.ts:111`, `kalio-mcp-bridge.service.ts:293`; replay `subagent-result-replay.service.ts` (`parseToolResult`), so legacy rows are also slimmed on replay emit. CLI-agent writers (`cli-agent-session-runtime.service.ts`, `run-cli-agent.tool.ts`) and `child-execution-continuation.service.ts:90` never carry native image tool results (they store CLI transcripts / child final text) — verified by reading; out of scope. | J7, J11 |
| R5 | REST `GET /sessions/:id/messages` is **not** rewritten: legacy rows keep bytes until the user decides on a migration (open question A/B, 2026-12-13); FE renders them through the `data:` fallback (`TODO: legacy fallback`). | J7 (explicit decision) |
| R6 | FE `resolveToolImageSrc(url)`: accepts `data:image/(png|jpeg|webp|gif);base64,` (legacy) and only `^/api/sessions/[^/?#\\]+/vfs/serve\?path=[^#\\]*$` (prefixed with `getApiBaseUrl()`); anything else (`//host`, backslashes, other schemes, http(s) absolute) → no `<img>`, path text shown. | J4 |
| R7 | `serve` responses add `X-Content-Type-Options: nosniff`. The card uses the URL only in `<img src>` (images never execute script); `serve` already returns the VFS mime type and is used for HTML previews elsewhere, so the mime set is not narrowed here. | J4 |
| R8 | Codex/CLI resume that rebuilds images from DB rows: `readToolImage` gets a non-`data:` `image_url` → `image` undefined and `image_status: "Image bytes are unavailable to the model. Use the saved file reference."` (existing behaviour, `tool-image-content.ts:15-17`). | J8 |
| R9 | Same-path overwrite: `image_generate` keeps its current overwrite semantics (explicit `filename`); an older card then shows the current file. `image_edit` already versions paths. Recorded as accepted limit (judge note, not blocker); a content hash is not added. | J9 |
| R10 | S10 isolated sub-agent: reference points at the child VFS session, which is not deleted on completion (no VFS delete on child finish; only explicit file delete). Session delete removes the VFS → S7 fallback. | J10 |
| R11 | Guard tests: helper unit tests; `serializeToolResultContent` for all three tools; each emit site; replay; plus an integration-style test running a real `image_generate`-shaped result through the turn tool-execution path and asserting the saved content and emitted payload contain no `data:image`. A repository-level reject is not added (it cannot know the tool name and would break R1). | J11 |
| R12 | Audit: regression test pins `toAuditToolResultData` output for `image_generate` contains no `data:`. | — |

Updated proof plan for slice 1: unit (API) R1–R4, R8, R12; unit (web) R6 + renderer legacy/new/error; live built QA stack: one image → Talk card, F5, Graph/Canvas preview render from `/vfs/serve`; DB `tool_result` row < 4 KB with no `data:image`; audit rows no `data:image`.

## 10. Revision 3 — judge round 2 notes (ACCEPT)

| Note | Resolution |
|---|---|
| J2.1 `readToolImage` sites | `mcp-bridge/kalio-mcp-bridge.service.ts:343` (`toMcpResult(result)` from the live `dispatch` return) and `agent-runtime/codex-dynamic-tools.ts:16` called from `codex-app-server.llm-source.ts:320` with the result delivered by `toolResultChannel` (`llm-turn-runtime.service.ts:160`, live in-memory result). No site rebuilds images from DB rows in the normal path, so R2 (non-mutating strip) keeps their vision. Test: MCP bridge return carries image bytes while its `tool:result` emit carries none. |
| J2.2 R6 vs R1 | FE resolver keeps today's behaviour for non-native results: absolute `http(s)://` URLs and `data:image/(png|jpeg|webp|gif);base64,` render as-is (status quo). Relative URLs render only when they match the serve allowlist (prefixed with the API base); `//host`, backslashes, other schemes (`javascript:`, other `data:`) and other relative paths render no `<img>`. |
| J2.3 LLM-facing content | `sanitizeJsonValue` maps an `image_url` that matches the serve reference back to the existing marker `[inline binary omitted; path=…; download_url=…]`, so the built-in loop's tool message is byte-for-byte today's. Unit test pins it. |
| J2.4 | Session segment in both BE matcher and FE resolver: `[A-Za-z0-9_-]+`. |
| J2.5 | Superseded sections marked in the status line. |
| J2.6 | T-11 stays open, blocked on T-11b (vision slice 2). |
| J2.7 | Accepted gap, stated explicitly: CLI-agent and continuation writers are not test-pinned; they never receive native image tool results (they store CLI snapshots / `run_subagent` child final text). |
| J2.8 | Image tools always write to the **session VFS** (`vfs.writeBinary(vfsSessionId, …)`), also in project-bound sessions; project files are untouched. The reference therefore always points at session VFS. |
