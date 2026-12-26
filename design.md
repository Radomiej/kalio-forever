# Kalio Demo UX Direction

## Goal
Ship a demo-ready chat + orchestrator interface for power users: fast to demo, fast to diagnose, and fast to test workflows that touch VFS/tool/image/design features.

## Principles
- Prioritize action density over decoration. Default view should feel like a control surface, not an app shell.
- Preserve context during long runs: every major action must remain visible and replayable from session state.
- Optimize for repeatable testing: cheap, predictable paths first; verbose diagnostics second.
- Keep controls discoverable by icon-first affordances with hover/focus tooltips.
- Make failure states obvious and actionable (origin, step, agent, payload, and recovery).

## Layout Rules (Demo-Ready)
- Use a compact shell: single top bar, fixed command rail, left session explorer, center chat/conversation, right detail/inspector panel.
- Remove wasted chrome:
  - No duplicate headings, status banners, or static helper cards when action is available.
  - One dense message stream; one execution graph view; one inspector panel.
  - Collapse optional metadata behind accordions (errors, raw payload, token stats).
- Chat and orchestrator must feel co-located:
  - New user message triggers immediate session focus.
- Compact icon controls:
  - Main actions use icon buttons (run, stop, retry, copy, zoom, expand, filter, clear).
  - Use minimal labels in primary mode; labels may appear in tooltip or expanded drawer.
- Keyboard-first flow:
  - Enter/Shift+Enter for message send/newline behavior consistent across desktop and touch flows.
  - Single-step undo/retry from current assistant branch.

## Graph Readability Rules
- Execution graph is primary for orchestration trust: keep it visible by default in live sessions.
- Node rules:
  - Fixed minimum width/height; fixed icon size; 1:1 spacing rhythm.
  - Color meaning is binary first (success/warn/error), then type-based accents.
  - Long labels are truncated with ellipsis + tooltip, never wrapping into node bleed.
- Edge rules:
  - Direction is always top-to-bottom with deterministic ordering (by timestamp, then depth).
  - Parent-child edges should be clearly heavier than leaf transitions.
- Readability defaults:
  - Show only last N nodes by default for high-volume tests, with explicit "expand history" action.
  - Keep failed/aborted nodes sticky until acknowledged.
- For demo mode, default zoom should fit entire active tree; allow one-step zoom-in for deep branches.

## Session Tree Rules
- Support multi-level subagent branching (parent/child/reply chains).
- Tree behavior:
  - Root sessions first, children nested with clear indent and connector.
  - One-click jump to any node, including root groups; active node is highlighted and reflected in both chat and graph.
- Power-user flow:
  - Keep previous path and allow branch switching without losing composed prompt draft.
  - Optional "compare branch" mode for two active runs in the same root.
- Tree state indicators:
  - origin, agent name, branch depth, completion status.

## Origin Filters
- Filters are hard requirement: `All`, `User`, `Agent` (and future `External Hook`).
- Default filter behavior:
  - `All` in demos.
  - `User` for hand-off review.
  - `Agent` for orchestration/debug.
- Origin metadata is surfaced on each node and persisted per session.
- External hook outputs should be visually separated from core agent messages and marked as non-editable.

## Model & Testing Baseline
- Set default inference provider/model to **MiMo v2.5 pro** for internal high-volume testing to reduce cost while preserving throughput.
- Keep model in a clearly documented default profile with test-specific override path.
- Record cost/latency per run in session metadata for QA runs.

## Presets & Personas
- Translate high-level Agent Architecture Lab ideas into Kalio-native presets instead of copying raw prompt files.
- Keep default personas small and legible:
  - Orchestrator: routes work, supervises tools, resolves conflicts.
  - Researcher: evidence, sources, assumptions, external checks.
  - Builder: scoped implementation and repair.
  - Designer: UI clarity, accessibility, demo ergonomics.
  - Critic: failure modes, weak evidence, release risk.
- Demo councils:
  - Strategic Decision Council: general architecture/product deliberation.
  - Five Minds Council: parallel pragmatist, innovator, analyst, user advocate, and critic roles converging through a synthesizer and final artifact.
- Any imported preset must define role slots, graph nodes, edges, router policy, context policy, and output artifact expectations.

## Workflow Priorities for VFS/Tool/Image/Design
- Testing scenarios must cover end-to-end loops:
  - create/modify/read files in VFS,
  - call tools and surface results inline,
  - upload/use images as first-class message artifacts,
  - open design docs/resources from within session context.
- Host project writes must use `fs_write` or a CLI agent with allowed paths.
  VFS write tools are only for relative conversation-sandbox paths. If an agent
  sends `C:\...` to `vfs_write`, show a corrective error that suggests `fs_write`
  instead of leaving the user with only `PATH_TRAVERSAL_DENIED`.
- Backend reloads during active tool execution currently surface as
  `BACKEND_RESTART` / `interrupted_needs_retry`; the retry UI must make this
  obvious and preserve enough context for a safe manual retry.
