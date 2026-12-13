# vfs_read line ranges (T-15)

Status: MODEL rev 1 (judge pending). Owner: Claude. TODO: T-20261213-15.

## 1. Problem

`vfs_read` takes only `filePath` and returns the whole file. The LLM history caps each tool-result string:
- in the active turn, `activeToolResultCap(contextWindowSize)` (e.g. about 12.8k chars on a 32k window), shared newest-first by `projectActiveToolResults`;
- in older turns, `MAX_INLINE_STRING_CHARS = 1500`.

A file longer than the cap reaches the model cut (`...[truncated N chars for context safety]`). The model cannot ask for the rest: there is no range parameter and no total size. (Follow-up from the T-13 judge.)

`fs_read` already solved this for host files with `startLine`/`endLine` and a `lines` total (BUG-7 clamping notes). The two VFS/host read tools should speak the same contract.

## 2. Decision (proposed)

Mirror the `fs_read` contract in `vfs_read`, additive only:
- New optional parameters `startLine`, `endLine` (1-based, inclusive), with the same aliases, coercion and clamping as `fs_read`.
- The result always gains `lines` (total line count). When a range was requested it also gains `startLine`, `endLine` and, if anything was clamped or swapped, `note`.
- With no range, `content` is the whole file, exactly as today.
- The description tells the model that a long file may be cut in context and should be read in ranges.

The range rule is extracted from `fs-read.tool.ts` into one shared helper, `modules/tool/tools/line-range.utils.ts`, used by both tools. `fs_read` behaviour does not change; its existing tests are the proof.

| Option | Pros | Cons |
|---|---|---|
| A. Shared `startLine`/`endLine` helper (chosen) | one rule, one vocabulary for the model, `fs_read` tests guard it | touches `fs-read.tool.ts` (pure extraction) |
| B. New `offset`/`limit` on `vfs_read` only | no `fs_read` change | two vocabularies for one idea; a second clamping rule to keep in sync |
| C. Char-based paging | matches the char cap exactly | code is read by line; char offsets split lines and multibyte text |

```mermaid
flowchart TD
    A[vfs_read args] --> B{filePath valid?}
    B -- no --> E1[INVALID_FILE_PATH]
    B -- yes --> C{startLine or endLine given?}
    C -- no --> D[readFile whole] --> R1["{filePath, content, lines}"]
    C -- yes --> F{each value a finite number?}
    F -- no --> E2[INVALID_LINE]
    F -- yes --> G[readFile whole] --> H[selectLineRange: swap, clamp, notes]
    H --> I{slice over 512KB?}
    I -- yes --> E3[RANGE_TOO_LARGE]
    I -- no --> R2["{filePath, content, lines, startLine, endLine, note?}"]
```

```mermaid
sequenceDiagram
    participant M as Model
    participant T as vfs_read
    participant H as LLM history cap
    M->>T: filePath app.tsx
    T-->>H: content 40k chars, lines 900
    H-->>M: content cut at cap, lines 900 kept
    M->>T: filePath app.tsx, startLine 400, endLine 650
    T-->>M: lines 400-650, lines 900
```

## 3. Shared helper

```ts
// line-range.utils.ts
export const MAX_RANGE_BYTES = 512 * 1024;
export function getLineArg(args, key: 'startLine' | 'endLine'): number | undefined; // moved from fs-read
export function selectLineRange(raw: string, startLine?: number, endLine?: number): LineRangeResult;
// LineRangeResult = { content, lines, startLine, endLine, note? }; throws RANGE_TOO_LARGE
```

`fs_read` keeps its own size checks (`FILE_TOO_LARGE` for the 512 KB whole read and the 32 MB ranged read) and its own result shape (`path`). Only arg parsing and the slice/clamp/notes move.

## 4. States and edge cases

| Input | Result |
|---|---|
| no range | whole `content`, `lines` = `raw.split('\n').length` (same count as `fs_read`) |
| `startLine` only | from it to the last line |
| `endLine` only | from line 1 |
| `endLine < startLine` | swapped, note says so |
| `startLine` past the end | last line, note says so |
| `endLine` past the end | clamped, note says so |
| `0`, negative, fractional | floored, then at least 1 (as `fs_read`) |
| numeric string `"20"`, alias `start_line` | accepted (as `fs_read`) |
| non-number (`"abc"`, `{}`) | `INVALID_LINE: startLine must be a number` |
| empty file | `content ''`, `lines 1` (as `fs_read`: `''.split` gives one line) |
| slice over 512 KB | `RANGE_TOO_LARGE` |
| CRLF file | split on `\n`; `\r` stays in each line, so pages join back to the original |

Out of scope:
- `vfs_read` has no whole-file size limit today and keeps none (a behaviour change for small or medium files).
- The RA-App native `vfs_read` system (`raapp/native/systems/vfs.systems.ts`) is a separate contract.
- The cap marker text in `llm-history.utils.ts` is unchanged. `lines` survives the cap because only strings are cut.
- No `minimum`/`maximum` in the schema (the Anthropic structured-output limit in AGENTS.md); bounds are validated in code.

## 5. Consumers checked

`audit-tool-data.ts`, `hitl-policy` and `hitl-local-decision` (read-only set), `architecture-slot-tool-policy.ts`, `architecture-graph-finalization.utils.ts`, the FE `executionGraphHydration.ts` (`vfsReadState` only checks for a missing-file error), mock providers and persona seeds match on the tool name or the error, not the result shape. Adding fields does not break them.

## 6. Requirements

- R1 `vfs_read` accepts `startLine`/`endLine` with the `fs_read` rule (one shared helper).
- R2 The result always includes `lines`; ranged results include `startLine`/`endLine` and `note` on clamping.
- R3 No range: `content` equals the whole file (unchanged).
- R4 `fs_read` behaviour unchanged: the existing `fs-tools.spec.ts` and `tool-args-validation.spec.ts` stay green without edits.
- R5 Tests red first in `vfs-read.tool.spec.ts`: range, swap note, clamp note, alias/string, invalid value, `lines` on unranged, joined pages equal the file.
- R6 Spec and `technical-documentation-kalio.md` tool table updated in the same change.
