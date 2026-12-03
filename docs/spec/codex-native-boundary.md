# Codex native approval and read boundary

Kalio owns policy/HITL decisions for native Codex approval requests. Both `codex_guard` and `kalio_strict` now select `approvalsReviewer: user` and `approvalPolicy: untrusted`; `auto_review` is not used by chat. A request with missing or mismatched thread/turn correlation is declined. Kalio policy decides whether a correlated command may be offered for explicit human approval. Native file/permission grants are denied: the current file approval request has no correlated changed-path list, so writes use scoped Kalio filesystem tools. Provider-supplied extra path metadata does not authorize a mutation.

## Read restrictions

`read-only` and `workspace-write` sandbox names alone do not restrict reads to the workspace. In the old policy, `writableRoots` restricted writes only, leaving native reads of files such as a user's Codex memories possible.

Each chat stream creates a fresh named permission profile and supplies it in `thread/start` or `thread/resume` through the documented `permissions` and `config` fields. The profile grants:

- `:root = deny`: no general filesystem read access.
- `:minimal = read`: Codex's platform-defined runtime/tool directories, not the user's entire home or Codex memories.
- The exact approved project `cwd = read`, if provided. No unrelated project roots are inherited or added.
- Network disabled for sandboxed commands; no default write roots or temporary-directory write grants.

A fresh random profile name prevents merged configuration entries from a same-named user/project profile from adding roots. Kalio requires the returned `activePermissionProfile.id` to match before starting a turn. `turn/start` selects the same named profile and does not send the legacy `sandboxPolicy`, which would replace the restricted profile. Older/unsupported servers fail closed; there is no fallback to broad reads.

The same thread configuration disables `memories.use_memories` and `memories.generate_memories`, preventing host-side memory injection and collection for Kalio sessions. These boolean keys were checked against the installed CLI with isolated invalid-type probes, which rejected each malformed value at configuration load. This complements native command sandboxing: host instruction/configuration discovery is a distinct operation and is not equivalent to an approved native filesystem read.

The image-generation twin uses the same boundary without any project root. Its image inputs are supplied as data URLs already obtained by the VFS path; no reference filesystem directories need to be exposed. Shell/unified execution, patching, JS REPL, plugins and inherited MCP remain disabled in this image-only path, and all native approval requests are denied. Its turn inherits the verified profile without a legacy sandbox override.

## Codex limitations

Codex enforces native spawned-command filesystem isolation. Kalio can enforce policy on approval requests it receives and on its own dynamic tools. Codex can run recognized-safe commands inside an already allowed sandbox without emitting an approval request; `untrusted` is not an every-command interception API. A human-approved native escalation can run outside that sandbox: an allowed working directory does not prove the full shell program stays there, so every accepted escalation requires explicit human review of the complete command. `:minimal` is determined by Codex and may evolve across versions. MCP/web services and host configuration/instruction discovery are separate surfaces; a command sandbox does not sandbox the app-server host itself. Kalio cannot infer an arbitrary command's true filesystem effects from its prose.

Modern documentation describes `readOnly.access` and `workspaceWrite.readOnlyAccess`. The locally installed Codex CLI **0.167.0** does not include those fields in its generated protocol schema, so Kalio does not send them. It uses supported named profiles instead. A missing profile-provenance response stops the turn rather than trusting fields a server may ignore.

Windows sandbox implementations differ. A legacy unelevated sandbox cannot enforce split filesystem read restrictions. An offline probe with a new temporary `CODEX_HOME`, an empty temporary project, no authentication, and no inference returned: `windows unelevated restricted-token sandbox cannot enforce split filesystem read restrictions directly; refusing to run unsandboxed`. That refusal is intentional. Configure a supported Windows sandbox or use an appropriately isolated environment before native Codex work. Kalio does not run setup, elevate, or weaken the profile automatically. No live-provider or target QA proof is claimed here.

### Windows deny-list mode (opt-in, default off)

