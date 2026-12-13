# CLI Agent Module — Architecture

## Motivation

The original `run_cli_agent` tool was tightly coupled to GitHub Copilot CLI: it used `execFile` directly, hard-coded the Windows `.cmd` wrapper, and had no streaming. This refactor introduces a generic **CLI Agent Module** that:

- Supports multiple CLI coding agents (Copilot, Gemini, Claude Code, Codex) via an adapter pattern
- Streams real-time output to the frontend via a new `cli_agent:progress` Socket.IO event
- Stores per-adapter config at `~/.kalio/cli-agents/{id}.json`
- Compresses large outputs before handing them to the LLM context
- Is fully backward-compatible (`agentId` defaults to `'copilot'` when omitted)

---

## Module Structure

```
apps/kalio-api/src/modules/cli-agent/
  adapters/
    cli-agent.adapter.ts        ← ICLIAgentAdapter interface
    copilot.adapter.ts          ← GitHub Copilot CLI adapter
    gemini.adapter.ts           ← Google Gemini CLI adapter
    claude-code.adapter.ts      ← Anthropic Claude Code adapter
    codex.adapter.ts            ← OpenAI Codex CLI adapter
  cli-agent-config.service.ts  ← Per-adapter ~/.kalio/cli-agents/{id}.json config
  cli-agent.service.ts         ← Spawn + stream + probe logic
  cli-agent.controller.ts      ← REST endpoints: GET /api/cli-agents, PUT /api/cli-agents/:id/config
  cli-agent.module.ts          ← NestJS module: exports CLIAgentService + CLIAgentConfigService
  output-compressor.ts         ← Tail-keeps to maxChars, prepends truncation note
```

---

## Adapter Interface

```typescript
interface ICLIAgentAdapter {
  readonly id: string;                          // 'copilot' | 'gemini' | 'claude' | 'codex'
  readonly displayName: string;
  readonly installUrl: string;
  executable(platform: NodeJS.Platform): string; // handles Windows .cmd shim
  wrapperArgs(platform: NodeJS.Platform): string[]; // e.g. ['/c', 'copilot'] on Windows
  buildArgs(prompt: string, workdir: string, extra?: string[]): string[];
  probeArgs(): string[];                         // e.g. ['--version']
}
```

Adding a new adapter = one new file, registered in `CLIAgentModule` providers and `CLIAgentService` constructor.

---

## Config Schema (`CLIAgentConfig`)

Stored at `~/.kalio/cli-agents/{agentId}.json`. Defined in `@kalio/types`.

```typescript
interface CLIAgentConfig {
  enabled: boolean;        // whether this adapter is allowed
  cliPath: string;         // '' = use adapter default (resolved via PATH)
  timeoutMs: number;       // default 600 000 ms (10 min)
  maxOutputChars: number;  // default 16 000 chars (~4 000 tokens cl100k_base)
  extraArgs: string[];     // appended after adapter's default args
}
```

---

## Output Compression

Large CLI runs can output megabytes of logs. `compressOutput(output, maxChars)` in `output-compressor.ts`:

1. If `output.length <= maxChars` → returns as-is
2. Otherwise: keeps the **tail** (`output.slice(-maxChars)`)
3. Prepends: `[Output truncated — kept last N chars (~M tokens). Full output was P chars.]`

Rationale: the tail of a CLI agent run contains the outcome (final file edits, test results, error messages), not the preamble setup steps. Tail-keeping maximises signal per token.

---

## Full Execution Sequence

