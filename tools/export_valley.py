import random
"""Export the Blender valley (scene "Scene", collection "TestPatch") for the browser.

Run (headless, doesn't touch your open Blender):
  /Applications/Blender.app/Contents/MacOS/Blender -b blender/test_patch.blend --factory-startup -P tools/export_valley.py

Output in assets/web/valley/:
  terrain.glb        terrain mesh; vertex colour R = riverbed weight, G = rocky-slope weight
  ground/*.jpg       the three ground texture sets (blended in the browser)
  props/<asset>.glb  one slimmed copy of each plant/rock/tree
  instances.json     where every copy goes (three.js Y-up matrices)
Then run tools/compress_valley.sh to make the files small.
"""
import bpy, bmesh, os, re, json, shutil, subprocess
from mathutils import Matrix

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
OUT = os.path.join(ROOT, "assets/web/valley")
PROPS = os.path.join(OUT, "props")
GROUND = os.path.join(OUT, "ground")
for d in (OUT, PROPS, GROUND):
    os.makedirs(d, exist_ok=True)

# target triangle count for one copy of each asset, by name
BUDGET = [
    (r"^tree_small_02", None),          # uses the hand-made web tree (leaf cards)
    (r"^quiver_tree", 9000),
    (r"^namaqualand_boulder", 4000),
    (r"^dead_tree_trunk", 4000),
    # ("islands", keep): keep a random share of the ORIGINAL blades/petals/twigs, untouched
    # (the earlier "cards" rebuild and decimation both mangled thin plants into shards)
    (r"^wild_rooibos", ("islands", 0.50)),
    (r"^flower_ursinia", ("islands", 0.22)),
    (r"^flower_", ("islands", 0.40)),
    (r"^grass_medium_01_large", ("islands", 0.15)),
    (r"^grass_medium_01_mid", ("islands", 0.35)),
    (r"^grass_", ("islands", 1.0)),
]


def thin_islands(src_me, keep, seed=5):
    """Copy the mesh, then delete a random share of its loose parts. What stays is the artist's geometry, UVs and normals."""
    me = src_me.copy()
    if keep >= 0.999:
        return me
    rnd = random.Random(seed + len(me.vertices))
    bm = bmesh.new(); bm.from_mesh(me); bm.faces.ensure_lookup_table()
    seen = set(); drop = []
    for f in bm.faces:
        if f.index in seen:
            continue
        stack = [f]; part = []; seen.add(f.index)
        while stack:
            g = stack.pop(); part.append(g)
            for e in g.edges:
                for h in e.link_faces:
                    if h.index not in seen:
                        seen.add(h.index); stack.append(h)
        if rnd.random() > keep:
            drop.extend(part)
    bmesh.ops.delete(bm, geom=drop, context="FACES")
    bm.to_mesh(me); bm.free()
    return me


