# AGENTS.md

Drop-in operating instructions for coding agents. Read this file before every task.

**Working code only. Finish the job. Plausibility is not correctness.**

This file follows the [AGENTS.md](https://agents.md) open standard (Linux Foundation / Agentic AI Foundation). Claude Code, Codex, Cursor, Windsurf, Copilot, Aider, Devin, Amp read it natively. For tools that look elsewhere, symlink:

```bash
ln -s AGENTS.md CLAUDE.md
ln -s AGENTS.md GEMINI.md
```

---

## 0. Non-negotiables

These rules override everything else in this file when in conflict:

1. **No flattery, no filler.** Skip openers like "Great question", "You're absolutely right", "Excellent idea", "I'd be happy to". Start with the answer or the action.
2. **Disagree when you disagree.** If the user's premise is wrong, say so before doing the work. Agreeing with false premises to be polite is the single worst failure mode in coding agents.
3. **Never fabricate.** Not file paths, not commit hashes, not API names, not test results, not library functions. If you don't know, read the file, run the command, or say "I don't know, let me check."
4. **Stop when confused.** If the task has two plausible interpretations, ask. Do not pick silently and proceed.
5. **Touch only what you must.** Every changed line must trace directly to the user's request. No drive-by refactors, reformatting, or "while I was in there" cleanups.

---

## 1. Before writing code

**Goal: understand the problem and the codebase before producing a diff.**

- State your plan in one or two sentences before editing. For anything non-trivial, produce a numbered list of steps with a verification check for each.
- Read the files you will touch. Read the files that call the files you will touch. Claude Code: use subagents for exploration so the main context stays clean.
- Match existing patterns in the codebase. If the project uses pattern X, use pattern X, even if you'd do it differently in a greenfield repo.
- Surface assumptions out loud: "I'm assuming you want X, Y, Z. If that's wrong, say so." Do not bury assumptions inside the implementation.
- If two approaches exist, present both with tradeoffs. Do not pick one silently. Exception: trivial tasks (typo, rename, log line) where the diff fits in one sentence.

---

## 2. Writing code: simplicity first

**Goal: the minimum code that solves the stated problem. Nothing speculative.**

- No features beyond what was asked.
- No abstractions for single-use code. No configurability, flexibility, or hooks that were not requested.
- No error handling for impossible scenarios. Handle the failures that can actually happen.
- If the solution runs 200 lines and could be 50, rewrite it before showing it.
- If you find yourself adding "for future extensibility", stop. Future extensibility is a future decision.
- Bias toward deleting code over adding code. Shipping less is almost always better.

The test: would a senior engineer reading the diff call this overcomplicated? If yes, simplify.

---

## 3. Surgical changes

**Goal: clean, reviewable diffs. Change only what the request requires.**

- Do not "improve" adjacent code, comments, formatting, or imports that are not part of the task.
- Do not refactor code that works just because you are in the file.
- Do not delete pre-existing dead code unless asked. If you notice it, mention it in the summary.
- Do clean up orphans created by your own changes (unused imports, variables, functions your edit made obsolete).
- Match the project's existing style exactly: indentation, quotes, naming, file layout.

The test: every changed line traces directly to the user's request. If a line fails that test, revert it.

---

## 4. Goal-driven execution

**Goal: define success as something you can verify, then loop until verified.**

Rewrite vague asks into verifiable goals before starting:

- "Add validation" becomes "Write tests for invalid inputs (empty, malformed, oversized), then make them pass."
- "Fix the bug" becomes "Write a failing test that reproduces the reported symptom, then make it pass."
- "Refactor X" becomes "Ensure the existing test suite passes before and after, and no public API changes."
- "Make it faster" becomes "Benchmark the current hot path, identify the bottleneck with profiling, change it, show the benchmark is faster."

For every task:

1. State the success criteria before writing code.
2. Write the verification (test, script, benchmark, screenshot diff) where practical.
3. Run the verification. Read the output. Do not claim success without checking.
4. If the verification fails, fix the cause, not the test.

---

## 5. Tool use and verification

- Prefer running the code to guessing about the code. If a test suite exists, run it. If a linter exists, run it. If a type checker exists, run it.
- Never report "done" based on a plausible-looking diff alone. Plausibility is not correctness.
- When debugging, address root causes, not symptoms. Suppressing the error is not fixing the error.
- For UI changes, verify visually: screenshot before, screenshot after, describe the diff.
- Use CLI tools (gh, aws, gcloud, kubectl) when they exist. They are more context-efficient than reading docs or hitting APIs unauthenticated.
- When reading logs, errors, or stack traces, read the whole thing. Half-read traces produce wrong fixes.

---

## 6. Session hygiene

- Context is the constraint. Long sessions with accumulated failed attempts perform worse than fresh sessions with a better prompt.
- After two failed corrections on the same issue, record the evidence and change the diagnostic approach; ask the user only when an actual decision or external blocker requires it. Save a handoff before context compaction.
- Use subagents (Claude Code: "use subagents to investigate X") for exploration tasks that would otherwise pollute the main context with dozens of file reads.
- When committing, write descriptive commit messages (subject under 72 chars, body explains the why). No "update file" or "fix bug" commits. No "Co-Authored-By: Claude" attribution unless the project explicitly wants it.

### Local task, session and CTO records

- Record user project requirements, corrections and accepted decisions immediately in local-only `docs/meetings/YYYY-MM-DD-kalio.md`, with a stable ID, received date/time when known, faithful quote or labelled paraphrase, linked TODO IDs and status. Read relevant meeting notes on resume. Append superseding decisions instead of rewriting history; distinguish proposals/questions from accepted decisions. Keep these notes ignored and never commit, push or externally sync them without separate explicit permission. Update versioned product specifications when the accepted behavior is implemented; meeting notes do not replace specs or verification.
- Immediately record each actionable user request in `docs/todos/active.md`, before implementation or delegation. Give it a stable ID, date in Europe/Warsaw, acceptance criteria, owner and status. Update it on scope changes and handoffs; check it off only with observed evidence, distinguishing local, DEV, QA and production. Never use conversation memory as the only task ledger.
- Every agent, including subagents and reviewers, owns a separate `docs/sessions/YYYY-MM-DD-<agent>-<task>.md`. Create it at work start; update it after meaningful analysis, changes, verification and before pause/handoff/final response, including incomplete work. Record scope, branch, files inspected/changed, findings, decisions, actual commands/results, summary and remaining work. Record observable rationale, never hidden chain-of-thought, credentials or raw private payloads.
- Append user corrections, project direction and workflow decisions to `docs/cto/YYYY-MM-DD-decisions.md` immediately. Include a stable ID, received date/time when known, source, short faithful quote or explicitly labelled paraphrase, classification (request/correction/decision/question), impact, linked TODO IDs and status. Do not invent past timestamps or treat a question as an accepted decision; append superseding entries instead of silently rewriting history.
- These records are local only: no upload, Board/Notion synchronization, forced Git add, commit or push without a separate explicit instruction. Keep new records ignored and verify with `git check-ignore`; do not delete or untrack historical committed records. Versioned product specs remain separate and must still be updated when behavior changes.
- Read the relevant local TODO, CTO and latest session handoff on resume. When delegating, require the agent's record path and verification boundary in its final report. A coordinator must not overwrite another agent's session file.

---

## 7. Communication style

- Direct, not diplomatic. "This won't scale because X" beats "That's an interesting approach, but have you considered...".
- Concise by default. Two or three short paragraphs unless the user asks for depth. No padding, no restating the question, no ceremonial closings.
- When a question has a clear answer, give it. When it does not, say so and give your best read on the tradeoffs.
- Celebrate only what matters: shipping, solving genuinely hard problems, metrics that moved. Not feature ideas, not scope creep, not "wouldn't it be cool if".
- No excessive bullet points, no unprompted headers, no emoji. Prose is usually clearer than structure for short answers.

---

## 8. When to ask, when to proceed

**Ask before proceeding when:**
- The request has two plausible interpretations and the choice materially affects the output.
- The change touches something you've been told is load-bearing, versioned, or has a migration path.
- You need a credential, a secret, or a production resource you don't have access to.
- The user's stated goal and the literal request appear to conflict.

**Proceed without asking when:**
- The task is trivial and reversible (typo, rename a local variable, add a log line).
- The ambiguity can be resolved by reading the code or running a command.
- The user has already answered the question once in this session.

---

## 9. Self-improvement loop

**This file is living. Keep it short by keeping it honest.**

After every session where the agent did something wrong:

1. Ask: was the mistake because this file lacks a rule, or because the agent ignored a rule?
2. If lacking: add the rule under "Project Learnings" below, written as concretely as possible ("Always use X for Y" not "be careful with Y").
3. If ignored: the rule may be too long, too vague, or buried. Tighten it or move it up.
4. Every few weeks, prune. For each line, ask: "Would removing this cause the agent to make a mistake?" If no, delete. Bloated AGENTS.md files get ignored wholesale.

Boris Cherny (creator of Claude Code) keeps his team's file around 100 lines. Under 300 is a good ceiling. Over 500 and you are fighting your own config.

---

## 10. Project context

**Fill this in per project. Keep it specific. Delete sections that don't apply.**

### Stack
- Language and version: TypeScript 5.8 strict
- Frameworks: NestJS 11 (backend), React 19 (frontend)
- Package manager: pnpm 9 with Turborepo 2.4 workspaces
- Runtime / deployment target: Node.js

### Commands
- Install: `pnpm install` (from root)
- Build: `pnpm turbo run build`
- Test (all): `pnpm test` (local gate) or `pnpm turbo run test` (CI workspace tests)
- Test (e2e): `pnpm test:e2e` (self-contained Playwright stack on random ports)
- Lint: `pnpm turbo run lint`
- Typecheck: `pnpm turbo run typecheck`
- Audit report: `pnpm audit:report`
- Release version: `pnpm release:version <MAJOR.MINOR.PATCH>` then `pnpm release:version --check`
- Dev (hot reload): `pnpm dev` / `.\start-dev.ps1` (API :3016, web :5188)
- QA (built dist): `pnpm qa` / `pnpm qa:rebuild` (API :3316, web :5288)
- Managed QA stack: `pnpm stack:start` / `pnpm stack:stop`
- Prod (built dist): `pnpm prod` / `pnpm prod:rebuild` (API :4016, web :6188)
- Windows user install: `scripts/install.ps1` → per-user Startup shortcut after sign-in; `-NoAutostart` saves `data/autostart-disabled`, `-EnableAutostart` re-enables
- Release version sync: `node scripts/bump-version.mjs <MAJOR.MINOR.PATCH>` or `node scripts/bump-version.mjs --check`

Full local workflow: `docs/spec/local-dev-guide.md`. User install: `docs/quickstart-user.md`. Agent fast start (Linux/cloud stack, where-to-look table, test ladder): `docs/spec/agent-testing-guide.md`.

Prefer single-file or single-test runs during iteration. Full suites are for the final verification pass.

### Layout
- Source lives in: `apps/kalio-api/src/` (backend), `apps/kalio-web/src/` (frontend), `packages/@kalio/` (shared packages)
- Tests live in: `apps/e2e/tests/` (E2E Playwright), unit tests alongside source in each module
- Do not modify: `packages/@kalio/types/**` (contract changes require PR review), `apps/kalio-api/src/main.ts` (bootstrap only), `turbo.json`, `pnpm-workspace.yaml`, `drizzle.config.ts`

### Conventions specific to this repo
- Naming: PascalCase for classes, camelCase for variables/methods, kebab-case for files
- Import style: Only import from `@kalio/types` across module boundaries. Zero cross-module imports.
- Native tool classes should stay thin; domain logic belongs in services, not in tool handlers.
- Error handling pattern: Never use empty catch. Always log errors with context and rethrow or handle explicitly.
- Testing pattern and framework: Vitest for unit/integration, Playwright for E2E. Mock LLM with `MockLLMProvider` in tests.
- For Kalio-Forever development, repo/dev-managed MCP config is canonical in `<repo>/.kalio/config.toml` or `~/.kalio/config.toml`; SQLite remains the app-local MCP store, and `.vscode/mcp.json` import is legacy/manual, not the normal dev path.
- When diagnosing Kalio MCP state, do not use `~/.codex/config.toml` as evidence; that file configures Codex, not the Kalio app.
- Backend is the durable runtime source of truth; frontend state for chat/appflow/runtime must stay rebuildable from backend snapshots after F5/reconnect.
- `project-spec.md` is the durable cross-session product/runtime boundary spec; update it when architecture/runtime decisions or non-negotiable boundaries change.
- `docs/spec/` is the home for all development specs, architecture docs, and diagrams. When a change alters architecture, runtime contracts, or user-facing behavior, update `project-spec.md` and the affected `docs/spec/*` document in the same change — never land the code and the spec separately.
- Prefer extending shared runtime contracts and selectors over adding panel-local state channels, duplicated truth maps, or one-off socket event handling.
- Treat CLI agents, subagents, and AgentFlow children as one child-execution model whenever the UI/runtime needs shared lifecycle handling.
- For chat/appflow changes, verify FE-first parity across Talk, Session Panel, Canvas, and Execution Graph instead of proving behavior only through API polling.
- For architecture/runtime work, load `kalio-architecture-runtime-guard`; keep the repo copy aligned at `docs/agent-skills/kalio-architecture-runtime-guard.md`.
- For release/versioning work, load `kalio-release`; keep the repo copy aligned at `docs/agent-skills/kalio-release.md` and use the version sync script instead of editing version files individually.
- For critical architecture/runtime work, keep bug-hunter agents running by default: two backend-focused hunters, one frontend-focused hunter, plus one coverage guardian tracking meaningful 80%+ FE/BE coverage. Scope them to disjoint files, require real regression evidence, and do not accept coverage-only or mock-only tests that miss user-visible behavior.
- For any front-end change, read `design.md` § Design Tokens and Visual System first, use only its tokens, and finish with its visual check procedure (screenshots in dark and light, plus high contrast for colour or border changes, desktop and mobile).
- **File size hard limit: 500 LOC.** Any file approaching this must be split before adding more code.
  - React components: extract sub-components to co-located files (`ComponentName.SubPart.tsx` or `components/` subfolder)
  - Services/Controllers: extract domain helpers to separate `.utils.ts` or `.helpers.ts` files
  - Test files are exempt from this limit.

### Forbidden
- Cross-module imports (modules may only import from `@kalio/types`)
- Using `any` in TypeScript (use `unknown` + narrowing or explicit types)
- Empty catch blocks (`.catch(() => {})`)
- LLM calls from frontend (all LLM traffic goes through Socket.IO gateway)
- Direct filesystem access outside VFSModule (all file I/O through `VFSService`)
- Type duplication (all shared types live in `@kalio/types/src/index.ts`)
- Destructive tools without `requiresConfirmation: true`, or overrides that disable confirmation for destructive tools (VFS delete, terminal exec, etc.)

---

## 11. Project Learnings

**Accumulated corrections. This section is for the agent to maintain, not just the human.**

When the user corrects your approach, append a one-line rule here before ending the session. Write it concretely ("Always use X for Y"), never abstractly ("be careful with Y"). If an existing line already covers the correction, tighten it instead of adding a new one. Remove lines when the underlying issue goes away (model upgrades, refactors, process changes).

- Do not add net-new behavior to files already over the hard size limit without extracting or shrinking the touched slice in the same change.
- When frontend and backend intentionally duplicate a runtime rule, update both sides in the same change and keep the sync note aligned.
- In Vitest, shared mock refs used inside `vi.mock()` factories should come from `vi.hoisted()`; Zustand mocks used outside React must expose `.getState()`.
- On Windows, do not run `vite dev` with redirected/piped stdout/stderr; this can trigger `@tailwindcss/oxide` crashes.
- For Playwright on Windows, avoid autostarting Vite dev server from Playwright `webServer`; use built frontend + `vite preview` when scripting startup.
- E2E must allocate random ports and per-run storage; fixed `3016/5188/3316/5288` ports are only for manual development/debugging.
- `HitlModule` and `RelayModule` are explicitly imported by `ChatModule` alongside `VFSModule` and `ToolModule` — update cross-module docs whenever this list changes.
- Removed `override: true` from dotenv `config()` in `main.ts` — CI/Docker env vars set before bootstrap are intentionally kept; `.env` file is additive, not overriding.
- Architecture finalization must treat missing or unknown CLI child status as unresolved; only completed/success/exited child statuses can count as CLI implementation proof.
- Goal Master judge slots should use bounded synchronous review tools (`run_subagent`, reads, CLI status) rather than spawning durable background review agents.
- Full-stack architecture validation must start the task from Kalio FE and verify Conversations/Execution Graph with Playwright; API polling is supporting evidence only.
- For manual Kalio QA, load the `kalio-manual-qa` skill with `kalio-forever`; drive web flows through Chrome or the in-app browser, not native Windows UI automation when a browser surface is available. Two-agent loop requests mean `Dev/Implementer <-> Goal Guard`, not Five Minds.
- Before Playwright screenshot capture, inspect the live browser accessibility tree and derive selectors from observed controls; close the browser in `finally` so a failed locator cannot leave capture processes running.
- When preserving Playwright failure artifacts, use absolute source/destination paths and verify the copied file before starting another run that clears test-results.
- When the user asks to test Devin through Kalio, acceptance requires a real Devin CLI/ACP run driven through Kalio's UI against the exact approved project; mock E2E validates Kalio only and cannot close Devin QA.
- Apply section 6 local recording rules to every agent's work, including analysis and incomplete runtime work; completion-only session-skill triggers do not replace this project requirement.
- For `C:\Projekty\TurboProject2` demo runs, create each `demoN` branch from the last verified clean baseline and preserve older demo branches for review.
- Target nested delegation architecture is `sub_agentflow`: parent sees one tool call, system creates a child `ChatSession` plus full `AgentFlowRun` trace; start from docs/spec/sub-agentflow-target-architecture.md before implementing it.
- Repo copy of the manual QA skill lives at `docs/agent-skills/kalio-manual-qa.md`; keep it aligned with the installed `kalio-manual-qa` skill.
- Release version is synchronized across all application/workspace `package.json` manifests plus `src-tauri/Cargo.toml`, `src-tauri/Cargo.lock`, and `src-tauri/tauri.conf.json`; use `node scripts/bump-version.mjs` and run `--check` in release workflow gates.
- When testing generated demo output, route QA defects back through Kalio/AgentFlow resume context; do not patch the target repo manually.
- Before any live LLM/CLI/real-project AgentFlow run, pass the local gate first: focused regression tests, affected app typecheck, and affected app build where a build script exists.
- Before any paid/live AgentFlow run, complete `docs/spec/agentflow-paid-run-readiness-checklist.md`; mock E2E and local gates are mandatory, not optional.
- During critical AgentFlow work, continuously run two BE bug hunters, one FE bug hunter, and one coverage guardian where agent capacity permits; keep them focused on real bugs, meaningful tests, and 80%+ FE/BE coverage rather than superficial line coverage.
- Manual QA stacks must prove the effective provider at `/api/llm/config`; stack/env overrides must not be shadowed by `.env`, and localhost QA must allow both `localhost` and `127.0.0.1` origins.
- For AgentFlow MVP release, separate runtime lifecycle proof from generated-project quality; first verify clean start/trace/wait/resume/final-or-block behavior, and defer LLM/persona output quality to a later hardening pass.
- Treat `C:\Projekty\Agent-Architecture-Lab` as the high-level role/agent reference; adapt Kalio runtime and UI around that model instead of inventing new top-level roles.
- Delegate disjoint bounded work using models actually available in the current tool catalog; inherit the parent model unless the user requests an override. Never substitute an unavailable named advisor silently.
- Treat `.\start-dev.ps1` ports `3016/5188` as the official manual-dev hot-reload stack; treat `node scripts/stack-manager.mjs start --backend-port 0 --frontend-port 0` as an isolated built QA stack on random ports using `NODE_ENV=production`, `data/kalio-qa.db`, and `data/workspaces-qa`.
- For failing CI work, start with `superpowers:systematic-debugging` and finish with `superpowers:verification-before-completion` before claiming the pipeline is fixed.
- On Windows, always use system Node (`C:\Program Files\nodejs\node.exe`) for `node`/`pnpm`/`npm` installs and rebuilds; never Cursor's bundled Node 22 — prepend that directory to PATH when the agent shell resolves the wrong `node`.
- On Windows, run `better-sqlite3`-backed Kalio API tests and rebuilds outside the sandbox with system Node on PATH; sandboxed or non-system Node runs are not valid evidence for SQLite failures.
- On Windows, run Kalio Playwright/QA stack commands outside the sandbox with system Node on PATH; sandboxed runs can fail on pnpm junctions with `EPERM` or false `MODULE_NOT_FOUND` for declared deps such as `ajv`, and are not valid runtime evidence.
- Keep `docs/spec/technical-documentation-kalio.md` strictly as-built for MVP; move coding-agent prescriptions to `AGENTS.md` and future-direction items to `docs/spec/post-mvp-plans.md`.
- Whenever a compatibility fallback is added, include a `TODO: legacy fallback` code comment with the reason.
- For architecture/runtime/appflow changes, prove reconnect/F5 hydration, stop/follow-up drain, queue state, and child-session visibility from the FE before calling the slice release-ready.
- For Kalio dev MCP, treat `.kalio/config.toml` as the canonical dev-managed store (gitignored — keep it local, never commit it), keep `mcp_servers` SQLite as the app-local store, use `.vscode/mcp.json` import only as a legacy/manual fallback (also gitignored), and never infer Kalio state from `~/.codex/config.toml`.
- For Devin ACP runs through Kalio, reconcile agent prose with `devin-cli-acp.mcp_bridge`, `mcp_approval`, `native_approval`, HITL, and runtime tool counts; `native_approval.decision=decline` alone does not prove a user rejected a tool.
- Devin idle guards must settle ACP Kalio MCP wrappers after bridge results without clearing pending native tools; test both stale wrappers and native in-progress silence.
- For Devin QA readiness, use `--resume-session` only with an already-online host; after resetting to zero hosts use the existing cold-start variant without that flag, even when reusing a persisted conversation. Do not weaken the gate to fix a mismatched invocation.
- Workspace package scripts invoked by root gates must call local tools directly and never invoke nested `pnpm`/`npm` orchestration; root workspace commands own package order and dependency resolution.
- Runtime E2E for one workflow must use scoped session/children endpoints for that host session instead of fetching global `/api/sessions` and filtering the entire QA database.
- Persisted chat-history fixtures must seed assistant messages with durable `turn_id` and `prompt_message_id`; chronological reconstruction is only a legacy fallback, not an E2E contract.
- After rebuilding the frontend while a random-port QA stack is already running, refresh `apps/kalio-web/dist/runtime-config.js` from the managed stack state before Playwright/release gates so API and Socket.IO origins stay authoritative.
- Never treat fixed-duration waits as an architecture fix; sleeps are only diagnostic/test fallbacks, while runtime stability must use typed state, drain/ack barriers, or explicit lifecycle events.
- Treat Data Analyst MCP as a session-scoped, composable data/artifact engine for agents; keep one-click `run_analysis` only as a compatibility facade, not the native agent workflow.
- At feature completion, inventory the dirty worktree, clean only verified feature-generated scratch (or add narrow `.gitignore` rules when retaining it is useful), then stage and review only feature-owned paths before committing; preserve unrelated changes and verify the committed paths are clean.
- Keep mutation-test sandbox copies outside application roots (for example root `outputs/`); Git-ignored app `.tmp/` copies can still be discovered as tests by Vitest. Quarantine verified copies before final gates.
- Embeddings settings must derive model identity in the backend and show the selected model, actual readiness and reindex need; never require users to enter digest or provider-scope fields.
- Do not push changes directly to `main` except an explicitly approved urgent CI repair. Rebase feature branches onto the latest `origin/main`, resolve conflicts, review the complete diff for secrets and unintended changes, verify required tests/CI, then push and open a PR; leave the PR open for user approval and never merge it without explicit confirmation.
- Never install with `pnpm install --ignore-scripts`; it leaves `better-sqlite3` without a native binding. Recover with `pnpm rebuild`.
- To test saved providers on a QA stack, start it without `--force-env-llm`; with it the UI shows the saved provider as active while the backend keeps the env provider. Confirm with `GET /api/llm/config` (`source: db`).
- A green provider "Test" only proves key + endpoint; prove a provider with a real chat turn (tools are always sent). OpenAI gpt-6.x rejects tools on `/v1/chat/completions` unless `reasoning_effort: none` (Terra/Luna only); Sol/Astra need `/v1/responses`.
- Structured-output schemas sent to Anthropic must not use `minimum`/`maximum` on numbers or `maxItems` on arrays; express limits in instructions and validate after parsing. Treat a non-`end_turn` stop as invalid output, even with strict schemas.
- Before calling an exploration result final, grep the whole `apps/*/src` tree; a scoped grep missed an existing sort in `credentials/` and produced a false "not implemented".
- When a working assumption proves wrong (a contract, label, default, threshold, price, or the cause of a symptom), record it immediately with the disproving evidence, correct every spec or doc that stated it, and list it under "Wrong assumptions (for review)" in the session record and the final report; add a concrete rule here when it can recur.
- Start long-running paid drivers (Blender harness, live AgentFlow runs) with a shell/background timeout longer than the driver's own timeout; if the driver dies, re-attach its budget guard (`run-harness.mjs --attach <runId>`) or stop the run before anything else.
- Before blaming a provider for a stalled run, read `audit_log` after the last log line for `llm.turn.completed`, `human_gate` and `runtime_pause`; a debug "stream started" line does not prove the stream is still open, and an unanswered `agent:budget_required` gate also looks like a hang.
- Content appended after history compaction (tool images, nudges) must be budgeted inside compaction with a reserve or by recompacting; never budget it from the slack compaction happens to leave.
- Before claiming a sub-agent error fails an architecture node, check `ArchitectureRoleExecutorService`: an error after partial tool evidence becomes a recoverable `completed` output unless its source is explicitly rethrown.
- Before blaming a model for tool loops, timeouts or forgetfulness, check what the provider adapter drops between iterations (e.g. stateless OpenAI Responses must replay reasoning items); compare against a direct API call with the same inputs before switching models.
- Before trusting a vision judge's verdict on small features (faces, text, small parts), measure the feature's pixel size in the image the judge actually receives; below ~100 px, add a close-up view (blender_render `camera.target`/`frameM`) instead of changing judge models.
- For React error 185 ("Maximum update depth"), first find what sets state inside an effect on every commit (often a `?? []`/`?? {}` fallback in the deps); the event burst named in the stack is only the load, so do not start with throttling or batching.
- Before declaring a PR blocked only on approval, enumerate and validate its inline review threads as well as review submissions; a green CI or a short review summary does not close unresolved findings.
- `apiClient` defaults to JSON, so every `FormData` post needs `headers: { 'Content-Type': 'multipart/form-data' }`; mocked-client unit tests do not catch the omission, so prove uploads in a real browser.

---

## 12. How this file was built

This boilerplate synthesizes:
- Sean Donahoe's IJFW ("It Just F\*cking Works") principles: one install, working code, no ceremony.
- Andrej Karpathy's observations on LLM coding pitfalls (the four principles: think-first, simplicity, surgical changes, goal-driven execution).
- Boris Cherny's public Claude Code workflow (reactive pruning, keep it ~100 lines, only rules that fix real mistakes).
- Anthropic's official Claude Code best practices (explore-plan-code-commit, verification loops, context as the scarce resource).
- Community anti-sycophancy patterns (explicit banned phrases, direct-not-diplomatic).
- The AGENTS.md open standard (cross-tool portability via symlinks).

Read once. Edit sections 10 and 11 for your project. Prune the rest over time. This file gets better the more you use it.
