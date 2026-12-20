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

test('examples/sora.py renders and passes the Sora contract', { skip: !hasBlender && 'Blender not installed' }, () => {
  const out = join(mkdtempSync(join(tmpdir(), 'heroparts-')), 'out');
  const env = { ...process.env, KALIO_BLENDER_PYTHONPATH: here };
  const run = spawnSync(blender, ['-b', '--factory-startup', '--python-exit-code', '1', '--python', wrapper, '--', join(here, 'heroparts/examples/sora.py'), out], { encoding: 'utf8', env, timeout: 180_000 });
  assert.equal(run.status, 0, run.stderr || run.stdout);
  const check = spawnSync(blender, ['-b', '--python-exit-code', '1', '-P', join(here, 'game-contract.py'), '--', 'check', join(out, 'model.glb'), join(here, 'contracts/Sora.json')], { encoding: 'utf8', timeout: 120_000 });
  const line = check.stdout.split('\n').find((l) => l.startsWith('{'));
  assert.ok(line, check.stderr);
  assert.deepEqual(JSON.parse(line).problems, []);
});
