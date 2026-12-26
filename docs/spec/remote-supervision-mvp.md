# Remote supervision MVP
Date: 2026-11-08. Baseline: main e1bc5a869fd040d915fc049981f066fbbcf024db (Kalio 1.0.5).

## Intent and boundary
A Capacitor Android companion observes multiple paired Kalio installations, their threads, messages, children and durable execution graph. It may approve or deny an existing pending request once, start a new chat (chat or workflow mode) and send a follow-up message to an existing chat (see [Remote chat creation](#remote-chat-creation)). It cannot edit messages/files, start tools directly, change policies or enable automatic approvals. A prompt sent from Remote runs through the normal chat pipeline, so persona tool allowlists and human-in-the-loop confirmations apply unchanged.

Kalio connects outbound to a public Rust/Tokio/Axum relay. The phone also connects outbound; desktop API ports stay private. TLS terminates at the deployment reverse proxy (including a Cloudflare Tunnel). The relay is a trusted operator handling private conversation projections in memory; end-to-end encryption is not claimed. Device-token hashes persist in SQLite; source credentials and model API keys are never included in a generic backend object dump.

## Decisions
Use a broker instead of exposing the entire desktop API through a tunnel: this bounds the mobile command surface and supports several hosts. Reuse Kalio's durable read models and existing settlement services; transport acceptance is never a successful approval. Keep client and server modules in this repository for now; kalio-handheld is a separate SDL/game-console project and is not repurposed.

- Server: apps/kalio-relay; client: apps/kalio-remote; outbound adapter: apps/kalio-api/src/modules/remote-relay.
- Shared TypeScript contract: packages/@kalio/types/src/remote-supervision.ts.
- Host wire endpoint /v1/agent/:instanceId: first frame agent.authenticate with payload.token; wait for auth.accepted.
- Device wire endpoint /v1/device: first frame auth with top-level instanceId and token; wait for auth.accepted and fresh snapshot.
- Pairing: authenticated host requests pair.create; one-use 128-bit code expires after 120 seconds. POST /v1/pair exchanges it for a device capability scoped to one instance. Pair each additional instance separately.
- Device commands session.watch, session.unwatch, approval.decide, session.createOptions.get, session.create, session.message, device.unpair and ping are allowlisted. Relay constructs the host-bound payload and supplies authenticated deviceId; the phone cannot nominate its identity.
- Router ask_human decisions (T-74, docs/spec/router-human-decision.md) arrive as approvals with kind route_decision, question and options; the phone answers with approval.decide decision approve plus optionId (1..128 chars; host also requires [A-Za-z0-9_.:-]); a malformed optionId is rejected.
- Overview/session snapshots and approval.result come from Kalio. Correlate request, instance, approval and observed revision; only persisted settlement acknowledgement is success.
- Revalidate current pending request, original argument hash and revision immediately before the existing domain CAS/continuation. Do not synthesize a gateway socket identity.
- Never queue decisions offline or replay ambiguous state-changing requests. Reconnection discards stale transport state and hydrates authoritative snapshots.
- Browser/native pairing uses explicit CORS origins (Android https://localhost); public connections use HTTPS/WSS. No bearer values in URLs or access logs.
- Android restores saved hosts and instance aliases after restart from an app-private AES-GCM vault using a key in Android Keystore. Browser credentials remain memory-only. No localStorage/plain Preferences token persistence.
- Background Android delivery is not promised by an open foreground WebSocket; push notifications/foreground service are a later explicit slice.

## Acceptance

Remote opens on Chats with the current connection and active-session count visible. Sessions and pending approvals stay accessible from the bottom navigation. The menu holds instance switching, pairing, demo and theme. Filters open on demand. In a narrow viewport a selected conversation takes the place of the list, with explicit return controls from both the conversation and graph. Content can scroll inside the viewport while the header and main navigation stay visible.

On narrow screens, conversation and graph panels extend to both edges. The mobile graph lists full step names, states and outgoing transitions; wider layouts retain the pannable graph. JSON tool results and approval arguments render as fields, with approval identifiers under a technical disclosure. The session list shows last activity when a valid timestamp is available. Removing a computer deletes the local saved pairing only after the device vault accepts the update, then asks the relay to delete this device's access.
Real WebSocket tests must cover role and instance isolation, pairing replay/expiry, offline decisions, duplicate connection generations, slow consumers and acknowledgement correlation. Backend tests cover stale digest/revision, races with local resolution, actual waiter settlement and secret-free projections. Browser tests cover read-only surfaces, multiple instances, unavailable graphs, approval waiting/denial/error states, reconnect and 320/390px layout. Build a debug APK; do not claim device/emulator execution from compilation.

Unsupported approval families must be projected with decisionAvailable=false and a clear desktop-only reason. Native CLI, host-required terminal, RA-App native effects and extra-budget decisions retain their distinct authorities; never route them all through a generic database update. Native-family implementation is tracked separately until its actor-bound continuation tests pass.

## Verification status
Verified 2026-12-26 on loopback with a real relay process, a real Kalio API with a local model stub, and the Remote web build at 390 px: pairing, a chat created from the phone, a tool approval, a follow-up, a failed reply, a 3 MiB chat, relay stop (SIGTERM) and restart, and access removal. Not verified: a physical Android device (CI only compiles the APK), and the public QA relay with this version.

Session-detail snapshots and approval results are routed only to the requesting authenticated device and are excluded from relay replay history. Deploy the updated Kalio connector and relay together so private results include their destination device.
A device reconnecting to an online host receives its latest overview snapshot once, if available. Overview snapshots are excluded from event replay history.

A new session watch replaces the previous watch for the same authenticated device. Leaving session detail releases the watch. Session replies and errors are correlated to the current watch; replies from an older watch or replaced connection are dropped. Unavailable sessions and projection failures produce a visible error on the requesting device.
A device authenticated while its host is offline receives offline state instead of a cached snapshot. When the host returns, the device accepts a fresh overview and reissues its selected session watch. A correlated relay rejection clears only that pending decision and is never shown as settlement.

## Connection health and size limits
Added 2026-12-26 (T-99). All frames are additive: an older relay ignores them and an older client never sends them.

| Case | Behaviour |
|---|---|
| Silent peer | The relay sends WebSocket pings every 20 s and drops a host or device after 60 s of silence. The host pings the relay every 20 s and reconnects after 60 s without `pong` (only if this relay ever answered). The client does the same with 45 s, and at once when it returns to the foreground. |
| Reconnect | Host and client back off up to 30 s; the delay resets only after `auth.accepted`. |
| Unknown device token | `auth.rejected`, then close. The client shows **Access removed** and stops retrying. |
| Removing a computer | `device.unpair` deletes only the calling device's registration; reply `device.unpaired`. |
| Long chat | The relay closes a connection that sends more than 1 MiB. The host therefore sends the newest messages up to 256 KiB, cuts a message at 16,384 characters with a note, adds `omittedMessages`, and sends an oversized graph as `projection_unavailable`. It refuses to send any other larger frame and logs a warning. |
| Large approval | Arguments over 32 KiB are shortened and projected with `decisionAvailable: false` and `availabilityReason: desktop_only`. A decision needs the full arguments on screen. |
| Failed reply | A failed or interrupted turn stores no message. When no turn is running, the host appends a `system` message with the run's error (at most 500 characters). It exists only in the projection. |
| Host offline | The client keeps the open chat and list as last known state, marked as such, with all commands disabled. The next hydration replaces them. |

`POST /api/remote-relay/pairing` answers 503 with a reason when the host is not connected to the relay or the relay does not answer.

## Remote chat creation
Added 2026-12-12 (T-20261212-22). The device asks for what the local New Chat screen offers, then starts a session with the same backend services the web uses over REST (`POST /api/sessions`, `PATCH /api/sessions/:id`, `POST /api/architecture-runs/async`, `POST /api/agent-flows/runs`).

Wire messages (top-level fields on the device frame, `requestId` required; the relay rebuilds the host frame and supplies the authenticated `payload.deviceId`, client-supplied identity is dropped):

| Direction | Type | Fields |
|---|---|---|
| device to host | `session.createOptions.get` | none |
| host to device | `session.createOptions` | `personas[{id,label,executionProfileId?}]`, `workflows[{id,label}]`, `projects[{id,label}]`, `executionProfiles[{id,label}]`, `defaults{personaId,projectId,executionProfileId\|null}`. Ids and labels only: no prompts, paths or credentials. API providers without a saved profile appear as `api:<credentialId>` and are resolved to a direct profile on create. |
| device to host | `session.create` | `prompt`, `mode` (`chat` default, or `workflow`), optional `personaId`, `workflowId`, `projectId`, `executionProfileId`, `title` |
| host to device | `session.created` | `sessionId` |
| device to host | `session.message` | `sessionId`, `content` (follow-up in an existing session; queues behind a running turn exactly like the web) |
| host to device | `session.message.accepted` | `sessionId` |
| relay or host to device | `session.rejected` | `payload.command`, `payload.reason` |

Rejection reasons: `invalid_prompt`, `prompt_too_long`, `invalid_title`, `invalid_mode`, `invalid_option`, `invalid_session`, `unknown_persona`, `unknown_workflow`, `unknown_project`, `unknown_profile`, `profile_required`, `rate_limited`, `session_not_found`, `launch_failed`, `instance_offline`, `relay_busy`. `session.created` means the session exists and the prompt (chat) or run (workflow) was admitted, not that the turn finished; the thread streams through the normal session watch.

Limits, enforced at the relay and again by the host: prompt/content at most 8 KiB (UTF-8 bytes, NUL rejected), title at most 80 characters without control characters, ids at most 128 characters of `[A-Za-z0-9_:.-]`. Per authenticated device and per minute: 6 `session.create`, 20 `session.message`, 30 `session.createOptions.get` (sliding window kept across reconnects). The host also allows at most 2 creations in flight. Offline or busy hosts reject instead of queueing. Prompt content is never logged; the host logs only `Remote session created id=<id> mode=<mode>`.

Host behaviour (`RemoteSessionLaunchService`): every id is checked against the current options (unknown ids are rejected before anything is created). Defaults match the web: persona `default`, project `system:none`, profile = configured default profile, else the persona's recommended profile when selectable, else the device must choose. Chat mode creates the session, persists persona and execution profile, sets the project scope, then submits the prompt through the same `SessionPipelineService.submit` path as `chat:send` (turn events — chunks, done, queue and tool-confirmation events — are broadcast through `ChatGateway.emitSessionEvent` to web sockets subscribed to that session, so an open web view streams the remote turn live; `session.created` is sent before the best-effort projection refresh, whose failure is only logged and never turns a created session into `session.rejected`). Workflow mode creates the host session with the schema in its runtime context and starts `createRunAsync` with the web run context (`subagent_execution`, 64 steps, 4 node visits, 30 subagent iterations; `goal-master-delivery-loop` goes through the agent-flow runtime). The initial title is the first 50 characters of the prompt; the web's LLM-refined title is only generated after web-driven turns.

Module boundary: `remote-relay` imports no other module's source, only `@kalio/types` ports (the Nest modules themselves are imported for DI). `RemoteSessionLaunchService` depends on `CHAT_REMOTE_SUPERVISION_PORT` (submit prompt) and narrow launch ports declared in `packages/@kalio/types/src/remote-supervision.ts`, each implemented by a thin adapter in its owning module and exported from that module: `REMOTE_LAUNCH_CHAT_PORT` (`chat/remote-launch.chat-adapter.ts`: projects, session list/create/update, project assignability), `REMOTE_LAUNCH_PERSONA_PORT` (persona), `REMOTE_LAUNCH_PROFILE_PORT` (agent-runtime: profiles, default id, direct-profile resolution), `REMOTE_LAUNCH_CREDENTIAL_PORT` (credentials: id/provider/model only, never keys), `REMOTE_LAUNCH_WORKFLOW_PORT` (architecture: schema list/find, start run) and the optional `REMOTE_LAUNCH_GOAL_FLOW_PORT` (agent-flow: goal-master durable start). `REMOTE_LAUNCH_NO_PROJECT_ID` mirrors `SYSTEM_PROJECT_IDS.none`.

Remote UI follow-up composer: the thread view ends with a composer (`thread-composer`, `thread-composer-input`, `thread-composer-send`) that calls `RelayClient.sendMessage`. Client-side validation mirrors the relay (trimmed, non-empty, at most 8 KiB UTF-8); it is disabled while offline/demo (same hint style as the new-chat button) and while a send is pending. `session.message.accepted` clears the input; `session.rejected` or a timeout shows the reason inline and keeps the text. Accepted only means the host queued the prompt: the user message and the assistant reply appear through the existing `session.watch` snapshot refresh (the host re-projects watched sessions and pushes `session.snapshot` on change), not through the send reply.

Not included: image attachments, voice, tool toggles, and model-catalog discovery for Codex/Devin (only already saved profiles and saved API providers are offered). Deploy relay, host and client together; an older relay drops the new frames.
