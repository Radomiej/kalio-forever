# Native `blender_render` tool and modeler/judge harness (T-20261217-29)

Status: rev 4. Judge round 1 and round 2: accept with conditions, all applied (§10, §10b). Tool part (§2–§5, §7, §8 unit tests) is as-built; harness part (§6) is in progress. Owner: Claude. Decision D-34 plus user follow-up: "A nie ma mcp toola do dodania? Jak nie to daj native tool zeby mogl dobrze pracowac".

## 1. Problem

The user wants Kalio to run a 3D modelling loop as a workflow:
- a **Modeler** persona writes a Blender Python script;
- Blender renders it headless;
- a **Judge** persona compares the renders with a reference image and sends feedback, for several rounds.

Today no tool can do the render step well:
- `terminal_spawn` needs an absolute folder that is pre-approved in Allowed Paths. Its output lands outside the chat's VFS, and the Judge's `image_view` only reads the VFS.
- The available Blender MCP servers return images into the caller's context only, not into the run's VFS. They also run unvetted third-party code.

## 2. Decision

Add a thin native tool, `blender_render`. All work happens in a new `BlenderRenderService` inside the tool module, next to `TerminalService`. The tool:

1. Reads a `.py` script from the session VFS.
2. Runs a trusted render wrapper that owns the camera, lights, render settings and export. The model script only builds geometry and materials.
3. Writes the outputs back into the same VFS, so any branch of the run (Judge included) can `image_view` them.

```mermaid
sequenceDiagram
    participant M as Modeler (LLM)
    participant T as blender_render tool
    participant H as HITL
    participant S as BlenderRenderService
    participant B as blender -b (child process)
    participant V as Session VFS
    M->>T: blender_render {name: "chair_v1", code}
    T->>T: validate args (dispatcher Ajv + tool checks)
    T->>H: confirmation shows the code
    H-->>T: approved
    T->>S: render(vfsSessionId, name, code, timeout, abortSignal)
    S->>V: write models/chair_v1.py, delete stale outputs
    S->>B: spawn with the wrapper, model script and out dir
    B->>V: views.png, view_*.png, model.glb, facts.json
    B-->>S: exit code + log tail
    S-->>T: result {ok, views, facts | error}
    T-->>M: result (paths + facts or traceback)
```

## 3. Tool contract

Name `blender_render`, `requiresConfirmation: true`: the tool runs model-written Python.

**Domain `image`**, an existing value, so no `@kalio/types` change. What `domain` controls, from a grep of `.domain`:
- audit grouping (`toolAuditDomain`);
- in `tool-policy.service.ts`, the `file_system`, `terminal`, `cli_agent` and `subagent` gating;
- MCP bridge exclusion of `mcp`.

`image` takes part in no gating, so it neither grants nor weakens anything. `terminal` would wrongly deny the tool in workflow branches without `executionCwd` (`missing_execution_cwd`).

**Args.** The code is inline, so the approval shows exactly what will run and the modeler needs no `vfs_write` (which is confirmation-gated too):

