# Agent testing guide (fast start)

Orientation for coding agents: how Kalio fits together and how to test a change. It links to canonical docs instead of copying them. Repo rules live in `AGENTS.md` (sections 10-11); commands and stacks in [local-dev-guide.md](local-dev-guide.md); the general manual-testing flow in [../testing-kalio.md](../testing-kalio.md).

## 1. Architecture at a glance

- Monorepo: pnpm + Turborepo. `apps/kalio-api` (NestJS), `apps/kalio-web` (React/Vite), `apps/e2e` (Playwright), `packages/@kalio/types` (shared contracts), `packages/@kalio/sdk`.
- API modules live in `apps/kalio-api/src/modules/` (`chat`, `llm`, `tool`, `agent-flow`, `architecture`, `raapp`, `image`, `mcp`, `memory`, `hitl`, `vfs`, `cli-agent`, `credentials`, ...).
- Backend is the durable source of truth; FE chat/appflow state must be rebuildable from backend snapshots after F5/reconnect (`AGENTS.md`). All LLM traffic goes through the Socket.IO gateway, never from the frontend.
- LLM providers: `apps/kalio-api/src/modules/llm/providers/provider-factory.ts` (`createLLMProvider` switches on `openrouter`, `cometapi`, `xiaomimimo`, `openai`, `anthropic`, `ollama`, `custom`, `deepseek`, `bitnet`, plus `mock`). Mock: `providers/mock.provider.ts`.
- Config endpoint: `GET /api/llm/config` (`llm.controller.ts:29`). It reports the effective provider and its `source`.
- Native tools: `apps/kalio-api/src/modules/tool/tools/` (`*.tool.ts` / `*.tools.ts`, specs alongside). Handlers stay thin; logic goes in services.
- Settings UI: `apps/kalio-web/src/features/settings/` (`LLMPanel.tsx`, `ProviderSettingsSection.tsx`, `ModelSettingsSection.tsx`, `ImageSettingsPanel.tsx`, ...).
- Nav rail: `apps/kalio-web/src/AppNavRail.tsx` renders `data-testid="nav-<id>"` (ids include `talk`; `nav-settings` is separate, line 98).
- More depth: [application-architecture-current.md](application-architecture-current.md), [tool-architecture.md](tool-architecture.md), [chat-streaming-tools-architecture.md](chat-streaming-tools-architecture.md), [agentflow-architecture-and-workflow.md](agentflow-architecture-and-workflow.md).

## 2. Linux / cloud quick start

The repo docs are Windows-first (`.ps1` launchers, `pnpm dev/qa` call PowerShell, `package.json:6-9`). On Linux call the Node scripts directly.

| Step | Command | Notes |
|---|---|---|
| Install | `pnpm install` | Do NOT pass `--ignore-scripts`: `better-sqlite3` then has no native binding ("Could not locate the bindings file"). Recover with `pnpm rebuild`. |
| Build | `pnpm turbo run build` | Observed 7 tasks succeeding in a Linux session. |
| Live-LLM QA stack | see below | Random ports, isolated DB. |
| Status / stop | `node scripts/stack-manager.mjs status` / `stop` | `status` and `stop` are actions in `scripts/stack-manager.mjs:48-56`. |

Prerequisites: Node >= 22, pnpm >= 9 (`local-dev-guide.md`, "Prerequisites").

Live-LLM stack (pass the key through the environment, never as a CLI arg, and never print it):

```bash
LLM_PROVIDER=openai LLM_API_KEY="$OPENAI_KEY_FROM_ENV" LLM_MODEL=<model> \
LLM_BASE_URL=https://api.openai.com/v1 \
node scripts/stack-manager.mjs start --use-env-llm --force-env-llm
```

- `--use-env-llm` makes `LLM_*` from the environment win instead of defaulting to `mock`; `--force-env-llm` sets `KALIO_FORCE_ENV_LLM=1` (`scripts/stack-qa-env.mjs:12-27`). Without `--use-env-llm` the stack runs the mock provider.
- Ports default to `0` (random) outside the `prod` profile and are printed on start (`stack-manager.mjs:26-27`). Run `status` to see them again.
- `--skip-build` requires explicit `--backend-port` and `--frontend-port`, otherwise start throws (`stack-manager.mjs:390-391`).
- Verify: `curl <api>/api/llm/config` must show `source: "env"` and a masked `apiKey`. Data goes to `data/kalio-qa.db` and `data/workspaces-qa` unless `--data-root` / `--database-path` are given.
- Why CLI args are unsafe: `--provider/--model/--base-url` flags exist, but argv is visible in the process list; keep secrets in env vars.
- Stop only the stack you started: `node scripts/stack-manager.mjs stop`.

