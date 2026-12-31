# Tool Architecture

This document describes how tools are registered, filtered, confirmed, executed, and persisted in the current Kalio runtime.
For the wider system map, see `application-architecture-current.md`.

Codex provider-native commands and file changes are a separate execution surface.
Command approval requests reuse Kalio's effective tool allowlist, hard rules/inspector,
canonical project-root checks and explicit human HITL. `codex_guard` no longer
delegates these decisions to provider auto-review. Native file and permission grants
are denied; the current file approval protocol does not supply verifiable changed
paths, so writes use scoped Kalio tools. Pending command requests persist as
ordinary tool confirmations for server replay after F5/reconnect; they appear
in chat (including requests without transcript tool calls) and Ongoing actions.
See [Codex native boundary](codex-native-boundary.md) for read isolation and
unsupported Windows sandbox behavior.

## Source of truth components

| Component | Current responsibility |
| --- | --- |
| `ToolRegistryService` | Reads `@Tool()` and `@ConfirmedTool()` metadata from native tool classes and exposes a typed registry |
| `ToolDispatchService` | Merges native and MCP tool metadata, handles confirmation, dispatches calls, and returns `ToolResult` |
| `ChatService` | Emits `tool:start`, calls dispatch, emits `tool:result`, and persists non-cancelled results into history |
| `MCPService` | Dynamic external tool source used in addition to native tools |
| `SubagentRuntimeService` | Handles child-session execution when sub-agent tools delegate work |
| `ToolModule` | Wires concrete native tool classes into Nest DI |
| `ToolController` | Exposes REST-level tool listing and admin surfaces |

## Current native tool families

| Family | Representative tools | Primary surface touched |
| --- | --- | --- |
| Session VFS | `vfs_write`, `vfs_read`, `vfs_list`, VFS search helpers | Session-scoped files under the active VFS session |
| Local filesystem and search | `fs_read`, `fs_list`, `fs_write`, `grep_search`, `file_search` | Allowed host paths |
| Session KV | `kv_write`, `kv_read`, `kv_list`, `kv_delete` | Per-session persistent KV store |
| Terminal | `terminal_spawn`, `terminal_list`, `terminal_output`, `terminal_kill` | Host processes with session-aware UI state |
| RA-App | `raapp_create`, `raapp_compile`, `run_raapp`, `list_raapps` | RA-App catalog and inline render path |
| Memory | `memory_ingest`, `memory_search`, `memory_ingest_conversation` | Persona-scoped long-term memory |
| Sub-agent | `run_subagent`, `spawn_subagent`, `message_subagent` | Child chat sessions and optional VFS copy-back |
| Image | `image_generate`, `image_edit`, `image_view` | Session VFS plus provider-backed image APIs |
| Video | `video_watch` | Session VFS video sent to OpenAI (Files + Responses `video_read`); always confirmed |
| CLI agent | `run_cli_agent` | External coding-agent process execution |
| Sub-agent flow target | `run_sub_agentflow` | Target tool for launching a nested child graph run; see `sub-agentflow-target-architecture.md` |
| Metadata and discovery | `list_tools`, `get_tool_details` | LLM tool self-discovery |
| Settings models | `skill_*`, `persona_*` | Persistent DB-backed configuration |
| Web search | `web_search` | Provider-backed network search |

## Registration path

Every native tool is a Nest provider class decorated with `@Tool(...)` or `@ConfirmedTool(...)`.
`ToolRegistryService` receives all tool instances through DI, reads their decorator metadata via `Reflector`, and turns them into registry entries that `ChatModule` injects into `ToolDispatchService` through the `TOOL_REGISTRY` token.

```mermaid
flowchart LR
    subgraph Native[Native tool classes]
        Decorators[Tool and ConfirmedTool decorators]
        Families[VFS, FS, KV, terminal, RA-App, memory, sub-agent, image, persona, skill, CLI agent]
    end

    subgraph ToolModule[Tool module]
        Registry[ToolRegistryService]
        Controller[ToolController]
    end

    subgraph ChatModule[Chat module]
        Token[TOOL_REGISTRY token]
        Dispatch[ToolDispatchService]
        Chat[ChatService]
    end

    subgraph Dynamic[Dynamic source]
        MCP[MCPService]
    end

    Families --> Decorators
    Decorators --> Registry
    Registry --> Token
    Token --> Dispatch
    Chat --> Dispatch
    Dispatch --> MCP
    Controller --> Registry
```

Important practical details:

- The registry is static for native tools and dynamic for MCP tools.
- `setOverride(toolName, requiresConfirmation)` mutates the in-memory metadata object directly, so confirmation policy changes are visible immediately to `ToolDispatchService`.
- `@ConfirmedTool(...)` exists to make persistent or destructive tool policy easier to apply consistently.

