// The heroparts library builds a hero that passes the game contract through the real blender_render wrapper (T-85).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const blender = process.env.KALIO_BLENDER_PATH ?? 'blender';
const hasBlender = spawnSync(blender, ['--version'], { encoding: 'utf8' }).status === 0;
const wrapper = resolve(here, '../../apps/kalio-api/src/assets/blender/render_views.py');

for (const [example, contract] of [['sora', 'Sora'], ['kiro', 'Kiro']]) test(`examples/${example}.py renders and passes the ${contract} contract`, { skip: !hasBlender && 'Blender not installed' }, () => {
  const out = join(mkdtempSync(join(tmpdir(), 'heroparts-')), 'out');
  const env = { ...process.env, KALIO_BLENDER_PYTHONPATH: here };
  const run = spawnSync(blender, ['-b', '--factory-startup', '--python-exit-code', '1', '--python', wrapper, '--', join(here, `heroparts/examples/${example}.py`), out], { encoding: 'utf8', env, timeout: 180_000 });
  assert.equal(run.status, 0, run.stderr || run.stdout);
  const check = spawnSync(blender, ['-b', '--python-exit-code', '1', '-P', join(here, 'game-contract.py'), '--', 'check', join(out, 'model.glb'), join(here, `contracts/${contract}.json`)], { encoding: 'utf8', timeout: 120_000 });
  const line = check.stdout.split('\n').find((l) => l.startsWith('{'));
  assert.ok(line, check.stderr);
  assert.deepEqual(JSON.parse(line).problems, []);
});

// Codex review on PR #47: tubes must face outward (positive signed volume) and a positive brow angle raises the outer end.
const geometryProbe = `
import sys, json, bmesh
sys.path.insert(0, ${JSON.stringify(here)})
from heroparts.core import Part
from heroparts.face import Head
def volume(p):
    bmesh.ops.triangulate(p.bm, faces=p.bm.faces[:])
    return sum(f.verts[0].co.dot(f.verts[1].co.cross(f.verts[2].co)) for f in p.bm.faces) / 6
straight, bent = Part(), Part()
straight.tube([(0, 0, 0), (0, 0, 1)], 1.0, (1, 1, 1))
bent.tube([(0, 0, 0), (1, 0.2, 0.3), (2, 0, 1)], 0.2, (1, 1, 1))
def brow_tilt(u, angle):
    p = Part()
    h = Head(Part(), (0, 0, 0), (0.1, 0.1, 0.12), (1, 1, 1))
    h.part = p
    h.brow(u, 0.2, 0.22, 0.035, (0, 0, 0), angle=angle)
    vs = list(p.bm.verts)
    cx = sum(v.co.x for v in vs) / len(vs)
    outer = [v.co.z for v in vs if (v.co.x - cx) * u > 0]
    inner = [v.co.z for v in vs if (v.co.x - cx) * u < 0]
    return sum(outer) / len(outer) - sum(inner) / len(inner)
print(json.dumps({'straight': volume(straight), 'bent': volume(bent),
                  'right': brow_tilt(0.4, 10), 'left': brow_tilt(-0.4, 10)}))
`;

test('tubes face outward and a positive brow angle raises the outer end', { skip: !hasBlender && 'Blender not installed' }, () => {
  const run = spawnSync(blender, ['-b', '--factory-startup', '--python-exit-code', '1', '--python-expr', geometryProbe], { encoding: 'utf8', timeout: 120_000 });
  const line = run.stdout.split('\n').find((l) => l.startsWith('{'));
  assert.ok(line, run.stderr || run.stdout);
  const m = JSON.parse(line);
  assert.ok(m.straight > 0, `straight tube volume ${m.straight}`);
  assert.ok(m.bent > 0, `bent tube volume ${m.bent}`);
  assert.ok(m.right > 0, `right brow outer end lift ${m.right}`);
  assert.ok(m.left > 0, `left brow outer end lift ${m.left}`);
});
