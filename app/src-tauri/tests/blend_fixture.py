# Builds the synthetic Blender file of the test blender_converts_a_synthetic_file (src/blend.rs):
# blender --background --factory-startup --python blend_fixture.py -- <folder>
# writes <folder>/model/figure.blend and <folder>/outside.png. A driver and a registered text would write
# <folder>/ran.txt if scripts in the file ran.
import os
import sys

import bpy

folder = sys.argv[sys.argv.index("--") + 1]
model = os.path.join(folder, "model")
bpy.ops.wm.read_factory_settings(use_empty=True)
scene = bpy.context.scene


def link(name, data):
    o = bpy.data.objects.new(name, data)
    scene.collection.objects.link(o)
    return o


rig = link("Rig", bpy.data.armatures.new("Rig"))
bpy.context.view_layer.objects.active = rig
bpy.ops.object.mode_set(mode="EDIT")
root = rig.data.edit_bones.new("Root")
root.head, root.tail = (0, 0, 0), (0, 0, 1)
head = rig.data.edit_bones.new("Head")
head.head, head.tail, head.parent = (0, 0, 1), (0, 0, 2), root
bpy.ops.object.mode_set(mode="OBJECT")

# A row of five squares, one per material, that follows the head and has one expression.
NAMES = ["Noise", "Inside", "Packed", "Outside", "Script"]
verts = [(x, 0, z) for x in range(len(NAMES) + 1) for z in (1, 2)]
mesh = bpy.data.meshes.new("Body")
mesh.from_pydata(verts, [], [(2 * i, 2 * i + 2, 2 * i + 3, 2 * i + 1) for i in range(len(NAMES))])
uv = mesh.uv_layers.new(name="UVMap").data
for i in range(len(NAMES)):
    for k, at in enumerate([(0, 0), (1, 0), (1, 1), (0, 1)]):
        uv[4 * i + k].uv = at
body = link("Body", mesh)
body.parent = rig
body.modifiers.new("Armature", "ARMATURE").object = rig
body.vertex_groups.new(name="Head").add(range(len(verts)), 1, "REPLACE")
body.shape_key_add(name="Basis")
body.shape_key_add(name="jawOpen").data[0].co.z -= 0.2


def picture(name, path):
    image = bpy.data.images.new(name, 16, 16)
    image.generated_color = (0.2, 0.4, 0.8, 1)
    image.filepath_raw, image.file_format = path, "PNG"
    image.save()
    bpy.data.images.remove(image)
    return bpy.data.images.load(path)


os.makedirs(os.path.join(model, "textures"), exist_ok=True)
images = {
    "Inside": picture("inside", os.path.join(model, "textures", "inside.png")),
    "Packed": picture("packed", os.path.join(folder, "packed.png")),
    "Outside": picture("outside", os.path.join(folder, "outside.png")),
}
images["Packed"].pack()

for i, name in enumerate(NAMES):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    mesh.materials.append(mat)
    mesh.polygons[i].material_index = i
    tree = mat.node_tree
    colour = next(n for n in tree.nodes if n.type == "BSDF_PRINCIPLED").inputs["Base Color"]
    if name in images:
        node = tree.nodes.new("ShaderNodeTexImage")
        node.image = images[name]
    elif name == "Noise":
        node = tree.nodes.new("ShaderNodeTexNoise")
    else:
        node = tree.nodes.new("ShaderNodeScript")
        node.script = bpy.data.texts.new("shader.osl")
        node.script.write("shader paint(output color Colour = 0) { Colour = color(u, v, 1); }")
        import cycles.osl

        cycles.osl.update_script_node(node, lambda *_: None)
        assert node.outputs, "the OSL script was not compiled"
    tree.links.new(node.outputs["Color"] if "Color" in node.outputs else node.outputs[0], colour)

scene.render.engine = "CYCLES"
scene.cycles.shading_system = True

write = "open(%r, 'w').close()" % os.path.join(folder, "ran.txt")
text = bpy.data.texts.new("startup.py")
text.write(write)
text.use_module = True
driver = body.driver_add("location", 0).driver
driver.type = "SCRIPTED"
driver.expression = "[0, __import__('builtins').%s][0]" % write

bpy.ops.wm.save_as_mainfile(filepath=os.path.join(model, "figure.blend"), relative_remap=False)