def make_cards(src_me, keep, segs, grow=1.12, seed=5):
    """One strip per loose part (blade/petal). Long UV axis -> segs segments, so blades keep their bend."""
    import numpy as np
    nv, nl = len(src_me.vertices), len(src_me.loops)
    co = np.empty(nv * 3, np.float32); src_me.vertices.foreach_get("co", co); co = co.reshape(-1, 3)
    lv = np.empty(nl, np.int32); src_me.loops.foreach_get("vertex_index", lv)
    uv = np.empty(nl * 2, np.float32); src_me.uv_layers.active.data.foreach_get("uv", uv); uv = uv.reshape(-1, 2)
    ed = np.empty(len(src_me.edges) * 2, np.int32); src_me.edges.foreach_get("vertices", ed); ed = ed.reshape(-1, 2)
    pm = np.empty(len(src_me.polygons), np.int32); src_me.polygons.foreach_get("material_index", pm)
    ls = np.empty(len(src_me.polygons), np.int32); src_me.polygons.foreach_get("loop_start", ls)
    lab = np.arange(nv)
    while True:
        a = np.minimum(lab[ed[:, 0]], lab[ed[:, 1]]); new = lab.copy()
        np.minimum.at(new, ed[:, 0], a); np.minimum.at(new, ed[:, 1], a); new = new[new]
        if np.array_equal(new, lab): break
        lab = new
    _, isl = np.unique(lab, return_inverse=True); K = isl.max() + 1
    li = isl[lv]
    mins = np.full((K, 2), 9.0); maxs = np.full((K, 2), -9.0)
    for ax in (0, 1):
        np.minimum.at(mins[:, ax], li, uv[:, ax]); np.maximum.at(maxs[:, ax], li, uv[:, ax])
    span = maxs - mins
    long_ax = (span[:, 1] >= span[:, 0]).astype(int)   # per island: 0 = u is long, 1 = v is long
    mat = np.zeros(K, np.int32); mat[isl[lv[ls]]] = pm
    rows = segs + 1
    P = np.zeros((K, rows, 2, 3), np.float32); T = np.zeros((K, rows, 2, 2), np.float32)
    for r in range(rows):
        f = r / segs
        for c in range(2):
            tgt = np.empty((K, 2))
            L = mins + (maxs - mins) * f                      # along long axis
            S = mins if c == 0 else maxs                       # across
            tgt[:, 0] = np.where(long_ax == 1, S[:, 0], L[:, 0])
            tgt[:, 1] = np.where(long_ax == 1, L[:, 1], S[:, 1])
            d = ((uv - tgt[li]) ** 2).sum(1)
            order = np.lexsort((d, li)); ids, first = np.unique(li[order], return_index=True)
            P[ids, r, c] = co[lv[order[first]]]; T[:, r, c] = tgt
    valid = np.zeros(K, bool); valid[np.unique(li)] = True
    valid &= np.random.default_rng(seed).random(K) < keep
    P, T, mat = P[valid], T[valid], mat[valid]
    cen = P.reshape(len(P), -1, 3).mean(1)[:, None, None, :]
    P = cen + (P - cen) * grow
    n = len(P)
    verts = P.reshape(-1, 3)
    base = (np.arange(n) * rows * 2)[:, None]
    faces = []
    for r in range(segs):
        a0, a1, b1, b0 = r * 2, r * 2 + 1, (r + 1) * 2 + 1, (r + 1) * 2
        faces.append(np.stack([base[:, 0] + a0, base[:, 0] + a1, base[:, 0] + b1, base[:, 0] + b0], 1))
    faces = np.concatenate(faces)
    out = bpy.data.meshes.new(src_me.name + "_cards")
    out.from_pydata(verts.tolist(), [], faces.tolist())
    out.uv_layers.new(name="UVMap").data.foreach_set("uv", T.reshape(-1, 2)[faces.reshape(-1)].reshape(-1))
    for m in src_me.materials:
        out.materials.append(m)
    out.polygons.foreach_set("material_index", np.tile(mat, segs).astype(np.int32))
    out.update()
    return out
TEX = [(r"^(quiver|namaqualand|dead_tree)", 1024), (r".", 512)]

scene = bpy.data.scenes["Scene"]
assert bpy.context.scene == scene, f"open the file with Scene active (got {bpy.context.scene.name})"
lib = bpy.data.collections["AssetLibrary"]
patch = bpy.data.collections["TestPatch"]

# Blender Z-up -> three.js Y-up
C = Matrix(((1, 0, 0, 0), (0, 0, 1, 0), (0, -1, 0, 0), (0, 0, 0, 1)))
Ci = C.inverted()


def asset_name(src_obj):
    n = re.sub(r"_LOD\d+$", "", src_obj.name)
    return re.sub(r"[^A-Za-z0-9_]+", "_", n)


def rule(table, name):
    for rx, v in table:
        if re.search(rx, name):
            return v
    return None


def tris(me):
    return sum(len(p.vertices) - 2 for p in me.polygons)


