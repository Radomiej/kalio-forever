"""Core of the hero parts library: a Part (bmesh with vertex colours), primitives and the game-contract Hero.

Conventions: metres, feet on z = 0, front faces -Y, +X is the hero's left. Every primitive takes world
coordinates and a colour (r, g, b[, a]) in 0..1 and returns the new bmesh vertices so callers can deform them.
"""
import json
import math

import bmesh
import bpy
from mathutils import Matrix, Vector

LIMBS = ('body', 'leftArm', 'rightArm', 'leftLeg', 'rightLeg')


def rgba(col):
    return tuple(col) if len(col) == 4 else (col[0], col[1], col[2], 1.0)


def aim(direction):
    """Rotation matrix that turns +Z towards direction."""
    return Vector((0, 0, 1)).rotation_difference(Vector(direction).normalized()).to_matrix().to_4x4()


class Part:
    """One bmesh with a "Color" loop layer; add primitives to it, then hand it to Hero."""

    def __init__(self):
        self.bm = bmesh.new()
        self.lay = self.bm.loops.layers.color.new('Color')

    def paint(self, verts, col):
        col = rgba(col)
        faces = set()
        for v in verts:
            faces.update(v.link_faces)
        for f in faces:
            for loop in f.loops:
                loop[self.lay] = col
        return verts

    def mesh(self, points, faces, cols):
        """Raw polygons: points in world space, faces as index tuples, one colour per face (or one for all)."""
        vs = [self.bm.verts.new(Vector(p)) for p in points]
        cols = cols if isinstance(cols, list) else [cols] * len(faces)
        for f, c in zip(faces, cols):
            try:
                face = self.bm.faces.new([vs[i] for i in f])
            except ValueError:  # duplicate face from a degenerate ring; skip it
                continue
            for loop in face.loops:
                loop[self.lay] = rgba(c)
        return vs

    def ellipsoid(self, center, radii, col, rot=None, u=16, v=10):
        m = Matrix.Translation(Vector(center)) @ (rot or Matrix()) @ Matrix.Diagonal((*radii, 1))
        res = bmesh.ops.create_uvsphere(self.bm, u_segments=u, v_segments=v, radius=1.0, matrix=m)
        return self.paint(res['verts'], col)

    def box(self, center, size, col, rot=None):
        m = Matrix.Translation(Vector(center)) @ (rot or Matrix()) @ Matrix.Diagonal((*size, 1))
        res = bmesh.ops.create_cube(self.bm, size=1.0, matrix=m)
        return self.paint(res['verts'], col)

    def cone(self, p0, p1, r0, r1, col, n=12):
        """Capped frustum from p0 (radius r0) to p1 (radius r1); r1 = 0 makes a spike."""
        p0, p1 = Vector(p0), Vector(p1)
        m = Matrix.Translation((p0 + p1) / 2) @ aim(p1 - p0)
        res = bmesh.ops.create_cone(self.bm, cap_ends=True, segments=n, radius1=r0, radius2=r1,
                                    depth=(p1 - p0).length, matrix=m)
        return self.paint(res['verts'], col)

    def torus(self, center, normal, major, minor, col, n=16, m=6):
        mat = Matrix.Translation(Vector(center)) @ aim(normal)
        pts, faces = [], []
        for i in range(n):
            a = 2 * math.pi * i / n
            for j in range(m):
                b = 2 * math.pi * j / m
                r = major + minor * math.cos(b)
                pts.append(mat @ Vector((r * math.cos(a), r * math.sin(a), minor * math.sin(b))))
        for i in range(n):
            for j in range(m):
                i2, j2 = (i + 1) % n, (j + 1) % m
                faces.append((i * m + j, i2 * m + j, i2 * m + j2, i * m + j2))
        return self.mesh(pts, faces, col)

    def loft(self, rings, cols, n=16, cap=True, shape=None):
        """Stacked elliptical rings (cx, cy, z, rx, ry) bottom to top; one colour per band (len(rings) - 1).

        shape(angle) -> scale lets a ring bulge, e.g. a flatter back: lambda a: 0.8 if sin(a) > 0 else 1.
        """
        pts, faces, fc = [], [], []
        for (cx, cy, z, rx, ry) in rings:
            for i in range(n):
                a = 2 * math.pi * i / n
                s = shape(a) if shape else 1.0
                pts.append((cx + rx * s * math.cos(a), cy + ry * s * math.sin(a), z))
        cols = cols if isinstance(cols, list) else [cols] * (len(rings) - 1)
        for k in range(len(rings) - 1):
            for i in range(n):
                j = (i + 1) % n
                faces.append((k * n + i, k * n + j, (k + 1) * n + j, (k + 1) * n + i))
                fc.append(cols[k])
        if cap:
            faces.append(tuple(reversed(range(n))))
            fc.append(cols[0])
            last = (len(rings) - 1) * n
            faces.append(tuple(range(last, last + n)))
            fc.append(cols[-1])
        return self.mesh(pts, faces, fc)

    def tube(self, path, radii, col, n=8, cap=True):
        """Swept tube along a polyline (horns, braids, ribbons, limbs, tails); radii per path point."""
        path = [Vector(p) for p in path]
        radii = radii if isinstance(radii, (list, tuple)) else [radii] * len(path)
        pts, faces = [], []
        up = Vector((0, 0, 1))
        for k, p in enumerate(path):
            t = (path[min(k + 1, len(path) - 1)] - path[max(k - 1, 0)]).normalized()
            side = t.cross(up if abs(t.dot(up)) < 0.95 else Vector((1, 0, 0))).normalized()
            nrm = t.cross(side).normalized()  # right-handed (side, nrm, t) so the quads face outward
            for i in range(n):
                a = 2 * math.pi * i / n
                pts.append(p + radii[k] * (math.cos(a) * side + math.sin(a) * nrm))
        for k in range(len(path) - 1):
            for i in range(n):
                j = (i + 1) % n
                faces.append((k * n + i, k * n + j, (k + 1) * n + j, (k + 1) * n + i))
        if cap:
            faces.append(tuple(reversed(range(n))))
            last = (len(path) - 1) * n
            faces.append(tuple(range(last, last + n)))
        return self.mesh(pts, faces, col)

    def star(self, center, outer, inner, depth, col, points=5, normal=(0, -1, 0)):
        mat = Matrix.Translation(Vector(center)) @ aim(normal)
        ring = []
        for i in range(points * 2):
            a = math.pi / 2 + i * math.pi / points
            r = outer if i % 2 == 0 else inner
            ring.append((r * math.cos(a), r * math.sin(a)))
        k = len(ring)
        pts = [mat @ Vector((x, y, -depth / 2)) for x, y in ring] + [mat @ Vector((x, y, depth / 2)) for x, y in ring]
        pts += [mat @ Vector((0, 0, -depth / 2)), mat @ Vector((0, 0, depth / 2))]
        faces = []
        for i in range(k):
            j = (i + 1) % k
            faces += [(2 * k, j, i), (2 * k + 1, k + i, k + j), (i, j, k + j, k + i)]
        return self.mesh(pts, faces, col)