## 3. Where to look

Spec files are in `apps/e2e/tests/`. Unit specs sit next to the source.

| Feature | Source | Existing e2e | Key test ids / hooks |
|---|---|---|---|
| LLM provider settings | `apps/kalio-web/src/features/settings/ProviderSettingsSection.tsx`, `LLMPanel.tsx`, `ProviderCard.tsx`; backend `modules/llm/llm.controller.ts`, `credentials/` | `llm-panel.spec.ts`, `home-settings-dialog.spec.ts` | `add-provider-btn`, `add-provider-form`, `add-provider-apikey`, `add-provider-model`, `add-provider-test`, `add-provider-submit`, `provider-row-env`, `provider-activate-env`, `provider-edit-env`, `add-provider-submit` (= Save only), `add-provider-submit-use` (= Save and use), `provider-activate-<id>`, `provider-use-<id>`, `provider-use-env`, `provider-badge-in-use-<id>`, `provider-badge-in-use-env`, `provider-badge-not-in-use-<id>`, `provider-test-chip-<id>`, `provider-badge-available-env`, `provider-env-mock`, `provider-test-status-<id>`, `provider-check-<id>-<keyValid|modelAvailable|chat|toolCalling>`, `add-provider-check-<keyValid|modelAvailable|chat|toolCalling>` (`data-status=ok|failed|skipped`), `add-provider-test-message`, `provider-model-editor-<id>`, `provider-model-select-<id>`, `provider-model-show-all-<id>`, `provider-model-save-<id>`, `provider-list-skeleton`, `provider-in-use-skeleton`, `llm-panel-toast`, `provider-in-use-status`, `provider-in-use-line`, `provider-not-in-use-banner`, `model-show-all`, `model-source-provider`, `api-provider-badge` (Talk picker) |
| Model list | `GET /api/llm/models` and `GET /api/llm/active/models` (`llm.controller.ts:39,60`); UI `ModelSettingsSection.tsx` (fetches `/llm/active/models`, line 122, passes `options={models}` to `ModelCombobox.tsx`) | `llm-panel.spec.ts` | No client-side sort. As built, the API returns models newest-first by `created` (unix seconds) or `created_at` (ISO); undated models keep provider order after dated ones (`common/utils/model-list-sort.util.ts`, applied in `llm.controller.ts` and `CredentialsService.getModelsForProviderConfig`). |
| Chat / Talk | `apps/kalio-web/src/features/chat/`, `modules/chat/` | `ac-01-streaming.spec.ts`, `ac-12-reload-history.spec.ts`, `chat-reconnect-hydration.spec.ts` | `nav-talk`; helper `sendMessageFromComposer` in `apps/e2e/tests/helpers/test-config.ts:225` |
| Response model badge | `apps/kalio-web/src/components/ResponseModelBadge.tsx`, `SessionResponseBadges.tsx`, `responseAttribution.ts`; backend `modules/chat/response-attribution.ts`, `messages.attribution` | - (unit: `ResponseModelBadge.test.tsx`, `GraphNodeResponseBadges.test.tsx`, `response-attribution.spec.ts`) | `response-model-badge` with `data-provider`, `data-model`, `data-runtime-kind`; label `provider · model` (CLI runtimes: `Claude Code CLI · model`). Appears on assistant `message-bubble`, `agent-turn-bubble`, `architecture-final-answer`, `workflow-trace-*`, `graph-node-*`, the inspector, child-session header and Canvas AgentFlow/sub-agent cards; absent on legacy messages. |
| AgentFlow / Architect | `modules/agent-flow/`, `modules/architecture/`, `tool/tools/run-sub-agentflow.tool.ts`; FE architect features | `agentflow-goal-guard.spec.ts`, `architecture-chat-subagent-turn.spec.ts` | `architect-*` ids (e.g. `architect-chat-message`, `architect-executed-route`), `tool-call-bubble` with `data-tool-name="run_sub_agentflow"`. Mock directive in the prompt: `[[mock:tool:run_sub_agentflow]]` (used at `agentflow-goal-guard.spec.ts:493`). |
| Image generation | `tool/tools/image-generate.tool.ts`, `modules/image/image-generation.service.ts`, `image-config.service.ts`; UI `ImageSettingsPanel.tsx` | `image-settings-integrations.spec.ts` | `settings-tab-image`, `settings-modal`. Default model `flux-schnell` (`image-config.service.ts:15`); `gpt-image-*` handled in `image-generation.service.ts:81,326`. |
| RAApp | `tool/tools/raapp-create.*`, `raapp-draft.tools.ts`, `raapp-crud.tools.ts`, `modules/raapp/`; spec [raapp-design-current.md](raapp-design-current.md) | `ac-10-raapp-rendering.spec.ts`, `raapp-qa-interactive-session-fallback.spec.ts`, `ac-raapp-ecs-live.spec.ts` | - |
| Mermaid | `apps/kalio-web/src/components/markdown/MermaidDiagram.tsx` (lazy `import('mermaid')`), routed from `MarkdownViewer.tsx` for ```` ```mermaid ```` blocks; unit spec `MermaidDiagram.test.tsx` | none | `mermaid-diagram` (rendered SVG), `mermaid-error` (invalid/incomplete syntax, raw code shown). |
| Claude runtime auth (Agent SDK / Claude Code CLI) | `modules/credentials/claude-auth*.ts`, `modules/cli-agent/cli-agent.service.ts`, `modules/agent-runtime/claude-agent-sdk.llm-source.ts`; UI `ClaudeAuthModeSetting.tsx` in Settings -> Agent runtimes -> Claude Code | unit specs only (`claude-auth*.spec.ts`, `ClaudeAuthModeSetting.test.tsx`); live smoke 2026-12-12: `claude -p ... --model claude-haiku-5-5` with the built env returned `KALIO_CLI_OK`, end_turn, about $0.0056 | Select "Authentication" (`subscription` / `apiKey`); `apiKey` needs a saved Anthropic provider credential. Set `ANTHROPIC_BASE_URL` from the credential; container env gateways are not inherited. |
| Remote / Relay (Android companion) | `apps/kalio-relay/src/` (Rust relay), `apps/kalio-remote/src/` (React client), `modules/remote-relay/` (host connector, `remote-session-launch.service.ts`), `modules/chat/remote-supervision.chat-adapter.ts`; spec [remote-supervision-mvp.md](remote-supervision-mvp.md) | none in `apps/e2e`; unit/integration: `cd apps/kalio-relay && cargo test && cargo clippy --all-targets -- -D warnings`, `cd apps/kalio-api && npx vitest run src/modules/remote-relay`, `cd apps/kalio-remote && npx vitest run && npx tsc --noEmit` | Live recipe below the table. Remote test ids: `new-chat-button`, `new-chat-persona`, `new-chat-workflow`, `new-chat-project`, `new-chat-profile`, `new-chat-prompt`, `new-chat-send`; sheet name `New chat`. |

UI smoke without a relay: from `apps/kalio-remote`, `npx vite build`, then `KALIO_REMOTE_WORKSPACE_PLAYWRIGHT=1 node ../../scripts/remote-supervision-ui-smoke.mjs`. Remote hides the mock provider on purpose, so a live new-chat test needs a saved provider; a local OpenAI-compatible stub with provider `custom` is enough.

Remote / Relay live recipe (verified 2026-12-26; use a scratch directory outside the repo for env files and tokens, never commit them):

1. `cd apps/kalio-relay && cargo build --release`. Pick ports, e.g. relay `127.0.0.1:48731`, Remote preview `48732`. Generate a 64-hex agent token; run the relay with `KALIO_RELAY_AGENTS_JSON='{"qa-host":"<sha256 hex of token>"}'`, `KALIO_RELAY_BIND`, `KALIO_RELAY_DATA=<scratch>/relay.sqlite` and `KALIO_RELAY_ALLOWED_ORIGINS='["http://127.0.0.1:48732"]'` (`(set -a; . relay.env; set +a; ./target/release/kalio-relay)`).
2. Restart the QA stack with the host env: `KALIO_REMOTE_RELAY_ENABLED=true` (or `1`), `KALIO_REMOTE_RELAY_INSTANCE_ID=qa-host`, `KALIO_REMOTE_RELAY_TOKEN=<64 hex>`, `KALIO_REMOTE_RELAY_URL=ws://127.0.0.1:48731/v1/agent/qa-host`, `KALIO_CONTROL_PLANE_TOKEN=<64 hex>`, then `node scripts/stack-manager.mjs stop` and `start --backend-port 0 --frontend-port 0`. The backend log must show `Remote relay connected and authenticated`.
3. Remote web: `cd apps/kalio-remote && npx vite build --outDir <dir> && npx vite preview --outDir <dir> --host 127.0.0.1 --port 48732`.
4. Pair: `POST /api/remote-relay/pairing` on the backend with `Authorization: Bearer <control token>`; enter the relay URL and code under Menu, Pair a computer. Drive with Playwright at 390x844, deviceScaleFactor 2 (Android bridge stub: provide `window.androidBridge` and a `Capacitor.PluginHeaders` RemoteVault stub, or the vault is unavailable in a browser and hosts are memory-only).
5. Checks: session list and thread; approve/deny a HITL request; **New chat** with a non-default persona and in workflow mode, then compare persona, provider and workflow in the Kalio web Talk list; negative frames over a raw device WebSocket (oversize prompt, bad mode, unknown ids, burst over 6/min, spoofed `deviceId`); stop the relay and confirm Remote shows Offline with the new-chat button disabled.
6. Finish: restart the stack WITHOUT the relay env (`env -u KALIO_REMOTE_RELAY_ENABLED ...`; an exported variable otherwise reaches the child), and stop the relay and preview processes by pid.