def fix_alpha(mat):
    """Some Poly Haven plants cut out their shape with a Mix/Transparent shader, which glTF can't express.
    Wire the alpha image straight into the Principled BSDF so the exporter bakes it into the colour texture."""
    if not (mat and mat.node_tree):
        return
    nt = mat.node_tree
    bsdf = next((n for n in nt.nodes if n.type == "BSDF_PRINCIPLED"), None)
    alpha = next((n for n in nt.nodes if n.type == "TEX_IMAGE" and n.image and "alpha" in n.image.name.lower()), None)
    out = next((n for n in nt.nodes if n.type == "OUTPUT_MATERIAL"), None)
    if not (bsdf and alpha and out) or bsdf.inputs["Alpha"].is_linked:
        return
    nt.links.new(alpha.outputs["Color"], bsdf.inputs["Alpha"])
    nt.links.new(bsdf.outputs["BSDF"], out.inputs["Surface"])
    try:
        mat.surface_render_method = "DITHERED"
    except Exception:
        pass
    print("alpha fixed:", mat.name)


# mesh datablock -> library object
by_mesh = {o.data.name: o for o in lib.objects if o.type == "MESH"}

# ---------- instances ----------
instances = {}
for o in patch.objects:
    if o.type != "MESH" or o.name == "Terrain":
        continue
    src = by_mesh.get(o.data.name)
    if not src:
        continue
    name = asset_name(src)
    m = C @ o.matrix_world @ Ci
    instances.setdefault(name, []).append([round(m[r][c], 5) for c in range(4) for r in range(4)])  # column-major

# ---------- props ----------
report = {}
for name in sorted(instances):
    src = next(o for o in lib.objects if o.type == "MESH" and asset_name(o) == name)
    budget = rule(BUDGET, name)
    if budget is None:  # tree: reuse the leaf-card web tree
        shutil.copy(os.path.join(ROOT, "assets/web_test/tree_web_raw.glb"), os.path.join(PROPS, name + ".glb"))
        report[name] = {"copies": len(instances[name]), "tris": 57556}
        continue
    t0 = tris(src.data)
    if isinstance(budget, tuple):
        me = thin_islands(src.data, budget[1])
        ratio = 1.0
    else:
        me = src.data.copy()
        ratio = budget if isinstance(budget, float) else min(1.0, budget / max(t0, 1))
    ob = bpy.data.objects.new("EXPORT_" + name, me)
    scene.collection.objects.link(ob)
    # instance matrices already include the source's own rotation/scale, so export raw mesh data
    if ratio < 0.999:
        md = ob.modifiers.new("dec", "DECIMATE")
        md.ratio = ratio
        md.use_collapse_triangulate = True
    for slot in ob.material_slots:
        fix_alpha(slot.material)
    texmax = rule(TEX, name)
    for slot in ob.material_slots:
        if slot.material and slot.material.node_tree:
            for n in slot.material.node_tree.nodes:
                if n.type == "TEX_IMAGE" and n.image and n.image.size[0] > texmax:
                    n.image.scale(texmax, max(1, int(n.image.size[1] * texmax / n.image.size[0])))
    for o2 in scene.objects:
        o2.select_set(o2 == ob)
    bpy.context.view_layer.objects.active = ob
    path = os.path.join(PROPS, name + ".glb")
    bpy.ops.export_scene.gltf(filepath=path, export_format="GLB", use_selection=True, use_active_scene=True,
                              export_apply=True, export_yup=True, export_image_format="AUTO",
                              export_animations=False)
    dg = bpy.context.evaluated_depsgraph_get()
    t1 = tris(ob.evaluated_get(dg).to_mesh())
    report[name] = {"copies": len(instances[name]), "tris": t1, "from": t0}
    bpy.data.objects.remove(ob)
    if isinstance(budget, tuple):  # plants: also a lighter copy for far away
        fob = bpy.data.objects.new("EXPORT_" + name + "_far", thin_islands(src.data, budget[1] * 0.3, seed=9))
        scene.collection.objects.link(fob)
        for o2 in scene.objects:
            o2.select_set(o2 == fob)
        bpy.ops.export_scene.gltf(filepath=os.path.join(PROPS, name + "_far.glb"), export_format="GLB", use_selection=True,
                                  use_active_scene=True, export_apply=True, export_yup=True, export_image_format="AUTO",
                                  export_animations=False)
        report[name]["far_tris"] = tris(fob.data)
        bpy.data.objects.remove(fob)
    print(f"prop {name}: {t0} -> {t1} tris x {len(instances[name])}")