- Validation checkpoints:
  - each tool call shows input/output signatures,
  - media artifacts show source, dimensions, and storage location,
  - design changes can be reproduced from captured session logs.

## MCP Migration Direction
- Move MCP source from Codex AppData into Kalio configuration.
- Use TOML-first structure for MCP declarations, but keep backward compatibility until migration complete.
- Migration checklist:
  - import existing MCP entries into Kalio TOML,
  - enforce explicit environment/secrets separation,
  - validate schema compatibility in bootstrap/startup,
  - provide Settings UI reload so TOML edits apply without API restart,
  - show migration status in diagnostics panel.
- Treat this as phased rollout: read TOML as runtime-managed servers, reconcile existing entries, then switch default source after parity checks.

## Verification Checklist
- Demo interaction
  - Start a sample session and reach assistant response in <2 interactions.
  - Trigger one agent-subagent chain; verify tree render and jump-to-node.
- Graph readability
  - Open a 5+ depth session and verify node labels, spacing, color semantics, and zoom defaults.
- Origin filtering
  - Toggle `All`, `User`, `Agent`; confirm counts and visible items match filter state.
- Power-user path
  - Use at least 3 quick controls (retry/stop/copy/filter) and execute one branch switch without losing draft.
- VFS/tool/image/design
  - Create a test file, invoke a tool, attach image output, and reference design artifact in session.
- Model baseline
  - Confirm default profile resolves to MiMo v2.5 pro and logs include provider/model metadata.
- MCP migration readiness
  - Verify TOML MCP config parser path exists, Settings reload works, and app reports unresolved/legacy sources clearly.

## Design Tokens and Visual System (as built, T-89)
Direction chosen 2026-12-25: style A tokens ("Fluent Dense"), Command Center layout on desktop, a Calm Focus start screen and mobile layout, and Mission Control for the execution graph. Dark and light themes, switched from the nav rail.

Sources: Fluent 2 (4 px ramp, type ramp, 44 px targets), Atlassian (spacing bands), IBM Carbon (density rule: sections may be dense, the page must not be crowded), Material 3 (width classes for pane count), Apple HIG (44 pt targets, grouping by negative space).

### Where the tokens live
- `apps/kalio-web/src/styles/tokens.css` is the only place values are defined. Components use Tailwind and daisyUI names, never raw values.
- Themes: `data-theme="dark"` (default) and `data-theme="light"` on `<html>`, stored in `localStorage` key `kalio:theme` (`src/theme/theme.ts`, toggle `src/theme/ThemeToggle.tsx`).
- `.kalio-dark-surface` keeps a region dark in both themes. It is used for the execution graph and Architect canvas, and for code blocks, because the syntax colours need a dark background.

### Type scale (7 steps)
| Token | Size | Use |
|---|---|---|
| `text-2xs` | 11 px | badges, timestamps, counters; nothing smaller exists |
| `text-xs` | 12 px | secondary text, field labels, table cells |
| `text-sm` | 13 px | body text in dense panels, inputs, buttons |
| `text-base` | 14 px | chat messages, default body |
| `text-lg` | 16 px | panel titles |
| `text-xl` | 20 px | section titles |
| `text-2xl` | 28 px | screen headline (one per screen) |

Labels are sentence case (`text-xs font-medium`). Reserve uppercase micro-labels for table/group headers only.

### Spacing (4 px grid, Tailwind steps)
| Band | Values | Use |
|---|---|---|
| Inside components | 4, 8 px (`1`, `2`) | icon–text gap, badge padding, table cells |
| Between components | 12, 16, 24 px (`3`, `4`, `6`) | card padding, form gaps, list sections |
| Page layout | 32–64 px (`8`–`16`) | screen margins, gaps between regions |
Use space instead of divider lines where grouping is clear. Odd half-steps (`1.5`, `2.5`) are allowed only to align with an existing control height.

### Radius
`rounded-sm` 4 px (chips, badges) · `rounded-md` 6 px (buttons, fields) · `rounded-lg`/`rounded-xl` 8 px (cards, panels) · `rounded-2xl` 12 px (dialogs) · `rounded-full` (avatars, dots).

### Colour roles
Use semantic colours: `base-100/200/300`, `base-content`, `muted` for secondary text, `primary`, `info`, `success`, `warning`, `error`. Do not add new hard-coded palette shades (`text-sky-300`). Status colours are migrated: sky→`info`, emerald→`success`, amber→`warning`, rose→`error`, and `designTokens.guard.test.ts` fails on light sky/emerald/amber/rose shades. The light theme still maps the remaining identity colours (violet, purple, cyan, blue, indigo, teal, slate, zinc, green, yellow, orange) to a darker shade as a legacy fallback (see the TODO in `tokens.css`). Status colours double as small text, so in dark and light they keep 4.5:1 on every surface with their own 10% tint (`themeContrast.test.ts`). Secondary text is `text-muted`; each theme sets its strength in `tokens.css`, so do not use `text-base-content/65` or fainter for text. Use `*-content` only on a solid fill, never on a tint. Surfaces that stay dark in every theme (Execution Graph, Architect canvas, code blocks) carry `kalio-dark-surface`. Dark `info` is defined so the execution graph keeps a bright accent in every theme.

