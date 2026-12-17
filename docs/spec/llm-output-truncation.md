# LLM output-length truncation (T-20261217-40)

Status: implemented 2026-12-17 (backend only, `apps/kalio-api`).

## Problem

A provider response can stop because it hit the output-token cap: Anthropic
`stop_reason: "max_tokens"`, OpenAI chat-completions `finish_reason: "length"`,
OpenAI `/v1/responses` `response.incomplete` with
`incomplete_details.reason: "max_output_tokens"`. The cut-off tool call is
dropped (or used to fail as malformed JSON). Before this fix, the agent loop
saw "no tool calls" and treated the turn as a normal final answer. A sub-agent
then reported `Sub-agent completed with no output.` and the architecture
node counted as completed.

## Contract

1. Providers report truncation with the provider-internal callback
   `StreamChatOptions.onOutputTruncated({ providerReason })` in
   `modules/llm/llm.types.ts`. The shared `@kalio/types` `LLMStreamChunk` is
   not changed.
2. When a response is truncated, providers drop the partial tool call: a block
   that never stopped, or arguments that do not parse as JSON. They do not
   throw `LLM_BAD_TOOL_ARGS` for it. Complete tool calls are still returned.
   Without truncation, malformed tool arguments still throw `LLM_BAD_TOOL_ARGS`.
3. `LLMServiceAdapter` maps the callback to the chat-internal chunk
   `{ type: 'output_truncated', providerReason }` (`InternalLLMChunk`). The loop
   reads this chunk directly, like `usage`. It does not go through
   `StreamProcessorService`.
4. In `LLMTurnRuntimeService.runAgentLoop`, a truncated response is never a
   successful final answer:
   - **No complete tool call.** The loop retries the same iteration, at most
     `MAX_OUTPUT_TRUNCATION_RETRIES = 2` times in a row. Each retry appends one
     corrective `user` message that is not persisted (the truncation nudge).
     The partial assistant text is persisted as usual, so the model sees what
     it already wrote. Structured output from the cut-off attempt is
     discarded.
   - **Retries exhausted.** The loop throws a `WorkflowError`
     (`code: 'UNKNOWN'`, `source: 'llm-output-limit'`, `retryable: false`).
     The message names the output limit. It surfaces on the existing failure
     paths: chat `chat:error` plus run-journal `fail`, the sub-agent error
     fallback `Sub-agent failed: …`, and the architecture role executor
     rethrowing the error (node failed).
   - **Complete tool calls plus a dropped partial one.** The complete calls run
     as usual and the loop goes on. The next request carries the truncation
     nudge so the model re-issues the cut-off work in smaller pieces. The
     consecutive-truncation counter is reset, because the turn made progress.
5. A response that is not truncated (`end_turn`, `tool_use`, `stop_sequence`)
   behaves exactly as before and resets the counter.

Nudge text: "Your previous response was cut off because it reached the output
token limit, so any unfinished tool call was discarded. Continue the task. Write
large files in smaller pieces (several shorter writes or shorter scripts) and
keep each response well under the limit."

## Flow

```mermaid
flowchart TD
  A[Stream provider response] --> B{output_truncated chunk?}
  B -- no --> N[Existing behaviour: dispatch tools or finish; reset counter]
  B -- yes --> C{Complete tool calls?}
  C -- yes --> D[Dispatch complete calls; reset counter; nudge next request]
  D --> L[Next iteration]
  C -- no --> E[Counter += 1]
  E --> F{Counter <= 2?}
  F -- yes --> G[Discard attempt structured output; nudge; retry same iteration]
  G --> A
  F -- no --> H[Throw WorkflowError: output limit]
  H --> I[Chat error / sub-agent failed / architecture node failed]
```

## States

| Observed response | Tool calls returned | Loop action | Outcome |
|---|---|---|---|
| `end_turn` / `stop_sequence` | 0 | finish (empty-retry rules unchanged) | completed |
| `tool_use` | >= 1 | dispatch, next iteration | unchanged |
| truncated, partial text only | 0 | retry with nudge (<= 2) | retry, then fail |
| truncated, partial tool call only | 0 (partial dropped) | retry with nudge (<= 2) | retry, then fail |
| truncated, complete calls + partial | complete calls only | dispatch + nudge next request | continues |
| truncated, structured output requested | provider throws `LLM_BAD_STRUCTURED_OUTPUT` | existing one-shot repair retry | unchanged |
| aborted during or before a retry | n/a | existing abort return | aborted, not failed |

## Edge cases

- **Partial text.** The text is persisted by the done handler and kept as
  `latestText`. If the retries run out, the sub-agent failure text includes it
  ("Last assistant text before failure: …").
- **Structured output.** `AnthropicProvider.deliverStructuredOutput` already
  rejects any stop other than `end_turn`
  (`anthropic.provider.ts`, `LLM_BAD_STRUCTURED_OUTPUT`). The truncation
  callback fires only after that check, so the repair path stays in charge. For
  OpenAI-compatible providers, a truncated JSON body fails to parse and takes
  the same repair path. If a lenient parser still returns a value from a
  truncated response, the loop discards it and retries.
- **Abort during a retry.** The loop's abort check runs at the top of every
  iteration and after streaming. A retry that is cancelled ends as `aborted`,
  not as an output-limit failure.
- **CLI or provider-completed runtimes** (`providerCompletesTurn`: Codex,
  Devin, Claude Agent SDK). They do not emit `output_truncated`, so nothing
  changes for them.
- **Iteration budget.** A retry does not use up a tool-loop iteration (same
  rule as the empty no-tool retry). The truncation budget is separate from
  `maxEmptyNoToolRetries`, which is 0 for sub-agents.
