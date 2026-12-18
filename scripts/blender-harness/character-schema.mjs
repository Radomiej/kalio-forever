// Stage 2: low-poly humanoid built by specialists (docs/spec/blender-render-tool.md §12, conditions C1–C6).
import { MODELER_PROMPT } from './prompts.mjs';
import { CLIENT_REVIEW, CLIENT_VERDICT_JSON } from './judge-variants.mjs';

const RENDER_TOOLS = ['blender_render', 'vfs_read', 'vfs_list', 'image_view'];
const LOOK_TOOLS = ['vfs_read', 'vfs_list', 'image_view'];
const PARTS = ['body', 'head', 'outfit'];

const PART_RULES = `Part script rules (the assembler execs your file, so follow them exactly):
- No scene clearing, cameras, lights or render settings.
- Exactly one build function: build_<part>() (build_body, build_head or build_outfit). Put every import and helper inside it or above it.
- The file ends with:
if __name__ == "__main__":
    build_<part>()
- Round shapes stay round (D-44): build limbs, torso, neck, tunic, trousers and boots as lofts whose rings have 6-8 vertices
  (an ellipse: x = cx + a*cos(2*pi*i/n), y = cy + b*sin(2*pi*i/n)), never 4-vertex square rings. The tunic flares outwards at the hem.
  Use cubes only for flat items (belt buckle, boot soles). Low poly means few faces, not square cross-sections.
- Modifier recipe (D-46): model symmetric parts on +X only and add a Mirror modifier on X with use_clip=True; facts.json counts
  modifier output, so the mirrored half is in the triangle budget. shade_smooth round parts. A Subdivision modifier (levels=1, 4x faces) is
  allowed only while your part stays inside its triangle budget. For limbs you may instead use a vertex chain + Skin modifier, always followed
  by Subdivision levels=1 (Skin alone gives square cross-sections).
- Constants first (D-46): put every size, position and colour at the top of the file as UPPER_CASE constants and build only from them,
  so a judge fix becomes a number change.
- Blockout first (D-46): your v1 is a blockout: right proportions, positions and colours from the contract with the simplest round shapes,
  no small details (face hints, buckle, bag strap, laces). Add details only when the judge's fixes no longer mention proportions or silhouette.
- Every object name starts with your prefix (Body_, Head_ or Outfit_). Materials too (e.g. Body_Skin).
- Use the lead's part contract: 1.8 m tall, feet on Z=0, facing -Y (FRONT looks along +Y at the face), T-pose, the anchors, the body envelope and the palette.
- Render your part alone with blender_render, name <part>_v<n> (n = your previous PART number + 1, start at 1). At most 3 renders per visit.
- End with exactly one line: PART: <name>, naming your LAST render whose result had ok: true.
- On later visits: if the judge's fixes do not name your part, reply only "PART: <your previous name>" with no tool calls.
  Otherwise vfs_read your previous models/<name>.py, apply the fixes for your part with the exact numbers, and render a new version.`;

const specialist = (part, scope) => `${MODELER_PROMPT}

You are the ${part.toUpperCase()} specialist of a character team. Your scope: ${scope}
${PART_RULES}`;

const LEAD_PROMPT = `You lead a team that builds a low-poly humanoid character in Blender. You do not model.
image_view the reference (path in the task as REFERENCE: <path>) and write the PART CONTRACT as plain text:
- frame: height 1.8 m, feet on Z=0, facing -Y, T-pose (arms horizontal along X);
- anchors with coordinates in metres: neck, shoulder_L, shoulder_R, hip_L, hip_R, ear_L, ear_R;
- body envelope: for neck, torso, upper arm, lower arm, upper leg, lower leg: centre line start/end and radius;
- triangle budgets: body <= 1500, head <= 600, outfit <= 800, total <= 2900;
- palette from the reference: skin, hair, tunic, belt, boots, bag as #rrggbb plus linear (r, g, b) floats;
- what each specialist builds: body (torso, arms, legs, hands, feet; no clothes), head (head, face hints, hair, two large pointed ears,
  each 0.3-0.6 x head height), outfit (tunic, belt, boots, bag, 1-2 cm outside the body envelope).
Keep it short and numeric. The specialists and the judge read it.`;

