"""Clothing as separate shells over the body (the layered-clothing approach): skirts, coats, capes, sleeves,
collars, ruffs and tattered streamers. Every shell has real thickness so it reads from the side views."""
import math

from mathutils import Vector

from .core import Part


def _shell(part, rings, col, n, start, end, thickness, inner_col=None, jag=0.0, jag_count=0):
    """Open or closed surface of rings (cx, cy, z, rx, ry) between angles start..end (radians, 0 = +X, -pi/2 = front),
    extruded inward by thickness. jag adds a zigzag to the last ring (tattered hems)."""
    closed = abs((end - start) - 2 * math.pi) < 1e-6
    cols = n if closed else n + 1
    outer, inner = [], []
    for k, (cx, cy, z, rx, ry) in enumerate(rings):
        for i in range(cols):
            a = start + (end - start) * i / n
            dz = 0.0
            if jag and k == len(rings) - 1:
                dz = -jag * (0.5 + 0.5 * math.cos(a * jag_count))
            o = Vector((cx + rx * math.cos(a), cy + ry * math.sin(a), z + dz))
            inw = Vector((math.cos(a), math.sin(a), 0)) * thickness
            outer.append(o)
            inner.append(o - inw)
    pts = outer + inner
    off = len(outer)
    faces, fc = [], []
    nr = len(rings)
    for k in range(nr - 1):
        for i in range(n):
            j = (i + 1) % cols
            a, b, c, d = k * cols + i, k * cols + j, (k + 1) * cols + j, (k + 1) * cols + i
            faces += [(a, b, c, d), (off + d, off + c, off + b, off + a)]
            fc += [col, inner_col or col]
    for k in (0, nr - 1):  # top and hem rims
        for i in range(n):
            j = (i + 1) % cols
            a, b = k * cols + i, k * cols + j
            faces.append((a, off + a, off + b, b) if k == 0 else (b, off + b, off + a, a))
            fc.append(col)
    if not closed:  # front edges of an open coat
        for i in (0, cols - 1):
            for k in range(nr - 1):
                a, d = k * cols + i, (k + 1) * cols + i
                faces.append((a, d, off + d, off + a) if i == 0 else (a, off + a, off + d, d))
                fc.append(inner_col or col)
    return part.mesh(pts, faces, fc)


def skirt(part, waist_z, hem_z, waist_r, hem_r, col, inner_col=None, opening_deg=0.0, back_y=0.0,
          thickness=0.03, n=24, jag=0.0, jag_count=0, bands=4):
    """Flared skirt, robe or coat tail from the waist down. waist_r/hem_r are (rx, ry).
    opening_deg > 0 leaves an open front gap of that angle (open coats show the legs and lining).
    back_y > 0 pushes the hem backwards (a coat that trails behind)."""
    rings = []
    for k in range(bands + 1):
        t = k / bands
        e = t ** 0.8  # flare faster near the hem
        rx = waist_r[0] + (hem_r[0] - waist_r[0]) * e
        ry = waist_r[1] + (hem_r[1] - waist_r[1]) * e
        rings.append((0.0, back_y * t, waist_z + (hem_z - waist_z) * t, rx, ry))
    half = math.radians(opening_deg) / 2
    front = -math.pi / 2
    start, end = (front + half, front + 2 * math.pi - half) if opening_deg else (0.0, 2 * math.pi)
    return _shell(part, rings, col, n, start, end, thickness, inner_col, jag, jag_count)


def cape(part, shoulder_z, hem_z, top_width, hem_width, col, inner_col=None, back_y=0.12, depth=0.18,
         thickness=0.025, n=12, jag=0.0, jag_count=0, wrap_deg=200):
    """Cape hanging from the shoulders behind the body: a partial cylinder of wrap_deg centred on +Y."""
    half = math.radians(wrap_deg) / 2
    rings = []
    for k in range(5):
        t = k / 4
        w = top_width + (hem_width - top_width) * t
        rings.append((0.0, back_y * t, shoulder_z + (hem_z - shoulder_z) * t, w / 2, depth + 0.1 * t))
    return _shell(part, rings, col, n, math.pi / 2 - half, math.pi / 2 + half, thickness, inner_col, jag, jag_count)


