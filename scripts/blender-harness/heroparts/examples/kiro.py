"""Kiro assembled from heroparts: a muscular striker with spiky hair and a one-sleeved open coat."""
from mathutils import Vector

from heroparts import Hero, Humanoid, belt, bell_sleeve, collar, skirt, spikes

BLUE, DBLUE, GOLD, CYAN = (0.10, 0.22, 0.75), (0.08, 0.10, 0.35), (0.92, 0.70, 0.25), (0.30, 0.95, 1.0)
WHITE, CHARCOAL, LEATHER, MAGENTA = (0.93, 0.93, 0.95), (0.16, 0.16, 0.19), (0.40, 0.24, 0.13), (0.90, 0.20, 0.65)
SKIN, GLOVE = (0.55, 0.36, 0.24), (0.12, 0.12, 0.14)

hero = Hero('Kiro', {'body': (0, 0, 1.03), 'leftArm': (-0.31, 0, 1.6), 'rightArm': (0.31, 0, 1.6),
                     'leftLeg': (-0.155, 0, 1.03), 'rightLeg': (0.155, 0, 1.03)})
h = Humanoid(hero, 2.166, build='muscular', skin=SKIN, hair_top=0.22, hand_col=GLOVE, shoe_col=WHITE)
body = hero['body']
h.torso(col=WHITE, waist_col=CHARCOAL)
for side in (1, -1):
    # +X arm wears the coat sleeve; the -X arm is bare with a glowing crystal bracer
    h.arm(side, sleeve_col=BLUE if side > 0 else None, glove_col=GLOVE)
    h.leg(side, trouser_col=CHARCOAL, boot_col=WHITE, boot_top=0.14, baggy=1.5, shoe_len=0.34)
arm_x = hero[hero.limb('Arm', 1)]
bell_sleeve(arm_x, Vector((h.sh_x, 0, h.sh_z)), h.elbow(1), 0.09, 0.12, BLUE, inner_col=GOLD)
arm_bare = hero[hero.limb('Arm', -1)]
el, hd = h.elbow(-1), h.hand(-1)
arm_bare.cone(el.lerp(hd, 0.35), el.lerp(hd, 0.85), 0.06, 0.055, CYAN, n=8)
for t in (0.35, 0.85):
    arm_bare.torus(el.lerp(hd, t), hd - el, 0.06, 0.012, GOLD, n=12, m=4)
# coat: blue shell over the torso, open front over the white vest, long tails split at the sides
body.loft([(0, 0.02, 1.15, 0.19, 0.13), (0, 0.02, 1.4, 0.21, 0.14), (0, 0.02, h.sh_z, 0.22, 0.12)], BLUE, n=16, cap=False)
skirt(body, 1.12, 0.30, (0.2, 0.14), (0.36, 0.32), BLUE, inner_col=DBLUE, opening_deg=60, back_y=0.08)
collar(body, h.sh_z - 0.02, 0.11, 0.12, WHITE, inner_col=GOLD, opening_deg=20)
belt(body, 1.12, (0.2, 0.14), 0.06, LEATHER, buckle_col=GOLD)
# chest strap from the +X shoulder to the -X hip
body.tube([(0.2, -0.13, h.sh_z - 0.02), (0.0, -0.17, 1.38), (-0.19, -0.14, 1.16)], 0.025, LEATHER, n=6)
body.ellipsoid((0.0, -0.19, 1.38), (0.035, 0.015, 0.035), GOLD, u=8, v=4)
# head, face and spiky hair
head = h.head(jaw=0.72)
for side in (1, -1):
    head.eye(side * 0.38, 0.0, 0.19, (0.25, 0.5, 0.95))
    head.brow(side * 0.38, 0.22, 0.26, 0.05, DBLUE, angle=-4)
    head.ear(side, SKIN)
    dev = head.at(side * 1.0, -0.05, -0.01) + Vector((side * 0.02, 0.03, 0))
    body.torus(dev, (side, 0, 0), 0.035, 0.01, GOLD, n=12, m=4)
    body.ellipsoid(dev, (0.008, 0.028, 0.028), CYAN, u=8, v=4)
head.nose(-0.22, 0.12, SKIN)
head.mouth(-0.52, 0.18, style='closed')
spikes(body, head, BLUE, count=12, length=0.3, tip_col=MAGENTA, back=0.5, spread=1.0)
hero.build()