const ASSEMBLER_PROMPT = `You assemble the character. Read the three lines "PART: <name>" from the specialists' hand-overs (never guess from vfs_list).
1. vfs_read models/<name>.py for each part; check object names use the right prefix (Body_, Head_, Outfit_) and the file defines build_<part>().
   If a part is missing or broken, use that specialist's previous PART name and say so.
2. Call blender_render with name character_v<n> (n = previous character number + 1) and this script, with the three names filled in:
import os
_d = os.path.dirname(__file__)
for _f, _fn in (("<body name>.py", "build_body"), ("<head name>.py", "build_head"), ("<outfit name>.py", "build_outfit")):
    _g = {"__name__": "part", "__file__": os.path.join(_d, _f)}
    exec(open(os.path.join(_d, _f)).read(), _g)
    _g[_fn]()
3. If it fails, report the traceback and which part caused it. At most 3 renders.
End with exactly one line: RENDER: character_v<n>.`;

const JUDGE_PROMPT = `${CLIENT_REVIEW}

This delivery is a character built by three specialists (body, head, outfit). Every fix's "part" must be exactly one of: body, head, outfit.
Measurable checks from facts.json (each failure is blocking):
- object name prefixes Body_, Head_ and Outfit_ are all present;
- triangles: Body_* <= 1500, Head_* <= 600, Outfit_* <= 800, total <= 2900;
- floating_objects and flat_objects are empty;
- intersecting_pairs only within these pairs: Body-Body, Head-Head, Head-Body (neck), Outfit-Body, Outfit-Outfit; any Head-Outfit pair blocks;
- two ears, one per side, mirrored in FRONT, each 0.3-0.6 x the head height; two arms and two legs, mirrored in FRONT.
- cross-sections (D-44): limbs, torso, neck and clothing must read as 6-8-sided prisms in ISO and TOP views; a square (4-sided) cross-section
  where the reference is round is blocking, with change "rebuild <object> as a loft with 6-8 vertices per ring".
Compare colour and silhouette with the reference; ignore the pose difference (T-pose vs the reference pose).
Fix checklist (D-46): give every fix an "id" (F1, F2, ... continuing the numbering of your earlier verdicts in this run).
From your second visit on, when your earlier verdict is in your context, first check each earlier blocking fix in the newest render and add "previousFixes":[{"id":"F1","status":"done|not_done","evidence":"view + what you see"}];
repeat every not_done fix with the same id, blocking first.

Every visit is a fresh review of the newest render. Steps:
1. image_view the reference (REFERENCE: <path> in the task). 2. Find "RENDER: <name>" in the assembler's hand-over; image_view renders/<name>/views.png
(2x2: FRONT, RIGHT, TOP, ISO). 3. vfs_read renders/<name>/facts.json.
4. Put ONLY this JSON in your response text, with "render":"<name>" added:
${CLIENT_VERDICT_JSON}
5. If accept is false, set routerOutput.nextAction="route_to" and routerOutput.targetNodeId="parts". If accept is true, finish (default route).`;

/** Personas the driver creates: key -> { name suffix, prompt, tools, profile role }. */
export function characterPersonas() {
  return {
    lead: { label: 'Character Lead', prompt: LEAD_PROMPT, tools: ['image_view', 'vfs_read'], profile: 'modeler' },
    body: { label: 'Body Specialist', prompt: specialist('body', 'torso, arms, legs, hands and feet as one Body_ set; no clothes.'), tools: RENDER_TOOLS, profile: 'modeler' },
    head: { label: 'Head Specialist', prompt: specialist('head', 'head, simple face, hair and the two large pointed ears (Head_Ear_L, Head_Ear_R).'), tools: RENDER_TOOLS, profile: 'modeler' },
    outfit: { label: 'Outfit Specialist', prompt: specialist('outfit', 'tunic, belt, boots and bag, built 1-2 cm outside the body envelope.'), tools: RENDER_TOOLS, profile: 'modeler' },
    assembler: { label: 'Character Assembler', prompt: ASSEMBLER_PROMPT, tools: ['blender_render', 'vfs_read', 'vfs_list'], profile: 'modeler' },
    judge: { label: 'Character Judge', prompt: JUDGE_PROMPT, tools: LOOK_TOOLS, profile: 'judge' },
  };
}