Env-provider row rule: `buildLLMPanelDerivedState` (`LLMPanel.derived.ts`) shows the env row (`provider-row-env`) whenever `GET /api/llm/env-default` reports `available=true` and the provider is not `mock` (badge `In use` iff `/llm/config` `source=env`, else `Available`); for `mock` it shows the `provider-env-mock` notice instead. The card test now calls `POST /api/credentials/:id/test-agent` and the add-form test `POST /api/credentials/test`; both return a `checks` checklist.

## 4. Test ladder

Run the cheapest rung that proves the change, then climb. Prefer single files during iteration (`AGENTS.md`).

| Rung | Command | Source |
|---|---|---|
| Unit, one file | `cd apps/kalio-api && npx vitest run <path>` (same in `apps/kalio-web`) | each app has `"test": "vitest run"` |
| Typecheck | `pnpm turbo run typecheck` | `AGENTS.md` section 10 |
| Lint | `pnpm turbo run lint` | `AGENTS.md` section 10 |
| Build | `pnpm turbo run build` | `AGENTS.md` section 10 |
| Local gate | `pnpm test` (`scripts/run-test-gate.mjs`) | builds `@kalio/types`/`@kalio/sdk`, then preflight and workspace tests |
| Mock E2E | `pnpm test:e2e` | `apps/e2e/scripts/run-playwright-with-stack.mjs`; self-contained, random ports, mock LLM |
| Live-LLM manual QA | stack from section 2 + Playwright screenshots | `docs/agent-skills/kalio-manual-qa.md` |

