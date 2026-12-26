# Restart and recovery

What Kalio does with work that was open when the API stopped (crash, update, power loss). Rule: **a restart is a normal event**. It must not block the next start, break a chat, or decide something for the user.

| Work that was open | After the restart | Where |
|---|---|---|
| Model reply, no tool running | The run is `interrupted_needs_retry`, and Retry is safe | `run-journal-recovery.helpers.ts` |
| Parent turn that waited for a sub-agent which had finished | It continues in the background after Kalio opens | `child-execution-continuation.service.ts` |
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