const slot = (id, label, slotType, personaId) => ({
  id, label, description: `${label} for the character spike.`, slotType,
  defaultPersonaId: personaId, allowedPersonaTags: [], required: true, canOverrideAtRunStart: true,
});

const role = (id, label, tools, x, y) => ({
  id, label, kind: 'role', roleSlotId: id, maxToolAttempts: 12, toolOverride: { allowedToolNames: tools }, x, y,
});

/** persona ids keyed like characterPersonas(). */
export function characterSchema(ids) {
  return {
    id: 'blender-character',
    name: 'Blender Character Team',
    description: 'A lead fixes the part contract; body and head specialists work in parallel, outfit follows; an assembler renders; a judge routes back.',
    version: '1',
    roleSlots: [
      slot('lead', 'Character Lead', 'participant', ids.lead),
      ...PARTS.map((p) => slot(p, `${p[0].toUpperCase()}${p.slice(1)} Specialist`, 'tool_executor', ids[p])),
      slot('assembler', 'Character Assembler', 'tool_executor', ids.assembler),
      slot('judge', 'Character Judge', 'judge', ids.judge),
      slot('finalizer', 'Character Report', 'finalizer', ids.judge),
    ],
    nodes: [
      { id: 'lead', label: 'Lead', kind: 'role', roleSlotId: 'lead', toolOverride: { allowedToolNames: ['image_view', 'vfs_read'] }, x: 420, y: 40 },
      { id: 'parts', label: 'Parts', kind: 'parallel', behavior: { mode: 'fan_out_all', fanOut: 'parallel', description: 'Body and head in parallel.' }, x: 420, y: 160 },
      role('body', 'Body', RENDER_TOOLS, 260, 280),
      role('head', 'Head and Ears', RENDER_TOOLS, 580, 280),
      role('outfit', 'Outfit', RENDER_TOOLS, 420, 400),
      role('assembler', 'Assembler', ['blender_render', 'vfs_read', 'vfs_list'], 420, 520),
      { id: 'judge', label: 'Judge', kind: 'router', roleSlotId: 'judge', toolOverride: { allowedToolNames: LOOK_TOOLS },
        behavior: { mode: 'choose_one', fanOut: 'sequential', scoringPolicy: 'confidence',
          description: 'Finish only when accept is true; otherwise routerOutput.nextAction="route_to", routerOutput.targetNodeId="parts".' }, x: 420, y: 640 },
      { id: 'final', label: 'Character Report', kind: 'artifact', roleSlotId: 'finalizer',
        behavior: { mode: 'finalize', description: 'Report the final render name, per-part triangles and the judge verdict JSON.' }, x: 420, y: 760 },
    ],
    edges: [
      { id: 'lead-parts', fromNodeId: 'lead', toNodeId: 'parts' },
      { id: 'parts-body', fromNodeId: 'parts', toNodeId: 'body' },
      { id: 'parts-head', fromNodeId: 'parts', toNodeId: 'head' },
      { id: 'body-outfit', fromNodeId: 'body', toNodeId: 'outfit', selection: 'converge' },
      { id: 'head-outfit', fromNodeId: 'head', toNodeId: 'outfit', selection: 'converge' },
      { id: 'outfit-assembler', fromNodeId: 'outfit', toNodeId: 'assembler' },
      { id: 'assembler-judge', fromNodeId: 'assembler', toNodeId: 'judge' },
      { id: 'judge-final', fromNodeId: 'judge', toNodeId: 'final', label: 'accepted', selection: 'default' },
      { id: 'judge-parts', fromNodeId: 'judge', toNodeId: 'parts', label: 'rework', selection: 'continuation' },
    ],
    routerPolicy: { mode: 'evidence_first', mustAddressCriticFindings: true, canReturnNeedsMoreResearch: false },
    contextPolicy: {
      includeUserTask: true, includeProjectMemory: false, includeBrowserSession: false, includePriorDecisions: true,
      includeOtherAgentOutputs: true, includeToolResults: true, contextCompression: 'summary',
    },
    memoryPolicy: { persistFinalArtifact: false, persistRouterDecision: false },
    outputArtifactSchema: 'BlenderCharacterVerdict',
  };
}

export const CHARACTER_LIMITS = { maxArchitectureNodeVisits: 3, maxArchitectureSteps: 24 };