### Layout and breakpoints
- < 640 px: one pane (list or conversation). 640–1023: list + conversation. ≥ 1024 (`lg`): list + conversation + optional inspector.
- The start screen is one centred column (`max-w-3xl`): headline, composer, settings, quick prompts.
- Mobile (< 640 px): the icon rail becomes a bottom bar (`h-14`, full width), the root uses `h-dvh` so the bar stays above browser toolbars, every icon has a short text label because touch has no tooltips, the theme switch moves to the Settings header, Settings fills the whole screen, and the chat header hides the copy button and model label (each reply already shows its model).
- Touch (`index.css`, media `hover: none` and `pointer: coarse`): tooltips are off because a tap leaves them open over the next button, buttons that appear on hover (`group-hover:opacity-100`) are always visible, and `btn-xs`/`btn-sm` are at least 36 px. Custom small controls use `pointer-coarse:min-h-9`. Hover buttons also appear on keyboard focus.
- Deleting a chat, skill, persona or memory entry always asks first and names what will be deleted.
- On phones, floating notices sit above the bottom bar (`max-sm:bottom-18`).
- Home: plain `Home` heading (no glowing logo), approval cards on `base-200` with a warning left border, note field and Reject/Approve on one row from `sm`, app tiles in a muted deep palette with light text.
- Tools: list content capped at `max-w-4xl` and centred so badges stay next to tool names.
- The Inspector opens by default from 1280 px wide; below that it opens from its edge toggle.
- Dark is the primary design guide; light must stay readable but is secondary.
- Themes cycle dark → light → high contrast on the rail switch (`localStorage['kalio:theme']` = `dark` | `light` | `contrast`). High contrast is the dark daisyUI base plus `data-contrast="high"`: near-black surfaces, white text, `base-300` kept as a surface (0.30) with borders lifted separately to 0.62, brighter status colours, faded `text-base-content/N` lifted to 85%, and a 2 px focus ring.
- Mermaid diagrams follow the base theme (`default` palette on light, `dark` otherwise) and re-render when it changes; the execution graph canvas stays dark in every theme.
- Mind: memory scopes with entries are cards; personas without memory collapse into one "No memory yet · N personas" disclosure of chips (opened when one of them is selected).
- Observability: lane summaries are clamped to 3 lines, with the full text in the tooltip. On phones the whole page scrolls (a fixed filter area left the events 24 px), lanes show only status and count, the storage strip is hidden, and both filter rows scroll sideways.
- Architect: a `Fit whole graph` icon button sits next to zoom. The canvas takes the height of its pane (not the free-space size), and the minimum zoom is 15% so tall and wide graphs fit; on canvases narrower than 480 px the side padding is 12 px instead of 72. Each preset remembers its camera for the tab (sessionStorage `kalio:architect-view`); a preset you have not opened yet fits the whole graph. Below 640 px both side panels start collapsed and open over the canvas; picking a preset closes the list, and the header stacks: title with icon buttons, provider notice, then full-width run buttons. The provider notice is one line; a tap shows all of it.
- Command Center (Talk, desktop): chat list grouped Active / Today / This week / Earlier; conversation in the middle; the Inspector on the right opens from its edge toggle and starts with run status, tool budget and agent counts.
- Primary actions sit at the trailing edge; paired actions (Approve/Reject) have equal size.
- Touch targets are at least 40 px high on mobile (`min-h-10`).

### Icons
- Interface icons come from `lucide-react`: 12 px next to `text-2xs`/`text-xs`, 14 px on buttons and field labels, 20 px in empty states. An icon beside a text label is decorative (`aria-hidden`).
- Tool names use `components/ui/ToolIcon` (one icon per tool family, wrench as the fallback). "Nothing here yet" screens use `components/ui/EmptyState`.
- Generated pictures, avatars and sounds are listed in `assets.md`; do not add one that is not in the list.

### Forbidden
- Arbitrary font sizes (`text-[10px]`): blocked by `src/styles/designTokens.guard.test.ts`.
- New arbitrary radii, spacing or colours when a token exists; new one-off components when `components/ui` has one.

### Visual check procedure (every front-end change)
1. Read this section before editing.
2. Build and run the QA stack, then screenshot the changed screens at 1440×900 and iPhone 14, in dark and light, plus high contrast for colour or border changes (`localStorage['kalio:theme']`).
3. Check: alignment to the 4 px grid and shared edges; negative space between groups larger than inside groups; one clear headline per screen; text at least 11 px and readable contrast; nothing clipped or wrapping badly on mobile.
4. Fix what fails and screenshot again before calling the change done.
