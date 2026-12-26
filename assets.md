# 🎨 Kalio assets: list to refine and generate

What Kalio still needs: pictures, avatars and sounds. You edit the list, then Codex generates it.

| | Group | Items | First batch |
|---|---|---|---|
| 🅺 | [Brand](#brand) | 6 | 3 |
| 🖼️ | [Illustrations](#illustrations) | 8 | 3 |
| 🧑‍🚀 | [Persona avatars](#avatars) | 17 | 4 |
| 🕸️ | [Workflow covers](#workflows) | 10 | 3 |
| 🧩 | [App tiles](#tiles) | 7 | 2 |
| 🔔 | [Sounds](#sounds) | 9 | 4 |

**Status:** ⬜ to do · 🟨 generated, waiting for your review · ✅ accepted · 🚫 skip
**Priority:** 🔴 first batch · 🟡 second batch · 🟢 nice to have

> ⚠️ Generating a file does not show it in the app. No code reads these paths yet; that is a separate step after you accept the files.

## 🙋 Your choices first

Tick one per line. The ⭐ option is used when you tick nothing.

- **Picture style:** [ ] ⭐ A. Calm line art, one blue glow, dark background · [ ] B. Gold faceted low-poly, like the current logo · [ ] C. Soft 3D clay
- **Persona avatars:** [ ] ⭐ Abstract robots and symbols · [ ] Illustrated human characters · [ ] Keep today's generated patterns (then mark the whole group 🚫)
- **Sounds at first start:** [ ] ⭐ Only "needs you" and "error" · [ ] All on · [ ] All off
- **Sound character:** [ ] ⭐ Soft glass and marimba · [ ] Retro 8-bit · [ ] Warm synth

## 🤖 How to run it with Codex

1. Edit the prompts and priorities below.
2. Give Codex this:

```text
Read assets.md. Generate every item with status ⬜ and priority 🔴, and nothing else.
Follow "Your choices first" and "Style rules". Save each file under the exact path in its table.
Do not change application code. Check every item in "Before you call an item done".
Set finished items to 🟨 in assets.md and make one contact sheet at outputs/assets-preview.png.
```

3. Look at the contact sheet. Set each item to ✅, or put it back to ⬜ and change its prompt.
4. Ask for the wiring: "Wire the ✅ assets into the UI".

## 📐 Style rules

All pictures must look good on the **dark theme first**; light is second.

| Role | Colour | Use |
|---|---|---|
| 🌑 Background | `#0f1318` | full-bleed covers only |
| 🌒 Panel | `#151a20` | the surface most pictures sit on |
| ⚪ Lines | `#e4e8ed` | main outlines |
| 🔵 Accent | `#0098da`, highlight `#00bcff` | one focal point per picture |
| 🟢 🟠 🔴 Status | `#44b782` · `#e3ad4b` · `#f47a79` | only when the meaning is success, waiting or error |
| 🟡 Brand gold | take it from `apps/kalio-web/public/app-icon.png` | logo files only |

- One subject, centred, with at least 12% empty margin. It must read at 64 px.
- No text, letters, watermarks, real brands or real people in any picture (the K logo files are the only exception).
- Transparent background, except covers and app icons.
- Add this to every picture prompt:

```text
Minimal line illustration, 2 px rounded strokes in #e4e8ed, a single soft glow in #0098da,
flat dark shapes in #262c33, transparent background, centred, generous empty margin,
calm and precise, no text, no letters, no watermark, no people.
```

| Kind | Format | Size | Weight limit |
|---|---|---|---|
| Illustration | WebP with transparency | 960×720 | 80 KB |
| Avatar | WebP | 512×512 | 40 KB |
| Cover | WebP | 1280×720 | 120 KB |
| App tile | WebP | 800×600 | 80 KB |
| Sound | MP3, mono, 44.1 kHz | see table | 40 KB |

All paths below start from `apps/kalio-web/public/`.

<a id="brand"></a>

## 🅺 Brand

Today `favicon.png` is the full 2048×2048 logo: 4.8 MB for a 16 px icon, and the fine lines disappear at that size.

| ID | | File | Size | Where | Prompt or task |
|---|---|---|---|---|---|
| B-01 | ⬜ 🔴 | `favicon.png` (replace) | 192×192, under 30 KB | browser tab, phone shortcut | Only the gold faceted K from `app-icon.png`, on a rounded `#151a20` square. No rings, no waves. Must read at 16 px. |
| B-02 | ⬜ 🔴 | `favicon.ico` (replace) | 16, 32, 48 px in one file | browser tab | Made from B-01. |
| B-03 | ⬜ 🔴 | `art/brand/kalio-mark.svg` | 64×64 viewBox | nav rail, Quick Chat | Simplified K built from 5 to 7 flat facets, in gold tones. Hand-written SVG, no embedded bitmap. |
| B-04 | ⬜ 🟡 | `art/brand/kalio-mark-mono.svg` | 64×64 viewBox | high contrast theme | B-03 as one shape filled with `currentColor`. |
| B-05 | ⬜ 🟢 | `art/brand/social-card.png` | 1280×640 | GitHub preview | The gold K on the left with the coloured light rings fading into `#0f1318`; the right half stays empty for text. |
| B-06 | ⬜ 🟢 | `art/brand/icon-maskable.png` | 512×512 | installed web app icon | The gold K inside the middle 80%, solid `#151a20` to the edges. |

<a id="illustrations"></a>

## 🖼️ Illustrations

For empty screens. Today these show a small icon with a sentence, so the picture must add warmth and not repeat the text.

| ID | | File | Where | Prompt (add the shared style text) |
|---|---|---|---|---|
| I-01 | ⬜ 🔴 | `art/empty/chats.webp` | Talk, no conversations | A quiet empty desk at night, one small speech bubble lamp glowing blue. |
| I-02 | ⬜ 🔴 | `art/empty/files.webp` | Files, nothing created yet | An open folder with a sheet of light just starting to rise out of it. |
| I-03 | ⬜ 🔴 | `art/empty/all-clear.webp` | Home, nothing to approve | A small robot asleep in a hammock under a single glowing star. |
| I-04 | ⬜ 🟡 | `art/empty/memory.webp` | Mind, no memories | A constellation where only two stars are connected so far. |
| I-05 | ⬜ 🟡 | `art/empty/workflow.webp` | Architect, no run started | Five separate stepping stones leading to a lit doorway. |
| I-06 | ⬜ 🟡 | `art/empty/offline.webp` | connection lost | An unplugged cable with the plug and socket a few centimetres apart, one small blue spark. |
| I-07 | ⬜ 🟢 | `art/empty/skills.webp` | Skills, none yet | An open toolbox with a single glowing tool inside. |
| I-08 | ⬜ 🟢 | `art/empty/audit.webp` | Audit, no events | A blank paper scroll with a fountain pen resting on it. |

<a id="avatars"></a>

## 🧑‍🚀 Persona avatars

Path: `art/personas/<id>.webp`. Shared look: a head-and-shoulders robot, front view, same size and same light in all of them. Only the head shape, one accessory and the glow colour change. They are shown at 24 to 40 px, so the accessory must be large.

| ID | | Persona `id` | Name | What makes it different |
|---|---|---|---|---|
| P-01 | ⬜ 🔴 | `default` | Default | Round friendly head, blue glow, no accessory |
| P-02 | ⬜ 🔴 | `dev` | Fullstack Dev | Visor showing two angle brackets, green glow |
| P-03 | ⬜ 🔴 | `designer` | UX Designer | Pencil behind the ear, pink glow |
| P-04 | ⬜ 🔴 | `web-research` | Web Research | Large magnifying lens over one eye, cyan glow |
| P-05 | ⬜ 🟡 | `orchestrator` | Orchestrator | Conductor's baton, gold glow |
| P-06 | ⬜ 🟡 | `builder` | RaBuilder | Hard hat made of app windows, orange glow |
| P-07 | ⬜ 🟡 | `ra-apps` | RaConsierge | Bellhop cap, violet glow |
| P-08 | ⬜ 🟡 | `skill-persona-maker` | Skill & Persona Maker | Half-assembled head with a puzzle piece missing, yellow glow |
| P-09 | ⬜ 🟢 | `jony` | Jony | One smooth, seamless white shell, soft white glow |
| P-10 | ⬜ 🟢 | `agent-orchestrator` | Agent Orchestrator | Three small orbiting satellites, gold glow |
| P-11 | ⬜ 🟢 | `agent-planner` | Agent Planner | Folded map for a collar, teal glow |
| P-12 | ⬜ 🟢 | `agent-researcher` | Agent Researcher | Headlamp, cyan glow |
| P-13 | ⬜ 🟢 | `agent-implementer` | Agent Implementer | Wrench as an antenna, green glow |
| P-14 | ⬜ 🟢 | `agent-reviewer` | Agent Reviewer | Half-moon reading glasses, amber glow |
| P-15 | ⬜ 🟢 | `agent-qa` | Agent QA | A ladybird sitting on the head, red glow |
| P-16 | ⬜ 🟢 | `agent-synthesizer` | Agent Synthesizer | Three light streams merging into the forehead, violet glow |
| P-17 | ⬜ 🟢 | `agent-release-guard` | Agent Release Guard | Knight's helmet with the visor down, steel-blue glow |

<a id="workflows"></a>

## 🕸️ Workflow covers

Path: `art/workflows/<id>.webp`. Shared look: a scene seen slightly from above on `#0f1318`, with thin light paths joining the elements. The bottom third stays dark and empty, because the name goes there.

| ID | | Workflow `id` | Name | Scene |
|---|---|---|---|---|
| W-01 | ⬜ 🔴 | `coding_review` | Coding Review | Two desks facing each other, a glowing sheet passing between them |
| W-02 | ⬜ 🔴 | `strategic-decision-council` | Strategic Decision Council | A round table with five differently shaped lamps, one lit in the centre |
| W-03 | ⬜ 🔴 | `deep_research` | Deep Research | Several divers' lamps going down to one glowing find on the sea floor |
| W-04 | ⬜ 🟡 | `five-minds-council` | Five Minds Council | Five geometric shapes around a single flame |
| W-05 | ⬜ 🟡 | `goal-master-delivery-loop` | Goal Master Delivery Loop | A circular race track with a lit finish flag in the middle |
| W-06 | ⬜ 🟡 | `release_guard` | Release Guard | A gate with three locks, two of them already open |
| W-07 | ⬜ 🟡 | `game-development-2` | Game Development 2 | A small floating game level with a workshop underneath it |
| W-08 | ⬜ 🟢 | `architecture_debate` | Architecture Debate | Two different bridge models over the same river |
| W-09 | ⬜ 🟢 | `five-minds-strategic` | Five Minds Strategic | Five search beams crossing over a chessboard |
| W-10 | ⬜ 🟢 | `deep-five-minds` | Deep Five Minds | A layered tower: lamps at the bottom, a table in the middle, a workshop on top |

<a id="tiles"></a>

## 🧩 App tiles

Path: `art/apps/<file>`. Home shows these behind the app's name; today a tile is a flat colour with one letter. Keep the bottom third calm.

| ID | | File | For | Picture |
|---|---|---|---|---|
| A-01 | ⬜ 🔴 | `list.webp` | todo lists, checklists | Three floating rows, the first one ticked |
| A-02 | ⬜ 🔴 | `calculator.webp` | Visual Calculator, counters | Raised round keys, one of them glowing |
| A-03 | ⬜ 🟡 | `form.webp` | Interactive Q&A, forms | A question card with two answer pills |
| A-04 | ⬜ 🟡 | `chart.webp` | dashboards, charts | Five bars and one line crossing them |
| A-05 | ⬜ 🟡 | `game.webp` | games | A small joystick and three blocks |
| A-06 | ⬜ 🟢 | `timer.webp` | clocks, timers | A ring that is three quarters full |
| A-07 | ⬜ 🟢 | `generic.webp` | everything else | A window frame with a soft light inside |

<a id="sounds"></a>

## 🔔 Sounds

Kalio plays no sounds today, so these also need a switch in Settings.

- Codex should make them with a small script that computes the tones, so you can change a note and run it again. Script: `scripts/assets/make-sounds.mjs`, or Python if that is easier.
- No voices, no samples from other products, no music longer than 1.5 s.
- Loudness: peak at −6 dBFS, 5 ms fade-in, a natural fade-out, and no click at either end.

| ID | | File | When | Length | Sound |
|---|---|---|---|---|---|
| S-01 | ⬜ 🔴 | `sounds/needs-you.mp3` | an agent waits for your approval | 0.9 s | Two notes rising, E5 then B5, glassy; repeated once, quieter |
| S-02 | ⬜ 🔴 | `sounds/error.mp3` | a run failed | 0.6 s | Two notes falling, G4 then E♭4, muted wood; calm, not an alarm |
| S-03 | ⬜ 🔴 | `sounds/workflow-done.mp3` | a workflow finished | 1.4 s | Three notes rising, C5 E5 G5, long soft tail |
| S-04 | ⬜ 🔴 | `sounds/reply-done.mp3` | an answer is ready and you are in another tab | 0.5 s | One marimba note, G5 |
| S-05 | ⬜ 🟡 | `sounds/mic-on.mp3` | voice recording starts | 0.2 s | Short tick going up, A5 |
| S-06 | ⬜ 🟡 | `sounds/mic-off.mp3` | voice recording stops | 0.2 s | The same tick going down, E5 |
| S-07 | ⬜ 🟢 | `sounds/sent.mp3` | message sent | 0.15 s | Very quiet, airy "whup" |
| S-08 | ⬜ 🟢 | `sounds/offline.mp3` | connection lost | 0.5 s | One low note, C4, that sags by a semitone |
| S-09 | ⬜ 🟢 | `sounds/online.mp3` | connection back | 0.5 s | C4 rising to G4 |

## ✨ Not needed: interface icons

Interface icons come from the `lucide-react` library, so do not generate them. They stay sharp at any size and follow the theme colour.

| Where | Icons |
|---|---|
| 🛠️ Tool names in chat, Inspector and Tools | one per tool family, in `apps/kalio-web/src/components/ui/ToolIcon.tsx` |
| 📭 Empty screens | `apps/kalio-web/src/components/ui/EmptyState.tsx`, until the illustrations above are wired in |
| 🚀 New chat | modes, settings labels and example prompts |
| 🔍 Inspector | one per section |

Provider logos (OpenAI, Anthropic and others) are trademarks: take them from the owner's brand page, never generate them.

## ✅ Before you call an item done

- [ ] The path, format, size and weight match the tables.
- [ ] It reads at the smallest size it is used at (16 px favicon, 24 px avatar, 64 px everything else).
- [ ] It looks right on `#151a20` and on white.
- [ ] It has no text, watermark, real brand or real person.
- [ ] Items in one group look like one set on the contact sheet.
- [ ] Sounds: no click at the start or end, and all of them feel equally loud.
