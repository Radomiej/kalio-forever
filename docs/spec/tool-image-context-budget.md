# Tool image context budget (T-42)

Status: IMPLEMENTED 2026-12-18 (local, not live-verified). Extends `docs/spec/tool-image-vision.md` (T-11b) §12–§14 and supersedes its residual L1 ("compaction stays unaware of images") and the L2 retry advice for `context budget` drops.

## 1. Symptom and root cause

Live run `qi7q9mImpHuRPsvCC5zOK`, judge session `arch-qi7q9mImpHuRPsvCC5zOK-judge` (gpt-6.1-terra, `/v1/responses`), 2026-12-17: iterations 27–30 of one turn alternated `Attached 1 tool image(s)` / `Dropped 1 tool image(s) over the context budget` between `refs/uploads/t8fUWQGhZfqz5M3fQOytD.png` and `renders/character_v2/views.png`. The model never saw both and kept re-calling `image_view` (14+ alternating calls in the turn).

| Fact | Evidence |
|---|---|
| Budget before the fix: `safeTarget(window) − tool schemas − prepared history`, then `fit = floor(budget / 3_300)`, newest first. | `tool-image-input.service.ts:128-131` (pre-fix) |
| `prepared` is already compacted to ≤ the same safe target (0.8 × window), and compaction reserves nothing for images. So the image budget is only the compaction slack. | `llm-history.utils.ts` `compactLLMHistory`, `session-manager.service.ts` `loadHistoryForLLM` |
| The QA DB has no `context_window_size` row → default 32 000 → safe target 25 600. | `credentials.service.ts:282-289`, `data/kalio-qa.db` `app_settings` |
| Judge history: 103 rows, ≈30 700 estimated tokens, active turn ≈11 500. Replaying compaction (no system prompt, no tool schemas) gives a slack of 426–5 560 tokens per step; never ≥ 2 × 3 300 = 6 600. With the real system prompt and tool schemas it is smaller. | scratch replay against `data/kalio-qa.db` (session record) |
| Both images are 1024 × 1024 PNGs, 928 348 B and 865 798 B (< 1 MB, ≤ 1568 px), sent unresized. Their cost by the Anthropic formula (w·h/750) is 1 399 tokens each; the flat reserve assumed 3 300. | `sharp` metadata, `image-hydrator.service.ts` |
| A dropped image got `Call image_view again if you need it.` Re-viewing it made it the newest image, so the other one was dropped next: alternation. | `tool-image-input.service.ts:135-136` (pre-fix) |
| `image_view`'s `quality` argument is only echoed in the result; nothing downsizes by it. `LLMImagePart` has no `detail` field. | `image-view.tool.ts:67,93`; `@kalio/types` |

## 2. Target behaviour

1. **Measure, do not assume.** Each hydrated image costs `ceil(width × height / 750)` tokens (read with `sharp`; ≥ OpenAI tile cost for the ≤ 1568 px images the hydrator sends). If the size cannot be read, the old flat 3 300 applies.
2. **Make room before dropping.** If the images do not fit the slack, compact the prepared history again with the image cost reserved (`compactLLMHistory(..., reserveTokens)`). Only messages before the active turn can go, as in normal compaction. The trimmed history is used only for this request (`ToolImagePlan.history`); it is rejected if it would drop the tool call of an image being attached.
3. **Downscale before dropping.** If they still do not fit, each image is re-encoded (JPEG q85) to an equal share of the budget, but never below a 512 px long side. The caption says `downscaled to W×H to fit the context`.
4. **Drop last, and say so.** If even that fails, the oldest image is dropped (newest kept, as today). The note names the dropped image, the reason and the image(s) kept, and tells the model not to call `image_view` for it again in this turn, because that would only push out the image it is comparing with.
5. **Unchanged (cap and placement changed by T-77/D-79, 2026-12-19: cap 8, one anchored message per tool-result block, notes in a trailing message):** selection (`selectToolImageRefs`), cap of 2, `file unavailable` fallback, `limit of 2 images` advice, zero-fit text-only message, `off` setting, rejection memory and retry, placement.

```mermaid
flowchart TD
  A[Selected image refs of this turn] --> B[Hydrate newest first, cap 2]
  B --> C[Measure tokens per image]
  C --> D{Sum fits slack?}
  D -- yes --> S[Attach all, original size]
  D -- no --> E[Recompact older history with image reserve]
  E --> F{Fits now?}
  F -- yes --> S2[Attach all with trimmed history]
  F -- no --> G[Downscale each to an equal share, min 512 px]
  G --> H{Fits?}
  H -- yes --> S3[Attach all, captions say downscaled]
  H -- no --> I{More than one image?}
  I -- yes --> J[Drop oldest, note: do not re-request] --> C2[Retry with newest only] --> D2{Fits, maybe downscaled?}
  D2 -- yes --> S4[Attach newest plus note]
  D2 -- no --> T[Text-only note, pixels unavailable]
  I -- no --> T
```

## 3. States

| # | State | Model receives | Log |
|---|---|---|---|
| B1 | All images fit the slack | images at original size, history unchanged | `Attached N` |
| B2 | Fit after recompaction | images at original size, older-turn messages trimmed for this request | `Made room for tool images` + `Attached N` |
| B3 | Fit only downscaled | all images, JPEG ≥ 512 px, caption `downscaled to W×H` | `Attached N` |
| B4 | Only the newest fits | newest (maybe downscaled) + note naming the dropped path, reason `context budget`, the kept path, and "do not call image_view for it again in this turn" | warn `Dropped N … over the context budget` |
| B5 | Nothing fits | text-only note, "Pixels are unavailable in this context" (unchanged) | warn `Dropped` |
| B6 | Third image (cap of 2) | newest 2 + `limit of 2 images` advice (unchanged) | `Attached 2` |
| B7 | Size unreadable | flat 3 300 estimate; downscale not possible; B1/B2/B4/B5 | as above |

## 4. Edge cases

| Edge | Handling |
|---|---|
| Recompaction cannot free enough (active turn alone too big) | `ActiveTurnContextBudgetError` is caught; it retries with the minimum reserve (2 × 512²/750), else keeps the original history and goes to downscale/drop. |
| An in-turn user message (approval) moves the active-turn anchor so a recompaction could drop an image's own tool call | that recompacted history is rejected; the original history stays. |
| The model re-views the same path after a B4 drop | selection keeps one ref per path (newest call), so the pair is the same two images; the note forbids the re-request. In B1–B3 both are attached, so there is nothing to re-request. |
| Provider rejects images (D-16) | the plain retry uses the same (possibly trimmed) history. |
| Prompt caching | a trimmed history changes the request prefix only in iterations that attach images and need room. |
| Real tokenizer differs from w·h/750 | the 20 % margin above the safe target covers estimate error, as for text. |

## 5. Tests

`tool-image-input.service.spec.ts` → `describe('T-42 image context budget')`: two 1024² PNGs that the flat reserve admitted one at a time (alternation red), recompaction trims older-turn history, downscale, loop-guard note, single image unchanged. Existing W8 expectation updated to the new note.