Codex 0.167's elevated Windows sandbox also refuses `:root` deny ("requires effective `:root` read access"), so the default profile cannot run natively on Windows at all. An operator can opt into a weaker but enforced profile in **Settings > Integrations > Codex > Windows Codex disk reads**, or by setting `KALIO_CODEX_WINDOWS_READ_MODE=deny-list` on the API process (Windows only; ignored elsewhere):

- `:root` read, the project cwd read, network disabled, `windows.sandbox = "elevated"`; writes still need approval through `untrusted`.
- Deny entries, only for paths that exist: `~/.codex/auth.json`, `~/.claude/.credentials.json`, `~/.ssh`, `~/.aws`, `~/.azure`, `~/.gnupg`, `~/.docker/config.json`, `~/.git-credentials`, `~/.npmrc`, `~/.config/gh`, `%APPDATA%/gh`, the Kalio data directory (`dirname(DATABASE_PATH)`), and `;`-separated extras from `KALIO_CODEX_WINDOWS_DENY`. A path equal to or containing the project is never denied; when the project lives inside the data directory, its sibling entries are denied instead.
- Deny only files and small folders. The elevated sandbox writes deny ACLs recursively: a deny on the whole `~/.codex` (hundreds of thousands of files) hung for minutes, and a deny on `C:/Windows` failed to apply. Codex reports the failure and Kalio still fails closed on an unverified profile.

This mode means native commands can read the rest of the disk (other projects, system files, documents). It is a deliberate operator trade-off for Windows hosts, not a default. Probe 2026-12-01 (Codex 0.167, elevated): a file inside the project was readable, a denied file returned "access denied", a denied `~/.ssh` was not visible, and `C:\Windows\win.ini` was readable; startup took about 44 s on first ACL setup.

The operator setting is global to the API host and defaults off. It uses the existing `AppSettingsService` / `app_settings` store under `codex.windowsReadModeEnabled`; no schema migration is required. `GET /api/runtime/codex-native-boundary/settings` returns `platform`, the saved boolean `windowsReadModeEnabled`, `environmentOverride`, and `effectiveWindowsReadMode`. `PATCH` on that route accepts `{ "windowsReadModeEnabled": true|false }` with strict boolean validation. Effective mode is `platform === win32 && (saved setting || env === deny-list)`: saving off cannot override the environment. The UI shows the toggle only when the API reports `win32` and explains an active environment override.

The settings service hydrates a cache during module initialization and registers a synchronous getter on the default `CodexNativeBoundaryHost`. A successful settings write updates that cache; a failed write preserves the previous policy. Existing `createCodexNativeBoundary(cwd?)` call sites are unchanged. The next boundary creation (chat turn/start/resume or image thread) uses the current choice, without restarting the shared App Server or changing a running turn. Network and approval policies and `KALIO_CODEX_WINDOWS_DENY` extras remain unchanged. Reloading Settings reads the saved backend value again.

## Verification and sources

- Local CLI: `codex-cli 0.167.0`; schema generated with `codex app-server generate-json-schema --experimental --out outputs/codex-schema`. The generated `v2/ThreadStartParams.json`, `ThreadResumeParams.json`, `TurnStartParams.json` support `permissions`; responses expose `activePermissionProfile.id`. Generated files and isolated probe remain ignored under `outputs/`.
- Regression fixtures cover both profile modes, resume, a server ignoring the profile, approval correlation, dynamic `fs_read`, and image turns. The tests assert the complete restrictive profile and that turn requests do not override it.
- [Official App Server protocol](https://learn.chatgpt.com/docs/app-server) documents named profile selection and newer optional read controls.
- [Official permission profiles](https://learn.chatgpt.com/docs/permissions) documents `:root`, `:minimal`, exact path grants, config merging and Windows limitations.
- [Official sandbox behavior](https://learn.chatgpt.com/docs/sandboxing) distinguishes sandboxed command execution from approval review.

```mermaid
flowchart LR
    A[Kalio approved project] --> B[Unique restricted read profile]
    B --> C[Codex start or resume]
    C --> D{Matching active profile?}
    D -- No --> E[Stop before turn]
    D -- Yes --> F[Turn keeps named profile]
    F --> G[Native approval request]
    G --> H[Kalio policy and HITL]
```
