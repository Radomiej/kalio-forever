"""Heads, faces and hair. A Head is an ellipsoid with a tapered jaw; features are placed ON its front surface
with head.at(u, v) so eyes, nose and mouth never float or sink. u: -1..1 across (+X side), v: -1..1 chin..crown.
Feature sizes (eye size, brow length, nose length, mouth width) are FRACTIONS OF THE HEAD WIDTH, so the same
call works for a small realistic head and a big chibi head."""
import math

from mathutils import Matrix, Vector

from .core import Part, aim

WHITE = (0.96, 0.95, 0.92)
DARK = (0.08, 0.06, 0.06)
LIP = (0.62, 0.30, 0.30)
MOUTH = (0.35, 0.08, 0.10)
TONGUE = (0.88, 0.40, 0.40)


class Head:
    def __init__(self, part: Part, center, radii, skin, jaw=0.75, n=20):
        """radii = (half width, half depth, half height); jaw < 1 narrows the lower half to a chin."""
        self.part, self.c, self.r, self.jaw = part, Vector(center), Vector(radii), jaw
        rings = []
        for k in range(11):
            v = -1 + 2 * k / 10
            s = math.sqrt(max(0.0, 1 - v * v))
            taper = jaw + (1 - jaw) * (v + 1) / 2 if v < 0.2 else 1.0
            rings.append((self.c.x, self.c.y, self.c.z + v * self.r.z, max(s, 0.04) * self.r.x * taper,
                          max(s, 0.04) * self.r.y * (0.85 + 0.15 * taper)))
        part.loft(rings, skin, n=n)

    def width_at(self, v):
        s = math.sqrt(max(0.0, 1 - v * v))
        taper = self.jaw + (1 - self.jaw) * (v + 1) / 2 if v < 0.2 else 1.0
        return s * taper

    def at(self, u, v, out=0.0):
        """Point on the front surface; out pushes it forward (toward -Y) by that many metres."""
        s = math.sqrt(max(0.0, 1 - v * v))
        w = self.width_at(v)
        taper = w / max(s, 1e-3)
        x = u * w * self.r.x
        depth = s * math.sqrt(max(0.0, 1 - u * u)) * self.r.y * (0.85 + 0.15 * taper)
        return Vector((self.c.x + x, self.c.y - depth - out - 0.006, self.c.z + v * self.r.z))

    def eye(self, u, v, size, iris, pupil=DARK, white=WHITE, lash=DARK, shape='almond', tilt=0.0):
        """Shaped eye: white almond + iris disc + pupil + upper lash line. size = eye width in metres."""
        size *= 2 * self.r.x
        p = self.at(u, v, 0.004)
        rot = Matrix.Rotation(math.radians(-8 * math.copysign(1, u) + tilt), 4, 'Y')
        h = 0.55 if shape == 'almond' else 0.9
        self.part.ellipsoid(p, (size / 2, 0.012, size * h / 2), white, rot=rot, u=12, v=6)
        self.part.ellipsoid(p + Vector((0, -0.010, 0)), (size * 0.27, 0.006, size * 0.27 * min(1.0, h * 1.4)), iris, u=10, v=5)
        self.part.ellipsoid(p + Vector((0, -0.014, 0)), (size * 0.12, 0.004, size * 0.12), pupil, u=8, v=4)
        self.part.ellipsoid(p + Vector((0, -0.012, size * 0.13)), (size * 0.12, 0.003, size * 0.05), white, u=6, v=4)
        if lash:
            self.part.box(p + Vector((0, -0.008, size * h * 0.48)), (size * 1.05, 0.012, size * 0.10), lash, rot=rot)

    def brow(self, u, v, length, thickness, col, angle=0.0):
        """Brow bar; angle > 0 raises the outer end (calm/arched), < 0 lowers it (frown)."""
        length, thickness = length * 2 * self.r.x, thickness * 2 * self.r.x
        p = self.at(u, v, 0.006)
        rot = Matrix.Rotation(math.radians(-angle * math.copysign(1, u)), 4, 'Y')  # +Y rotation lowers +X
        self.part.box(p, (length, 0.014, thickness), col, rot=rot)

    def nose(self, v, length, col, width=None):
        length *= 2 * self.r.x
        width = (width * 2 * self.r.x) if width else length * 0.6
        p = self.at(0, v, 0.0)
        self.part.cone(p + Vector((0, 0.01, length * 0.6)), p + Vector((0, -length * 0.7, -length * 0.2)),
                       width / 2, width * 0.35, col, n=6)

    def mouth(self, v, width, style='smile', lip=LIP, teeth=WHITE, inner=MOUTH, tongue=TONGUE):
        """style: 'closed' (lip line), 'smile' (curved lips), 'open' (dark mouth, teeth row, tongue)."""
        width *= 2 * self.r.x
        n = 7
        if style == 'open':
            for i in range(n):
                u = (i / (n - 1) - 0.5) * width * 2 / self.r.x
                drop = 0.35 * (1 - (2 * i / (n - 1) - 1) ** 2)
                self.part.ellipsoid(self.at(u, v - drop * 0.12, 0.002), (width / n * 0.9, 0.01, 0.018 + drop * 0.03), inner, u=8, v=4)
            self.part.box(self.at(0, v + 0.01, 0.006), (width * 0.85, 0.01, 0.014), teeth)
            self.part.ellipsoid(self.at(0, v - 0.09, 0.004), (width * 0.28, 0.01, 0.014), tongue, u=8, v=4)
            return
        curve = 0.06 if style == 'smile' else 0.0
        for i in range(n - 1):
            t0, t1 = i / (n - 1), (i + 1) / (n - 1)
            u0, u1 = (t0 - 0.5) * width * 2 / self.r.x, (t1 - 0.5) * width * 2 / self.r.x
            v0 = v + curve * (2 * t0 - 1) ** 2
            v1 = v + curve * (2 * t1 - 1) ** 2
            self.part.cone(self.at(u0, v0, 0.004), self.at(u1, v1, 0.004), 0.006, 0.006, lip, n=5)

    def ear(self, side, col, kind='human', length=0.3):
        """kind: 'human', 'elf' (long point up and out) or 'goblin' (huge point sideways); length in head heights."""
        length *= 2 * self.r.z
        base = Vector((self.c.x + side * self.r.x * 0.95, self.c.y + 0.01, self.c.z + 0.05 * self.r.z))
        if kind == 'human':
            self.part.ellipsoid(base, (0.015, 0.025, length / 2), col, u=8, v=5)
            return
        tip_dir = Vector((side, 0.15, 0.55 if kind == 'elf' else 0.15)).normalized()
        self.part.tube([base, base + tip_dir * length * 0.5, base + tip_dir * length],
                       [length * 0.22, length * 0.16, 0.004], col, n=6)

    def cheek(self, side, col, size=0.12):
        size *= 2 * self.r.x
        self.part.ellipsoid(self.at(side * 0.55, -0.25, 0.002), (size, 0.004, size * 0.7), col, u=8, v=4)