```mermaid
sequenceDiagram
    participant FE as Frontend
    participant GW as ChatGateway
    participant DS as ToolDispatchService
    participant T as RunCliAgentTool
    participant S as CLIAgentService
    participant A as Adapter
    participant C as CLIAgentConfigService

    FE->>GW: chat:send {prompt}
    GW->>DS: dispatch(run_cli_agent, args, ctx)
    DS->>T: execute(req) [req._emit = ctx.emit]
    T->>S: run(agentId, prompt, workdir, callId, sessionId, emitFn, timeoutMs)
    S->>C: getConfig(agentId)
    C-->>S: CLIAgentConfig
    S->>A: buildArgs(prompt, workdir, extraArgs)
    A-->>S: string[]
    S->>S: spawn(executable, args, {cwd: workdir})
    loop stdout/stderr chunks
        S-->>FE: cli_agent:progress {callId, chunk} via emitFn
    end
    S->>S: compressOutput(rawOutput, maxOutputChars)
    S-->>T: CLIAgentResult {output, exitCode, durationMs, agentId}
    T-->>DS: CLIAgentResult
    DS-->>GW: tool:result {callId, status, data}
    GW-->>FE: tool:result
```

---

## Module Dependency Graph

```mermaid
flowchart LR
    AppModule --> CLIAgentModule
    AppModule --> ToolModule
    ToolModule --> CLIAgentModule
    CLIAgentModule --> CLIAgentService
    CLIAgentModule --> CLIAgentConfigService
    CLIAgentModule --> CopilotAdapter
    CLIAgentModule --> GeminiAdapter
    CLIAgentModule --> ClaudeCodeAdapter
    CLIAgentModule --> CodexAdapter
    ToolModule --> RunCliAgentTool
    RunCliAgentTool --> CLIAgentService
    RunCliAgentTool --> AllowedPathsService
```

No circular dependencies. `CLIAgentModule` exports `CLIAgentService` and `CLIAgentConfigService` for `ToolModule` consumption.

---

## REST API (`CLIAgentController`)

| Method | Path | Description |
|--------|------|-------------|
| `GET` | `/api/cli-agents` | Probe all adapters in parallel → `CLIAgentAdapterInfo[]` |
| `GET` | `/api/cli-agents/:id/probe` | Probe a single adapter → `{ available, version }` |
| `GET` | `/api/cli-agents/:id/config` | Read per-adapter config |
| `PUT` | `/api/cli-agents/:id/config` | Save per-adapter config |

The old `GET /api/tools/cli-agent/probe` endpoint was removed from `ToolController` (replaced by the above).

---

## Socket.IO Events

### New: `cli_agent:progress`

```typescript
// Added to SocketEvents in @kalio/types
'cli_agent:progress': {
  callId: ID;
  sessionId: ID;
  agentId: string;
  chunk: string;   // raw stdout/stderr fragment
}
```

Emitted by `CLIAgentService` whenever the spawned process emits a `stdout`/`stderr` data chunk. The emitter function is injected into the tool via `ToolCallRequest._emit`.

---

## `ToolCallRequest._emit`

```typescript
// @kalio/types — backend-only, never serialized to DB or client
interface ToolCallRequest {
  // ... existing fields ...
  readonly _emit?: <K extends keyof SocketEvents>(event: K, data: SocketEvents[K]) => void;
}
```

`ToolDispatchService` sets `_emit: ctx.emit` when constructing the request. Tools that need to push progress events during execution use this — no new NestJS injection required.

---

## Frontend Changes

| File | Change |
|------|--------|
| `packages/@kalio/sdk/src/index.ts` | Added `onCLIAgentProgress(handler)` |
| `apps/kalio-web/src/store/agentStore.ts` | Added `cliAgentOutput: Record<callId, string>`, `appendCLIAgentChunk()`, `clearCLIAgentOutput()` |
| `apps/kalio-web/src/features/chat/ChatInterface.tsx` | Subscribe to `eventBus.onCLIAgentProgress`, dispatch to `appendCLIAgentChunk` |
| `apps/kalio-web/src/features/chat/LiveCLIAgentBlock.tsx` | **NEW** — live terminal block for in-flight `run_cli_agent` calls |
| `apps/kalio-web/src/features/chat/ToolCallBubble.tsx` | Render `LiveCLIAgentBlock` in `LiveToolCallBubble` when running; pass `agentId` to `TerminalOutputBlock` |
| `apps/kalio-web/src/features/chat/TerminalOutputBlock.tsx` | Accept `agentId?` prop, resolve display name from shared CLI agent labels |
| `apps/kalio-web/src/features/settings/CLIAgentPanel.tsx` | **NEW** — multi-adapter settings panel with probe status + config editor |
| `apps/kalio-web/src/features/settings/registry.tsx` | Replace `ToolsPanel` with `CLIAgentPanel` |