class Hero:
    """Collects the five contract parts and builds root empty + meshes with joint origins, Color, one material."""

    def __init__(self, name, pivots, height=None):
        self.name = name
        self.pivots = {k: Vector(v) for k, v in pivots.items()}
        self.height = height
        self.parts = {k: Part() for k in LIMBS}

    @classmethod
    def from_contract(cls, path):
        with open(path, encoding='utf-8') as fh:
            c = json.load(fh)
        return cls(c['hero'], c['pivots'], c.get('height'))

    def __getitem__(self, key):
        return self.parts[key]

    def limb(self, kind, side):
        """Part key ('leftArm', ...) of the Arm/Leg whose joint lies on the side (+1 = +X, -1 = -X).
        The contract decides which of left/right is +X, so never assume it."""
        for key in (f'left{kind}', f'right{kind}'):
            if (self.pivots[key].x > 0) == (side > 0):
                return key
        raise KeyError(kind)

    def _object(self, key, parent):
        part = self.parts[key]
        origin = self.pivots[key]
        bmesh.ops.translate(part.bm, verts=part.bm.verts, vec=-origin)
        me = bpy.data.meshes.new(f'{self.name}_{key}')
        part.bm.to_mesh(me)
        part.bm.free()
        me.color_attributes.active_color_name = 'Color'
        me.color_attributes.render_color_index = me.color_attributes.find('Color')
        mat = bpy.data.materials.new(f'{self.name}_{key}_mat')
        mat.use_nodes = True
        nodes = mat.node_tree
        vc = nodes.nodes.new('ShaderNodeVertexColor')
        vc.layer_name = 'Color'
        bsdf = nodes.nodes['Principled BSDF']
        bsdf.inputs['Roughness'].default_value = 0.65
        nodes.links.new(vc.outputs['Color'], bsdf.inputs['Base Color'])
        me.materials.append(mat)
        ob = bpy.data.objects.new(f'{self.name}_{key}', me)
        bpy.context.scene.collection.objects.link(ob)
        ob.parent = parent
        ob.location = origin - (self.pivots['body'] if key.endswith('Arm') else Vector())
        return ob

    def build(self):
        root = bpy.data.objects.new(self.name, None)
        bpy.context.scene.collection.objects.link(root)
        body = self._object('body', root)
        for key in ('leftLeg', 'rightLeg'):
            self._object(key, root)
        for key in ('leftArm', 'rightArm'):
            self._object(key, body)
        return root
