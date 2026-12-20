"""Blender harness renderer (trusted wrapper around an untrusted model script).

Usage:
  blender -b --factory-startup --python-exit-code 1 --python render_views.py -- [--camera <azimuth>,<elevation>] <model.py> <out_dir>

--camera replaces the default ISO direction with a reference camera (degrees; azimuth 0 = front, + toward +X).
--camera <az>,<el>,<x>,<y>,<z>,<frame> also aims at the point (x, y, z) with <frame> metres filling the view (close-up).

Shipped as a read-only Kalio API asset; spawned by BlenderRenderService (docs/spec/blender-render-tool.md).

The model script only builds geometry and materials in an empty scene. This wrapper owns
camera, lights, rendering and export, then writes into <out_dir>:
  views.png      2x2 grid: top-left FRONT, top-right RIGHT, bottom-left TOP, bottom-right 3/4
  view_*.png     the four single views
  model.glb      export of the mesh objects
  facts.json     object count, sizes, floating parts, errors (text facts for the judge)
"""
import json
import math
import os
import sys
import traceback

import bpy
import numpy as np
from mathutils import Vector
from mathutils.bvhtree import BVHTree

VIEW_SIZE = 512
SAMPLES = 16
ORTHO_MARGIN = 1.12  # 6% free space on each side of an orthographic view
MAX_PAIR_CHECK_OBJECTS = 60  # all-pairs checks are O(n^2); skip them for big scenes
VIEWS = [  # name, direction from the object centre, orthographic
    ('front', Vector((0, -1, 0)), True),
    ('right', Vector((1, 0, 0)), True),
    ('top', Vector((0, 0, 1)), True),
    ('iso', Vector((1, -1, 0.8)).normalized(), False),
]


def camera_direction(azimuth_deg, elevation_deg):
    """Unit vector from the object centre to the camera; azimuth 0 looks at the front (-Y), positive moves toward +X."""
    az, el = math.radians(azimuth_deg), math.radians(elevation_deg)
    return Vector((math.sin(az) * math.cos(el), -math.cos(az) * math.cos(el), math.sin(el)))


def parse_argv(argv):
    views = [(name, direction, ortho, None) for name, direction, ortho in VIEWS]
    if argv and argv[0] == '--camera':
        values = [float(part) for part in argv[1].split(',')]
        closeup = (Vector(values[2:5]), values[5]) if len(values) == 6 else None
        views[3] = ('iso', camera_direction(values[0], values[1]), False, closeup)
        argv = argv[2:]
    return argv[0], argv[1], views


def write_facts(out_dir, facts):
    with open(os.path.join(out_dir, 'facts.json'), 'w', encoding='utf-8') as fh:
        json.dump(facts, fh, indent=2)


def world_bbox(objects):
    points = [obj.matrix_world @ Vector(corner) for obj in objects for corner in obj.bound_box]
    lo = Vector((min(p.x for p in points), min(p.y for p in points), min(p.z for p in points)))
    hi = Vector((max(p.x for p in points), max(p.y for p in points), max(p.z for p in points)))
    return lo, hi


def boxes_touch(a, b, eps):
    return all(a[0][i] - eps <= b[1][i] and b[0][i] - eps <= a[1][i] for i in range(3))


def evaluated_mesh_data(meshes):
    depsgraph = bpy.context.evaluated_depsgraph_get()
    data = {}
    for obj in meshes:
        evaluated = obj.evaluated_get(depsgraph)
        mesh = evaluated.to_mesh()
        mesh.calc_loop_triangles()
        verts = [obj.matrix_world @ v.co for v in mesh.vertices]
        tris = [tuple(t.vertices) for t in mesh.loop_triangles]
        data[obj.name] = (len(tris), BVHTree.FromPolygons(verts, tris) if tris else None)
        evaluated.to_mesh_clear()
    return data


def linear_to_srgb_hex(rgb):
    """Gamma-encode linear 0-1 floats (as stored in Blender) to the #rrggbb a viewer sees in the render."""
    def encode(c):
        c = min(max(c, 0.0), 1.0)
        return 12.92 * c if c <= 0.0031308 else 1.055 * c ** (1 / 2.4) - 0.055
    return '#' + ''.join(f'{round(encode(c) * 255):02x}' for c in rgb)