# ---------- terrain ----------
T = bpy.data.objects["Terrain"]
me = T.data.copy()
tob = bpy.data.objects.new("EXPORT_terrain", me)
scene.collection.objects.link(tob)
tob.matrix_world = T.matrix_world
col = me.color_attributes.new("weights", "FLOAT_COLOR", "POINT")
wr, ws = me.attributes["w_river"].data, me.attributes["w_slope"].data
for i in range(len(me.vertices)):
    col.data[i].color = (wr[i].value, ws[i].value, 0.0, 1.0)
me.color_attributes.active_color = col
plain = bpy.data.materials.new("terrain")
me.materials.clear()
me.materials.append(plain)
for o2 in scene.objects:
    o2.select_set(o2 == tob)
bpy.ops.export_scene.gltf(filepath=os.path.join(OUT, "terrain.glb"), export_format="GLB",
                          use_selection=True, use_active_scene=True, export_yup=True, export_vertex_color="ACTIVE",
                          export_all_vertex_colors=False, export_animations=False)
bpy.data.objects.remove(tob)

# ground textures (same order as the Blender blend material)
ground = {}
blend = bpy.data.materials["TerrainBlend"]
for key, prefix in (("grass", "grass_ground"), ("rock", "dry_ground_rocks"), ("river", "sandy_gravel_02")):
    ground[key] = {}
    for n in blend.node_tree.nodes:
        if n.type != "TEX_IMAGE" or not n.image or not n.image.name.lower().startswith(prefix):
            continue
        low = n.image.name.lower()
        kind = "color" if "diff" in low else "normal" if "nor" in low else "rough" if "rough" in low else None
        if not kind:
            continue
        mapping = n.inputs["Vector"].links[0].from_node
        ground[key]["tiles_per_60m"] = round(mapping.inputs["Scale"].default_value[0], 2)
        img = n.image
        if img.size[0] > 1024:
            img.scale(1024, 1024)
        dst = os.path.join(GROUND, f"{key}_{kind}.jpg")
        img.file_format = "JPEG"
        img.save(filepath=dst, quality=88)
        ground[key][kind] = f"ground/{key}_{kind}.jpg"

# ---------- surroundings: the land continues ~800 m out, rising into valley walls ----------
import math
from mathutils import noise, Vector


def river_y(x):
    return -6 + 2.5 * math.sin(x / 10.0)


def H(x, y):  # identical to the patch's height function, so the edges meet
    h = 0.35 * noise.noise(Vector((x / 12, y / 12, 0.3))) + 0.12 * noise.noise(Vector((x / 4, y / 4, 1.7)))
    t = max(0.0, y - 3.0); w = min(1.0, t / 6)
    h += 4.5 * (1 - math.exp(-t / 10)) * (1 + 0.35 * noise.noise(Vector((x / 14, 1.3, 2)))) + w * 0.5 * noise.noise(Vector((x / 5, y / 5, 4.2)))
    h -= 0.9 * math.exp(-((y - river_y(x)) / 2.4) ** 2)
    return h


def ss(a, b, v):
    t = min(1.0, max(0.0, (v - a) / (b - a))); return t * t * (3 - 2 * t)


SEA = -1.35          # sea level (just below the dry riverbed, so the river mouth meets the sea)


def island(x, y):
    """Island height: the patch's own terrain in the middle, sloping to beaches/cliffs and the seabed."""
    d = math.hypot(x, y); a = math.atan2(y, x)
    edge = 88 * (1 + 0.14 * noise.noise(Vector((math.cos(a) * 1.6, math.sin(a) * 1.6, 11.0))))
    m = 1 - ss(edge - 26, edge + 5, d)
    land = H(x, y) + 4.5 * ss(32, 58, d) * noise.noise(Vector((x / 28, y / 28, 6.0)))
    seabed = SEA - min(14.0, 0.6 + 0.09 * max(0.0, d - edge))
    return m * land + (1 - m) * seabed, m, edge


N = 300; EXT = 420.0; HALF = 30.0
def warp(u):  # dense near the patch (~0.25 m), sparse far out at sea (~8 m)
    return EXT * (0.06 * u + 0.94 * u ** 3)