---

## Migration Table

| Before | After |
|--------|-------|
| `run_cli_agent` only supported Copilot | Supports `agentId: 'copilot' \| 'gemini' \| 'claude' \| 'codex'` (default `'copilot'`) |
| Direct `execFile` in `RunCliAgentTool` | Delegates to `CLIAgentService` via adapter pattern |
| No streaming | `cli_agent:progress` chunks arrive in real time |
| No config file | `~/.kalio/cli-agents/{id}.json` per adapter |
| `GET /api/tools/cli-agent/probe` (Copilot only) | `GET /api/cli-agents` (all adapters) |
| "Copilot CLI" hardcoded in `TerminalOutputBlock` | Dynamic label from `agentId` |

Codex-specific execution notes:

- The Codex adapter runs `codex exec` in non-interactive mode.
- Default flags are `-a never exec --sandbox workspace-write --color never`.
- Kalio still enforces the outer `Allowed Paths` guardrail before the CLI process starts.
- `--skip-git-repo-check` is intentionally not hardcoded; use adapter `extraArgs` only when you explicitly want Codex to run outside a Git repo.

Gemini-specific execution notes:

- The Gemini adapter now uses `--include-directories <workdir>`; newer Gemini CLI builds reject the older `--add-dir` flag.
- Kalio also passes `--approval-mode yolo` by default for Gemini. The human confirmation still happens at the outer `run_cli_agent` gate in Kalio; `yolo` only prevents Gemini CLI from stalling on its own nested shell/file approvals after that point.

---

## Claude authentication mode (as built, 2026-12-12)

Both Claude runtimes (Agent SDK `ClaudeAgentSdkLLMSource`, Claude Code CLI via `CLIAgentService.run` for agent `claude`) resolve their process environment through `ClaudeAuthService` (`modules/credentials/claude-auth.service.ts`, pure builders in `claude-auth-env.ts`). The mode is one global app setting `claude.authMode` (`app_settings`), edited via `GET/PATCH /api/runtime/claude-auth/settings` (`{ mode: 'subscription' | 'apiKey', hasAnthropicCredential }`) and the "Authentication" select in Settings -> Agent runtimes -> Claude Code.

- `subscription` (default): unchanged. The SDK strips `ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN`/Bedrock/Vertex and uses the local Claude login; the CLI inherits `process.env`.
- `apiKey`: uses the active credential if its provider is `anthropic`, otherwise the newest saved Anthropic credential (decrypted by `CredentialsService`). Env: `ANTHROPIC_API_KEY` = key; `ANTHROPIC_BASE_URL` = credential base URL with trailing `/v1` stripped (Claude Code appends `/v1/messages` itself), default `https://api.anthropic.com`, always set so an ambient gateway URL is never inherited; `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_OAUTH_TOKEN`, Bedrock/Vertex/Foundry flags cleared; `CLAUDE_CONFIG_DIR` = `<dir of DATABASE_PATH>/claude-config` (created on demand, isolated from `~/.claude`). The key is never logged. With no saved Anthropic credential the run fails before spawning with `ClaudeApiKeyMissingError` (message points to Settings -> Providers).
- The setting is read at run start, so a change applies to the next run, not to a running turn.

## Windows Notes

Copilot CLI and Codex CLI install as `.cmd` shims on Windows when installed via npm. Using `spawn` with `shell: false` and `cmd /c <tool> [args]` ensures:
- No shell metacharacter injection (args passed as array, not interpolated string)
- No Node.js `DeprecationWarning` about shell: true
- Consistent behaviour with `execFile` pattern used elsewhere

Gemini CLI and Claude Code install as proper binaries on all platforms — no wrapper needed.
