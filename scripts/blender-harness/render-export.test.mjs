// model.glb from the blender_render wrapper keeps the parent hierarchy (T-82 game contract).
// Runs the real wrapper in Blender; skipped where Blender is not installed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const blender = process.env.KALIO_BLENDER_PATH ?? 'blender';
const hasBlender = spawnSync(blender, ['--version'], { encoding: 'utf8' }).status === 0;
const wrapper = resolve(dirname(fileURLToPath(import.meta.url)), '../../apps/kalio-api/src/assets/blender/render_views.py');

const model = `
import bpy
root = bpy.data.objects.new('Hero', None)
bpy.context.scene.collection.objects.link(root)
bpy.ops.mesh.primitive_cube_add(size=0.5, location=(0, 0, 0.67))
body = bpy.context.active_object
body.name = 'Hero_body'
body.parent = root
bpy.ops.mesh.primitive_cube_add(size=0.2, location=(0.4, 0, 1.3))
arm = bpy.context.active_object
arm.name = 'Hero_rightArm'
arm.parent = body
arm.matrix_parent_inverse = body.matrix_world.inverted()
`;

const inspect = `
import bpy, sys, json
bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.ops.import_scene.gltf(filepath=sys.argv[-1])
print('TREE', json.dumps({o.name: [o.type, o.parent.name if o.parent else None, [round(v, 3) for v in o.matrix_world.translation]] for o in bpy.context.scene.objects}))
`;

test('model.glb keeps the root empty and the mesh parents', { skip: !hasBlender && 'Blender not installed' }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'render-export-'));
  writeFileSync(join(dir, 'model.py'), model);
  writeFileSync(join(dir, 'inspect.py'), inspect);
  const run = spawnSync(blender, ['-b', '--factory-startup', '--python-exit-code', '1', '--python', wrapper, '--', join(dir, 'model.py'), join(dir, 'out')], { encoding: 'utf8', timeout: 120_000 });
  assert.equal(run.status, 0, run.stdout.slice(-2000) + run.stderr.slice(-2000));
  assert.equal(JSON.parse(readFileSync(join(dir, 'out', 'facts.json'), 'utf8')).ok, true);
  const read = spawnSync(blender, ['-b', '--factory-startup', '--python-exit-code', '1', '--python', join(dir, 'inspect.py'), '--', join(dir, 'out', 'model.glb')], { encoding: 'utf8', timeout: 120_000 });
  const tree = JSON.parse(read.stdout.split('\n').find((line) => line.startsWith('TREE ')).slice(5));
  assert.equal(tree.Hero?.[0], 'EMPTY', JSON.stringify(tree));
  assert.equal(tree.Hero_body[1], 'Hero');
  assert.equal(tree.Hero_rightArm[1], 'Hero_body');
  assert.deepEqual(tree.Hero_rightArm[2], [0.4, 0, 1.3]);
});
