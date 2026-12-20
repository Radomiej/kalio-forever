# Shardbreakers hero game contract (T-82): derive it from a V2 GLB, or check a new GLB against it.
#   blender -b --python-exit-code 1 -P game-contract.py -- derive <v2.glb> <Hero> <contract.json>
#   blender -b --python-exit-code 1 -P game-contract.py -- check <model.glb> <contract.json>
# check prints one JSON line {"ok": bool, "problems": [...], "measured": {...}} and exits 1 when not ok.
import bpy, json, sys
from mathutils import Vector

PARTS = ('body', 'leftArm', 'rightArm', 'leftLeg', 'rightLeg')
PARENT = {'body': 'root', 'leftLeg': 'root', 'rightLeg': 'root', 'leftArm': 'body', 'rightArm': 'body'}
PIVOT_TOL_M = 0.06
HEIGHT_TOL = 0.04  # fraction of the V2 height


def load(path):
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=path)
    return list(bpy.context.scene.objects)


def tris(obj):
    return sum(len(p.vertices) - 2 for p in obj.data.polygons)


def bounds(objs):
    zs = [(o.matrix_world @ Vector(c)).z for o in objs for c in o.bound_box]
    return min(zs), max(zs)


def derive(glb, hero, out):
    objs = load(glb)
    meshes = {o.name: o for o in objs if o.type == 'MESH'}
    pivots = {p: list(round(v, 3) for v in meshes[f'{hero}_{p}'].matrix_world.translation) for p in PARTS}
    lo, hi = bounds(meshes.values())
    contract = {'hero': hero, 'pivots': pivots, 'height': round(hi - lo, 3),
                'maxTris': 12000, 'colorAttribute': 'Color'}
    with open(out, 'w') as f:
        json.dump(contract, f, indent=1)
    print(json.dumps(contract))


def check(glb, contract_path):
    c = json.load(open(contract_path))
    hero, problems = c['hero'], []
    objs = load(glb)
    roots = [o for o in objs if o.name == hero and o.type == 'EMPTY']
    if not roots:
        problems.append(f'no root empty named "{hero}"')
    meshes = [o for o in objs if o.type == 'MESH']
    by_name = {o.name: o for o in meshes}
    measured = {}
    for part in PARTS:
        name = f'{hero}_{part}'
        obj = by_name.get(name)
        if obj is None:
            problems.append(f'missing mesh "{name}"')
            continue
        want_parent = hero if PARENT[part] == 'root' else f'{hero}_body'
        if (obj.parent.name if obj.parent else None) != want_parent:
            problems.append(f'{name} parent is {obj.parent.name if obj.parent else None}, expected {want_parent}')
        got = obj.matrix_world.translation
        want = Vector(c['pivots'][part])
        measured[part] = [round(v, 3) for v in got]
        if (got - want).length > PIVOT_TOL_M:
            problems.append(f'{name} origin {measured[part]} is {round((got - want).length, 3)} m from {list(want)}')
        if c['colorAttribute'] not in [a.name for a in obj.data.color_attributes]:
            problems.append(f'{name} has no "{c["colorAttribute"]}" vertex colour attribute')
    extra = sorted(o.name for o in meshes if o.name not in {f'{hero}_{p}' for p in PARTS})
    if extra:
        problems.append(f'extra meshes outside the five parts: {extra[:8]}')
    if meshes:
        lo, hi = bounds(meshes)
        measured['height'], measured['minZ'] = round(hi - lo, 3), round(lo, 3)
        if abs((hi - lo) - c['height']) > c['height'] * HEIGHT_TOL:
            problems.append(f'height {measured["height"]} m, expected {c["height"]} m ±{int(HEIGHT_TOL * 100)}%')
        if abs(lo) > 0.02:
            problems.append(f'feet at z={measured["minZ"]}, expected 0')
        measured['tris'] = sum(tris(o) for o in meshes)
        if measured['tris'] > c['maxTris']:
            problems.append(f'{measured["tris"]} triangles, budget {c["maxTris"]}')
    print(json.dumps({'ok': not problems, 'problems': problems, 'measured': measured}))
    if problems:
        sys.exit(1)


argv = sys.argv[sys.argv.index('--') + 1:]
{'derive': derive, 'check': check}[argv[0]](*argv[1:])
