# T-61 spike ($0, no LLM): append to an accepted character script (e.g. models/elf_v5.py) and render with
# blender -b --factory-startup --python apps/kalio-api/src/assets/blender/render_views.py -- --camera 25,10 <combined.py> <outdir>
# Bone positions are hand-placed for the 1.8 m elf; a general rig step would derive them from facts.json.

# ---- T-61 spike: armature + nearest-bone skinning + pose (appended to the accepted elf_v5 script) ----
import bpy
from mathutils import Vector, Quaternion
from math import radians

BONES = {  # name: (head, tail, parent)
    'hips': ((0, 0, 0.92), (0, 0, 1.05), None), 'spine': ((0, 0, 1.05), (0, 0, 1.30), 'hips'),
    'chest': ((0, 0, 1.30), (0, 0, 1.45), 'spine'), 'neck': ((0, 0, 1.45), (0, 0, 1.55), 'chest'),
    'head': ((0, 0, 1.55), (0, 0, 1.88), 'neck'),
}
for s, x in (('L', -1), ('R', 1)):
    BONES.update({
        f'upper_arm.{s}': ((0.19 * x, 0, 1.36), (0.46 * x, 0, 1.36), 'chest'),
        f'forearm.{s}': ((0.46 * x, 0, 1.36), (0.72 * x, 0, 1.35), f'upper_arm.{s}'),
        f'hand.{s}': ((0.72 * x, 0, 1.35), (0.88 * x, 0, 1.34), f'forearm.{s}'),
        f'thigh.{s}': ((0.10 * x, 0, 0.95), (0.10 * x, 0, 0.52), 'hips'),
        f'shin.{s}': ((0.10 * x, 0, 0.52), (0.12 * x, 0, 0.10), f'thigh.{s}'),
        f'foot.{s}': ((0.12 * x, 0, 0.10), (0.13 * x, -0.16, 0.03), f'shin.{s}'),
    })
meshes = [o for o in bpy.data.objects if o.type == 'MESH']
arm_data = bpy.data.armatures.new('ElfRig')
rig = bpy.data.objects.new('ElfRig', arm_data)
bpy.context.scene.collection.objects.link(rig)
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode='EDIT')
for name, (h, t, p) in BONES.items():
    b = arm_data.edit_bones.new(name); b.head, b.tail = Vector(h), Vector(t)
for name, (_, _, p) in BONES.items():
    if p: arm_data.edit_bones[name].parent = arm_data.edit_bones[p]
bpy.ops.object.mode_set(mode='OBJECT')

HEAD_PARTS = ('face', 'hair', 'ear', 'lock')
def candidates(obj):
    n = obj.name.lower()
    if any(k in n for k in HEAD_PARTS): return ['head']
    side = 'L' if n.endswith(' l') else 'R' if n.endswith(' r') else None
    core = ['hips', 'spine', 'chest', 'neck']
    if side: return core + [b for b in BONES if b.endswith('.' + side)]
    return core

def seg_dist(p, a, b):
    ab = b - a; t = max(0.0, min(1.0, (p - a).dot(ab) / ab.length_squared))
    return (p - (a + ab * t)).length

for obj in meshes:
    names = candidates(obj)
    groups = {n: obj.vertex_groups.new(name=n) for n in names}
    for v in obj.data.vertices:
        p = obj.matrix_world @ v.co
        d = sorted((seg_dist(p, Vector(BONES[n][0]), Vector(BONES[n][1])), n) for n in names)[:2]
        w = [1 / max(x, 1e-4) ** 4 for x, _ in d]
        for (_, n), wi in zip(d, w):
            groups[n].add([v.index], wi / sum(w), 'REPLACE')
    obj.parent = rig
    obj.matrix_parent_inverse = rig.matrix_world.inverted()
    mod = obj.modifiers.new('Rig', 'ARMATURE'); mod.object = rig

def turn(bone, axis, deg):
    """Rotate a pose bone about an armature-space axis."""
    pb = rig.pose.bones[bone]; pb.rotation_mode = 'QUATERNION'
    rest = pb.bone.matrix_local.to_quaternion()
    pb.rotation_quaternion = rest.inverted() @ Quaternion(Vector(axis), radians(deg)) @ rest @ pb.rotation_quaternion

turn('upper_arm.L', (0, 1, 0), 68)     # left arm relaxed down
turn('forearm.L', (1, 0, 0), -15)
turn('upper_arm.R', (0, 1, 0), 45)     # right arm raised in a wave
turn('forearm.R', (0, 1, 0), 70)
turn('thigh.L', (1, 0, 0), -28)        # left leg steps forward
turn('shin.L', (1, 0, 0), 30)
turn('thigh.R', (1, 0, 0), 12)
turn('head', (0, 0, 1), -18)           # head turns toward the waving hand
turn('spine', (0, 0, 1), 6)
bpy.context.view_layer.update()
print('RIG_OK bones=%d meshes=%d' % (len(BONES), len(meshes)))
