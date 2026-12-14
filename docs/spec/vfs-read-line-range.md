# vfs_read line ranges (T-15)

Status: AS-BUILT rev 2 (judge R1 ACCEPT WITH CONDITIONS; all applied). Owner: Claude. TODO: T-20261213-15.

## 1. Problem

`vfs_read` takes only `filePath` and returns the whole file. The LLM history caps each tool-result string:
- in the active turn, `activeToolResultCap(contextWindowSize)` (e.g. about 12.8k chars on a 32k window), shared newest-first by `projectActiveToolResults`;
- in older turns, `MAX_INLINE_STRING_CHARS = 1500`.

A file longer than the cap reaches the model cut (`...[truncated N chars for context safety]`). The model cannot ask for the rest: there is no range parameter and no total size. (Follow-up from the T-13 judge.)

`fs_read` already solved this for host files with `startLine`/`endLine` and a `lines` total (BUG-7 clamping notes). The two VFS/host read tools should speak the same contract.

## 2. Decision

Mirror the `fs_read` contract in `vfs_read`, additive only:
- New optional parameters `startLine`, `endLine` (1-based, inclusive), with the same aliases, coercion and clamping as `fs_read`.
- The result always gains `lines` (total line count). When a range was requested it also gains `startLine`, `endLine` and, if anything was clamped or swapped, `note`.
- With no range, `content` is the whole file, exactly as today.
- The description tells the model how to page. Exact text:

  > Read the contents of a file from the conversation virtual filesystem. The result reports `lines`, the total line count. Long content may be cut in context and then ends with "...[truncated N chars for context safety]": read the rest with startLine/endLine, and request a smaller range if a page is still cut.

- The result type `VFSReadToolResult` is local to `vfs-read.tool.ts`, as `FsReadResult` is; `@kalio/types` (`VFSReadResult` of the service) is unchanged.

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

`modules/tool/tools/line-range.utils.ts` (same module as both tools):
- `getLineArg(args, key)`: moved unchanged from `fs-read.tool.ts`. `null` and `''` count as absent, the first defined alias wins, a whitespace-only string coerces to 1, and a non-number throws `INVALID_LINE: <key> must be a number`.
- `countLines(raw)`: the number of lines, where a trailing newline ends the last line (T-24, §7). Before T-24 it was `raw.split('\n').length`.
- `selectLineRange(raw, startLine, endLine)`: called only when at least one bound is given. It swaps only when both are given, clamps with notes, and throws `RANGE_TOO_LARGE` for a slice over `MAX_RANGE_BYTES` (512 KB). Note and error strings moved byte for byte.

An unranged read never calls `selectLineRange`. It returns `content: raw` and `lines: countLines(raw)`, with no `startLine`/`endLine`/`note` keys and no size limit in `vfs_read`. `fs_read` keeps its own `FILE_TOO_LARGE` checks (512 KB whole, 32 MB ranged) and its `path` field.

Before the extraction, characterization tests in `fs-tools.spec.ts` pinned the gaps in the existing `fs_read` tests (both clamp notes together with exact wording, exact swap wording, `null`/`''` as absent with exactly `path`/`content`/`lines`, `INVALID_LINE` wording). They pass before and after.

**Dispatch validation (pre-existing, unchanged).** `ToolDispatchService` checks arguments with Ajv (`coerceTypes: false`) before `execute`. A numeric string or a fraction under `startLine`/`endLine` is refused there (`INVALID_ARGUMENT ... must be integer`) for both tools. The lenient parsing in `getLineArg` applies to aliases (not in the schema) and to direct calls.

## 4. States and edge cases

| Input | Result |
|---|---|
| no range | whole `content`, `lines` = `countLines(raw)` (same count as `fs_read`; §7) |
| `startLine` only | from it to the last line |
| `endLine` only | from line 1 |
| `endLine < startLine` | swapped, note says so |
| `startLine` past the end | last line, note says so |
| `endLine` past the end | clamped, note says so |
| `0`, negative, fractional | floored, then at least 1 (as `fs_read`) |
| numeric string `"20"`, alias `start_line` | accepted (as `fs_read`) |
| non-number (`"abc"`, `{}`) | `INVALID_LINE: startLine must be a number` |
| empty file | `content ''`, `lines 1` (an empty file is one empty line; §7) |
| slice over 512 KB | `RANGE_TOO_LARGE` |
| CRLF file | split on `\n`; `\r` stays in each line, so pages join back to the original |

Known limits (no change):
- The cap marker reports the omitted chars, not the line where the cut fell. The model pages from `lines` and the description.
- A ranged read of a file over 512 KB can fail with `RANGE_TOO_LARGE` on a large slice while the unranged read succeeds.
- Pages read earlier in the same turn fall back to the 1500-char cap once the shared active-turn budget is spent.
- Devin ACP always gets the strict cap, and `compactEarlierDevinReads` compacts only `fs_read`.
- `isAgentFlowToolResultPayload` needs `flowRunId` and `childSessionId`, so a `vfs_read` result is never summarized away.

Out of scope:
- `vfs_read` has no whole-file size limit today and keeps none (a behaviour change for small or medium files).
- The RA-App native `vfs_read` system (`raapp/native/systems/vfs.systems.ts`) is a separate contract.
- The cap marker text in `llm-history.utils.ts` is unchanged. `lines` survives the cap because only strings are cut.
- No `minimum`/`maximum` in the schema (the Anthropic structured-output limit in AGENTS.md); bounds are validated in code.