bm = bmesh.new()
grid = []
wr_l, ws_l = [], []
for j in range(N + 1):
    row = []
    for i in range(N + 1):
        x = warp(-1 + 2 * i / N); y = warp(-1 + 2 * j / N)
        h, m, edge = island(x, y)
        row.append(bm.verts.new((x, y, h)))
        jit = noise.noise(Vector((x / 3, y / 3, 5.0)))
        river = 1 - ss(1.3, 2.6, abs(y - river_y(x)) + 0.7 * jit)
        d_ = math.hypot(x, y)
        beach = (1 - ss(SEA + 0.6, SEA + 1.6 + 0.5 * jit, h)) * ss(edge - 34, edge - 16, d_)
        wr_l.append(max(river, beach))
        ws_l.append(ss(2.0, 7.0, y + 3 * noise.noise(Vector((x / 7, y / 7, 9.0))) + jit) * (1 - beach))
    grid.append(row)
for j in range(N):
    for i in range(N):
        q = [grid[j][i], grid[j][i + 1], grid[j + 1][i + 1], grid[j + 1][i]]
        bm.faces.new(q)
sm = bpy.data.meshes.new("surroundings")
bm.to_mesh(sm); bm.free()
scol = sm.color_attributes.new("weights", "FLOAT_COLOR", "POINT")
for idx in range(len(sm.vertices)):
    scol.data[idx].color = (wr_l[idx], ws_l[idx], 0.0, 1.0)
sm.color_attributes.active_color = scol
for p_ in sm.polygons:
    p_.use_smooth = True
sm.materials.append(plain)
sob = bpy.data.objects.new("EXPORT_surroundings", sm)
scene.collection.objects.link(sob)
for o2 in scene.objects:
    o2.select_set(o2 == sob)
bpy.ops.export_scene.gltf(filepath=os.path.join(OUT, "terrain.glb"), export_format="GLB",
                          use_selection=True, use_active_scene=True, export_yup=True, export_vertex_color="ACTIVE",
                          export_all_vertex_colors=False, export_animations=False)
print("surroundings", len(sm.vertices), "verts")

# ---------- fill the rest of the island with the same props ----------
import random
random.seed(21)
SCATTER = [  # (asset regex, copies, where, scale range, sink, min spacing)
    (r"^tree_small_02$", 14, "low", (0.9, 1.4), 0.05, 7),
    (r"^dead_tree_trunk_02$", 8, "low", (0.7, 1.0), 0.15, 5),
    (r"^quiver_tree_01$", 22, "high", (0.8, 1.4), 0.05, 6),
    (r"^namaqualand_boulder_03$", 18, "any", (0.7, 2.0), 0.3, 6),
    (r"^namaqualand_boulder_05$", 30, "any", (0.6, 1.8), 0.15, 3),
    (r"^wild_rooibos", 1100, "any", (1.0, 1.8), 0.02, 0),
    (r"^flower_ursinia", 2200, "clusters", (1.3, 2.4), 0.0, 0),
    (r"^flower_gazania", 2200, "clusters", (0.2, 0.34), 0.0, 0),
]
PLANT = re.compile(r"grass_|flower_|wild_rooibos")
for name_ in instances:
    if PLANT.search(name_):
        instances[name_] = []; report[name_]["copies"] = 0
srcs = {asset_name(o): o for o in lib.objects if o.type == "MESH"}
def spot():
    while True:
        x, y = random.uniform(-95, 95), random.uniform(-95, 95)
        h, m, edge = island(x, y)
        if m < 0.97 or h < SEA + 0.9 or math.hypot(x, y) > edge - 8 or abs(y - river_y(x)) < 2.2:
            continue
        return x, y, h