def base_color(material):
    """Principled BSDF base colour: linear floats as set in the script, plus the sRGB hex seen in renders."""
    nodes = material.node_tree.nodes if material.use_nodes and material.node_tree else []
    rgb = list(material.diffuse_color[:3])
    for node in nodes:
        if node.type == 'BSDF_PRINCIPLED':
            rgb = list(node.inputs['Base Color'].default_value[:3])
            break
    return {'linear': [round(v, 3) for v in rgb], 'srgb_hex': linear_to_srgb_hex(rgb)}


def geometry_facts(meshes):
    lo, hi = world_bbox(meshes)
    size = hi - lo
    boxes = {obj.name: world_bbox([obj]) for obj in meshes}
    eps = max(size) * 0.01
    skip_pairs = len(meshes) > MAX_PAIR_CHECK_OBJECTS
    floating = [] if skip_pairs else [
        name for name, box in boxes.items()
        if len(boxes) > 1 and not any(boxes_touch(box, other, eps) for n, other in boxes.items() if n != name)]
    flat_eps = max(size) * 0.005
    flat = [obj.name for obj in meshes if min(boxes[obj.name][1] - boxes[obj.name][0]) < flat_eps]
    mesh_data = evaluated_mesh_data(meshes)
    names = [] if skip_pairs else sorted(mesh_data)
    pairs = []
    for i, a in enumerate(names):
        for b in names[i + 1:]:
            tree_a, tree_b = mesh_data[a][1], mesh_data[b][1]
            if tree_a and tree_b and tree_a.overlap(tree_b):
                pairs.append([a, b])
    return {
        'mesh_objects': len(meshes),
        'total_triangles': sum(count for count, _ in mesh_data.values()),
        'overall_size_xyz': [round(v, 3) for v in size],
        'overall_min_z': round(lo.z, 3),
        'objects': [{
            'name': obj.name,
            'size_xyz': [round(v, 3) for v in obj.dimensions],
            'center_xyz': [round(v, 3) for v in (boxes[obj.name][0] + boxes[obj.name][1]) / 2],
            'materials': [slot.material.name for slot in obj.material_slots if slot.material],
            'base_colors': [base_color(slot.material) for slot in obj.material_slots if slot.material],
            'triangles': mesh_data[obj.name][0],
        } for obj in sorted(meshes, key=lambda o: o.name)[:40]],
        'floating_objects': sorted(floating)[:40],
        'flat_objects': sorted(flat)[:40],  # zero-thickness parts: invisible edge-on, usually a modelling mistake
        'intersecting_pairs': pairs[:20],
        'pair_checks_skipped': skip_pairs,
    }


def setup_scene(center, radius):
    scene = bpy.context.scene
    scene.render.engine = 'CYCLES'
    scene.cycles.device = 'CPU'
    scene.cycles.samples = SAMPLES
    scene.render.resolution_x = scene.render.resolution_y = VIEW_SIZE
    scene.render.film_transparent = False
    world = scene.world or bpy.data.worlds.new('HarnessWorld')
    scene.world = world
    world.use_nodes = True
    world.node_tree.nodes['Background'].inputs['Color'].default_value = (0.8, 0.8, 0.82, 1)
    world.node_tree.nodes['Background'].inputs['Strength'].default_value = 0.35
    sun = bpy.data.objects.new('HarnessSun', bpy.data.lights.new('HarnessSun', 'SUN'))
    sun.data.energy = 4.0
    sun.rotation_euler = (math.radians(45), math.radians(15), math.radians(-35))
    scene.collection.objects.link(sun)
    cam = bpy.data.objects.new('HarnessCam', bpy.data.cameras.new('HarnessCam'))
    scene.collection.objects.link(cam)
    scene.camera = cam
    return scene, cam


def ortho_extent(size, direction):
    """Largest model extent across the screen of an axis-aligned orthographic view (front: X/Z, right: Y/Z, top: X/Y)."""
    axes = [i for i in range(3) if abs(direction[i]) < 0.5]
    return max(size[i] for i in axes)


CLOSEUP_DISTANCE_PER_METRE = 50 / 36  # 50 mm lens on a 36 mm sensor: 1 m fills the frame at about 1.39 m