Notes:
- Mock E2E proves UI/runtime wiring only, not model quality (`../testing-kalio.md`).
- Playwright env knobs (from `apps/e2e/playwright.config.ts`): `KALIO_PLAYWRIGHT_EXTERNAL_SERVER=1` skips the built-in `webServer`; `KALIO_PLAYWRIGHT_REUSE_SERVER=1` reuses one; `PLAYWRIGHT_BASE_URL` / `PLAYWRIGHT_API_ORIGIN` / `TEST_API_URL` must agree; `KALIO_PLAYWRIGHT_BROWSER_EXECUTABLE_PATH` / `KALIO_PLAYWRIGHT_BROWSER_CHANNEL` pick the browser; workers default to 1.
- Fixed ports 3016/5188/3316/5288 are rejected by the Playwright launcher unless `KALIO_PLAYWRIGHT_ALLOW_LEGACY_PORTS=1` (`start-playwright-stack.mjs:13,44-62`).
- Before any paid/live AgentFlow run complete [agentflow-paid-run-readiness-checklist.md](agentflow-paid-run-readiness-checklist.md); mock E2E and the local gate come first (`AGENTS.md` section 11).
- Chat/appflow changes: verify from the FE (Talk, Session Panel, Execution Graph), not only API polling; include an F5/reconnect check.

## 5. Provider API facts for tests (dated 2026-12-12)

| Fact | Repo evidence |
|---|---|
| OpenAI rejects `max_tokens` on newer models; use `max_completion_tokens`. | `openai.provider.ts:8-10` switches on hostname `api.openai.com`; regression test `openai.provider.spec.ts:22-26`. Custom base URLs keep `max_tokens` (spec line 28). |
| Anthropic offers no embeddings endpoint and no image generation. | External fact, not verifiable from the repo. Only observation: neither `memory/embedding.providers.ts` nor `modules/image/*.ts` mentions Anthropic. |

## 6. Playwright tips

- Inspect the live accessibility tree first and derive selectors from observed controls; do not guess.
- Close the browser in `finally` so a failed locator does not leave capture processes running.
- For screenshots meant for humans, use `deviceScaleFactor: 2`.
- When saving failure artifacts, copy with absolute paths and verify the copy before the next run (which clears `test-results`).
- On Windows, do not launch `vite dev` with piped output; build the frontend and use `vite preview` (`AGENTS.md` section 11).