| Arg | Type | Rule |
|---|---|---|
| `name` | string, required | `^[a-z0-9][a-z0-9_-]{0,39}$` (e.g. `stool_v2`). Anything else is thrown as invalid. |
| `code` | string, required | Full bpy script, 1–100 000 characters. Anything else is thrown as invalid. |
| `timeoutSec` | integer, optional, default 120 | 10–300. Out of range is thrown as invalid, not clamped. |
| `camera` | object, optional: `azimuthDeg` (−180..180), `elevationDeg` (−10..80), both required | Reference camera for the ISO tile (T-50). Azimuth 0 looks straight at the front (−Y); positive turns toward +X (the model's right). Optional close-up: `target` `[x, y, z]` (metres) and `frameM` (0.05–100 m) together aim the tile at that point with `frameM` metres filling the frame, e.g. a character's face (T-52). Passed to the wrapper as `--camera <az>,<el>[,<x>,<y>,<z>,<frame>]` before the paths. Out of range, missing or half-given fields are thrown as invalid. |

**Files.** The tool writes the code to `models/<name>.py` through `VFSService.writeFile`, overwriting it, and renders into `renders/<name>/`. Before spawning, it deletes the known outputs in that folder through `VFSService.deleteFile`, ignoring "not found": `views.png`, `view_front.png`, `view_right.png`, `view_top.png`, `view_iso.png`, `model.glb`, `facts.json`. A failed render therefore never leaves an old `views.png` behind. `model.glb` contains every visible mesh plus its parent chain (empties included), so names, parents and origins survive the export; a game rig such as a Shardbreakers hero (root empty, five limb meshes with joint origins) loads as built (T-82, 2026-12-20).

**Result.** Returned, not thrown, whenever Blender was started:

```
{ ok, name, script: "models/<name>.py", outDir: "renders/<name>",
  views: "renders/<name>/views.png" | null,
  singleViews: ["renders/<name>/view_front.png", ".../view_right.png", ".../view_top.png", ".../view_iso.png"] | [],
  glb: "renders/<name>/model.glb" | null,
  facts: Facts | null, error: string | null, logTail: string,
  codeSha256: string, queueMs: number, durationMs: number }
```

- `durationMs` covers the spawn to the exit and excludes queue time.
- `logTail` is the last 4000 characters of stdout and stderr combined. On a successful render (T-59) Blender and glTF progress lines (`Fra:`, `HH:MM:SS | INFO:`, `Saved:`, `Time:`, `Blender quit`, the wrapper's `HARNESS_OK` line, blank lines) are removed, so only the script's own output remains; a failure keeps the full tail.
- History, **removed 2026-12-19 (D-79):** the elision below rewrote older history on every new render, so the provider prompt cache reused nothing after the first superseded render (measured with the T-77 prefix fingerprint). History is now pure append; size is handled by compaction and a larger context window. Former behavior (T-59): when a session holds several `blender_render` calls, the LLM history keeps only the newest call and result whole. Older calls have `code` replaced by a pointer to `models/<name>.py`. Their results keep `ok`, `name`, `script`, `views`, `glb`, `error`, and a facts summary (`mesh_objects`, `total_triangles`, `overall_size_xyz`, path of `facts.json`). Stored messages are unchanged; only the provider request is smaller (`chat/superseded-blender-history.utils.ts`). Since T-65 the elision runs on the stored rows in `SessionManagerService.loadHistory`, before tool-result sanitizing, and is idempotent, so an elided row is byte-identical in every later request and stays inside the provider's prompt-cache prefix (before T-65 the end-of-turn truncation turned an elided result back into a 4.5K truncated original and broke the cache).
- Each single view is 512×512 px; `views.png` is 1024×1024.
- In the 2×2 grid, top-left is FRONT (looking along +Y), top-right RIGHT (looking along -X), bottom-left TOP (looking down), bottom-right ISO (perspective 3/4 view from +X, -Y, above: azimuth 45°, elevation about 30°; with `camera`, from that angle instead, so the tile matches a reference photo's viewpoint).

**`Facts`** (world space, metres, rounded to 3 decimals):

```
{ ok: true, mesh_objects: number, overall_size_xyz: [x,y,z], overall_min_z: number,
  total_triangles: number,
  objects: [{ name, size_xyz:[x,y,z], center_xyz:[x,y,z], materials: string[], base_colors: [{ linear:[r,g,b], srgb_hex }], triangles: number }],   // first 40 by name
  floating_objects: string[],                // at most 40
  flat_objects: string[],                    // at most 40 (rev 5)
  pair_checks_skipped: boolean,             // true when there are more than 60 mesh objects
  intersecting_pairs: [[nameA, nameB]] }   // at most 20, sorted
```

- `floating_objects` lists mesh objects whose world bounding box, grown by `0.01 × the largest overall dimension`, touches no other mesh object's box. With one mesh object the list is `[]`.
- `flat_objects` (rev 5, from the first paid run) lists mesh objects whose world bounding box is thinner than `0.005 × the largest overall dimension` on some axis: zero-thickness discs or planes that vanish in the orthographic views. The first run's modeler built a seat with `bmesh.ops.create_circle` and the judge could not see it from FRONT/RIGHT.
- `triangles` are counted from the evaluated mesh (modifiers applied), so they work as a poly budget for low-poly targets.
- `intersecting_pairs` lists pairs of mesh objects whose evaluated surfaces overlap, using `mathutils.bvhtree.BVHTree.overlap`. The judge uses it to spot parts that pass through each other; parts that are meant to touch will usually also overlap, so this is a hint, not a failure.
- The all-pairs checks (`floating_objects`, `intersecting_pairs`) run only for up to 60 mesh objects; above that both are `[]` and `pair_checks_skipped` is `true`, so big scenes cannot eat the timeout.
- On a model error, `facts.json` is `{ ok: false, stage: "model_script", error }`.

**How the outcome is classified:**

Rows are checked in this order (rev 4); the first match wins:

| # | Exit | `facts.json` | Result |
|---|---|---|---|
| 1 | killed at timeout | any | `ok: false`, `error` = "Render timed out after <N>s." |
| 2 | any | `ok: false` (model error) | `ok: false`, `error` = the facts error (traceback, last 6 frames, or "The script created no visible mesh objects.") |
| 3 | 0 | `ok: true` and `views.png` exists | `ok: true` |
| 4 | anything else (non-zero exit with `ok: true` facts, missing `views.png`, missing or unparsable facts) | | `ok: false`, `error` = "Blender failed (exit <code or signal>) without a complete result; see logTail." |

`facts` is filled whenever `facts.json` parsed, including rows 2 and 4. `views`, `singleViews` and `glb` are filled per file that exists on disk, whatever the row, so the judge can still look at a partial render.

**Thrown** (a tool failure, not a modelling mistake): invalid args; a busy queue (§4); abort; the Blender binary missing ("Blender is not installed. Install Blender 4.x and put it on PATH or set KALIO_BLENDER_PATH.", detected by spawn ENOENT).

## 4. Service rules

- **Binary:** `KALIO_BLENDER_PATH`, else `blender`. Spawned with an argument array and no shell: `-b --factory-startup --python-exit-code 1 --python <wrapper> -- <scriptAbs> <outAbs>`.
- **Environment:** an allow-list. The child gets only `PATH`, `LANG`, `LC_ALL`, `TZ`, plus `HOME`, `TMPDIR`/`TEMP`/`TMP` pointing to the per-process private temp dir. On Windows it also gets `SYSTEMROOT`, `WINDIR`, `COMSPEC`, `PATHEXT`, `USERPROFILE` (set to the temp dir), `LOCALAPPDATA` and `APPDATA` (all three set to the temp dir). Provider keys and other secrets never reach the script; a test covers this. Optional `KALIO_BLENDER_PYTHONPATH` (an operator-set path list, e.g. a `pip install --target` folder with the Apache-2.0 `sand3d` library) is forwarded when set; `render_views.py` prepends it to `sys.path` so model scripts can `import sand3d` (T-55 spike). Blender ignores `PYTHONPATH` without `--python-use-system-env`, which the tool does not pass.
- **Paths (as built):**
  - The VFS keeps a session's files in its sandbox (`<workspace>/sessions/<id>/files`) for every session, with or without a project; `resolveFilesystemPath` would point project sessions at the project cwd instead, where `image_view` cannot see the outputs. So `scriptAbs` and `outAbs` are built from `VFSService.ensureSessionSandbox(vfsSessionId)` and the fixed relative paths above. No user-supplied path reaches the filesystem.
  - Both paths pass `VFSService.assertSandboxPath` (realpath of the nearest existing parent), before and after the output folder is created, so a symlinked `renders/<name>` cannot redirect outputs (tested).
- **VFS exception (recorded):** the Blender child process writes its outputs directly into the VFS-resolved folder. This is the same accepted pattern as `terminal_spawn` running in an `executionCwd`. The VFS is filesystem-backed: `listFiles`, `readBinary` and `image_view` read the folder from disk, so the new files are visible at once.
- **Wrapper (rev 3):** the Python wrapper ships as an API asset, `apps/kalio-api/src/assets/blender/render_views.py`. Nest copies `assets/**` into `dist`, as it already does for `personas.json`, `skills.json` and `ra-apps`. It is resolved with `join(__dirname, '../../assets/blender/render_views.py')` and run from the install folder, read-only, with no temp-file copy. The private temp dir is only the child's `HOME`/`TMPDIR`; the wrapper never lives there, so the model script cannot rewrite it.
- **Concurrency:** one render at a time. Writing `models/<name>.py`, deleting stale outputs, spawning and reading the results all happen **inside** the render slot (rev 4), so a queued call with the same `name` cannot overwrite the script or delete outputs of the render in progress; `codeSha256` always matches the code that ran. Up to 4 calls wait in FIFO order; a 5th waiting call is thrown as "Blender renderer is busy; try again shortly." An abort while queued removes the call from the queue and rejects it with no spawn.
- **Kill:**
  - POSIX: spawn `detached: true`, kill with `process.kill(-pid, 'SIGKILL')`.
  - Windows: `taskkill /PID <pid> /T /F` as an argument array.
  - Used on timeout and on abort; both branches are tested through a mocked platform.
- **Shutdown:** on module destroy the active child tree is killed and queued calls are rejected.
- **Facts:** `facts.json` is read through `VFSService.readFile` and parsed.
- **Logging:** one log line with the name, exit code and duration. The code is not logged; the tool audit already records the call arguments.

## 5. Security

- The tool is code execution with the API user's rights, the same trust level as `terminal_spawn`. Mitigations are confirmation, the env allow-list, the timeout, a fixed wrapper and no user-supplied paths. There is no network isolation (known limit).
- Confirmation cannot be removed by configuration, and tests prove it:
  - **HITL rules:** an `allow` rule for `blender_render` still resolves as `manual`, because `requiresHumanToolApproval` passes only read tools.
  - **Workflow node `toolOverride`:** listing `blender_render` does not strip `requiresConfirmation`. The override path never sets `stripRequiresConfirmation`, so the call still goes through confirmation.
  - **MCP bridge and subagents:** the bridge hides confirmation tools unless the caller passes an explicit allow-list (`kalio-mcp-bridge.service.ts` `visibleTools`), and a bridge call goes through `ToolDispatchService.dispatch`, which applies HITL. A test asserts that `blender_render` is hidden from a bridge connection without an allow-list.
  - So a call runs only after an approval through the confirmation flow: by a human, by bypass mode (never enabled on the harness QA stack), or by the harness driver under the limits below.
- **Harness approval:** the driver approving calls through the approval API is automated approval of a code-executing tool, so it needs the user's explicit acceptance. The user was asked; see the decision log. Limits:
  - only on an isolated QA stack (`data/kalio-qa.db`, random ports) in this disposable cloud container, never the user's dev or prod data;
  - only `tool_confirmation` requests whose tool is `blender_render`;
  - only sessions belonging to the run the driver started: the run's root and branch sessions from `/architecture-runs/:id/chat`;
  - every other confirmation is left pending and reported.
- **Enforced, not prose (rev 4):**
  - The driver takes no target URL. It reads the stack-manager state file (`node scripts/stack-manager.mjs start --backend-port 0 --frontend-port 0`) and refuses to run unless that state exists, its database is `kalio-qa.db` and `GET /api/health` answers on `http://127.0.0.1:<backendPort>` (the state holds a port, so the origin is always loopback).
  - The approve / deny / leave-pending decision is a pure function `decideConfirmation(request, runState)` in `scripts/blender-harness/approval-policy.mjs`, unit-tested first: approve only type `tool_confirmation`, tool exactly `blender_render`, session in the run's set, fewer than 3 approvals in the current visit; deny the 4th; leave everything else pending (other tool, other session, other request type).
  - **Visit boundary:** the visit index is the number of completed `judge` node visits in `/architecture-runs/:id/graph` at the time of the request; approvals are counted per visit index.
  - **Denial text:** the driver denies with `tool:cancel` and its `message` field ("Render cap reached for this visit; hand over to the judge now.").

## 6. Harness (no product code beyond the tool)

`scripts/blender-harness/`:
- `references/<name>.png|.txt`: reference image plus a one-line description (generated with gpt-image-2).
- `run-harness.mjs` (driver). Against a running Kalio stack it:
  1. creates or updates credentials and direct execution profiles for the requested modeler/judge models;
  2. creates the `Blender Modeler` and `Blender Judge` personas, pinned to those profiles;
  3. uploads the reference into a staging session;
  4. starts `POST /api/architecture-runs/async` with an inline schema (below), `slotOverrides` and `context.hydrateFromSessionId`;
  5. approves `blender_render` confirmations of that run (and nothing else: anything else stays pending and is reported);
  6. polls the run until it is terminal or times out;
  7. copies the renders and the judge verdicts into `outputs/blender-harness/<runId>/` and appends to a markdown report.
- **Inline schema:**
  - nodes `modeler` (tool executor) → `judge` (judge router) → `final`;
  - judge edges: `default` to final, `continuation` back to modeler;
  - `maxArchitectureNodeVisits = 4`. That is a per-node cap, so the modeler runs at most 4 times; `maxArchitectureSteps = 12`.
  - Node tool overrides: Modeler `blender_render, vfs_read, vfs_list, image_view`; Judge `vfs_read, vfs_list, image_view`.
- **Render calls per visit.** The driver denies (through the approval API) any `blender_render` call past the 3rd in one modeler visit. The tool result tells the modeler to stop and hand over.
- **Character review (T-85, as built):** for character references the judge compares REFERENCE and RENDER element by element (each face feature, hair piece, garment and accessory: where it comes out of the body, size relative to the head, flow direction), measures head/shoulder/leg proportions (more than 15% off is blocking, chibi is not accepted for heroic references), checks the overall read, and lists the comparison in an `elements` array of the verdict. `facts.json` only proves the technical items and never decides acceptance.
- **Hero game contract (T-82/T-85):** `game-contract.py check` verifies the root empty, the five part meshes, parents, joint origins (±0.06 m), the `Color` attribute, height (±4% of V2), feet on z = 0 and ≤ 12,000 triangles. For Sora, Kiro, Hex and Veya the joint origins come from the reference front views, not from the chibi V2 models (D-86).
- **Parts library:** `heroparts/` (README.md there) gives the contract plumbing, a base body at the contract joints, heads with surface-placed features, hair and clothing shells. Scripts import it after `sys.path.insert(0, '<repo>/scripts/blender-harness')` or with `KALIO_BLENDER_PYTHONPATH`.
- **Judge prompt:**
  1. `image_view` the reference (`refs/<name>.png`) and describe it: parts, counts, proportions, colours.
  2. `image_view` `renders/<name>/views.png` for the render name the modeler states in its handover (the modeler must end with `RENDER: <name>`); that makes exactly two images, matching the 2-image limit.
  3. `vfs_read` the matching `facts.json`.
  4. Answer the checks yes/no, citing a named view: FRONT, RIGHT, TOP or ISO.
  5. Put a JSON verdict in `response`: `{score 0-10, pass, checks:[{check, answer, view}], blocking_issues ≤3 [{part, problem, fix}]}`.
  6. Route back to the modeler unless every check is yes.
- **Judge prompt as built (rev 6, D-37, judge-only A/B):** the checklist judge above (V0) accepted every tested stool, including one the user rejected (A) and one with legs that do not splay (C). It was replaced by the client-acceptance review `CLIENT_REVIEW` in `scripts/blender-harness/judge-variants.mjs`, shared verbatim by `prompts.mjs`:
  - the judge is the client who ordered the model and decides whether to accept and pay;
  - five scores (silhouette, construction, colour, detail, technical), each fix with `severity` `blocking|polish`, part, view, observed, expected and an exact change (metres, degrees, colour as `#rrggbb` plus linear floats);
  - accept exactly when no fix is blocking; blocking means a player would notice it (wrong part count, a ratio more than 15% off measured in pixels, visible gap or poke-through, floating/flat parts, off the floor, wrong colour family);
  - measure ratios in reference and render pixels before claiming a proportion; never ask for lights, camera or render changes;
  - facts expose `base_colors` `{linear, srgb_hex}` so colour is compared numerically.
  - Evidence (`judge-eval.mjs`, cases: three accepted stools A/B/C from earlier runs plus a close-match control E): V0 Sonnet accepted 3/3 (wrong on A and C); V1/V2 (all scores ≥ 8) rejected everything including the control; V3 with `gpt-6.1-terra` rejected A and C 4/4 and accepted E 3/4 (one reject at the old 10% threshold, after which it became 15%). Sonnet 5.5 with V3 accepted C (legs without splay). Terra is the judge for the next loop.
- **Modeler prompt:**
  - a bpy cheat-sheet: Blender 4.x data and bmesh API over operators, primitives, Principled BSDF `Base Color`, metres with Z up, no camera, lights or render settings;
  - on later visits: `vfs_read` the previous `models/<name>.py`, edit it, and submit the full script under a new name (`<object>_v<n>`);
  - fix tracebacks and re-render; at most 3 renders per visit.
- **Pairs (cross-vendor):** Anthropic Haiku 4.5 modeler + OpenAI gpt-5.4-mini judge, and OpenAI gpt-5.4-mini modeler + Anthropic Sonnet 5.5 judge, on 2–3 references.
- **Budget:** the driver totals token usage from the run's LLM usage records at list prices. It stops launching new runs once spending reaches $8 (the user's $10 cap minus headroom, shared with the character spike), and reports. Worst case for one run: 12 steps, each at most ~30k input and 4k output tokens; with the priciest pair member (Sonnet 5.5) on every step that is about 12 × ($0.09 + $0.06) ≈ $1.8, within the $2 headroom. The driver also aborts a run in progress (`POST /:id/stop`) if its own running total passes $9.5.
- **Before paid runs:**
  - `selftest.mjs` (real Blender, fixed chair) must pass with these assertions: `ok`, 4 single views of 512×512 and a 1024×1024 grid, 6 mesh objects, no floating objects, a model-error case returning the traceback, a timeout case killed, a stale-output case (a failing re-render leaves no old `views.png`), and a case whose script writes `os.environ` keys into an object name, proving no secrets reach the child.
  - The relevant items of `docs/spec/agentflow-paid-run-readiness-checklist.md` apply.
- **Keys:** credentials are created from the env vars `ant`/`openai` read inside the driver. They are never logged or passed as CLI args, and only the QA database is touched.

## 7. Edge cases

| Case | Result |
|---|---|
| `name` invalid (`../x`, upper case, too long), `code` empty or over 100 000 characters, `timeoutSec` out of range | thrown invalid argument |
| Script creates no mesh | `ok:false`, "The script created no visible mesh objects." |
| Script raises | `ok:false`, traceback |
| Infinite loop | killed at the timeout, `ok:false` |
| Blender crashes (segfault) with no facts | `ok:false`, "Blender failed (exit SIGSEGV) without a result; see logTail." |
| Blender not installed | thrown install hint |
| A previous `views.png` exists and the new render fails | deleted before the spawn, so `views: null` and no stale image remains |
| Two renders at once | the second waits in the queue (`queueMs` > 0) |
| 5th waiting call | thrown busy |
| Stop during the render | process tree killed, call rejected as aborted |
| Stop while queued | dequeued, never spawned, rejected as aborted |
| Script adds a camera or lights | the wrapper's own camera is used; extra lights are allowed |
| Script reads `os.environ` | sees only the allow-listed variables |

## 8. Tests (red first)

- **`blender-render.service.spec.ts`** (spawn and platform mocked, in-memory VFS stub):
  - argument array, `KALIO_BLENDER_PATH` and the default binary;
  - env allow-list: a secret like `ANTHROPIC_API_KEY` or `ant` in `process.env` is absent from the child env;
  - writes `models/<name>.py` and deletes stale outputs before the spawn;
  - classification table in order: timeout with `ok:false` facts (row 1 wins), model error, ok, non-zero exit with `ok:true` facts, exit 0 with `views.png` missing, crash with no facts, unparsable facts; file fields filled per existing file;
  - two same-name calls queued: each renders its own code (script write happens inside the slot);
  - module destroy kills the active child and rejects queued calls;
  - timeout kill on POSIX (`process.kill(-pid)`) and on Windows (`taskkill` args);
  - abort while running and abort while queued (no spawn);
  - FIFO order and the queue cap;
  - ENOENT gives the install hint;
  - a symlinked output folder pointing out of the VFS root is refused before the spawn;
  - the wrapper path resolves to the asset.
- **`blender-render.tool.spec.ts`:** metadata (`requiresConfirmation: true`, domain `image`), arg validation, `vfsSessionId` used.
- **Confirmation cannot be removed:**
  - `hitl-policy` test: an `allow` rule for `blender_render` resolves `manual`;
  - `architecture-slot-tool-policy` test: a node override listing `blender_render` yields no `stripRequiresConfirmation`, and the tool keeps `requiresConfirmation`;
  - MCP bridge test: `blender_render` is hidden from a connection without an allow-list.
- **Harness:** `scripts/blender-harness/approval-policy.test.mjs` (`node --test`) for `decideConfirmation`, including the negative cases, and for the QA-stack guard.
- **Registry:** the tool is registered and listed.
- **Real Blender:** `scripts/blender-harness/selftest.mjs` with the assertions in §6, as a required manual gate before paid runs; CI has no Blender.

## 9. Not in scope

- Blender MCP servers.
- GPU/EEVEE rendering (Cycles on CPU, 16 samples).
- Silhouette IoU metrics. The reference view does not match a fixed camera, so IoU would be noise for now.
- Persisting a custom schema in the registry (the run uses an inline schema).

## 10. Judge round 1 conditions (applied)

| # | Condition | Where |
|---|---|---|
| 1 | Child env allow-list, with a test | §4, §8 |
| 2 | Automated harness approval: user acceptance, isolated QA stack, exact match rule, tests that confirmation cannot be removed | §5, §8 |
| 3 | Domain choice and what `domain` controls | §3 |
| 4 | VFS and wrapper exceptions recorded; how files become visible | §4 |
| 5 | Stale outputs deleted before the spawn | §3, §7 |
| 6 | Exact result and facts shapes, floating tolerance, view names and sizes, ordering, `timeoutSec` thrown, `durationMs`/`queueMs`, classification table | §3 |
| 7 | Per-platform kill, both tested | §4, §8 |
| 8 | Abort while queued; queue cap 4 | §4, §7 |

Non-blocking items adopted:
- inline `code` (the approval shows the content; no user paths, no symlink risk);
- the wrapper ships as a read-only app asset (rev 3, replacing the temp copy and hash check);
- per-visit render cap;
- budget stop rule;
- judge prompt order and named views;
- the selftest as a required gate;
- keys handling.

Docs: `project-spec.md` and `docs/spec/technical-documentation-kalio.md` (tool list) are updated in the same change. Validation runs before HITL: the dispatcher checks args with Ajv before confirmation, and the tool re-checks.

## 10b. Judge round 2 conditions (applied, rev 4)

| # | Condition | Where |
|---|---|---|
| 1 | Classification order, unclassified cases, file fields per existing file | §3, §8 |
| 2 | Write, delete and spawn inside the render slot; same-name test | §4, §8 |
| 3 | QA-stack guard and approval decision as a tested pure function; visit boundary | §5, §8 |
| 4 | MCP bridge / subagent path keeps confirmation, with a test | §5, §8 |

Non-blocking items adopted: realpath containment in the VFS root, Windows env values, shutdown kill, capped pair checks, wrapper outside the temp dir, worst-case budget, denial text via `tool:cancel`, explicit render name in the handover, selftest secret and stale-output checks.

## 11. Staged spike (user direction 2026-12-17, D-35)

- **Stage 1 (this spec):** the tool, plus a single modeler/judge loop on objects.
- **Stage 2:** a low-poly humanoid character with specialist personas (body, head and ears, clothing and accessories) plus a judge. The parts are separate named objects, so `facts` (triangles, floating parts, intersections) and close-ups can be checked per part. It gets its own spec addendum and judge round before code. Possible tool extensions there: `focus` close-ups on named parts, and a backlit render for checking translucency.
- **Later:** SSS or translucent ear materials, LOD and decimation reports, posed or animated frame sheets for intersection checks, and hair. Each is a follow-up, not in this round's budget.

## 12. Stage 2 addendum: humanoid character with specialist agents (rev 2)

Judge round 1 on this addendum: ACCEPT WITH CONDITIONS; the six blocking items are applied below (marked C1–C6).

Goal (user direction D-35): a low-poly humanoid with ears, built by specialist agents with their own skills, coordinated by a lead, judged against a reference. "Low poly, but with potential for AAA" means: named parts, clean joins and real thickness now, with materials, LOD and animation checks as later layers.

**Product change: one line in the wrapper.** Model scripts run with `__file__` set to their own path (`models/<name>.py`), so one script can load another part file from the same folder. Everything else reuses `blender_render`, `vfs_read`, `vfs_list` and `image_view`; a specialist's code persists automatically as `models/<part>_v<n>.py`.

```mermaid
flowchart TD
    L[lead: part contract + body envelope] --> P{{specialists: parallel}}
    P --> B[body specialist]
    P --> H[head and ears specialist]
    B --> O[outfit specialist: after body]
    H --> O
    O --> A[assembler: exec part files, render]
    A --> J{judge}
    J -->|default: pass| F[final report]
    J -->|continuation: blocking issues| P
```

- **Part contract (lead):** fixes the shared frame: height 1.8 m, feet on Z = 0, facing -Y (the FRONT view looks along +Y at the face), T-pose; named anchors (neck, shoulders L/R, hips, ears L/R) with coordinates; **a body envelope (C1)** with a radius and length per segment (neck, torso, upper/lower arm, upper/lower leg); the triangle budgets below; a palette.
- **Part script rules (C2):** no scene clearing, no cameras, lights or render settings (the wrapper owns the empty scene); one function with a unique name, `build_body()`, `build_head()`, `build_outfit()`; the file ends with `if __name__ == "__main__": build_<part>()` so it can render alone; object names start with the part prefix (`Body_`, `Head_`, `Outfit_`).
- **Specialists:** body and head run in parallel. Outfit runs after body and builds its shells 1–2 cm outside the body envelope (C1). Each renders its part alone, at most 3 approved renders per visit, and ends with `PART: <name>` naming **its last render with `ok: true`** (C3). The specialist picks `n` as its previous `PART` number + 1. A specialist not named in the judge's blocking issues replies `PART: <same name>` with no tool calls.
- **Assembler (lead slot, its own node):** reads the three `PART:` lines from the hand-over (never `vfs_list` order, C3); checks name prefixes against the contract before rendering; renders `character_v<n>` with a script that `exec`s the three part files via `os.path.join(os.path.dirname(__file__), '<part>.py')` and calls the three build functions; hands over `RENDER: character_v<n>`.
- **Judge (C4), measurable checks:**
  - from `facts.objects`, all three prefixes present; triangles: body ≤ 1500, head ≤ 600, outfit ≤ 800, total ≤ 2900;
  - `floating_objects` and `flat_objects` empty;
  - `intersecting_pairs` allow-list: Body↔Body, Head↔Head, Head↔Body (neck joint), Outfit↔Body, Outfit↔Outfit; any Head↔Outfit pair blocks;
  - ears: each ear's height is 0.3–0.6 × the head's height, one per side, mirrored in FRONT;
  - limbs: two arms and two legs, mirrored in FRONT;
  - visual checks against the reference by colour and silhouette; ignore the pose difference (T-pose vs. reference pose);
  - `blocking_issues[].part` names the specialist (`body`, `head`, `outfit`) that must fix it.
- **Limits (C5, C6):**
  - approvals: at most 3 per specialist visit, counted by the driver per branch session and judge-visit index;
  - render queue: the tool's own cap of 4 waiting calls, unchanged; body and head can queue at the same time;
  - steps: a round is lead/assembler + parallel + body + head + outfit + assembler + judge ≈ 7 steps, so `maxArchitectureSteps = 24` (3 rounds) and `maxArchitectureNodeVisits = 3`;
  - money: a **stage cap of $3** (driver `--run-budget 3`) stops the run with `POST /:id/stop` once its own spend passes $3, besides the shared $9.5 abort.
  - as built (D-38): the user raised the live budget to about $14; the shared abort is now $13.8 and the elf run uses `--run-budget 3.5 --budget 13.5`. Render approvals are counted per branch session and judge visit (`approvalKey(sessionId, visitIndex)`), so parallel specialists each get 3.
  - as built: the lead slot type is `participant` (`planner` is not a valid slot type); driver flag `--schema character`, schema and personas in `scripts/blender-harness/character-schema.mjs`.
- **Reference:** `references/elf-character.png|.txt` (gpt-image-2, front view, T-pose, large pointed ears, tunic, belt, bag).
- **Acceptance:** a run reaches the judge with an assembled character; hard checks: the three prefixes are present in `facts.objects` and the run stays within $3; renders, verdicts, cost and a comparison image in the report; known gaps listed honestly. A single-agent baseline on the same reference is optional and runs only if budget remains.

**Edge cases:** a part that fails alone is not assembled; the assembler uses that part's last `PART:` name and says so. A name collision is caught by the assembler's prefix check before rendering. A continuation edge into a parallel node is assumed to be supported by the workflow engine; the first run checks it, and a failure there is reported instead of being worked around silently.

**Later layers (not this round):** SSS/translucent ear material with a backlit render, LOD reports (decimate ratios with triangle counts), posed frames for intersection checks, hair cards.

- Driver recovery (2026-12-17): `run-harness.mjs --attach <runId>` re-attaches the budget guard and render auto-approval to a live run whose driver died (e.g. a shell time limit); it never starts a run. Per-visit render caps restart from zero on attach; the per-run and total budget guards still apply. Run the driver with a timeout longer than `--timeout-min`.
- Round cross-sections (D-44, 2026-12-18): elf run 2 showed the body and outfit specialists building every limb and garment from a 4-vertex square loft, so the character looked boxy although the reference is low-poly round. Part rules now require 6-8-vertex rings (ellipse) for limbs, torso, neck, tunic, trousers and boots (cubes only for buckles and soles); the character judge treats a square cross-section where the reference is round as blocking. Budget check: an 8-vertex limb loft with 3 rings is about 44 triangles, well inside body <= 1500.
- Budget raised (D-45, 2026-12-18): shared abort 16.8 USD, `--budget 16.5 --run-budget 3.5` for elf run 3.

Workflow upgrades from web research (D-46, 2026-12-18), applied to the character schema before elf run 3:
- Modifier recipe: Mirror on X with clipping for symmetric parts, smooth shading, Subdivision level 1 only within the part's triangle budget, Skin modifier only together with Subdivision (facts.json counts evaluated meshes).
- Constants first and blockout first: sizes and colours as top-of-file constants; v1 is a proportions/colour blockout, details come once fixes stop naming proportions.
- Fix checklist (LL3M-style verification): judge fixes carry ids F1..Fn; later verdicts report `previousFixes` done/not_done and repeat open fixes.

Output cap (T-48, 2026-12-18): the harness driver sets the app generation setting `maxTokens` to 32000 at start (`PUT /api/credentials/settings/generation`). The app default of 4096 caused the repeated `max_tokens` truncations of the outfit specialist and lead (elf runs 1 and 3), because adaptive thinking and the part script share that cap. Shared abort raised to 26.5 USD (D-47).

Spike changes (D-48/D-49, 2026-12-18, after Fable review):
- Framing: each orthographic view fits the model's extent across that view (`ortho_extent`, margin 1.12) instead of the bounding sphere, so tall or wide models (T-pose characters, buildings) fill their tile; ISO keeps the sphere framing.
- Modeler: no Mirror/Subdivision/Skin modifiers (faceted look; pairs built by one function for side = -1/+1); first render per visit is a self-checked blockout; never hand over a render with flat/floating objects or an exceeded budget; budgets props <= 3000 tris/40 objects, buildings <= 5000 tris/30 objects; building kit rules (pentagon gable walls, two roof slabs from ROOF_PITCH/overhang constants, proud trim); hand-overs carry a `FIXES:` line so the judge's checklist does not depend on its memory.
- Character team: no body under clothes (outfit builds solid torso/legs/feet volumes, body only bare forearms and hands), the lead measures envelope radii from reference pixels, budgets body 700 / head 700 / outfit 1800 / total 3200.
- Judge: three tool calls per visit, each once (D-49), node `maxToolAttempts: 8`; the gpt-6.1-terra judge re-viewed the same images 42 times on the treasure chest.

## Recommended configuration (T-49 spike result, 2026-12-18; supersedes T-47)
One loop for props, buildings and characters: the object schema (`--schema object`, one modeler, one judge, max 4 judge visits) with modeler `openai:gpt-6.2-sol` and judge `openai:gpt-6.1-terra`, prompts as of D-46..D-51, Responses reasoning replay as in `openai-responses-reasoning.md`, harness `maxTokens` 32000.

| Asset | Sol + Terra run | Renders | Verdict | Cost | Sonnet + Opus run (fallback) | Cost |
|---|---|---|---|---|---|---|
| treasure-chest (prop) | JA-gsyFcXS6SKmsMUj9ng | 3 | accepted, 9/9/9/9/10 | $0.35 | apJrOKqAf0bqh6AK2xc_r, accepted 8/8/8/8/10 | $0.86 |
| cottage (building) | wfPMrCsHxjhNgUUN6rNx6 | 3 | accepted, 9/9/9/9/9 | $0.38 | LzkpyS4XpBlc-ZCBZegdG, accepted 8/8/9/8/10 | $0.71 |
| elf-character | j6Ts9WC1PCp9qe04jHVgu | 3 | accepted, 9/9/9/9/9 | $0.43 | mdXswjdbiS2EGGYxu3hVg, accepted 8/8/9/8/10 | $0.79 |

Visual review of both sets (sheet `outputs/blender-harness/spike-openai-vs-anthropic.png`): Sol output is equal or better on every asset (tiled roof and stone chimney on the cottage, face and boots on the elf) at about half the cost. Sample size is one run per cell; the Terra judge accepted on its first verdict each time, so leniency is not yet ruled out. Keep Sonnet modeler + Opus judge as the cross-vendor fallback (sheet `outputs/blender-harness/spike-recommended-config.png`).

Rejected alternatives, with evidence: gpt-6.1-terra judge before the reasoning-replay fix (42-call image loop, 120 s timeouts; root cause was the harness dropping reasoning items, not the model); Sonnet 5.5 judge (accepted a boxy elf at 8/10 in one visit); the three-specialist character team (three runs failed or cancelled on orchestration, v1 cost $1.18 against $0.19 for one modeler); Dust/Sandflow models (non-commercial weights, no API, no characters).

## Refined workflow (T-58 result, 2026-12-18; extends T-49)
Same loop and models (modeler `openai:gpt-6.2-sol`, judge `openai:gpt-6.1-terra`), plus a reference image and camera per asset:

| Asset class | Reference | Camera (`references/<object>.camera.json`) | Language | Proven run | Result | Cost |
|---|---|---|---|---|---|---|
| Prop | one 3/4 photo or render | matched 3/4 view (chest 30°/12°) | bpy; optional Dust 2B draft + `--lang sand3d --draft` | Q1vTVuLRj8k_5rIv0zGsY (Dust draft → sand3d) | accepted v4, 9/9/9/9/9 after one reject | $1.09 (before T-56 cached pricing) |
| Building | one 3/4 photo or render | matched 3/4 view (cottage 35°/14°) | bpy | wfPMrCsHxjhNgUUN6rNx6 | accepted, 9/9/9/9/9 | $0.38 |
| Character | 2x2 turnaround (front, side, back, face) made with image *edits* from one reference | face close-up: `target` = head centre, `frameM` ≈ 0.55 | bpy | w1NrQR8KTnD1RvsY69CL6 | accepted v5, 8/8/8/8/9 after four rejects (brows, fringe, mouth, strap seam) | $0.82 (48% of modeler input cached) |
| Character, face checklist (T-60) | turnaround + `FACE CHECKLIST` in `references/elf-turnaround.txt` (head shape, nose, mouth, eyes, hair volume) | face close-up | bpy | JlPlP2me0qiQ0S3z41fT- | accepted v4, 9/8/8/8/8 after one reject | $0.53 (modeler 205K input vs 444K in R5) |
| Creature (T-62) | 2x2 turnaround of an original dragon (gpt-image-2 generate + edit, $0.10) | head close-up `target` (0, −0.95, 1.25), `frameM` 0.9 | bpy | D6Vnsq-QjkUzlh5WP1E6D | accepted v4, 8/8/8/8/8 after one reject | $0.56 |

Character comparison: `outputs/blender-harness/spike-character-r5.png` (reference, rejected v1 with a blank face, accepted v5 with brows, eyes, nose, mouth, fringe, strap and pouch). The close-up made the judge block on face defects it could not see in the 2x2 grid (R1 vs T-49).

Defaults: bpy for every class; sand3d and Dust drafts stay opt-in (Dust weights are CC BY-NC, no characters, about 6–7 min per draft on CPU, and the sand3d route was not cheaper). Escalate the judge to Fable 5.2 ($0.23 per verdict, 3/3 on the fixed samples) only for final sign-off of hero assets; Terra stays the loop judge. Costs are one run per cell.

T-59..T-62 results (2026-12-18, one run per cell):
- Cost: with superseded renders elided, the elf modeler used 205K input tokens over the run (R7) against 444K (R5); per-call prompts plateau near 26K instead of 33K. The rest of the per-call growth is the architecture hand-off message (8–11K chars per visit, about 3K of generic slot instructions) and `vfs_read` of the previous script; trimming the hand-off is a shared AgentFlow runtime change, not done here.
- Face: the checklist moved head shape, chin, mouth and fringe toward the reference (`outputs/blender-harness/spike-face-r7.png`); the nose stayed a painted triangle and the eyes got smaller, and the Terra judge accepted anyway, so checklist items are not reliably enforced by Terra. One run without a per-visit stop rule (WrP1QnLX0Q_HKIvUcCrGG) had the modeler render four times in one visit and hit the 12-iteration budget gate; the modeler prompt now caps a visit at 3 renders and 10 tool calls.
- Rig and pose: a $0 spike (`scripts/blender-harness/spikes/rig-pose-elf.py`) adds a 17-bone armature to the accepted elf, weights each vertex to its two nearest bones on its own side, and poses it (wave, step, head turn); render `outputs/blender-harness/spike-rig-pose.png`. Bone positions are hand-placed; a general rig step would derive them from facts.json.
- Creature: the dragon (`outputs/blender-harness/spike-dragon-r8.png`) has the right parts and colours; legs are too long and straight and the claws small compared with the reference.

## Reference views, judges and Dust/sand3d spike (T-50..T-56, 2026-12-18)
Evidence for the next recommendation update; one run per cell, so treat as indicative.

| Question | Result | Evidence |
|---|---|---|
| Do judges see a character's face? | No: in the 2x2 grid the face is about 40 px tall. With `camera.target` + `frameM` on the head the ISO tile is a 512 px face close-up; the Terra judge then blocked on brows, fringe direction and mouth, and the Sol modeler's face moved visibly toward the reference (v3 → v5). | run se7vMefCo1Rxt1UnHvubH, `outputs/blender-harness/spike-face-closeup.png` |
| Which reference works best for characters? | A 2x2 turnaround (front, side, back, face close-up) generated with gpt-image-2 *edits* from the single reference keeps the same character and pairs tile-for-tile with the render grid. | `scripts/blender-harness/references/elf-turnaround.*` |
| Matched 3/4 camera for props/buildings | `references/<object>.camera.json` (chest 30°/12°, cottage 35°/14°) makes the ISO tile directly comparable with the reference photo. | run 4QFh_u90XvMCcEnt40oPI |
| Judge strictness on fixed samples (good cottage, cottage without chimney, boxy elf) | Terra 2/3 (false reject of the good cottage), $0.02/verdict; Opus 5.5 2/3 (false accept of the boxy elf), $0.07; Fable 5.2 3/3, $0.23; Astra 6.3 2/3 (strictest on face details), $0.12. | `outputs/blender-harness/judge-eval/2026-12-18T14-02-46-383Z/results.json` |
| Judge strictness with low or no thinking (same four T-53 cases, V3 prompt; T-69) | Terra `none` 2/3, $0.01/verdict, 5-12 s; Sol `low` 2/3, $0.02, 10-73 s; Astra `low` 2/3, $0.10, 23-35 s; Fable `low` 3/3, $0.12, 7-16 s (default effort: 3/3 at $0.23). Sol and Astra reject `none`; their minimum is `low`. Every OpenAI judge rejects the good cottage at any effort, so that miss comes from the prompt or model, not from thinking depth. Recommended sign-off: Fable at effort `low`. | `outputs/blender-harness/judge-eval/2026-12-18T20-01-27-302Z`, `.../2026-12-18T20-02-49-783Z` |
| Progress estimator (T-68 spike, `spikes/progress-eval.mjs`): the model lists parts and scores each 0-100 against the reference, on R13 elf v1-v7 | Terra: 41, 68, 69, 72, 68, 70, 68 %; Sol: 43, 70, 73, 72, 71, 74, 74 %. It separates a blockout from a working model, then plateaus at about 70 % and does not track Fable's v6 reject / v7 accept. Part names drift between calls (Terra merged nose and mouth on v7). Its "next fix" lines are concrete and match the judges' fixes. Use: progress bar or stall detector with a fixed part list, not an accept gate. $0.15 for 14 estimates. | `outputs/blender-harness/tJopceepCiNpIr2J63F11/progress-eval.json` |
| Dust (Sandflow) locally | Dust 2B runs on 4 CPU cores without GPU (transformers 5.27, torch CPU): about 4.8 tokens/s, about 6 minutes and $0 for a chest program. Weights CC BY-NC 4.0; no creatures or humans. | `scripts` not committed; scratch `dustgen/` |
| Dust 2B on a building | Cottage program in about 7 minutes (3120 tokens): ten named parts, recognisable, but the chimney floats above the roof and tiles scatter over the gable; weaker than the Sol bpy baseline, a rough draft only. | `outputs/blender-harness/spike-dust-draft-cottage.png` |
| Dust draft → sand3d with the trimmed prompt (T-57) | Prompt cut 62K → 32K chars (API and guidelines reduced to the low-poly sections). Sol accepted the chest at v4 (Terra 9/9/9/9/9) after one rejection, $1.09. Cost did **not** drop: 16 modeler calls of 13–32K prompt tokens each (434K total); the growing history of scripts, facts and render images dominates, not the docs. | run Q1vTVuLRj8k_5rIv0zGsY |
| Dust draft → agent refines in sand3d | Sol, given the Dust draft and the sand3d API (`--lang sand3d --draft`), produced the chest closest to the reference in the spike (v3), but the sand3d API and guidelines (~17K tokens) in every modeler turn cost $0.76 for 3 renders; capped before the judge's second visit. | `outputs/blender-harness/spike-dust-draft-chest.png` |

Follow-ups: provider usage now reports `cachedPromptTokens` (T-56) and the harness bills that share at the cached rate (`scripts/blender-harness/pricing.mjs`); runs before T-56 were billed as if no input was cached, so their costs above are upper bounds. Further cost cuts should target the per-call history (older scripts and render images), not the docs.