def render_view(scene, cam, center, radius, size, direction, ortho, path, closeup=None):
    if closeup is not None:  # aim at a point instead of the model centre; frame metres fill the view
        center, frame = closeup
        radius = frame * CLOSEUP_DISTANCE_PER_METRE / 3.2
    cam.data.type = 'ORTHO' if ortho else 'PERSP'
    # Fit each orthographic view to the model's silhouette in that view (a bounding sphere leaves tall or wide models small).
    cam.data.ortho_scale = max(ortho_extent(size, direction) * ORTHO_MARGIN, 1e-3)
    cam.data.lens = 50
    distance = radius * (4.0 if ortho else 3.2)
    cam.location = center + direction * distance
    # Camera looks down its -Z axis with local +Y as screen-up (world +Z, or world +Y for the top view).
    cam.rotation_euler = (center - cam.location).to_track_quat('-Z', 'Y').to_euler()
    if abs(direction.z) > 0.99:
        cam.rotation_euler = (0, 0, 0)
    cam.data.clip_start = min(0.1, distance / 10)
    cam.data.clip_end = max(distance * 4, radius * 20)
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)


def grid(paths, out_path):
    tiles = []
    for path in paths:
        img = bpy.data.images.load(path)
        arr = np.array(img.pixels[:], dtype=np.float32).reshape(img.size[1], img.size[0], 4)
        tiles.append(arr)
    bottom = np.concatenate([tiles[2], tiles[3]], axis=1)  # Blender pixels start at the bottom row
    top = np.concatenate([tiles[0], tiles[1]], axis=1)
    full = np.concatenate([bottom, top], axis=0)
    out = bpy.data.images.new('HarnessGrid', full.shape[1], full.shape[0], alpha=True)
    out.pixels = full.ravel()
    out.filepath_raw = out_path
    out.file_format = 'PNG'
    out.save()


def main():
    model_path, out_dir, views = parse_argv(sys.argv[sys.argv.index('--') + 1:])
    extra = os.environ.get('KALIO_BLENDER_PYTHONPATH')  # operator-installed libraries such as sand3d
    if extra:
        sys.path[:0] = [p for p in extra.split(os.pathsep) if p]
    os.makedirs(out_dir, exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    try:
        code = open(model_path, encoding='utf-8').read()
        exec(compile(code, model_path, 'exec'), {'__name__': '__main__', '__file__': os.path.abspath(model_path), 'bpy': bpy})
    except Exception:  # report the model's error to the agent instead of crashing silently
        write_facts(out_dir, {'ok': False, 'stage': 'model_script', 'error': traceback.format_exc(limit=6)})
        sys.exit(1)
    bpy.context.view_layer.update()  # model scripts often set scale/location without a depsgraph update
    meshes = [obj for obj in bpy.context.scene.objects if obj.type == 'MESH' and obj.visible_get()]
    if not meshes:
        write_facts(out_dir, {'ok': False, 'stage': 'model_script', 'error': 'The script created no visible mesh objects.'})
        sys.exit(1)
    facts = {'ok': True, **geometry_facts(meshes)}
    lo, hi = world_bbox(meshes)
    center = (lo + hi) / 2
    radius = max((hi - lo).length / 2, 1e-3)
    scene, cam = setup_scene(center, radius)
    paths = []
    for name, direction, ortho, closeup in views:
        path = os.path.join(out_dir, f'view_{name}.png')
        render_view(scene, cam, center, radius, hi - lo, direction, ortho, path, closeup)
        paths.append(path)
    grid(paths, os.path.join(out_dir, 'views.png'))
    bpy.ops.object.select_all(action='DESELECT')
    for obj in meshes:
        obj.select_set(True)
        parent = obj.parent
        while parent is not None:  # keep parent empties so model.glb keeps the hierarchy (game rigs, T-82)
            parent.select_set(True)
            parent = parent.parent
    bpy.ops.export_scene.gltf(filepath=os.path.join(out_dir, 'model.glb'), use_selection=True)
    write_facts(out_dir, facts)
    print('HARNESS_OK', json.dumps({'mesh_objects': facts['mesh_objects'], 'size': facts['overall_size_xyz']}))


main()
