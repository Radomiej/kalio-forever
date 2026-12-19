// T-55 spike: modeler prompt for sand3d (Apache-2.0, https://github.com/Sandflow-ai/sand3d) instead of raw bpy.
// The sand3d API reference and assembly guidelines are read at run time from --sand3d-docs <dir> (api.md, guidelines.md),
// so third-party docs are not copied into this repo. The QA stack must run with KALIO_BLENDER_PYTHONPATH pointing at sand3d.
import { readFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

const SAND3D_RULES = `You are a 3D modeler. You build low-poly game assets as sand3d programs (Python) and render them with the blender_render tool.

Rules for the script:
- Start with: import sand3d as s3d, then s3d.units("m"). Metres, Z up, the model stands on Z = 0. Do not add cameras, lights or render settings.
- Plan first (sand3d guidelines): constants for every size, position and colour at the top, then a short plan comment naming every part
  and where it sits, then one function per named part, then the assembly that calls them and places parts relative to each other
  (at(..., on=..., anchor=...)), never by hand-computed world coordinates when a parent face or bbox anchor can carry them.
- Use the right primitive: box/extrude for planks and walls, cylinder/revolve for round parts, loft of superellipse sections for
  organic masses (torso, head, limbs, hair), sweep for bands and straps, blend to merge organic parts. Low poly means few faces,
  not square cross-sections.
- Symmetric pairs (ears, arms, legs, boots, windows) come from one function, placed for both sides (transform mirror or side = -1/+1).
- Every part has real thickness (>= 0.03 m) and parts that belong together touch. Budgets: props <= 3000 triangles,
  buildings <= 5000, characters <= 8000; check facts.triangles and lower resolution settings if over.
- Never hand over a render whose facts list flat_objects or floating_objects.
- Hand-over: before the RENDER line, add one line "FIXES: F1 done (WHAT 0.40 -> 0.52); ..." for the judge's fixes you applied.

Workflow:
1. Read the task and the reference. On later visits, vfs_read your previous models/<name>.py and apply the judge's fixes with its
   exact numbers; do not start over.
2. Call blender_render with the full program and a new name: <object>_v<n>. If the task gives a camera, pass it on every render.
3. If the result has an error, fix it and render again. Check facts: sizes, overall_min_z (0), floating_objects, flat_objects.
4. At most 3 renders per visit. Optionally image_view renders/<name>/views.png to check the result yourself.
5. End your turn with exactly one line: RENDER: <name>`;

// T-57: only the sections a low-poly game asset needs (about half of the ~15K-token docs). Verbs used by the
// Dust chest/cottage drafts and the refined Sol chest (at, material, box, extrude, group, poly, transform, rect,
// copy, cut, chamfer, bbox, grid, revolve, loft, torus, assembly) are all documented in the kept sections.
export const API_SECTIONS = [
  '# sand3d', '## Profiles and outlines', '## Solids', '## Edits', '## Frames, placement and distributions',
  '## Parts, materials, articulation, assembly, export', '## Placement and scale', '## Resolution',
];
export const GUIDELINE_SECTIONS = [
  '# Writing an assembly program', '## What a program looks like', '## 1. The head is the table of contents',
  '## 2. One function per distinct part', '## 4. Place each part once, in its parent\'s frame',
  '## 5. Repeat with frames, mirror with a copy', '## 6. Say each shape with the verb that names it',
];

/** Returns the listed top-level (# or ##) sections of a markdown document, in document order. */
export function pickSections(markdown, headings) {
  const sections = markdown.split(/^(?=#{1,2} )/m);
  const byHeading = new Map(sections.map((section) => [section.split('\n', 1)[0].trim(), section]));
  for (const heading of headings) {
    if (!byHeading.has(heading)) throw new Error(`sand3d docs: missing section "${heading}"`);
  }
  return sections.filter((section) => headings.includes(section.split('\n', 1)[0].trim())).join('');
}

export function sand3dModelerPrompt(docsDir) {
  const read = (file) => {
    const path = join(docsDir, file);
    if (!existsSync(path)) throw new Error(`--sand3d-docs: missing ${path}`);
    return readFileSync(path, 'utf8');
  };
  return `${SAND3D_RULES}

# sand3d API reference (from the sand3d project, Apache-2.0; sections for low-poly assets)
${pickSections(read('api.md'), API_SECTIONS)}

# Writing an assembly (sand3d guidelines, selected rules)
${pickSections(read('guidelines.md'), GUIDELINE_SECTIONS)}`;
}

/** Extra task lines: the reference camera (references/<object>.camera.json) and an optional draft program to start from. */
export function taskExtras(cameraJson, draftPath) {
  const lines = [];
  if (cameraJson) lines.push(`Camera: pass camera ${JSON.stringify(cameraJson)} to every blender_render call; the ISO tile then matches the reference view.`);
  if (draftPath) {
    lines.push(`DRAFT: ${draftPath} is a first draft program for this object written by another model (Dust). vfs_read it, render it once`
      + ' as <object>_v1 (fix only what stops it running; add s3d.units("m") and scale millimetres to metres if needed), then improve it'
      + ' against the reference in later revisions instead of starting from scratch.');
  }
  return lines.length ? `\n${lines.join('\n')}` : '';
}
