# Talkerbox: converts a .blend file into binary glTF (GLB). Talkerbox runs it with Blender in the background, scripts in
# the file switched off: blender --background --factory-startup --disable-autoexec --python-exit-code 2 --python <this> -- <in> <out> <bake|plain>
# It prints TB_* lines that Talkerbox reads; any failure exits with code 2. The scene is changed in memory only (hidden
# parts, hair, modifiers, materials, image sizes); the .blend file is never saved.
import os
import re
import sys
import time

import bpy
import mathutils
import numpy

# Meshes hidden in Blender are exported too (as parts that can be switched on) while the model stays below this many
# triangles (the importer takes 1,000,000), so that hidden high-poly sculpts cannot make a file too large.
MAX_TRIANGLES_WITH_HIDDEN = 500_000
# Graphics memory of all used images together (4 bytes per pixel and mipmaps); above it the largest are halved. The
# importer takes 1 GiB; the exporter writes an image twice when its alpha is used by itself.
MAX_IMAGE_BYTES = 768 * 1024 * 1024
# Above this many pixels in all, images without alpha are written as JPEG (a 4096 px PNG alone takes 10 to 30 MB).
MAX_PNG_PIXELS = 32 * 1024 * 1024
JPEG_QUALITY = 88
# Hair strands become flat ribbons with at most this many triangles in all; fewer strands are drawn wider.
MAX_HAIR_TRIANGLES = 150_000
# Vertices times expressions kept of all meshes together (16 bytes of graphics memory each).
MAX_MORPH_OFFSETS = 6_000_000
# Seconds for shape keys and for baking; what is left after that is exported in the simpler way.
SHAPE_SECONDS = 60
BAKE_SECONDS = 150
MAX_BAKE_SIDE = 2048
# Objects the exporter writes as a mesh.
SOLID = {"MESH", "CURVE", "SURFACE", "FONT", "META"}
# Shaders one can see through.
CLEAR = {"BSDF_GLASS", "BSDF_REFRACTION", "BSDF_TRANSPARENT"}
# Gloss layers: no colour of their own.
GLOSS = {"BSDF_GLOSSY", "BSDF_ANISOTROPIC"}


def say(tag, name):
    print("TB_%s %s" % (tag, " ".join(str(name).split())), flush=True)


def coords(data, name="co"):
    """The vectors of a vertex, key or attribute collection as an (n, 3) array."""
    out = numpy.empty(3 * len(data), dtype=numpy.float32)
    data.foreach_get(name, out)
    return out.reshape(-1, 3)


# ---------- files ----------


def inside(path, folder):
    """Whether a path lies below the folder. Compared as text first, so that a path elsewhere (a network share, say) is
    never touched; then with links resolved."""
    path, folder = (os.path.normcase(os.path.normpath(p)) for p in (path, folder))
    top = folder.rstrip("\\/") + os.sep
    if not path.startswith(top):
        return False
    real, root = os.path.realpath(path), os.path.realpath(folder)
    return os.path.normcase(real).startswith(os.path.normcase(root).rstrip("\\/") + os.sep)


def keep_inside(folder):
    """Points every file the .blend refers to outside its own folder (network paths too) at that folder, where a file of
    the same name is taken instead; returns the names of the images moved. Packed files stay. Libraries are read while
    Blender opens the file, before this can run."""
    moved = set()

    def visit(owner, path, _=None):
        if isinstance(owner, bpy.types.Library) or not path or path.startswith("<"):
            return None
        if inside(bpy.path.abspath(path, library=owner.library), folder):
            return None
        if isinstance(owner, bpy.types.Image):
            moved.add(owner.name)
        return os.path.join(folder, re.split(r"[\\/]", path.rstrip("\\/"))[-1] or "tb_none")

    if hasattr(bpy.data, "file_path_foreach"):
        bpy.data.file_path_foreach(visit)
    else:
        # shortcut: older Blenders have no visitor; the rarer paths (mesh cache, IES and simulation files) stay as they are.
        for kind in ("images", "movieclips", "sounds", "fonts", "volumes", "cache_files"):
            for x in getattr(bpy.data, kind, ()):
                path = None if getattr(x, "packed_file", None) else visit(x, x.filepath)
                if path:
                    x.filepath = path
    # Import nodes read files by a path the node tree may compute.
    for tree in bpy.data.node_groups:
        for n in [n for n in tree.nodes if n.bl_idname.startswith("GeometryNodeImport")]:
            tree.nodes.remove(n)
    return moved


def missing(image):
    return image.source == "FILE" and not image.packed_file and not os.path.isfile(bpy.path.abspath(image.filepath, library=image.library))


# ---------- objects ----------


def rig_of(o):
    """The armature that deforms or carries the object, or None."""
    for m in o.modifiers:
        if m.type == "ARMATURE" and m.object:
            return m.object
    return o.parent if o.parent and o.parent.type == "ARMATURE" else None


def open_collections(view_layer):
    """Shows every collection. One change at a time: excluding or including one rebuilds the list."""

    def closed(lc):
        for c in lc.children:
            if c.exclude or c.hide_viewport or c.collection.hide_viewport:
                return c
            hit = closed(c)
            if hit:
                return hit
        return None

    for _ in range(10_000):
        c = closed(view_layer.layer_collection)
        if not c:
            return
        c.exclude = False
        c.hide_viewport = False
        c.collection.hide_viewport = False


def show(o, on):
    if o.animation_data:
        o.driver_remove("hide_viewport")
    o.hide_viewport = not on
    if on:
        o.hide_set(False)


def corners(o):
    """The corners of the object's bounds in the scene."""
    return [tuple(sum(o.matrix_world[r][c] * p[c] for c in range(3)) + o.matrix_world[r][3] for r in range(3)) for p in o.bound_box]


def follow_bone(o):
    """A part held by a Child Of constraint to a bone (glasses, piercings) becomes a child of that bone: the exporter
    ignores constraints, and the part would stay behind when the bone moves."""
    for c in o.constraints:
        t = c.target if c.type == "CHILD_OF" else None
        if t and t.type == "ARMATURE" and c.subtarget in t.data.bones and not c.mute and c.influence > 0:
            world, bone = o.matrix_world.copy(), c.subtarget
            for x in list(o.constraints):
                o.constraints.remove(x)
            o.parent, o.parent_type, o.parent_bone = t, "BONE", bone
            bpy.context.view_layer.update()
            o.matrix_world = world
            return


def bake_shape(o):
    """Makes the shape keys that are switched on (a body shape, say) part of the mesh: the model would otherwise start
    in its base shape, with eyes and teeth in the wrong place. The other keys stay as expressions."""
    keys = getattr(o.data, "shape_keys", None)
    if not keys or not keys.use_relative or not any(k.value and not k.mute for k in keys.key_blocks[1:]):
        return
    mix = o.shape_key_add(name="tb_mix", from_mix=True)
    shift = coords(mix.data) - coords(keys.key_blocks[0].data)
    o.shape_key_remove(mix)
    if keys.animation_data:
        keys.animation_data_clear()  # drivers would switch them on again
    for k in keys.key_blocks:
        k.data.foreach_set("co", (coords(k.data) + shift).ravel())
        k.value = 0
    o.data.update()


def choose_objects():
    """Shows what is exported and hides the rest; returns the exported objects and the names of the shown ones. Meshes that Blender does not show
    (hidden, not rendered, in a hidden or excluded collection) are marked `tb_hidden`: Talkerbox starts with them off."""
    view_layer, scene = bpy.context.view_layer, bpy.context.scene
    seen = {o.name for o in view_layer.objects if o.visible_get() and not o.hide_render}
    # Blender draws the hair of an emitter but not its mesh when "Show Emitter" is off.
    visible = {o.name for o in view_layer.objects if o.visible_get() and (o.show_instancer_for_viewport or not len(o.particle_systems))}
    shown = {n for n in visible if not scene.objects[n].hide_render}
    if not any(scene.objects[n].type in SOLID for n in shown):
        shown = visible
    open_collections(view_layer)
    objects = list(view_layer.objects)
    shapes = {b.custom_shape for o in objects if o.type == "ARMATURE" and o.pose for b in o.pose.bones if b.custom_shape}
    rigged = any(o.type in SOLID and rig_of(o) for o in objects)

    def flat(o):
        return min(o.dimensions) <= 1e-4 * max(o.dimensions)

    def wanted(o):
        if o.type not in SOLID:
            return o.name in shown or o.type == "CURVES"
        # Bone shapes; the ground or a backdrop: a flat mesh that belongs to no skeleton.
        if o in shapes or (rigged and not rig_of(o) and not o.constraints and flat(o)):
            return False
        # A hidden mesh without a skeleton and a material, or drawn as wire or bounds, is a helper.
        return o.name in shown or (bool(rig_of(o) or any(s.material for s in o.material_slots)) and o.display_type in {"SOLID", "TEXTURED"})

    keep = [o for o in objects if wanted(o)]
    for o in objects:
        show(o, o in keep)
    graph = bpy.context.evaluated_depsgraph_get()

    def triangles(o):
        d = o.evaluated_get(graph).data
        return max(0, len(d.loops) - 2 * len(d.polygons)) if o.type == "MESH" else 0

    total = sum(triangles(o) for o in keep if o.name in shown)
    for o in sorted((o for o in keep if o.name not in shown), key=triangles):
        total += triangles(o)
        if total > MAX_TRIANGLES_WITH_HIDDEN:
            show(o, False)
            keep.remove(o)
        else:
            o["tb_hidden"] = 1
    # Shown meshes beside the figure that belong to no skeleton (a sign, a second object) start switched off.
    figure = [p for o in keep if o.type in SOLID and o.name in shown and rig_of(o) for p in corners(o)]
    if figure:
        for o in keep:
            if o.type in SOLID and not rig_of(o) and not o.constraints:
                at = [sum(p[k] for p in corners(o)) / 8 for k in range(3)]
                if any(not min(p[k] for p in figure) <= at[k] <= max(p[k] for p in figure) for k in range(3)):
                    o["tb_hidden"] = 1
    # A skeleton is often hidden; its meshes need it.
    for r in {rig_of(o) for o in keep} - {None}:
        if r.name in view_layer.objects:
            show(r, True)
    for o in keep:
        bake_shape(o)
        if o.type in SOLID and not any(m.type == "ARMATURE" and m.object for m in o.modifiers):
            follow_bone(o)
    return keep, seen


