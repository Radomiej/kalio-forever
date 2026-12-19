import bpy
def box(name, size, loc, color):
    bpy.ops.mesh.primitive_cube_add(size=1, location=loc)
    o = bpy.context.active_object; o.name = name; o.scale = size
    m = bpy.data.materials.new(name + 'Mat'); m.use_nodes = True
    m.node_tree.nodes['Principled BSDF'].inputs['Base Color'].default_value = (*color, 1)
    o.data.materials.append(m)
wood = (0.45, 0.25, 0.1)
box('Seat', (1, 1, 0.1), (0, 0, 0.5), wood)
for i, (x, y) in enumerate([(-.45, -.45), (.45, -.45), (-.45, .45), (.45, .45)]):
    box(f'Leg{i}', (0.08, 0.08, 0.5), (x, y, 0.25), wood)
box('Back', (1, 0.08, 0.8), (0, 0.46, 0.95), wood)
