# OpenAI Responses: reasoning replay (T-49)

**Status:** as-built 2026-12-18.

## Problem
gpt-6.x on api.openai.com goes through `/v1/responses` in stateless mode (`store: false`). OpenAI's reasoning guide requires every returned reasoning item to be replayed in later requests together with the function calls that follow it. Kalio replayed only `function_call` / `function_call_output` items, so the model lost its reasoning after every tool call and re-planned from scratch. The visible symptom was a gpt-6.1-terra Blender judge that re-viewed the same images 42 times, and slow turns that hit the 120 s request timeout.

## Behaviour
- Requests send `include: ["reasoning.encrypted_content"]`. Newer API versions return the encrypted content by default; the include value is still accepted.
- The transport collects `reasoning` items from `response.output_item.done`. When the response produced function calls, it keeps those items under the id of the first call (`openai-responses-reasoning.cache.ts`).
- `buildResponsesInput` emits the remembered reasoning items for an assistant message's first tool call before that message's text and `function_call` items, in the order OpenAI returned them.
- The cache is process-local and bounded (2000 entries, oldest evicted). Chat history is rebuilt from persisted messages, whose shared type cannot carry these items. After a restart or eviction, a call is replayed without reasoning, which is the previous behaviour.
- Responses without function calls are not cached: their reasoning ends with the turn.

## Verification
- `openai-responses.reasoning.spec.ts`: red before the change, green after.
- Live probe (2026-12-18): gpt-6.1-terra returns `reasoning` items with `encrypted_content`, and a replay with the function call output returns 200. gpt-6.2-sol returned no reasoning item for the same short probe, and replay is a no-op there.
