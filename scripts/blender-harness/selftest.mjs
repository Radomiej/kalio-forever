// Required gate before paid harness runs (docs/spec/blender-render-tool.md §6).
// Runs the BUILT BlenderRenderService (apps/kalio-api/dist) against real Blender with a throwaway VFS root.
// Usage: pnpm --filter kalio-api build && node scripts/blender-harness/selftest.mjs
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const dist = resolve(here, '../../apps/kalio-api/dist');
const require = createRequire(import.meta.url);
const { BlenderRenderService } = require(join(dist, 'modules/tool/blender-render.service.js'));
const { assertSandboxPath } = require(join(dist, 'modules/vfs/session-sandbox-path.js'));

const root = mkdtempSync(join(tmpdir(), 'blender-selftest-'));
const abs = (rel) => assertSandboxPath(root, resolve(root, rel));
const vfs = {
  ensureSessionSandbox: () => root,
  assertSandboxPath,
  writeFile: ({ filePath, content }) => { mkdirSync(dirname(abs(filePath)), { recursive: true }); writeFileSync(abs(filePath), content, 'utf8'); },
  deleteFile: (_s, filePath) => rmSync(abs(filePath)),
  readFile: (_s, filePath) => ({ content: readFileSync(abs(filePath), 'utf8') }),
};
const service = new BlenderRenderService(vfs);
const render = (name, code, timeoutSec = 120) => service.render({ vfsSessionId: 'selftest', name, code, timeoutSec });

let failures = 0;
function check(label, condition, detail = '') {
  console.log(`${condition ? 'PASS' : 'FAIL'} ${label}${detail ? ` — ${detail}` : ''}`);
  if (!condition) failures += 1;
}
function pngSize(rel) {
  const buf = readFileSync(join(root, rel));
  return [buf.readUInt32BE(16), buf.readUInt32BE(20)];
}

const ALLOWED_ENV = ['PATH', 'LANG', 'LC_ALL', 'TZ', 'HOME', 'TMPDIR', 'TEMP', 'TMP',
  'SYSTEMROOT', 'WINDIR', 'COMSPEC', 'PATHEXT', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA'];
// Blender sets some variables itself (e.g. SSL_CERT_FILE for its bundled certifi), so a leak means the
// parent's exact value arrived. Values are compared as SHA-256 hashes; no secret is written into the script.
const inheritedHashes = Object.fromEntries(Object.entries(process.env)
  .filter(([key]) => !ALLOWED_ENV.includes(key))
  .map(([key, value]) => [key, createHash('sha256').update(value ?? '').digest('hex')]));
const envProbe = `
import os, hashlib
inherited = ${JSON.stringify(inheritedHashes)}
leaked = sorted(k for k, v in os.environ.items() if inherited.get(k) == hashlib.sha256(v.encode()).hexdigest())
if leaked:
    raise RuntimeError('LEAKED_ENV_KEYS: ' + ','.join(leaked))
`;

try {
  const chair = readFileSync(join(here, 'fixtures/chair.py'), 'utf8');
  const ok = await render('chair', `${envProbe}\n${chair}`);
  check('chair renders ok', ok.ok, ok.error ?? `${ok.durationMs}ms`);
  check('6 mesh objects', ok.facts?.mesh_objects === 6, String(ok.facts?.mesh_objects));
  check('no floating objects', Array.isArray(ok.facts?.floating_objects) && ok.facts.floating_objects.length === 0);
  check('no flat objects', Array.isArray(ok.facts?.flat_objects) && ok.facts.flat_objects.length === 0);
  check('base colours reported', JSON.stringify(ok.facts?.objects?.find((o) => o.name === 'Back')?.base_colors) === '[{"linear":[0.45,0.25,0.1],"srgb_hex":"#b38959"}]', JSON.stringify(ok.facts?.objects?.[0]?.base_colors));
  check('triangle count reported', ok.facts?.total_triangles === 72, String(ok.facts?.total_triangles));
  check('4 single views', ok.singleViews.length === 4);
  check('single views are 512x512', ok.singleViews.every((p) => pngSize(p).join('x') === '512x512'));
  check('grid is 1024x1024', ok.views !== null && pngSize(ok.views).join('x') === '1024x1024');
  check('glb exported', ok.glb === 'renders/chair/model.glb');
  check('no inherited env reaches the script', !String(ok.error).includes('LEAKED_ENV_KEYS'));

  const broken = await render('chair', 'import bpy\nraise ValueError("selftest boom")');
  check('model error returns the traceback', !broken.ok && /selftest boom/.test(broken.error ?? ''));
  check('stale views.png removed after a failing re-render', broken.views === null && broken.singleViews.length === 0);

  const disc = await render('disc', [
    'import bpy, bmesh',
    'me = bpy.data.meshes.new("Disc"); ob = bpy.data.objects.new("Disc", me); bpy.context.collection.objects.link(ob)',
    'bm = bmesh.new(); bmesh.ops.create_circle(bm, cap_ends=True, segments=12, radius=0.5); bm.to_mesh(me); bm.free()',
    'bpy.ops.mesh.primitive_cube_add(size=0.2, location=(0, 0, -0.1))',
  ].join('\n'));
  check('zero-thickness disc is reported flat', JSON.stringify(disc.facts?.flat_objects) === '["Disc"]', JSON.stringify(disc.facts?.flat_objects));

  await render('part_a', [
    'import bpy',
    'def build_part_a():',
    '    bpy.ops.mesh.primitive_cube_add(size=0.5, location=(0, 0, 0.25)); bpy.context.active_object.name = "PartA_Box"',
    'if __name__ == "__main__":',
    '    build_part_a()',
  ].join('\n'));
  const assembled = await render('assembled', [
    'import bpy, os',
    'ns = {"__name__": "part", "bpy": bpy}',
    'exec(open(os.path.join(os.path.dirname(__file__), "part_a.py")).read(), ns)',
    'ns["build_part_a"]()',
  ].join('\n'));
  check('a script can exec a sibling part via __file__', assembled.ok && assembled.facts?.objects?.[0]?.name === 'PartA_Box', assembled.error ?? '');

  const empty = await render('empty', 'import bpy');
  check('no mesh is reported', empty.error === 'The script created no visible mesh objects.');

  const started = Date.now();
  const hang = await render('hang', 'while True:\n    pass', 10);
  check('timeout kills the render', hang.error === 'Render timed out after 10s.', `${Date.now() - started}ms`);
} finally {
  rmSync(root, { recursive: true, force: true });
}

console.log(failures === 0 ? 'SELFTEST OK' : `SELFTEST FAILED (${failures})`);
process.exit(failures === 0 ? 0 : 1);