## Runtime models

| Model | Fields that matter most at runtime |
| --- | --- |
| `ToolMeta` | `name`, `description`, `parameters`, `requiresConfirmation` |
| `ToolCallRequest` | `sessionId`, `vfsSessionId`, `callId`, `args`, `availableTools`, `agentRun`, `_emit` |
| `ToolConfirmationRequest` | `requestId`, `toolCallId`, `sessionId`, `toolName`, `args`, `timeoutMs`, `agentRun` |
| `ToolResult` | `callId`, `status`, `data`, `errorCode`, `errorMessage`, optional `sessionId`, `toolName`, `agentRun` |

Two fields deserve special attention:

- `vfsSessionId` lets a tool operate either in the parent session VFS or in an isolated child VFS during sub-agent runs.
- `_emit` lets long-running tools stream progress events before the final `tool:result` arrives. `run_cli_agent` uses this for `cli_agent:progress`.

## Dispatch sequence

```mermaid
sequenceDiagram
    participant Chat as ChatService
    participant Dispatch as ToolDispatchService
    participant FE as Frontend
    participant Native as Native tool class
    participant MCP as MCPService

    Chat->>Dispatch: dispatch(callId, toolName, args, ctx, toolMetas)

    alt native tool
        Dispatch->>Dispatch: lookup in native toolMap
        alt requires confirmation and not auto-approved
            Dispatch-->>FE: tool:confirmation_required
            FE-->>Dispatch: resolveConfirmation or cancelConfirmation
        end
        Dispatch->>Native: execute(ToolCallRequest)
        Native-->>Dispatch: data or throw
    else MCP tool
        Dispatch->>MCP: resolveToolName(prefixedName)
        alt MCP tool metadata requires confirmation
            Dispatch-->>FE: tool:confirmation_required
            FE-->>Dispatch: resolveConfirmation or cancelConfirmation
        end
        Dispatch->>MCP: callTool(serverId, originalName, args)
        MCP-->>Dispatch: data or throw
    else unknown tool
        Dispatch-->>Chat: ToolResult(status=error, TOOL_NOT_FOUND)
    end

    Dispatch-->>Chat: ToolResult
    Chat-->>FE: tool:result
    Chat->>Chat: persist non-cancelled results as tool_result messages
```

What `ToolDispatchService` does beyond simple routing:

- binds pending confirmations to both `requestId` and `sessionId`
- applies the same confirmation gate to MCP tools if their metadata says so
- enriches sub-agent results with `sessionId`, `toolName`, and `agentRun`
- converts thrown executor errors into structured `ToolResult(status='error')`

## Confirmation policy and auto-approval

```mermaid
flowchart TD
    Call[Tool call] --> Kind{native or MCP?}

    Kind -- native --> NativeConfirm{meta.requiresConfirmation?}
    Kind -- MCP --> MCPPConfirm{mcp meta requiresConfirmation?}

    NativeConfirm -- no --> Execute[execute tool]
    MCPPConfirm -- no --> Execute

    NativeConfirm -- yes --> AutoApprove{sub-agent run and isolated built-in or opt-in safe tool?}
    AutoApprove -- yes --> Execute
    AutoApprove -- no --> Await[emit tool:confirmation_required]

    MCPPConfirm -- yes --> Await
    Await --> Decision{confirmed?}
    Decision -- yes --> Execute
    Decision -- cancel or abort --> Cancelled[return ToolResult cancelled]
    Decision -- timeout --> Unattended{representative fallback configured?}
    Unattended -- no --> Cancelled
    Unattended -- approved --> Execute
    Unattended -- rejected/manual --> Cancelled

    Execute --> Result[return success or error ToolResult]
```

Current rules from the code:

- Pending confirmations live in `ToolDispatchService.pending` and are keyed by generated `requestId` plus bound `sessionId`.
- The backend is the source of truth for pending confirmations. Frontend `pendingConfirmations` state is only a live UI cache and can go stale after reconnect replay or after another client resolves the same request.
- `ChatGateway` rejects `tool:confirm` and `tool:cancel` if the socket does not currently own the session.
- The built-in auto-approve special case is `vfs_write` during a sub-agent run when:
  - `agentRun.agentType === 'subagent'`
  - `agentRun.vfsMode === 'isolated'`
  - `ctx.vfsSessionId === ctx.sessionId`
- A sub-agent can also pass an explicit `autoApproveTools` allowlist. The backend honors only
  the narrow native safelist `vfs_write`, `image_generate`, `run_cli_agent`, `spawn_cli_agent`,
  `message_cli_agent`, `fs_write`, and `terminal_spawn`; `image_generate` remains limited to
  isolated children.