## 5. Consumers checked

`audit-tool-data.ts`, `hitl-policy` and `hitl-local-decision` (read-only set), `architecture-slot-tool-policy.ts`, `architecture-graph-finalization.utils.ts`, the FE `executionGraphHydration.ts` (`vfsReadState` only checks for a missing-file error), mock providers and persona seeds match on the tool name or the error, not the result shape. Adding fields does not break them.

## 6. Requirements (all met)

- R1 `vfs_read` accepts `startLine`/`endLine` with the `fs_read` rule (one shared helper).
- R2 The result always includes `lines`; ranged results include `startLine`/`endLine` and `note` on clamping.
- R3 No range: exactly `{filePath, content, lines}`, the whole file, no size limit.
- R4 `fs_read` behaviour unchanged: characterization first, then `fs-tools.spec.ts` (53) and `tool-args-validation.spec.ts` green without edits to existing cases.
- R5 13 tests in `vfs-read.tool.spec.ts`, red before the change: whole read, range, aliases, swap and clamp notes, invalid value before `readFile`, `vfsSessionId` precedence, one bound only, empty file, CRLF round trip, unranged over 512 KB, `RANGE_TOO_LARGE`, schema without bounds, dispatch schema check, cap survival through `sanitizeToolResultContentForLLM` (strict and wide), description text.
- R6 Spec and `technical-documentation-kalio.md` updated in the same change.

## 7. Follow-up T-24: trailing newline is not a line (AS-BUILT rev 2)

Found by the T-15 live QA: a 1200-line file ending in `\n` reported `lines: 1201`, and the model told the user "1201 lines". `fs_read` always did this; since T-15 both tools share the rule. Decision D-29: fix both. Judge R1: ACCEPT WITH CONDITIONS; 3 blocking items applied (below).

Rule (`line-range.utils.ts`):
- `segments = raw.split('\n')`; `trailing = raw.length > 0 && raw.endsWith('\n')`.
- `lines = max(1, segments.length - (trailing ? 1 : 0))`. So `"a\nb\n"` gives 2, `"a\nb"` 2, `"\n"` 1, `""` 1 (unchanged: an empty file is one empty line).
- `total = lines` everywhere in `selectLineRange`: the default end bound (`endLine ?? total`), both clamps, the "File has N lines" note, and the returned `lines` and `endLine`. A start-only or end-only read never gets a clamp note for a bound the caller did not give.
- `segments` is used only for the slice: `segments.slice(start - 1, end + (trailing && end === total ? 1 : 0))`. A page that ends at the last line of a file with a trailing newline keeps that newline, so pages joined with `\n` reproduce the file byte for byte.
- `RANGE_TOO_LARGE` checks the final page, trailing newline included. A page of exactly 512 KB passes, as the unranged cap does; the error names the clamped line numbers.
- Accepted asymmetry: the last line of `a\nb\n` is returned as `b\n`, of `a\nb` as `b`. Anything that re-splits a page sees one extra empty segment. An empty file and `\n` both report 1 line (they differ only in content); a lone-`\r` file stays 1 line.

```mermaid
flowchart TD
    R[raw] --> S["segments = split(LF)"]
    S --> T{"ends with LF and not empty?"}
    T -- yes --> L1["lines = segments - 1"]
    T -- no --> L2["lines = segments"]
    L1 --> C[clamp start/end to lines]
    L2 --> C
    C --> E{"end == lines and trailing?"}
    E -- yes --> P1["content = slice(start-1, end+1) joined by LF"]
    E -- no --> P2["content = slice(start-1, end) joined by LF"]
```

| File | Request | lines | content |
|---|---|---|---|
| `a\nb\n` | none | 2 | `a\nb\n` |
| `a\nb\n` | 2–2 | 2 | `b\n` |
| `a\nb\n` | 1–1 | 2 | `a` |
| `a\nb\n` | 3–9 | 2 | `b\n`, notes: start past end, end clamped |
| `a\nb` | 2–5 | 2 | `b`, note: end clamped |
| `\n` | none / 1–1 | 1 | `\n` |
| `` | none / 1–1 | 1 | `` |
| `a\nb\n\n` | 3–3 | 3 | `\n` |
| `\n\n` | 2–2 | 2 | `\n` |
| `a\nb\n` | 9–1 | 2 | `a\nb\n`, notes: swapped, end clamped (returned 1–2) |
| `a\nb\n` | start 2 only | 2 | `b\n`, no note (returned 2–2) |

Impact: `fs_read` and `vfs_read` report one line fewer for files ending in `\n`; a request past the old N+1 now gets a clamp note. Consumer check (grep of `apps/*/src` and `apps/e2e`): only the two tools call `countLines`/`selectLineRange`. Other `lines` values in specs are hand-written fixtures passed through (MCP bridge, Devin compaction, the `fs_read` turn test). Codex `fs_read` returns raw text; Devin compaction only copies `lines`.

Tests (17 red before the change): `line-range.utils.spec.ts` (every table row, `countLines` cases, joins at every split point for CRLF, blank-last-line, newline-only and no-trailing-newline files, default bound without a note, the 512 KB boundary and its error text); `vfs-read.tool.spec.ts` and `fs-tools.spec.ts` updated where the count changes, plus an `fs_read` trailing-newline case.