# ---------- skeleton ----------


def follow_aims(rig):
    """The exporter ignores bone constraints. A bone that starts where a sibling starts and aims along it (the bend half
    of an upper arm beside its twist half) becomes the sibling's child, and a loose bone pinned to one of the body
    becomes its child: the skin would otherwise tear when the arm moves."""
    pairs, bones = {}, rig.pose.bones
    depth = {b.name: len(b.parent_recursive) for b in bones}
    for b in bones:
        for c in b.constraints:
            if c.mute or c.influence < 0.99 or getattr(c, "target", None) != rig or c.subtarget not in bones or not b.bone.use_deform:
                continue
            t = bones[c.subtarget]
            if c.type in {"IK", "DAMPED_TRACK", "TRACK_TO", "LOCKED_TRACK", "STRETCH_TO"}:
                t = t.parent
                if not t or t == b or t.parent != b.parent:
                    continue
            elif c.type not in {"COPY_LOCATION", "COPY_TRANSFORMS", "CHILD_OF"} or depth[b.name] > 1 or depth[t.name] <= depth[b.name] or b in t.parent_recursive:
                continue
            if (t.bone.head_local - b.bone.head_local).length < 0.05 * b.bone.length and pairs.get(t.name) != b.name:
                pairs[b.name] = t.name
    if not pairs:
        return
    bpy.context.view_layer.objects.active = rig
    bpy.ops.object.mode_set(mode="EDIT")
    for name, to in pairs.items():
        b = rig.data.edit_bones[name]
        b.use_connect = False
        b.parent = rig.data.edit_bones[to]
    bpy.ops.object.mode_set(mode="OBJECT")


def head_of(rig):
    """The head bone by its name (the one nearest the root), or None."""
    hits = [b for b in rig.data.bones if re.search(r"(^|[^a-z])head([^a-z]|$)|^頭$", b.name.lower())]
    return min(hits, key=lambda b: (not b.use_deform, len(b.parent_recursive)), default=None)


# ---------- hair ----------