- Unsupported tool names in `autoApproveTools` are ignored; shared-VFS child runs still require normal HITL confirmation unless a backend-approved tool is explicitly allowlisted.
- Sub-agent confirmation requests currently use `timeoutMs = 0`; the runtime is optimized around isolated child writes or explicitly allowlisted safe child tools being auto-approved rather than timing out.
- Normal manual confirmation timeout is distinct from cancel/abort. Timeout keeps the default behavior as a pause/cancel path unless `unattendedFallback === "representative"` and `representativePersonaId` are configured.
- Representative fallback runs through the same structured approval evaluator as auto HITL, but returns `source: "representative"` and is invoked only after timeout. Explicit user cancel and turn abort never delegate to the representative.
- `notificationChannel` currently supports `none` and `telegram`. Telegram prompts are sent through the linked private chat (`telegram-linking.md`), and `/approve <requestId>` / `/cancel <requestId>` plus plain `approve <requestId>` / `reject <requestId>` replies resolve the same pending confirmation map as the web socket path.
- HITL approval lifecycle events are logged as `external_hitl` audit rows with `eventType` values for requested, confirmed, cancelled, timeout, and representative outcomes. The Truth Board already routes `external_hitl` into the Hooks/HITL lane.
- When a pending request disappears without a successful local confirm path, the backend now emits `tool:confirmation_invalidated` with a reason such as `timeout`, `cancelled`, `confirmed`, or `not_found`. Frontend approval UI should treat this as the terminal cleanup signal instead of assuming a local click resolved the request.

## Persistence and UI consequences

Tool execution is not finished when the executor returns.
The runtime does a few more things that shape the UI and history model:

1. `ChatService` emits `tool:start` before dispatch so the UI can open a live tool chip.
2. `ToolDispatchService` returns a structured `ToolResult` instead of throwing through the socket layer.
3. `ChatService` emits `tool:result` immediately after dispatch finishes.
4. For every non-cancelled result, `ChatService` persists a `tool_result` message into session history.
5. `ChatInterface` also mirrors successful results into `sessionStore` immediately so the chat UI does not need to wait for a REST reload.

That leads to an important split:

- `ToolActivity` is live UI state.
- `tool_result` messages are durable history.
- `tool:confirmation_required` / `tool:confirmation_invalidated` are ephemeral approval-state events, not durable history.

One consequence is worth calling out explicitly:

- reconnect replay can restore still-live approvals into the UI, but only backend invalidation or normal tool execution can authoritatively close them again.
- stale approval buttons are therefore a protocol problem first, not a simple button-rendering problem.

## Tool filtering

Filtering happens before the LLM sees the tool list, not inside individual tool executors.

Current behavior in `ChatService.filterTools(...)`:

- native tools are filtered by `persona.allowedTools`
- MCP tools are filtered by `persona.mcpPolicy`
- when `mcpPolicy === 'allow_list'`, MCP tool visibility is also driven by the concrete tool names present in `persona.allowedTools`

This means tool visibility is a session-level orchestration concern, while tool execution remains a dispatch concern.

## Current invariants worth preserving

- Tool names must be unique across the merged native and MCP tool set exposed to the model.
- A cancelled tool should still produce a visible `ToolResult`, but it must not be persisted as a `tool_result` message.
- Confirmation enforcement must stay session-bound in both the gateway and dispatch layer.
- Any tool that streams progress should use `_emit` and still end with a normal `ToolResult`.
- New mutating tools should prefer `@ConfirmedTool(...)` unless there is a deliberate reason not to use it.
## Tool confirmation outcomes

A denied tool returns `cancelled` with an agent-facing explanation. Manual denial identifies the user and preserves any reason they supplied. Policy denial identifies the policy source and preserves its reason when available. The Kalio MCP bridge carries the cancelled result and its explanation to the calling client. An expired confirmation is separate from denial.

Project commands launched by `terminal_spawn` choose their own runtime mode. The backend's `NODE_ENV` is removed from the child environment, while PATH and other inherited variables are preserved.

Managed Devin ACP may discover external MCP tools explicitly listed for its bridge connection. Calling them requires the live Kalio turn dispatcher, which applies the tool policy and HITL. Standalone bridge clients cannot call external MCP tools.

## Search limits (as-built)
`grep_search` and `vfs_grep_search` run the pattern through `LineSearch` (`tool/tools/line-search.ts`). Some patterns take practically forever on some lines, and JavaScript cannot interrupt them, which froze the whole API. The match now runs in a `node:vm` script with a time limit: 500 ms for a file and about 5 s for a search, with pauses between files for other work. The result names skipped files in `skippedFiles` and says in `note` that the search is incomplete. `node:vm` is used here only for its time limit, not as a security boundary: the script is fixed, and the pattern and the text are passed as strings.
