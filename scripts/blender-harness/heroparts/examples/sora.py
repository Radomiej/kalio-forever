"""Sora assembled from heroparts: a slim woman in an open flared coat with a braid and a monocle scope."""
from mathutils import Vector

from heroparts import Hero, Humanoid, braid, collar, fringe, hair_cap, skirt, belt, bell_sleeve

GREEN, LIME, GOLD = (0.13, 0.27, 0.22), (0.62, 0.85, 0.18), (0.92, 0.70, 0.25)
CREAM, BROWN, HAIR = (0.93, 0.88, 0.80), (0.30, 0.18, 0.12), (0.95, 0.78, 0.40)
SKIN = (0.96, 0.80, 0.68)

hero = Hero('Sora', {'body': (0, 0, 0.63), 'leftArm': (-0.288, 0, 1.264), 'rightArm': (0.288, 0, 1.264),
                     'leftLeg': (-0.116, 0, 0.63), 'rightLeg': (0.116, 0, 0.63)})
h = Humanoid(hero, 2.10, build='slim', skin=SKIN, head_scale=0.9, hand_col=BROWN, shoe_col=BROWN)
body = hero['body']
h.torso(col=CREAM, waist_col=CREAM)
for side in (1, -1):
    h.arm(side, sleeve_col=GREEN, glove_col=BROWN, forearm_col=GREEN)
    h.leg(side, trouser_col=CREAM, boot_col=BROWN, boot_top=0.5)
    bell_sleeve(hero[hero.limb('Arm', side)], h.elbow(side), h.hand(side), 0.06, 0.075, GREEN, inner_col=GOLD)
# coat: fitted torso shell, open flared skirt with lime lining, upturned collar
body.loft([(0, 0, 1.0, 0.15, 0.11), (0, 0, 1.15, 0.165, 0.115), (0, 0, h.sh_z, 0.17, 0.1)], GREEN, n=16, cap=False)
skirt(body, 1.02, 0.18, (0.17, 0.13), (0.58, 0.40), GREEN, inner_col=LIME, opening_deg=45, back_y=0.05, jag=0.0)
collar(body, h.sh_z - 0.02, 0.12, 0.14, GREEN, inner_col=LIME)
belt(body, 1.0, (0.155, 0.115), 0.05, BROWN, buckle_col=GOLD)
body.box((-0.17, -0.05, 0.92), (0.08, 0.05, 0.1), BROWN)  # hip pouch (-X)
# head and face
head = h.head(jaw=0.7)
for side in (1, -1):
    head.eye(side * 0.4, 0.0, 0.2, (0.2, 0.6, 0.3))
    head.brow(side * 0.4, 0.22, 0.22, 0.035, (0.5, 0.33, 0.2), angle=6)
    head.ear(side, SKIN)
    body.ellipsoid(head.at(side * 1.0, -0.35, -0.01) + Vector((side * 0.01, 0.02, -0.03)), (0.012, 0.012, 0.04), GOLD, u=6, v=4)
head.nose(-0.22, 0.1, SKIN)
head.mouth(-0.5, 0.16, style='smile')
# monocle scope on the +X eye
eye = head.at(0.4, 0.0, 0.03)
r = 0.13 * 2 * head.r.x
body.torus(eye, (0, -1, 0), r, r * 0.25, GOLD, n=16, m=6)
body.ellipsoid(eye, (r * 0.9, 0.01, r * 0.9), LIME, u=12, v=6)
# hair: cap, swept fringe, side volume and the braid over the -X shoulder
hair_cap(body, head, HAIR, front_v=0.45, thickness=0.04)
fringe(body, head, HAIR, count=6, length=0.12, sweep=0.5)
body.ellipsoid(h.head_c + Vector((-0.11, 0.03, 0.0)), (0.07, 0.1, 0.13), HAIR)
braid(body, h.head_c + Vector((-0.14, 0.02, -0.05)), Vector((-0.24, -0.06, 0.82)), 0.1, HAIR, lobes=8, band_col=GOLD)
hero.build()