def hair_cap(part, head: Head, col, front_v=0.35, thickness=0.03, back_v=-0.6, n=20):
    """Hair volume hugging the skull: covers the crown, back and sides down to back_v, leaves the face below front_v."""
    c, r = head.c, head.r + Vector((thickness, thickness, thickness))
    rings = []
    for k in range(9):
        v = back_v + (1 - back_v) * k / 8
        s = math.sqrt(max(0.0, 1 - v * v))
        rings.append((c.x, c.y + 0.01, c.z + v * r.z, max(s, 0.05) * r.x, max(s, 0.05) * r.y))
    vs = part.loft(rings, col, n=n)
    for vert in vs:  # pull the cap off the face: front verts below front_v move to the back
        rel = vert.co - c
        if rel.y < -0.3 * r.y and rel.z < front_v * r.z:
            vert.co.y = c.y + abs(rel.y) * 0.2
    return vs


def fringe(part, head: Head, col, count=5, length=0.08, v=0.55, spread=0.8, sweep=0.0):
    """Fringe locks hanging over the forehead; sweep > 0 swings them toward +X."""
    for i in range(count):
        u = (i / max(count - 1, 1) - 0.5) * 2 * spread
        root = head.at(u, v + 0.25, 0.01)
        tip = head.at(min(max(u + sweep, -1), 1), v - length / head.r.z, 0.02)
        part.tube([root, root.lerp(tip, 0.5) + Vector((0, -0.01, 0)), tip], [0.03, 0.022, 0.004], col, n=6)


def spikes(part, head: Head, col, count=12, length=0.2, tip_col=None, back=0.35, spread=0.9, seed=1):
    """Spiky anime hair: pointed cones rising from the crown, leaning back by `back`."""
    import random
    rnd = random.Random(seed)
    for i in range(count):
        a = 2 * math.pi * i / count
        root = head.c + Vector((math.cos(a) * head.r.x * 0.6 * spread, math.sin(a) * head.r.y * 0.6 + 0.02, head.r.z * 0.55))
        d = Vector((math.cos(a) * 0.45, math.sin(a) * 0.3 + back, 1.0)).normalized()
        l = length * rnd.uniform(0.75, 1.15)
        tip = root + d * l
        part.cone(root, root.lerp(tip, 0.7), 0.06, 0.03, col, n=6)
        part.cone(root.lerp(tip, 0.7), tip, 0.03, 0.0, tip_col or col, n=6)


def braid(part, start, end, thickness, col, lobes=7, band_col=None, sag=0.05):
    """Braid as a chain of overlapping lobes between start and end, with an optional band and tuft at the end."""
    start, end = Vector(start), Vector(end)
    for i in range(lobes):
        t = (i + 0.5) / lobes
        p = start.lerp(end, t) + Vector((0, sag * math.sin(t * math.pi), 0))
        off = Vector((thickness * 0.18 * (1 if i % 2 else -1), 0, 0))
        part.ellipsoid(p + off, (thickness * 0.55, thickness * 0.5, (end - start).length / lobes * 0.75), col, u=8, v=5)
    if band_col:
        part.torus(end, start - end, thickness * 0.45, thickness * 0.12, band_col, n=10, m=4)
    part.cone(end, end + (end - start).normalized() * thickness * 1.4, thickness * 0.5, 0.0, col, n=8)


def bun(part, center, radius, col, band_col=None):
    part.ellipsoid(center, (radius, radius, radius * 0.95), col, u=14, v=8)
    if band_col:
        part.torus(Vector(center) - Vector((0, 0, radius * 0.55)), (0, 0, 1), radius * 0.85, radius * 0.12, band_col, n=14, m=4)