def particle_strands(o, e, ps, count, points):
    """`count` hairs of a particle system, evenly picked, as (hairs, points, 3) in the scene, and their emitter UV."""
    n, c = len(ps.particles), len(ps.child_particles)
    first, total = (n, c) if c else (0, n)
    steps = 2 ** ps.settings.display_step
    at = [round(k * steps / (points - 1)) for k in range(points)]
    pick = [first + int(k * total / count) for k in range(count)]
    co = numpy.array([[ps.co_hair(e, particle_no=k, step=x) for x in at] for k in pick], dtype=numpy.float32)
    uv = numpy.zeros((count, 2), dtype=numpy.float32)
    m = next((m for m in e.modifiers if m.type == "PARTICLE_SYSTEM" and m.particle_system == ps), None)
    if m and len(o.data.uv_layers):
        kids = [ps.particles[(k - n) * n // max(c, 1)] if k >= n else ps.particles[k] for k in pick]
        uv = numpy.array([ps.uv_on_emitter(m, particle=kids[i], particle_no=k, uv_no=0)[:2] for i, k in enumerate(pick)], dtype=numpy.float32)
    return co, uv


def curve_strands(e, count, points):
    """The same for a hair curves object."""
    curves = e.data
    co = coords(curves.attributes["position"].data, "vector")
    w = numpy.array(e.matrix_world)
    co = co @ w[:3, :3].T + w[:3, 3]
    ends = [(c.first_point_index, c.points_length) for c in curves.curves]
    out = []
    for k in range(count):
        a, n = ends[int(k * len(ends) / count)]
        x = numpy.linspace(0, n - 1, points)
        i = numpy.minimum(x.astype(int), max(n - 2, 0))
        f = (x - i)[:, None]
        out.append(co[a + i] * (1 - f) + co[a + numpy.minimum(i + 1, n - 1)] * f)
    return numpy.array(out, dtype=numpy.float32), numpy.zeros((count, 2), dtype=numpy.float32)


def hair_colour(mat):
    """The plain colour of a hair material."""
    out = mat and mat.node_tree and output_of(mat.node_tree)
    if out:
        for n, _, st in walk(out[0].inputs["Surface"], out[1], ("Factor", "Fac", "Normal")):
            if n.type == "BSDF_HAIR_PRINCIPLED" and getattr(n, "parametrization", "") == "MELANIN":
                # The melanin model of the hair shader (Chiang et al. 2016) at its default roughness.
                q = -numpy.log(max(1 - number(n.inputs["Melanin"], st, 0.8), 1e-4))
                red = number(n.inputs["Melanin Redness"], st, 1)
                sigma = q * ((1 - red) * numpy.array((0.506, 0.841, 1.653)) + red * numpy.array((0.343, 0.733, 1.924)))
                return tuple(numpy.exp(-numpy.sqrt(sigma) * 5.9))
            c = n.type.startswith("BSDF_") and constant(n.inputs.get("Base Color") or n.inputs.get("Color") or n.inputs[0], st)
            if hasattr(c, "__len__") and len(c) >= 3:
                return tuple(c)[:3]
    return tuple(mat.diffuse_color)[:3] if mat else (0.1, 0.06, 0.04)


def hair_material(mat):
    """A plain material for ribbons: the hair's colour image looked up at the root (returned as True), or its colour,
    darker towards the root and a little different per strand."""
    name = mat.name if mat else "Hair"
    out = mat and mat.node_tree and output_of(mat.node_tree)
    image = out and out[0].inputs["Surface"].is_linked and find_colour(out[0].inputs["Surface"], out[1])
    new = bpy.data.materials.new(name + " strands")
    new.use_nodes = True
    tree = new.node_tree
    bsdf = next(n for n in tree.nodes if n.type == "BSDF_PRINCIPLED")
    bsdf.inputs["Roughness"].default_value = 0.6
    shine = bsdf.inputs.get("Specular IOR Level") or bsdf.inputs.get("Specular")
    shine.default_value = 0.2  # flat ribbons catch far more light than thin hairs
    tex = tree.nodes.new("ShaderNodeTexImage")
    if image:
        tex.image = image[0].image
    else:
        side = 64
        shade = numpy.linspace(0.65, 1.1, side)[:, None] * numpy.random.default_rng(1).uniform(0.7, 1.3, side)[None]
        px = numpy.ones((side, side, 4), dtype=numpy.float32)
        px[..., :3] = to_srgb(shade[..., None] * numpy.maximum(hair_colour(mat), 0.012))
        tex.image = new_image(name + " strands", px)
    tree.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    return new, bool(image)


def ribbons(name, parts, floor):
    """A mesh of flat ribbons that face away from the middle of the hair. parts: (strands, emitter uv, root width, tip
    width, material)."""
    verts, faces, uvs, index, mats = [], [], [], [], []
    rng = numpy.random.default_rng(1)
    base = 0
    middle = numpy.concatenate([p[0][:, 0] for p in parts]).mean(axis=0)
    for slot, (co, uv, root, tip, mat) in enumerate(parts):
        n, m, _ = co.shape
        along = numpy.gradient(co, axis=1)
        out = co - middle
        across = numpy.cross(along, out)
        # Turned a little around the strand, so that ribbons do not all vanish at the same angle.
        unit = lambda v: v / numpy.maximum(numpy.linalg.norm(v, axis=-1, keepdims=True), 1e-9)
        across = unit(across)
        turn = rng.uniform(-0.6, 0.6, (n, 1, 1))
        across = unit(across * numpy.cos(turn) + unit(numpy.cross(across, along)) * numpy.sin(turn))
        width = numpy.maximum(numpy.linspace(root, tip, m), floor)
        width[-1] *= 0.3
        half = across * width[None, :, None] / 2
        verts.append(numpy.stack([co - half, co + half], axis=2).reshape(-1, 3))
        i = (base + (numpy.arange(n)[:, None] * m + numpy.arange(m - 1)[None]) * 2).reshape(-1)
        faces.append(numpy.stack([i, i + 1, i + 3, i + 2], axis=1))
        base += 2 * n * m
        tex, textured = mat
        u = numpy.repeat(uv, 2 * m, axis=0) if textured else None
        if u is None:
            v = numpy.broadcast_to(numpy.linspace(0.01, 0.99, m)[None, :, None], (n, m, 2))
            u = numpy.stack([numpy.broadcast_to(rng.uniform(0, 1, (n, 1, 1)), (n, m, 2)), v], axis=-1).reshape(-1, 2)
        uvs.append(u)
        index.append(numpy.full(len(i), slot))
        mats.append(tex)
    verts, faces = numpy.concatenate(verts), numpy.concatenate(faces)
    mesh = bpy.data.meshes.new(name)
    mesh.from_pydata(verts.tolist(), [], faces.tolist())
    mesh.uv_layers.new(name="UVMap").data.foreach_set("uv", numpy.concatenate(uvs)[faces.ravel()].astype(numpy.float32).ravel())
    for m in mats:
        mesh.materials.append(m)
    mesh.polygons.foreach_set("material_index", numpy.concatenate(index).astype(numpy.int32))
    mesh.polygons.foreach_set("use_smooth", numpy.ones(len(faces), dtype=bool))
    mesh.update()
    return mesh


def bind_hair(hair, o, parts, rigs):
    """Fixes every strand to the skeleton like the skin at its root, or to the bone that holds its emitter, or to the head."""
    skin = getattr(o.data, "surface", None) or o
    rig = rig_of(skin) or (rigs[0] if rigs else None)
    if not rig:
        return
    m = hair.modifiers.new("Armature", "ARMATURE")
    m.object = rig
    hair.parent = rig
    hair.matrix_parent_inverse = rig.matrix_world.inverted()
    groups = [g.name for g in skin.vertex_groups]
    if skin.type == "MESH" and any(x.type == "ARMATURE" for x in skin.modifiers) and any(v.groups for v in skin.data.vertices):
        tree = mathutils.kdtree.KDTree(len(skin.data.vertices))
        for v in skin.data.vertices:
            tree.insert(skin.matrix_world @ v.co, v.index)
        tree.balance()
        base, sets = 0, {}
        for co, *_ in parts:
            size = 2 * co.shape[1]
            for root in co[:, 0]:
                sets.setdefault(tree.find(root)[1], []).extend(range(base, base + size))
                base += size
        for v, ids in sets.items():
            for g in skin.data.vertices[v].groups:
                if g.weight > 0 and groups[g.group] in rig.data.bones:
                    name = groups[g.group]
                    (hair.vertex_groups.get(name) or hair.vertex_groups.new(name=name)).add(ids, g.weight, "REPLACE")
        return
    head = head_of(rig)
    bone = skin.parent_bone if skin.parent_type == "BONE" else head.name if head else rig.data.bones[0].name
    hair.vertex_groups.new(name=bone).add(range(len(hair.data.vertices)), 1, "REPLACE")


def make_hair(objects, seen, rigs):
    """Hair particles and hair curves as ribbon meshes: the exporter writes neither. Returns the new objects."""
    for r in rigs:  # the skeleton's rest pose is what the skin is bound in
        r.data.pose_position = "REST"
    bpy.context.view_layer.update()
    graph = bpy.context.evaluated_depsgraph_get()
    systems = []  # emitter, evaluated, particle system or None, hairs, width at root and tip, material
    for o in objects:
        e = o.evaluated_get(graph)
        for ps in e.particle_systems if o.type == "MESH" else ():
            s = ps.settings
            n = len(ps.child_particles) or len(ps.particles)
            m = next((m for m in e.modifiers if m.type == "PARTICLE_SYSTEM" and m.particle_system == ps), None)
            if s.type == "HAIR" and s.render_type == "PATH" and n and m and m.show_viewport:
                slot = min(s.material, len(o.material_slots)) - 1
                mat = o.material_slots[slot].material if slot >= 0 else None
                systems.append((o, e, ps, n, 2 * s.root_radius * s.radius_scale, 2 * s.tip_radius * s.radius_scale, mat))
        if o.type == "CURVES" and e.type == "CURVES" and len(e.data.curves):
            r = e.data.attributes.get("radius")
            w = 2 * float(numpy.mean([x.value for x in r.data[:1000]])) if r and len(r.data) else 0.0004
            systems.append((o, e, None, len(e.data.curves), w, w * 0.6, next((x.material for x in o.material_slots if x.material), None)))
    total = sum(x[3] for x in systems)
    # A share of the triangles by the number of hairs, but enough for a sparse system (brows).
    shares = [max(x[3] / total, 0.4 / len(systems) / 2) for x in systems]
    done, mats, by_object = [], {}, {}
    size = max((max(o.dimensions) for o in objects if o.type in SOLID and rig_of(o)), default=1.7)
    for (o, e, ps, n, root, tip, mat), share in zip(systems, shares):
        try:
            probe = (particle_strands(o, e, ps, min(n, 50), 5) if ps else curve_strands(e, min(n, 50), 5))[0]
            length = float(numpy.linalg.norm(numpy.diff(probe, axis=1), axis=2).sum(axis=1).mean())
            points = 3 if length < 0.015 * size else 6
            count = max(1, min(n, int(MAX_HAIR_TRIANGLES * share / sum(shares) / (2 * points - 2))))
            co, uv = particle_strands(o, e, ps, count, points) if ps else curve_strands(e, count, points)
            wide = min(6, (n / count) ** 0.8)
            key = mat.name if mat else ""
            mats[key] = mats.get(key) or hair_material(mat)
            by_object.setdefault(o.name, (o, []))[1].append((co, uv, root * wide, tip * wide, mats[key]))
            say("HAIR", "%s: %d hairs -> %d strands, %d triangles" % (o.name, n, count, count * (2 * points - 2)))
        except Exception as x:
            say("NOTICE", "The hair of %s could not be converted." % o.name)
            say("NOTE", "%s: %s" % (o.name, x))
    for o, parts in by_object.values():
        hair = bpy.data.objects.new(o.name + " hair", ribbons(o.name + " hair", parts, size * 0.00015))
        bpy.context.scene.collection.objects.link(hair)
        bind_hair(hair, o, parts, rigs)
        if o.name not in seen:
            hair["tb_hidden"] = 1
        done.append(hair)
    for r in rigs:
        r.data.pose_position = "POSE"
    kept, drawn = sum(len(p[0]) for _, parts in by_object.values() for p in parts), total
    if kept < drawn:
        say("NOTICE", "Hair: %d of %d strands are kept, drawn wider." % (kept, drawn))
    for o in [o for o in objects if o.type == "CURVES"]:
        show(o, False)
        objects.remove(o)
    return done


# ---------- modifiers and shape keys ----------


def head_share(o):
    """Which vertices belong to the head (a mask), or None when that cannot be told."""
    rig = rig_of(o)
    head = rig and head_of(rig)
    if not head:
        return None
    names = {head.name} | {b.name for b in head.children_recursive}
    if o.parent_type == "BONE" and o.parent_bone in names:
        return None
    ids = {g.index for g in o.vertex_groups if g.name in names}
    # Groups without a bone of this armature (left over from another skeleton) say nothing.
    bones = {g.index for g in o.vertex_groups if g.name in rig.data.bones}
    if not any(g.group in bones for v in o.data.vertices for g in v.groups):
        return None

    def on_head(v):
        every = sum(g.weight for g in v.groups if g.group in bones)
        return every < 1e-4 or sum(g.weight for g in v.groups if g.group in ids) > 0.3 * every

    return numpy.array([on_head(v) for v in o.data.vertices])


def apply_modifiers(o, room, until):
    """Applies every modifier but the armature and keeps the shape keys, which the exporter cannot do together: each
    key is evaluated on its own. Keys that do not mainly move the head (body shapes, joint corrections) are dropped: no
    expression uses them. Returns the vertices times keys kept."""
    keys = o.data.shape_keys
    names = []
    if keys and keys.use_relative:
        base, mask = coords(keys.key_blocks[0].data), head_share(o)
        for k in keys.key_blocks[1:]:
            d = numpy.linalg.norm(coords(k.data) - coords(k.relative_key.data), axis=1)
            most = d.max(initial=0)
            if most > 1e-6 and (mask is None or (mask.any() and d[mask].max() >= 0.5 * most)):
                names.append(k.name)
    rest = [m for m in o.modifiers if m.type != "ARMATURE" and m.show_viewport]
    if not rest and (not keys or len(names) == len(keys.key_blocks) - 1):
        return len(names) * len(o.data.vertices)
    skins = [m for m in o.modifiers if m.type == "ARMATURE"]
    on = [m.show_viewport for m in skins]
    for m in skins:
        m.show_viewport = False
    layer = bpy.context.view_layer
    if keys:
        o.show_only_shape_key = True
        o.active_shape_key_index = 0
    layer.update()
    graph = bpy.context.evaluated_depsgraph_get()
    mesh = bpy.data.meshes.new_from_object(o.evaluated_get(graph), preserve_all_data_layers=True, depsgraph=graph)
    count, shapes = len(mesh.vertices), {}

    def corners_of(m):
        """The vertex of every face corner: the same count with other faces is no expression of this mesh."""
        ids = numpy.empty(len(m.loops), dtype=numpy.int32)
        m.loops.foreach_get("vertex_index", ids)
        return ids

    faces = corners_of(mesh)

    def shape(name):
        """The vertices with only this key on, or None when the faces change with it."""
        if name not in shapes:
            o.active_shape_key_index = keys.key_blocks.find(name)
            layer.update()
            m = o.evaluated_get(bpy.context.evaluated_depsgraph_get()).data
            shapes[name] = coords(m.vertices) if len(m.vertices) == count and numpy.array_equal(corners_of(m), faces) else None
        return shapes[name]

    kept, why = [], ""
    zero = coords(mesh.vertices)
    for name in names:
        if (len(kept) + 1) * count > room or time.time() > until:
            why = "%d of %d expressions of %s are left out (too many)." % (len(names) - len(kept), len(names), o.name)
            break
        other = keys.key_blocks[name].relative_key.name
        if shape(name) is None or shape(other) is None:
            kept, why = [], "The expressions of %s are lost: a modifier changes its faces with them." % o.name
            break
        kept.append((name, zero + shape(name) - shape(other)))
        if other != keys.key_blocks[0].name:
            shapes.pop(name)
    if why:
        say("NOTICE", why)
    groups = [g.name for g in o.vertex_groups]
    mats = [s.material if s.link == "OBJECT" else None for s in o.material_slots]
    if keys:
        o.show_only_shape_key = False
    o.data = mesh
    for m in rest:
        o.modifiers.remove(m)
    for m, v in zip(skins, on):
        m.show_viewport = v
    for g in groups if not len(o.vertex_groups) else ():
        o.vertex_groups.new(name=g)
    for s, m in zip(o.material_slots, mats):
        if m:
            s.link, s.material = "DATA", m
    if kept:
        o.shape_key_add(name="Basis", from_mix=False)
        for name, co in kept:
            o.shape_key_add(name=name, from_mix=False).data.foreach_set("co", co.ravel())
    return len(kept) * count


def compact(o):
    """Drops the material slots no face uses (a figure can carry dozens to choose from)."""
    mesh = o.data
    index = numpy.empty(len(mesh.polygons), dtype=numpy.int32)
    mesh.polygons.foreach_get("material_index", index)
    used, new = numpy.unique(numpy.minimum(index, max(len(o.material_slots) - 1, 0)), return_inverse=True)
    if len(used) >= len(o.material_slots):
        return
    mats = [o.material_slots[i].material for i in used]
    for s in o.material_slots:
        s.link = "DATA"
    mesh.materials.clear()
    for m in mats:
        mesh.materials.append(m)
    mesh.polygons.foreach_set("material_index", new.astype(numpy.int32).ravel())
    mesh.update()


def flatten_objects(objects):
    room, until = MAX_MORPH_OFFSETS, time.time() + SHAPE_SECONDS
    # Small meshes first: a face has its keys kept before a dense body.
    for o in sorted((o for o in objects if o.type == "MESH"), key=lambda o: (bool(o.get("tb_hidden")), len(o.data.vertices))):
        try:
            if o.data.users > 1:
                o.data = o.data.copy()
            room -= apply_modifiers(o, room, until)
        except Exception as e:  # the exporter then applies the modifiers and drops the shape keys
            say("NOTE", "%s: %s" % (o.name, e))
            o.show_only_shape_key = False
            for m in o.modifiers:
                m.show_viewport = m.show_viewport or m.type == "ARMATURE"


# ---------- materials ----------
# The glTF exporter wants a Principled BSDF directly at the material output. Behind node groups and shader mixes it picks
# any Principled BSDF it meets (a layer of water drops instead of the skin, say) or writes no surface at all, which glTF
# defines as a rough white metal. Such materials get a plain Principled BSDF with the colour, alpha and normal image
# found in their nodes.


def source(sock, stack=()):
    """What feeds a socket, through reroutes and into and out of groups: (node, its output socket, groups entered), or
    (None, socket, groups) for a constant."""
    for _ in range(1000):
        if not sock.is_linked:
            break
        n, s = sock.links[0].from_node, sock.links[0].from_socket
        if n.type == "REROUTE":
            sock = n.inputs[0]
        elif n.type == "GROUP_INPUT" and stack:
            sock, stack = stack[-1].inputs[list(n.outputs).index(s)], stack[:-1]
        elif n.type == "GROUP" and n.node_tree:
            out = next((x for x in n.node_tree.nodes if x.type == "GROUP_OUTPUT" and x.is_active_output), None)
            if not out:
                break
            sock, stack = out.inputs[list(n.outputs).index(s)], stack + (n,)
        else:
            return n, s, stack
    return None, sock, stack


def spot(n, stack):
    """A node and the way into its group: a group used twice has other inputs each time."""
    return (n.as_pointer(),) + tuple(g.as_pointer() for g in stack)


def fixed(sock, stack):
    """The value of a socket that nothing computes, or None."""
    n, s, _ = source(sock, stack)
    return s.default_value if n is None and s.type == "VALUE" else None


def branches(n, stack):
    """The linked inputs of a node; of a mix with a fixed factor of 0 or 1 only the one that shows."""
    if n.type == "MIX_SHADER" or (n.type in {"MIX", "MIX_RGB"} and n.blend_type == "MIX"):
        inputs = [i for i in n.inputs if i.enabled]
        factor = fixed(inputs[0], stack)
        if factor in (0, 1) and len(inputs) == 3:
            return [i for i in inputs[1 + int(factor) :][:1] if i.is_linked]
    return [i for i in n.inputs if i.is_linked and i.enabled]


def walk(sock, stack=(), skip=(), seen=None):
    """Every node that feeds a socket, depth first in input order (a mix node's first colour is its base), as `source`."""
    seen = set() if seen is None else seen
    n, s, stack = source(sock, stack)
    if n is None or spot(n, stack) in seen:
        return
    seen.add(spot(n, stack))
    yield n, s, stack
    if n.type != "TEX_IMAGE":
        for i in branches(n, stack):
            if i.name not in skip:
                yield from walk(i, stack, skip, seen)


def by_uv(n, stack):
    """Whether an image lies on the model by its UV map (not a MatCap or reflection, which follows the view)."""
    return not any(m.type in {"NEW_GEOMETRY", "NORMAL_MAP", "VECT_TRANSFORM", "CAMERA"} or (m.type == "TEX_COORD" and s.name != "UV") for m, s, _ in walk(n.inputs["Vector"], stack))


def tint_of(sock, stack, goal, skip, seen):
    """The constant colours multiplied onto the image at `goal` (see `spot`) on its way to a socket, or None. Of several
    ways the brightest counts: the others are the shaded side of a toon material. `seen`: results by `spot`."""
    n, _, stack = source(sock, stack)
    if n is None:
        return None
    here = spot(n, stack)
    if here == goal:
        return (1, 1, 1)
    if here in seen:
        return seen[here]
    seen[here] = None
    ways = []
    for i in branches(n, stack):
        t = None if i.name in skip else tint_of(i, stack, goal, skip, seen)
        if t and n.type in {"MIX", "MIX_RGB"} and n.blend_type == "MULTIPLY":
            inputs = [x for x in n.inputs if x.enabled]
            f = fixed(inputs[0], stack) or 0
            for x in inputs[1:]:
                c = constant(x, stack) if x != i and source(x, stack)[0] is None else None
                if c is not None and hasattr(c, "__len__"):
                    t = tuple(min(1, a * (1 - f + f * b)) for a, b in zip(t, c))
        if t:
            ways.append(t)
    seen[here] = max(ways, key=sum, default=None)
    return seen[here]


def find_image(sock, stack, colour):
    """The first image that feeds a socket (not as a mix factor or through lighting): a colour image, or one with data
    (normals, masks). As (node, its output socket, groups entered, tint)."""
    skip = ("Factor", "Fac", "Vector") + (("Normal", "Shader") if colour else ())
    for n, s, st in walk(sock, stack, skip):
        if n.type == "TEX_IMAGE" and n.image and (colour is None or n.image.colorspace_settings.is_data != colour) and by_uv(n, st):
            return n, s, st, tint_of(sock, stack, spot(n, st), skip, {})
    return None


def constant(sock, stack=()):
    """The colour or value a socket has without images, as far as it can be told, or None."""
    n, s, stack = source(sock, stack)
    if n is None:
        return getattr(s, "default_value", None)
    if n.type in {"RGB", "VALUE"}:
        return n.outputs[0].default_value
    if n.type == "VALTORGB":
        return n.color_ramp.evaluate(0.5)
    if n.type in {"MIX", "MIX_RGB", "HUE_SAT", "GAMMA", "BRIGHTCONTRAST", "CURVE_RGB"}:
        for i in n.inputs:
            if i.type == "RGBA" and i.enabled:
                return constant(i, stack)
    return None


def output_of(tree, stack=()):
    """The material output (an output per renderer: the exporter reads the one of the real-time renderer), which may
    sit inside a group: (node, groups entered) or None."""
    out = tree.get_output_node("EEVEE") or tree.get_output_node("ALL") or tree.get_output_node("CYCLES")
    if out:
        return out, stack
    groups = [n for n in tree.nodes if n.type == "GROUP" and n.node_tree and len(stack) < 8]
    return next(filter(None, (output_of(n.node_tree, stack + (n,)) for n in groups)), None)


def find_colour(sock, stack):
    """The colour image of a socket: one through mixes, then one behind shaders, then one stored as data."""
    if find_image(sock, stack, True):
        return find_image(sock, stack, True)
    for n, _, st in walk(sock, stack, ("Factor", "Fac", "Normal")):
        c = n.type != "SHADERTORGB" and (n.inputs.get("Base Color") or n.inputs.get("Color"))
        hit = c and find_image(c, st, True)
        if hit:
            return hit
    return None


def any_image(tree, seen):
    """Some colour image of the material, used or not: the last guess."""
    for n in tree.nodes:
        if n.type == "TEX_IMAGE" and n.image and not n.image.colorspace_settings.is_data and by_uv(n, ()):
            return n, n.outputs["Color"], (), None
        if n.type == "GROUP" and n.node_tree and n.node_tree.name not in seen:
            seen.add(n.node_tree.name)
            hit = any_image(n.node_tree, seen)
            if hit:
                return hit
    return None


def image_node(tree, node, stack):
    """`node` itself, or for a node inside a group a copy in the material with the same image and UV map."""
    if node.id_data == tree:
        return node
    new = tree.nodes.new("ShaderNodeTexImage")
    new.image, new.interpolation, new.extension = node.image, node.interpolation, node.extension
    uv = next((n for n, _, _ in walk(node.inputs["Vector"], stack) if n.type == "UVMAP" and n.uv_map), None)
    if uv:
        m = tree.nodes.new("ShaderNodeUVMap")
        m.uv_map = uv.uv_map
        tree.links.new(m.outputs[0], new.inputs["Vector"])
    return new


def link_colour(tree, image, sock):
    """Links an image found by `find_image` to a colour input, multiplied by its tint (glTF's colour factor)."""
    out = image_node(tree, image[0], image[2]).outputs["Color"]
    if image[3] and min(image[3]) < 0.99:
        mix = tree.nodes.new("ShaderNodeMix" if hasattr(bpy.types, "ShaderNodeMix") else "ShaderNodeMixRGB")
        if hasattr(mix, "data_type"):
            mix.data_type = "RGBA"
        mix.blend_type = "MULTIPLY"
        factor, a, b = [i for i in mix.inputs if i.enabled]
        factor.default_value, b.default_value = 1, image[3] + (1,)
        tree.links.new(out, a)
        out = next(o for o in mix.outputs if o.enabled)
    tree.links.new(out, sock)


def number(sock, stack, default):
    v = constant(sock, stack) if sock else None
    return v if isinstance(v, (int, float)) else default


def link_baked(tree, baked, uv, bsdf):
    """The baked colour (and, when it is used, its alpha) of a material on its Principled BSDF."""
    image, clear = baked
    tex, m = tree.nodes.new("ShaderNodeTexImage"), tree.nodes.new("ShaderNodeUVMap")
    tex.image, m.uv_map = image, uv
    tree.links.new(m.outputs[0], tex.inputs["Vector"])
    tree.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    for link in list(bsdf.inputs["Alpha"].links):
        tree.links.remove(link)
    bsdf.inputs["Alpha"].default_value = 1
    if clear:
        tree.links.new(tex.outputs["Alpha"], bsdf.inputs["Alpha"])


def rebuild(mat, tree, surface, inside, baked=None):
    """A plain Principled BSDF for what feeds `surface`, the input of an output in the groups `inside`; `baked`: its
    baked image, whether that has alpha, and its UV map."""
    nodes = list(walk(surface, inside, ("Factor", "Fac", "Normal")))
    # A shader behind Shader to RGB is lighting mixed into a colour, not the surface.
    lit = {spot(m, ms) for n, _, st in nodes if n.type == "SHADERTORGB" for m, _, ms in walk(n.inputs[0], st)}
    shaders = [(n, st) for n, _, st in nodes if (n.type.startswith("BSDF_") or n.type in {"EMISSION", "SUBSURFACE_SCATTERING", "EEVEE_SPECULAR"}) and spot(n, st) not in lit]

    def base(n):
        return n.inputs.get("Base Color") or n.inputs.get("Color")

    def clear(n, st):
        t = n.inputs.get("Transmission Weight") or n.inputs.get("Transmission")
        return n.type in CLEAR or (t is not None and number(t, st, 0) > 0)

    solid = [x for x in shaders if not clear(*x)]
    if len(solid) < len(shaders) and all(n.type in GLOSS for n, _ in solid):
        solid = []  # glass with highlights
    solid.sort(key=lambda x: (x[0].type != "BSDF_PRINCIPLED", x[0].type in GLOSS))
    # Colour image: the group's own colour input, the shaders' colours, then what feeds the output (toon materials
    # often put a colour straight into it).
    image = None
    group = surface.links[0].from_node
    if group.type == "GROUP":
        named = [i for i in group.inputs if i.type == "RGBA" and re.search(r"base|diffuse|albedo|colou?r", i.name, re.I)]
        image = next(filter(None, (find_image(i, inside, True) for i in named)), None)
    image = image or next(filter(None, (find_image(base(n), st, True) for n, st in solid if base(n))), None)
    image = image or find_colour(surface, inside)
    new = tree.nodes.new("ShaderNodeBsdfPrincipled")
    put = new.inputs
    main, stack = solid[0] if solid else (None, ())
    principled = main is not None and main.type == "BSDF_PRINCIPLED"
    put["Metallic"].default_value = number(main.inputs["Metallic"], stack, 0) if principled else 0
    put["Roughness"].default_value = max(0.3, number(main.inputs["Roughness"], stack, 0.6)) if principled else 0.6
    if baked:
        link_baked(tree, baked[:2], baked[2], new)
    elif image:
        link_colour(tree, image, put["Base Color"])
    else:
        c = next((c for c in (constant(base(n), st) for n, st in solid if n.type not in GLOSS and base(n)) if c is not None and hasattr(c, "__len__")), None)
        if c is None and not shaders:
            c = constant(surface, inside)
            c = c if hasattr(c, "__len__") else None
        if c is None and shaders and not solid:
            # Glass, an eye's moisture: nearly invisible, with a highlight.
            c = (1, 1, 1, 1)
            put["Alpha"].default_value, put["Roughness"].default_value = 0.1, 0.1
        elif c is None:
            image = any_image(tree, set())
            if image:
                link_colour(tree, image, put["Base Color"])
            else:
                say("UNTRANSLATED", mat.name)
        put["Base Color"].default_value = tuple(c or mat.diffuse_color)[:3] + (1,)
    # Alpha: the Principled BSDF's own, or the mask of a mix with a transparent shader (first input: 0 is transparent).
    alpha = find_image(main.inputs["Alpha"], stack, None) if principled else None
    if principled and not alpha and not baked:
        put["Alpha"].default_value = number(main.inputs["Alpha"], stack, 1)
    for n, _, st in nodes:
        if n.type == "MIX_SHADER" and not alpha and solid:
            first = source(n.inputs[1], st)[0]
            if first is not None and first.type == "BSDF_TRANSPARENT":
                alpha = find_image(n.inputs[0], st, None)
    if alpha and not baked:
        node = image_node(tree, alpha[0], alpha[2])
        tree.links.new(node.outputs[alpha[1].name], put["Alpha"])
    # Normal map: the first image behind a Normal Map node (not a bump height).
    for n, st in solid:
        bump = next(((m, s) for m, _, s in walk(n.inputs["Normal"], st, ("Height", "Strength", "Distance")) if m.type == "NORMAL_MAP"), None) if "Normal" in n.inputs else None
        normal = bump and find_image(bump[0].inputs["Color"], bump[1], False)
        if normal:
            m = tree.nodes.new("ShaderNodeNormalMap")
            m.uv_map = bump[0].uv_map
            m.inputs["Strength"].default_value = number(bump[0].inputs["Strength"], bump[1], 1)
            tree.links.new(image_node(tree, normal[0], normal[2]).outputs["Color"], m.inputs["Color"])
            tree.links.new(m.outputs["Normal"], put["Normal"])
            break
    return new


def drop_unused(tree, out):
    """Removes every node that does not feed `out`: the exporter also looks at other outputs and unused shaders."""
    keep, todo = {out.name}, [out]
    while todo:
        for i in todo.pop().inputs:
            for link in i.links:
                if link.from_node.name not in keep:
                    keep.add(link.from_node.name)
                    todo.append(link.from_node)
    for n in [n for n in tree.nodes if n.name not in keep and n.type != "FRAME"]:
        tree.nodes.remove(n)


def plain_colour(mat, tree, s):
    """Links a computed colour input straight to the image it comes from, or sets a constant; returns the image."""
    n, _, st = source(s)
    direct = n is not None and n.type in {"TEX_IMAGE", "VERTEX_COLOR", "ATTRIBUTE"}
    if n is not None and n.type in {"MIX", "MIX_RGB"} and n.blend_type == "MULTIPLY":
        feeds = [source(i, st)[0] for i in n.inputs if i.type == "RGBA" and i.enabled]
        direct = all(f is None or f.type == "TEX_IMAGE" for f in feeds) and any(feeds)
    if not s.is_linked:
        return None
    image = find_image(s, (), True) or find_image(s, (), None)
    if not direct and image:
        link_colour(tree, image, s)
    elif not direct:
        c = constant(s)
        tree.links.remove(s.links[0])
        if c is None or not hasattr(c, "__len__"):
            c = mat.diffuse_color
            say("UNTRANSLATED", mat.name)
        s.default_value = tuple(c)[:3] + (1,)
    return image and image[0].image


def tidy(mat, tree, bsdf):
    """Replaces inputs of a Principled BSDF that the exporter cannot follow: a computed metallic or roughness value (it
    reads an image, or a channel of one) and a computed base colour (it reads an image, one times a colour, or vertex
    colours; in anything else it may take a normal map for the colour)."""
    for name, low in (("Metallic", 0), ("Roughness", 0.2)):
        s = bsdf.inputs[name]
        n = source(s)[0]
        if n is not None and n.type in {"SEPARATE_COLOR", "SEPRGB"}:
            n = source(n.inputs[0])[0]
        if s.is_linked and (n is None or n.type != "TEX_IMAGE"):
            tree.links.remove(s.links[0])
            if s.default_value < low:
                s.default_value = 0.6
    base = plain_colour(mat, tree, bsdf.inputs["Base Color"])
    glow = bsdf.inputs.get("Emission Color") or bsdf.inputs.get("Emission")
    if glow and glow.is_linked:
        image = plain_colour(mat, tree, glow)
        # Toon materials feed their finished colour into the emission as well; with the app's lights it would count twice.
        if not image or image == base:
            for link in list(glow.links):
                tree.links.remove(link)
            glow.default_value = (0, 0, 0, 1)


def simplify_materials(objects, baked):
    """Makes the materials of `objects` exportable (`baked`: material name -> image, alpha, UV map); returns the images
    they use."""
    images = set()
    for mat in {s.material for o in objects for s in o.material_slots if s.material}:
        tree = mat.node_tree
        if not tree or not mat.use_nodes:
            continue
        try:
            out, inside = output_of(tree) or (None, ())
            if not out or not out.inputs["Surface"].is_linked:
                say("UNTRANSLATED", mat.name)
                continue
            bsdf, _, stack = source(out.inputs["Surface"], inside)
            done = baked.get(mat.name)
            if bsdf is not None and bsdf.type == "BSDF_PRINCIPLED" and not stack:
                if done:
                    link_baked(tree, done[:2], done[2], bsdf)
                    glow = bsdf.inputs.get("Emission Color") or bsdf.inputs.get("Emission")
                    for link in list(glow.links) if glow else ():
                        tree.links.remove(link)
                    if glow:
                        glow.default_value = (0, 0, 0, 1)
                tidy(mat, tree, bsdf)
            else:
                bsdf = rebuild(mat, tree, out.inputs["Surface"], inside, done)
                if inside:
                    out = tree.nodes.new("ShaderNodeOutputMaterial")
                tree.links.new(bsdf.outputs[0], out.inputs["Surface"])
            drop_unused(tree, out)
            out.target = "ALL"
            for i in bsdf.inputs:
                hit = i.is_linked and find_image(i, (), None)
                if hit:
                    images.add(hit[0].image)
        except Exception as e:  # one odd material must not stop the import
            say("UNTRANSLATED", mat.name)
            say("NOTE", "%s: %s" % (mat.name, e))
    return images


# ---------- baking ----------
# A material whose colour is more than an image (layers mixed by masks, patterns, toon ramps, vertex colours) is baked:
# its shader nodes get a twin made of colour nodes (what each shader reflects under full light, times its opacity) that
# Cycles renders into an image as emission. Highlights, fresnel and the view play no part.


def to_srgb(c):
    c = numpy.clip(c, 0, 1)
    return numpy.where(c <= 0.0031308, c * 12.92, 1.055 * numpy.power(c, 1 / 2.4) - 0.055)


def new_image(name, px):
    """An image from sRGB pixels, an array of (height, width, 4)."""
    image = bpy.data.images.new(name, px.shape[1], px.shape[0], alpha=True)
    image.alpha_mode = "CHANNEL_PACKED"  # keep the colour of transparent pixels
    image.pixels.foreach_set(px.astype(numpy.float32).ravel())
    image.update()
    image.pack()
    return image


def wire(tree, v, sock):
    """Feeds a socket with an output socket or a colour."""
    if isinstance(v, tuple):
        n = tree.nodes.new("ShaderNodeRGB")
        n.outputs[0].default_value = v[:3] + (1,)
        v = n.outputs[0]
    tree.links.new(v, sock)


def blend(tree, kind, f, a, b):
    """A colour mix node's output; `f` is a number, or the input socket of a node whose factor is taken over."""
    if isinstance(a, tuple) and a == b and kind == "MIX":
        return a
    mix = tree.nodes.new("ShaderNodeMix" if hasattr(bpy.types, "ShaderNodeMix") else "ShaderNodeMixRGB")
    if hasattr(mix, "data_type"):
        mix.data_type = "RGBA"
    mix.blend_type = kind
    factor, x, y = [i for i in mix.inputs if i.enabled]
    if isinstance(f, (int, float)):
        factor.default_value = f
    elif f.is_linked:
        tree.links.new(f.links[0].from_socket, factor)
    else:
        factor.default_value = f.default_value
    wire(tree, a, x)
    wire(tree, b, y)
    return next(o for o in mix.outputs if o.enabled)


def value(sock):
    """What feeds a colour or value input: an output socket or a colour."""
    if sock.is_linked:
        return sock.links[0].from_socket
    v = sock.default_value
    return tuple(v)[:3] if hasattr(v, "__len__") else (v, v, v)


BLACK, WHITE, GLASS = (0.0, 0.0, 0.0), (1.0, 1.0, 1.0), (0.1, 0.1, 0.1)


class Twin:
    """Colour twins of shader sockets: (colour times opacity, opacity), or None for a layer that only shines."""

    def __init__(self):
        self.done, self.groups = {}, {}

    def feed(self, tree, sock):
        """The twin of what feeds a shader input."""
        if not sock.is_linked:
            return None
        s = sock.links[0].from_socket
        return self.of(tree, s) if s.type == "SHADER" else (s, WHITE)  # a colour as a surface glows

    def of(self, tree, s):
        key = (tree.as_pointer(), s.node.name, s.identifier)  # the node trees of all materials have the same name
        if key not in self.done:
            self.done[key] = None  # a loop
            self.done[key] = self.make(tree, s.node, s)
        return self.done[key]

    def make(self, tree, n, s):
        if n.type == "REROUTE":
            return self.feed(tree, n.inputs[0])
        if n.type == "GROUP" and n.node_tree:
            g = self.group(n.node_tree)
            for i in n.inputs:
                if i.identifier in g[0]:
                    c, a = self.feed(tree, i) or (BLACK, WHITE)
                    for v, x in zip((c, a), g[0][i.identifier]):
                        wire(tree, v, next(j for j in n.inputs if j.identifier == x))
            out = g[1].get(s.identifier)
            return out and tuple(v if isinstance(v, tuple) else next(o for o in n.outputs if o.identifier == v) for v in out)
        if n.type == "GROUP_INPUT":
            pair = self.groups[tree.as_pointer()][0].get(s.identifier)
            return pair and tuple(next(o for o in n.outputs if o.identifier == x) for x in pair)
        if n.type == "MIX_SHADER":
            a, b = self.feed(tree, n.inputs[1]), self.feed(tree, n.inputs[2])
            if not a or not b:
                return a or b
            return tuple(blend(tree, "MIX", n.inputs[0], x, y) for x, y in zip(a, b))
        if n.type == "ADD_SHADER":
            a, b = self.feed(tree, n.inputs[0]), self.feed(tree, n.inputs[1])
            if not a or not b:
                return a or b
            return blend(tree, "ADD", 1, a[0], b[0]), blend(tree, "LIGHTEN", 1, a[1], b[1])
        if n.type == "BSDF_TRANSPARENT" or n.type == "HOLDOUT":
            return BLACK, BLACK
        if n.type in CLEAR:
            return BLACK, GLASS
        base = n.inputs.get("Base Color") or n.inputs.get("Color")
        if base is None:
            return None
        grey = base.links[0].from_socket.type == "VALUE" if base.is_linked else max(base.default_value[:3]) - min(base.default_value[:3]) < 0.05
        if n.type in GLOSS and grey:
            return None
        c = value(base)
        glow = n.inputs.get("Emission Color") or n.inputs.get("Emission") or n.inputs.get("Emissive Color")
        power = n.inputs.get("Emission Strength")
        if glow and (glow.is_linked or max(glow.default_value[:3]) > 0) and not (power and not power.is_linked and power.default_value == 0):
            light = blend(tree, "MULTIPLY", 1, value(glow), value(power)) if power else value(glow)
            c = blend(tree, "ADD", 1, c, light)
        alpha = n.inputs.get("Alpha")
        a = value(alpha) if alpha else WHITE
        if a != WHITE:
            c = blend(tree, "MULTIPLY", 1, c, a)
        return c, a

    def group(self, tree):
        """Gives a node group colour sockets beside its shader sockets: {shader input: pair}, {shader output: pair}."""
        if tree.as_pointer() in self.groups:
            return self.groups[tree.as_pointer()]
        inputs, outputs = {}, {}
        self.groups[tree.as_pointer()] = (inputs, outputs)

        def add(way):
            if hasattr(tree, "interface"):
                return tree.interface.new_socket("tb", in_out=way, socket_type="NodeSocketColor").identifier
            side = tree.inputs if way == "INPUT" else tree.outputs
            return side.new("NodeSocketColor", "tb").identifier

        entry = next((n for n in tree.nodes if n.type == "GROUP_INPUT"), None)
        for o in [o for o in entry.outputs if o.type == "SHADER"] if entry else ():
            inputs[o.identifier] = (add("INPUT"), add("INPUT"))
        self.light(tree)
        end = next((n for n in tree.nodes if n.type == "GROUP_OUTPUT" and n.is_active_output), None)
        for i in [i for i in end.inputs if i.type == "SHADER"] if end else ():
            pair = self.feed(tree, i)
            if pair:
                ids = []
                for v in pair:
                    if isinstance(v, tuple):
                        ids.append(v)
                    else:
                        ids.append(add("OUTPUT"))
                        tree.links.new(v, next(j for j in end.inputs if j.identifier == ids[-1]))
                outputs[i.identifier] = tuple(ids)
        return inputs, outputs

    def light(self, tree):
        """Replaces Shader to RGB (Cycles has none) by the colour the shader has in full light."""
        for n in tree.nodes:
            if n.type == "GROUP" and n.node_tree:
                self.group(n.node_tree)
        for n in [n for n in tree.nodes if n.type == "SHADERTORGB"]:
            pair = self.feed(tree, n.inputs[0])
            c = pair[0] if pair else BLACK
            if isinstance(c, tuple):
                c = tuple(min(1.0, x / 0.8) for x in c)  # a white shader has the colour 0.8
            for link in list(n.outputs["Color"].links):
                wire(tree, c, link.to_socket)


def plain(sock, stack=()):
    """Whether glTF can say what feeds a socket: a value, an image on the model, or one times a colour."""
    n, _, st = source(sock, stack)
    if n is None or n.type in {"RGB", "VALUE"}:
        return True
    if n.type == "TEX_IMAGE":
        return bool(n.image) and by_uv(n, st)
    if n.type in {"MIX", "MIX_RGB"} and n.blend_type == "MULTIPLY":
        inputs = [i for i in n.inputs if i.enabled]
        feeds = [source(i, st)[0] for i in inputs[1:3]]
        return fixed(inputs[0], st) is not None and None in feeds and all(plain(i, st) for i in inputs[1:3])
    return False


def faithful(mat):
    """Whether the simple replacement shows the material's colour as it is (or baking cannot do better)."""
    out, inside = output_of(mat.node_tree) or (None, ())
    if not out or inside or not out.inputs["Surface"].is_linked:
        return True
    surface = out.inputs["Surface"]
    if surface.links[0].from_socket.type != "SHADER":
        return plain(surface)
    n, _, st = source(surface)
    if n is not None and n.type == "MIX_SHADER":
        a, b = source(n.inputs[1], st), source(n.inputs[2], st)
        if a[0] is None or b[0] is None or a[0].type != "BSDF_TRANSPARENT" or not plain(n.inputs[0], st):
            return False
        n, _, st = b
    if n is None or n.type in CLEAR or n.type in GLOSS:
        return True
    base = n.inputs.get("Base Color") or n.inputs.get("Color")
    if base is None or not n.type.startswith("BSDF_"):
        return False
    glow, power = n.inputs.get("Emission Color") or n.inputs.get("Emission"), n.inputs.get("Emission Strength")
    dark = glow is None or (power is not None and not power.is_linked and power.default_value == 0) or (not glow.is_linked and max(glow.default_value[:3]) == 0)
    return dark and plain(base, st) and ("Alpha" not in n.inputs or plain(n.inputs["Alpha"], st))


def bake_uv(o, todo):
    """A UV map for baking: each material's own one with every face moved into the image. Returns {material: UV map}
    without the materials whose faces span several repeats of the image."""
    mesh = o.data
    # Names, not layers: adding a layer invalidates every reference to one.
    active = next((u.name for u in mesh.uv_layers if u.active_render), None)
    if not active or len(mesh.uv_layers) > 7:
        return {}
    size = len(mesh.loops)
    index, start, total = (numpy.empty(len(mesh.polygons), dtype=numpy.int32) for _ in range(3))
    mesh.polygons.foreach_get("material_index", index)
    mesh.polygons.foreach_get("loop_start", start)
    mesh.polygons.foreach_get("loop_total", total)
    order = numpy.argsort(start)
    index, start, total = index[order], start[order], total[order]
    owner = numpy.repeat(numpy.arange(len(start)), total)
    result, names, layers = numpy.zeros((size, 2), dtype=numpy.float32), {}, {}
    for k, slot in enumerate(o.material_slots):
        mat = slot.material
        if not mat:
            continue
        name = active
        if mat in todo:
            out = output_of(mat.node_tree)
            hit = find_colour(out[0].inputs["Surface"], out[1])
            uv = hit and next((n.uv_map for n, _, _ in walk(hit[0].inputs["Vector"], hit[2]) if n.type == "UVMAP" and n.uv_map), None)
            name = uv if uv and uv in mesh.uv_layers else name
        if name not in layers:
            layers[name] = numpy.empty(2 * size, dtype=numpy.float32)
            mesh.uv_layers[name].data.foreach_get("uv", layers[name])
        uv = layers[name].reshape(-1, 2)
        middle = numpy.add.reduceat(uv, start, axis=0) / total[:, None]
        moved = uv - numpy.floor(middle)[owner]
        mine = index[owner] == k
        result[mine] = moved[mine]
        if mat in todo and mine.any():
            wide = ((moved[mine] < -0.02) | (moved[mine] > 1.02)).any(axis=1).mean()
            flat = numpy.ptp(moved[mine], axis=0).min() < 1e-4
            if wide < 0.05 and not flat:
                names[mat] = name
    if names:
        mesh.uv_layers.new(name="tb_bake", do_init=False).data.foreach_set("uv", result.ravel())
        mesh.uv_layers[active].active_render = True
    return names


def side_of(mat):
    """The size to bake at: that of the largest image in the material."""

    def images(tree, seen):
        for n in tree.nodes:
            if n.type == "TEX_IMAGE" and n.image:
                yield max(n.image.size)
            if n.type == "GROUP" and n.node_tree and n.node_tree.name not in seen:
                seen.add(n.node_tree.name)
                yield from images(n.node_tree, seen)

    side = max(images(mat.node_tree, set()), default=1024)
    return next((x for x in (512, 1024) if side <= x), MAX_BAKE_SIDE)


def bake_material(mat, pair, side, objects, none, until):
    """Bakes the twin `pair` of one material on the objects that use it; returns the image and whether it has alpha."""
    tree, layer = mat.node_tree, bpy.context.view_layer
    emit, end, tex = tree.nodes.new("ShaderNodeEmission"), tree.nodes.new("ShaderNodeOutputMaterial"), tree.nodes.new("ShaderNodeTexImage")
    tree.links.new(emit.outputs[0], end.inputs["Surface"])
    end.target, end.is_active_output = "CYCLES", True
    tree.nodes.active = tex
    # The default margin mixes the edge with the empty image, which leaves half transparent seams (since 3.1).
    margin = {"margin_type": "EXTEND"} if "margin_type" in bpy.ops.object.bake.get_rna_type().properties else {}
    images, px = [], []
    try:
        for v in pair[: 1 if pair[1] == WHITE else 2]:
            image = bpy.data.images.new("tb_bake", side, side, alpha=True, float_buffer=True)
            images.append(image)
            image.colorspace_settings.is_data = True
            image.generated_color = (0, 0, 0, 0)
            wire(tree, v, emit.inputs["Color"])
            tex.image = image
            for o in objects:
                if time.time() > until:
                    raise TimeoutError()
                slots = [s.material for s in o.material_slots]
                try:
                    for s in o.material_slots:
                        if s.material != mat:
                            s.material = none
                    o.hide_render = False
                    for x in layer.objects:
                        x.select_set(x == o)
                    layer.objects.active = o
                    o.data.uv_layers.active = o.data.uv_layers["tb_bake"]
                    bpy.ops.object.bake(type="EMIT", margin=8, use_clear=False, uv_layer="tb_bake", **margin)
                finally:
                    o.hide_render = True
                    for s, m in zip(o.material_slots, slots):
                        if s.material != m:
                            s.material = m
            x = numpy.empty(4 * side * side, dtype=numpy.float32)
            image.pixels.foreach_get(x)
            px.append(x.reshape(side, side, 4))
    finally:
        for n in (emit, end, tex):
            tree.nodes.remove(n)
        for i in images:
            bpy.data.images.remove(i)
    hit = px[0][..., 3] > 0
    if not hit.any():
        raise RuntimeError("nothing was drawn")
    alpha = numpy.clip(px[1][..., 0], 0, 1) if len(px) > 1 else numpy.ones(hit.shape, dtype=numpy.float32)
    clear = bool((alpha[hit] < 0.98).mean() > 0.002)
    solid = hit & (alpha > 0.02)
    colour = numpy.clip(px[0][..., :3] / numpy.maximum(alpha, 0.02)[..., None], 0, 1)
    colour[~solid] = colour[solid].mean(axis=0) if solid.any() else 0
    final = numpy.ones(hit.shape + (4,), dtype=numpy.float32)
    final[..., :3] = to_srgb(colour)
    if clear:
        final[..., 3] = numpy.where(hit, alpha, numpy.median(alpha[hit]))  # smaller texture levels mix both
    return new_image(mat.name + " baked", final), clear


def bake(objects):
    """Bakes the materials the simple replacement would get wrong; returns {material name: (image, alpha, UV map)}."""
    solid = [o for o in objects if o.type == "MESH" and len(o.data.polygons)]
    todo = {}
    for o in solid:
        for s in o.material_slots:
            if s.material and s.material.use_nodes and s.material.node_tree and s.material not in todo and not faithful(s.material):
                todo[s.material] = None
    if not todo:
        return {}
    scene, until = bpy.context.scene, time.time() + BAKE_SECONDS
    try:
        scene.render.engine = "CYCLES"
    except TypeError:
        say("NOTICE", "This Blender has no Cycles: %d materials are simplified instead of baked." % len(todo))
        return {}
    scene.cycles.device = "CPU"
    scene.cycles.shading_system = False  # no OSL: its scripts are code from the file, which --disable-autoexec does not stop
    scene.cycles.film_exposure = 1
    scene.cycles.samples = 4
    scene.cycles.use_denoising = False
    if hasattr(scene.render, "use_texture_cache"):
        scene.render.use_texture_cache = False  # it would convert every texture to a cache file first
    scene.cycles.use_adaptive_sampling = False
    scene.render.bake.use_selected_to_active = False
    twin, users, uvs = Twin(), {}, {}
    for o in solid:
        mine = [s.material for s in o.material_slots if s.material in todo]
        for m, uv in (bake_uv(o, mine) if mine else {}).items():
            if uvs.setdefault(m, uv) == uv:
                users.setdefault(o, []).append(m)
    for mat in list(todo):
        tree = mat.node_tree
        try:
            if mat not in uvs:
                raise RuntimeError("its UV map cannot be baked to")
            out = output_of(tree)[0]
            nodes = [n for n, _, _ in walk(out.inputs["Surface"], (), ("Normal",))]
            if any(n.type == "SCRIPT" or (n.type == "TEX_IMAGE" and n.image and missing(n.image)) for n in nodes):
                raise RuntimeError("it uses a script or a missing image")
            twin.light(tree)
            pair = twin.feed(tree, out.inputs["Surface"])
            if not pair:
                raise RuntimeError("no colour")
            if pair == (BLACK, GLASS):
                raise RuntimeError("only glass")
            todo[mat] = pair
        except Exception as e:
            say("NOTE", "%s is not baked: %s" % (mat.name, e))
            del todo[mat]
    sides = {m: side_of(m) for m in todo}
    # As fit_images would scale them afterwards.
    while sum(x * x for x in sides.values()) * 16 / 3 > MAX_IMAGE_BYTES and max(sides.values()) > 512:
        top = max(sides.values())
        sides = {m: x // 2 if x == top else x for m, x in sides.items()}
    show_render = [(o, o.hide_render) for o in bpy.context.view_layer.objects]
    for o, _ in show_render:
        o.hide_render = True
    for c in bpy.data.collections:
        c.hide_render = False
    # What the other faces of an object have while one material is baked.
    none = bpy.data.materials.new("tb_none")
    none.use_nodes = True
    spare = none.node_tree.nodes.new("ShaderNodeTexImage")
    spare.image = bpy.data.images.new("tb_spare", 8, 8)
    none.node_tree.nodes.active = spare
    # One material at a time: only its images are in memory, and the time limit holds within an object of many materials.
    order = [m for o in sorted(users, key=lambda o: bool(o.get("tb_hidden"))) for m in users[o] if m in todo]
    done, late = {}, 0
    for mat in dict.fromkeys(order):
        if time.time() > until:
            late += 1
            continue
        try:
            done[mat.name] = bake_material(mat, todo[mat], sides[mat], [o for o in users if mat in users[o]], none, until) + (uvs[mat],)
        except TimeoutError:
            late += 1
        except Exception as e:
            say("NOTE", "%s is not baked: %s" % (mat.name, e))
    for o, v in show_render:
        o.hide_render = v
    for o in users:
        o.data.uv_layers.remove(o.data.uv_layers["tb_bake"])
    if late:
        say("NOTICE", "%d of %d complex materials were not baked in time and are simplified." % (late, len(todo)))
    say("BAKED", "%d" % len(done))
    return done


# ---------- images ----------


def fit_images(images):
    """Halves the largest images until all fit MAX_IMAGE_BYTES; returns the pixels left."""
    images = [i for i in images if i.source != "TILED" and i.size[0] and i.size[1]]

    def pixels(i, limit):
        k = min(1, limit / max(i.size))
        return int(i.size[0] * k) * int(i.size[1] * k)

    limit = 8192
    while limit > 512 and sum(pixels(i, limit) for i in images) * 16 / 3 > MAX_IMAGE_BYTES:
        limit //= 2
    for i in images:
        if max(i.size) > limit:
            k = limit / max(i.size)
            i.scale(max(1, int(i.size[0] * k)), max(1, int(i.size[1] * k)))
    return sum(pixels(i, limit) for i in images)


def main():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    if len(argv) != 3 or argv[2] not in {"bake", "plain"}:
        raise RuntimeError("expected an input and an output path and bake or plain")
    src, out, mode = argv
    say("VERSION", "%d.%d" % tuple(bpy.app.version[:2]))
    if bpy.app.version < (2, 80, 0):
        raise RuntimeError("Blender 2.80 or newer is needed")
    bpy.ops.wm.open_mainfile(filepath=src, load_ui=False, use_scripts=False)
    moved = keep_inside(os.path.dirname(os.path.abspath(src)))
    objects, seen = choose_objects()
    rigs = sorted({r for r in map(rig_of, objects) if r}, key=lambda r: -sum(rig_of(o) == r for o in objects))
    for r in rigs:
        follow_aims(r)
    hair = make_hair(objects, seen, rigs)
    flatten_objects(objects)
    for o in objects:
        if o.type == "MESH":
            compact(o)
    baked = {}
    try:
        baked = bake(objects) if mode == "bake" else {}
    except Exception as e:
        say("NOTICE", "Baking failed; complex materials are simplified.")
        say("NOTE", e)
    images = simplify_materials(objects + hair, baked)
    for img in images:
        if missing(img):
            name = os.path.basename(bpy.path.abspath(img.filepath)) or img.name
            say("MISSING_IMAGE", name + (": outside the folder of the .blend file" if img.name in moved else ""))
    pixels = fit_images(images)
    opts = dict(
        filepath=out,
        export_format="GLB",
        export_image_format="JPEG" if pixels > MAX_PNG_PIXELS else "AUTO",
        export_image_quality=JPEG_QUALITY,
        export_jpeg_quality=JPEG_QUALITY,
        export_apply=True,
        export_skins=True,
        export_morph=True,
        export_morph_normal=False,
        export_yup=True,
        use_visible=True,
        use_active_scene=True,
        export_cameras=False,
        export_lights=False,
        export_animations=False,
        export_extras=True,
        export_draco_mesh_compression_enable=False,
    )
    # Option names change between Blender versions: drop one this exporter does not know and try again.
    while True:
        try:
            result = bpy.ops.export_scene.gltf(**opts)
            break
        except TypeError as e:
            bad = re.search(r'keyword "(\w+)" unrecognized', str(e))
            if not bad or bad.group(1) not in opts or bad.group(1) == "filepath":
                raise
            del opts[bad.group(1)]
    if "FINISHED" not in result or not os.path.isfile(out):
        raise RuntimeError("the glTF exporter did not write the model")
    print("TB_DONE", flush=True)


try:
    main()
except BaseException as e:
    print("TB_ERROR " + " ".join(str(e).split())[:500], flush=True)
    sys.exit(2)
# Leave without Blender's own shutdown: with some files (packed textures, large scenes) it crashes while freeing data
# after the model is written.
sys.stderr.flush()
os._exit(0)