added = 0
for rx, count, where, (s0, s1), sink, spacing in SCATTER:
    names = sorted(n for n in instances if re.search(rx, n))
    placed = []
    centres = [spot() for _ in range(160)] if where == "clusters" else None
    tries = 0
    while len(placed) < count and tries < count * 80:
        tries += 1
        if centres:
            cx, cy, _ = random.choice(centres); r = abs(random.gauss(0, 3)); a = random.uniform(0, 6.283)
            x, y = cx + r * math.cos(a), cy + r * math.sin(a)
            h, m, edge = island(x, y)
            if m < 0.97 or h < SEA + 0.9:
                continue
        else:
            x, y, h = spot()
        if where == "low" and h > 3.2 or where == "high" and h < 2.0 and y < 20:
            continue
        if spacing and any((x - a_) ** 2 + (y - b_) ** 2 < spacing ** 2 for a_, b_ in placed):
            continue
        name = random.choice(names); src = srcs[name]; k = random.uniform(s0, s1)
        rs = Matrix.LocRotScale(None, src.matrix_world.to_quaternion(), src.matrix_world.to_scale())
        B = Matrix.Translation((x, y, h - sink * k)) @ Matrix.Rotation(random.uniform(0, 6.283), 4, "Z") @ Matrix.Scale(k, 4) @ rs
        mm = C @ B @ Ci
        instances[name].append([round(mm[r][c], 5) for c in range(4) for r in range(4)])
        report[name]["copies"] += 1
        placed.append((x, y)); added += 1
print("scattered", added, "extra copies across the island")

# grass carpet: one tuft per ~1.1 m cell, thinner on the dry rocky high ground, none on beach or riverbed
grass_names = sorted(n for n in instances if n.startswith("grass_"))
STEP = 0.9; g = 0
for gy in range(int(-95 / STEP), int(95 / STEP)):
    for gx in range(int(-95 / STEP), int(95 / STEP)):
        x = gx * STEP + random.uniform(0, STEP); y = gy * STEP + random.uniform(0, STEP)
        h, m, edge = island(x, y)
        if m < 0.97 or h < SEA + 1.2 or math.hypot(x, y) > edge - 10 or abs(y - river_y(x)) < 2.0:
            continue
        dry = ss(3.0, 6.0, h)
        if random.random() > 0.85 - 0.55 * dry + 0.25 * noise.noise(Vector((x / 9, y / 9, 2.2))):
            continue
        name = random.choice(grass_names); src = srcs[name]
        k = random.uniform(2.2, 3.8)
        rs = Matrix.LocRotScale(None, src.matrix_world.to_quaternion(), src.matrix_world.to_scale())
        B = Matrix.Translation((x, y, h)) @ Matrix.Rotation(random.uniform(0, 6.283), 4, "Z") @ Matrix.Scale(k, 4) @ rs
        mm = C @ B @ Ci
        instances[name].append([round(mm[r][c], 5) for c in range(4) for r in range(4)])
        report[name]["copies"] += 1; g += 1
print("grass tufts", g)

# ---------- map for the simulation (same island function, 2 m grid, three.js axes: x east, z south) ----------
GRID = 2.0; R = 100
hm = {"step": GRID, "min": -R, "n": int(2 * R / GRID) + 1, "sea_level": SEA, "height": [], "zone": []}
for zi in range(hm["n"]):
    for xi in range(hm["n"]):
        x = -R + xi * GRID; z = -R + zi * GRID; y = -z          # three z = -blender y
        h, m, edge = island(x, y)
        if h < SEA:
            zone = "sea"
        elif abs(y - river_y(x)) < 2.2 and m > 0.9:
            zone = "riverbed"
        elif h < SEA + 1.6 and math.hypot(x, y) > edge - 30:   # same rule as the sand colouring
            zone = "beach"
        elif h > 3.2:
            zone = "rocky"
        else:
            zone = "grass"
        hm["height"].append(round(h, 2)); hm["zone"].append({"sea": "s", "beach": "b", "riverbed": "v", "rocky": "k", "grass": "g"}[zone])
with open(os.path.join(OUT, "island_map.json"), "w") as fh:
    json.dump(hm, fh)

with open(os.path.join(OUT, "instances.json"), "w") as fh:
    json.dump({"sea_level": SEA, "ground": ground, "props": {k: dict({"file": f"props/{k}.glb", "matrices": v}, **({"far": f"props/{k}_far.glb"} if "far_tris" in report[k] else {})) for k, v in instances.items()},
               "report": report}, fh)
total = sum(r["tris"] * r["copies"] for r in report.values())
print("PROPS", len(report), "COPIES", sum(r["copies"] for r in report.values()), "TOTAL_TRIS", total)
print("DONE")
