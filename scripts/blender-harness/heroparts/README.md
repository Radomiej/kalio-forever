# heroparts — parts library for game-ready stylised heroes

Import it in a `blender_render` script with `from heroparts import *` (the stack must be started with
`KALIO_BLENDER_PYTHONPATH=<repo>/scripts/blender-harness`). Metres, feet on z = 0, front faces -Y.
Colours are `(r, g, b)` in 0..1. Every primitive returns the new bmesh vertices.

## Contract and body
- `hero = Hero(name, pivots)` — `pivots` = the contract's joint origins (`body`, `leftArm`, `rightArm`, `leftLeg`, `rightLeg`).
  `hero['body']`, `hero['leftArm']`... are `Part`s; `hero.limb('Arm', side)` gives the key on side +1 (+X) or -1 (-X).
  `hero.build()` at the end makes the root empty, the five meshes with joint origins and parents, the "Color" attribute and one material each.
- `h = Humanoid(hero, height, build='slim'|'athletic'|'muscular'|'stocky'|'chibi', skin=..., head_scale=1, hand_col=, shoe_col=)` —
  base body at the contract joints. The head fills the space up to `height`, so low contract shoulders give a big chibi head.
  Landmarks: `h.neck_z`, `h.sh_z`, `h.hip_z`, `h.head_c`, `h.head_r`, `h.hand(side)`, `h.elbow(side)`, `h.knee(side)`.
  Builders: `h.torso(col, waist_col)`, `h.arm(side, sleeve_col, glove_col, forearm_col)`, `h.leg(side, trouser_col, boot_col, boot_top, baggy, shoe_len)`, `h.head(jaw)` → `Head`.

## Part primitives (`part = hero['body']`)
`ellipsoid(center, radii, col, rot)`, `box(center, size, col, rot)`, `cone(p0, p1, r0, r1, col)` (r1 = 0: spike),
`torus(center, normal, major, minor, col)`, `loft(rings=[(cx, cy, z, rx, ry)...], cols)` (torsos, hats, boots),
`tube(path, radii, col)` (horns, braids, ribbons, tails, staffs), `star(center, outer, inner, depth, col, points, normal)`,
`mesh(points, faces, cols)`.

## Face (`head = h.head()`; sizes are fractions of the head width)
`head.at(u, v, out)` point on the face (u -1..1 across, v -1..1 chin..crown) — place props on the face with it.
`head.eye(u, v, size≈0.2, iris, shape='almond'|'round')`, `head.brow(u, v, length≈0.22, thickness≈0.035, col, angle)` (angle > 0 calm arch, < 0 frown),
`head.nose(v, length≈0.1, col)`, `head.mouth(v, width≈0.16, style='closed'|'smile'|'open')` (open = teeth row + tongue),
`head.ear(side, col, kind='human'|'elf'|'goblin', length in head heights)`, `head.cheek(side, col)`.

## Hair
`hair_cap(part, head, col, front_v, thickness)`, `fringe(part, head, col, count, length, sweep)`,
`spikes(part, head, col, count, length, tip_col, back)`, `braid(part, start, end, thickness, col, lobes, band_col)`, `bun(part, center, radius, col, band_col)`.

## Garments (separate shells with thickness, worn over the body)
- `skirt(part, waist_z, hem_z, waist_r, hem_r, col, inner_col, opening_deg, back_y, jag, jag_count)` — skirts, robes and
  coat tails; `opening_deg` opens the front (open coat showing legs and lining); `jag` + `jag_count` tatter the hem.
- `cape(part, shoulder_z, hem_z, top_width, hem_width, col, inner_col, back_y, depth, jag, jag_count, wrap_deg)`.
- `bell_sleeve(arm_part, shoulder_or_elbow, hand, top_r, open_r, col, inner_col, drop)`; `collar(part, neck_z, radius, height, col, inner_col)`;
  `ruff(part, z, radius, width, col, edge_col, scallops)`; `streamer(part, root, direction, length, width, col)`; `belt(part, z, (rx, ry), height, col, buckle_col)`.

Example: `examples/sora.py` (an open flared coat, braid, monocle and face in about 40 lines).