def bell_sleeve(part, shoulder, hand, top_r, open_r, col, inner_col=None, drop=0.0, n=12, thickness=0.02):
    """Sleeve from shoulder to wrist that widens to open_r; drop lets the opening hang lower (kimono sleeves)."""
    shoulder, hand = Vector(shoulder), Vector(hand)
    path = [shoulder.lerp(hand, t) - Vector((0, 0, drop * t * t)) for t in (0, 0.35, 0.7, 1.0)]
    radii = [top_r, top_r * 1.1, (top_r + open_r) / 2, open_r]
    outer = part.tube(path, radii, col, n=n, cap=False)
    part.tube(path[-2:], [radii[-2] - thickness, radii[-1] - thickness], inner_col or col, n=n, cap=False)
    return outer


def collar(part, neck_z, radius, height, col, inner_col=None, flare=0.06, opening_deg=70, n=16):
    """Upturned coat collar: a short flaring open ring around the neck."""
    rings = [(0, 0.01, neck_z, radius, radius * 0.9), (0, 0.02, neck_z + height, radius + flare, (radius + flare) * 0.9)]
    half = math.radians(opening_deg) / 2
    return _shell(part, rings, col, n, -math.pi / 2 + half, 1.5 * math.pi - half, 0.02, inner_col)


def ruff(part, center_z, radius, width, col, edge_col=None, scallops=10, n=40):
    """Scalloped clown/ruff collar: a wavy flat ring."""
    pts, faces, fc = [], [], []
    for i in range(n):
        a = 2 * math.pi * i / n
        wave = 0.5 + 0.5 * math.cos(a * scallops)
        r_in, r_out = radius - width, radius + 0.25 * width * wave
        z_out = center_z - 0.35 * width * (1 - wave)
        pts += [(r_in * math.cos(a), r_in * math.sin(a), center_z + 0.02),
                (r_out * math.cos(a), r_out * math.sin(a), z_out)]
    for i in range(n):
        j = (i + 1) % n
        faces += [(2 * i, 2 * j, 2 * j + 1, 2 * i + 1), (2 * i + 1, 2 * j + 1, 2 * j, 2 * i)]
        fc += [col, edge_col or col]
    return part.mesh(pts, faces, fc)


def streamer(part, root, direction, length, width, col, waves=2, amp=0.06, segments=8, jag=True):
    """Tattered cloth strip (scarf tails, ribbons, banners): a thin wavy ribbon ending in a point when jag."""
    root, d = Vector(root), Vector(direction).normalized()
    side = d.cross(Vector((0, 0, 1)))
    side = side.normalized() if side.length > 1e-4 else Vector((1, 0, 0))
    nrm = side.cross(d)
    pts, faces = [], []
    for k in range(segments + 1):
        t = k / segments
        c = root + d * length * t + nrm * amp * math.sin(t * waves * math.pi)
        w = width * (1 - t) if jag else width
        pts += [c - side * w / 2, c + side * w / 2]
    for k in range(segments):
        a = 2 * k
        faces += [(a, a + 2, a + 3, a + 1), (a + 1, a + 3, a + 2, a)]
    return part.mesh(pts, faces, col)


def belt(part, z, radii, height, col, buckle_col=None, n=20):
    """A ring band around the body at z with a front buckle."""
    rx, ry = radii
    part.loft([(0, 0, z - height / 2, rx, ry), (0, 0, z + height / 2, rx, ry)], col, n=n, cap=False)
    if buckle_col:
        part.box((0, -ry - 0.01, z), (height * 1.2, 0.02, height * 1.2), buckle_col)
