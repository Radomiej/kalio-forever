# Restart and recovery

What Kalio does with work that was open when the API stopped (crash, update, power loss). Rule: **a restart is a normal event**. It must not block the next start, break a chat, or decide something for the user.

| Work that was open | After the restart | Where |
|---|---|---|
| The lock file `.runtime.lock` | A lock whose owner is gone is replaced, so Kalio starts | `scripts/runtime-lock-owner.mjs`, `src-tauri/src/runtime_lock.rs` |
| Model reply, no tool running | The run is `interrupted_needs_retry`, and Retry is safe | `run-journal-recovery.helpers.ts` |
| Parent turn that waited for a sub-agent which had finished | It continues in the background after Kalio opens | `child-execution-continuation.service.ts` |
| Tool calls without a result | The model gets an "interrupted" result for each, so the chat goes on | `unanswered-tool-calls.util.ts` |
| Tool approval, then Deny | The denial, the tool result and the end of the turn are saved together | `hitl-request.service.ts` `denyWithoutWaiter` |
| Tool approval, then a decision from the phone or Telegram | Same as Approve and Deny in the web app | `approval-after-restart.service.ts` |
| CLI agent (Codex, Claude, Devin) that was working | Reported as failed with an unknown result, never as completed | `cli-agent-session-snapshot.ts` `lostTurnState` |
| Queued messages | They stay in the run journal and are drained when the chat reconnects | `session-pipeline.service.ts` |
| Workflow that waits for a routing decision | It keeps waiting, and the answer continues it | `architecture-interrupted-run-recovery.ts` |
| Workflow with a step still working | It is failed as `ARCHITECTURE_RUN_INTERRUPTED` | `architecture-interrupted-run-recovery.ts` |

## Background replay (R1)
- `onApplicationBootstrap` starts the replay and does not wait for it. Nest awaits that hook before it listens, so a long model reply used to keep Kalio closed.
- Every parent run is handled on its own. An error (for example a disabled execution profile) is logged and leaves the run at `interrupted_needs_retry`; the other runs and the start go on.
- Chats accept messages during the replay, so the continuation takes the chat's only slot through `SessionPipelineService.runContinuation`. If a newer turn holds it, nothing is replayed. Stop ends the replayed turn as `interrupted`.

## Database errors in background work (L1)
Work without a caller must handle its own errors, because Node stops the process on an unhandled rejection.
- Queue: when a queued message cannot be claimed, the chat gets `RUNTIME_PERSISTENCE_FAILED`, and the message stays first in the queue. It starts after the next turn or on reconnect.
- Audit clean-up and MCP status saving log the error and go on.

## Workflows that wait for a decision (W1)
- The `route_decision` row stores a copy of the run in `continuation.run`, because the audit log keeps neither `context` nor `slotOverrides`.
- On the first lookup after a restart, the run is handed back to the runtime when all three are true: its decision is still pending, only the router's own `node_completed` followed the pause, and no other step was in flight. Answer and Stop then work as before.
- Decisions recorded before this change have no copy; those runs are failed as before.
- A step that waits for a tool approval is not covered: its worker is gone.

## Tool calls without a result (C1)
Model providers refuse a history in which a tool call has no result, so one interrupted call used to break its chat for good.
- `SessionManagerService.loadHistory` completes the model's view: every open call gets a result with `status: interrupted`, next to its call. It says that no result was recorded and that the current state must be checked before the call is repeated. Nothing is stored, so chats that broke earlier work again too.
- This covers a tool that was running, sibling calls of an approved call, and a parent's call that is still running while a workflow branch reads the parent's history.
- Deny after a restart has no waiting worker. `denyWithoutWaiter` writes the denial, the cancelled tool result and the interrupted run (`APPROVAL_DENIED`) in one transaction. The run stays open while another approval of the same turn is pending. As after Stop, an interrupted turn is left out of the model's history.

## Phone and Telegram decisions (C5)
After a restart no worker waits for an open approval, so the live path answers `not_found`. Kalio Remote and the Telegram bot then use `ApprovalAfterRestartService`, which takes the same path as the web app.
- Approve is answered once the approval is stored; the resumed turn goes on in the background, and its events go to the web clients that watch the chat.
- Host-only and native approvals are refused here, as before.

## Lock file (R2)
A crash, a killed container or a power loss leaves `.runtime.lock` behind. The command line and the desktop app share one check, `lockOwnerIsAlive`. The owner is gone when one of these is true:
- its process id does not exist;
- its process id is the one of the starter itself (in a container Kalio always gets the same id; the lock is in the container, not on the data volume, so two containers never share it);
- the lock is from an earlier start of the machine: another `bootId` on Linux, or a file older than the machine's start time elsewhere.

Anything that cannot be checked still counts as running: a lock that cannot be read, a leftover `.runtime.lock.recovery`, or a process of another user. The desktop app runs the check with its bundled Node. It also refuses while the old backend still answers on its port, because that backend can outlive a crashed window. The reason is written to `backend.log`.

## Update button (R3)
The button is confirmed by the user ("running tasks will stop"), so the server starts the updater with `--force`: it may stop the running Kalio.
- `--relaunch` makes the updater start a second, detached copy of itself and exit. On Windows `taskkill /T` stops the server with all its descendants; the working updater is no longer one of them.
- The updater has no window, and the server that started it is stopped. The reason for a failure is therefore saved in `logs/last-update-error.json` (and in `logs/updater.log`); `GET /api/updates/status` returns it as `lastUpdateError`. The next update removes it.
- The page shows that reason. While the server still reports `updating`, it keeps waiting, however slow the download is.
- The new version copies the database before it migrates it. A rollback restores the program version, not that copy.
- An installed version from before this change still has the old button. It needs one `kalio update --force` from a terminal.
- Tested with real processes on Linux; not yet on Windows.
