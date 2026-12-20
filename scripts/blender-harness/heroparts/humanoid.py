"""Base body ("mannequin") for humanoid heroes, built at the contract's joint origins. Clothing from
garments.py and features from face.py go on top of it, like layered clothing over a base mesh."""
import math

from mathutils import Vector

from .core import Hero
from .face import Head

BUILDS = {  # torso half-widths (chest, waist, hips) and limb radii (upper arm, forearm, thigh, shin)
    'slim': dict(chest=0.17, waist=0.12, hips=0.16, arm=(0.045, 0.036), leg=(0.075, 0.05), head=1.0),
    'athletic': dict(chest=0.21, waist=0.15, hips=0.17, arm=(0.06, 0.048), leg=(0.085, 0.058), head=1.0),
    'muscular': dict(chest=0.25, waist=0.17, hips=0.18, arm=(0.08, 0.062), leg=(0.095, 0.065), head=0.95),
    'stocky': dict(chest=0.27, waist=0.25, hips=0.25, arm=(0.075, 0.065), leg=(0.09, 0.075), head=1.3),
    'chibi': dict(chest=0.18, waist=0.16, hips=0.17, arm=(0.05, 0.045), leg=(0.07, 0.06), head=1.6),
}


class Humanoid:
    """hero: a core.Hero with contract pivots. height: total height incl. hair (metres).
    Gives landmarks (neck_z, head center, hands, feet) so garments and props can be placed by name."""

    def __init__(self, hero: Hero, height, build='athletic', skin=(0.8, 0.6, 0.45), arm_angle=40,
                 head_scale=1.0, hair_top=0.04, hand_col=None, shoe_col=(0.2, 0.15, 0.12)):
        self.hero, self.h, self.b, self.skin = hero, height, BUILDS[build], skin
        hip, sh = hero.pivots['body'], hero.pivots['rightArm']
        self.hip_z, self.sh_z, self.sh_x = hip.z, sh.z, abs(sh.x)
        self.leg_x = abs(hero.pivots['rightLeg'].x)
        self.neck_z = self.sh_z + 0.07
        # the head fills the space between the neck and the total height (hair_top above the skull):
        # game contracts with low shoulders therefore give big chibi heads, as the V2 heroes have
        hr = max(0.09, (height - self.neck_z - 0.05 - hair_top) / 2) * head_scale
        self.head_c = Vector((0, 0, self.neck_z + 0.06 + hr))
        self.head_r = Vector((hr * 0.85 * self.b['head'] ** 0.3, hr * 0.85, hr))
        self.arm_angle = math.radians(arm_angle)
        self.hand_col, self.shoe_col = hand_col or skin, shoe_col

    # ---- landmarks ----
    def hand(self, side):
        arm_len = (self.sh_z - self.hip_z) * 1.12
        a = self.arm_angle / 2 + math.radians(8)
        return Vector((side * (self.sh_x + math.sin(a) * arm_len), 0.0, self.sh_z - math.cos(a) * arm_len))

    def elbow(self, side):
        return Vector((side * self.sh_x, 0, self.sh_z)).lerp(self.hand(side), 0.5) + Vector((0, 0.02, 0))

    def knee(self, side):
        return Vector((side * self.leg_x, -0.01, self.hip_z * 0.5))

    # ---- body ----
    def torso(self, col=None, waist_col=None):
        b, col = self.b, col or self.skin
        rings = [(0, 0, self.hip_z - 0.08, b['hips'], b['hips'] * 0.7),
                 (0, 0, self.hip_z + 0.08, b['hips'], b['hips'] * 0.72),
                 (0, 0, self.hip_z + (self.sh_z - self.hip_z) * 0.45, b['waist'], b['waist'] * 0.75),
                 (0, 0, self.sh_z - 0.12, b['chest'], b['chest'] * 0.62),
                 (0, 0, self.sh_z, b['chest'] * 0.95, b['chest'] * 0.55),
                 (0, 0, self.neck_z, 0.055, 0.05)]
        cols = [waist_col or col, waist_col or col, col, col, col]
        self.hero['body'].loft(rings, cols, n=16)
        self.hero['body'].loft([(0, 0.0, self.neck_z - 0.02, 0.05, 0.048), (0, 0.005, self.head_c.z - self.head_r.z * 0.5, max(0.045, self.head_r.x * 0.3), max(0.045, self.head_r.x * 0.3))],
                               self.skin, n=10)

    def head(self, jaw=0.72):
        return Head(self.hero['body'], self.head_c, self.head_r, self.skin, jaw=jaw)

    def arm(self, side, sleeve_col=None, glove_col=None, forearm_col=None):
        key = self.hero.limb('Arm', side)
        part = self.hero[key]
        s, e, h = Vector((side * self.sh_x, 0, self.sh_z)), self.elbow(side), self.hand(side)
        up, fo = self.b['arm']
        part.ellipsoid(s, (up * 1.25, up * 1.2, up * 1.2), sleeve_col or self.skin)
        part.tube([s, e], [up, up * 0.85], sleeve_col or self.skin, n=10)
        part.tube([e, h], [fo, fo * 0.8], forearm_col or sleeve_col or self.skin, n=10)
        self.fist(part, h, side, glove_col or self.hand_col)
        return part

    def fist(self, part, wrist, side, col):
        d = (wrist - self.elbow(side)).normalized()
        k = self.b['arm'][1] / 0.048  # hand size follows forearm thickness
        c = wrist + d * 0.06 * k
        part.ellipsoid(c, (0.05 * k, 0.045 * k, 0.07 * k), col)
        part.ellipsoid(c + Vector((0, -0.04 * k, 0.012 * k)), (0.018 * k, 0.022 * k, 0.034 * k), col, u=8, v=5)  # thumb

    def leg(self, side, trouser_col=None, boot_col=None, boot_top=0.12, baggy=1.0, shoe_len=0.24):
        key = self.hero.limb('Leg', side)
        part = self.hero[key]
        hip = Vector((side * self.leg_x, 0, self.hip_z))
        knee, ankle = self.knee(side), Vector((side * self.leg_x, 0, 0.09))
        th, sh = self.b['leg']
        tc = trouser_col or self.skin
        part.tube([hip + Vector((0, 0, 0.06)), knee], [th * baggy, th * 0.8 * baggy], tc, n=10)
        part.tube([knee, ankle], [sh * baggy, sh * 0.75], tc, n=10)
        bc = boot_col or self.shoe_col
        part.loft([(side * self.leg_x, -0.02, 0.0, 0.065, shoe_len / 2), (side * self.leg_x, -0.02, 0.07, 0.065, shoe_len / 2),
                   (side * self.leg_x, 0.0, boot_top, sh * 1.05, sh * 1.05)], bc, n=12)
        return part

    def base(self):
        """Torso, both arms and legs in skin colour: a quick mannequin to dress."""
        self.torso()
        for side in (1, -1):
            self.arm(side)
            self.leg(side)
