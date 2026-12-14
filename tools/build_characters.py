"""Build browser-ready characters from Mixamo files.

Run (headless, doesn't touch your open Blender):
  /Applications/Blender.app/Contents/MacOS/Blender -b --factory-startup -P tools/build_characters.py

Input:
  assets/characters/mixamo/characters/character_N.fbx   (rigged, with skin)
  assets/characters/mixamo/animations/*.fbx               (Without Skin, any character)
Output:
  assets/web/characters/character_N.raw.glb               (every animation inside)
  assets/web/characters/animations.json                   (clip names, length, loop, root speed)

Walk-type clips are made in-place here: forward/sideways hip travel is removed and its
speed is recorded, so the game code can move the body at the matching speed (no foot sliding).
"""
import bpy, os, re, json

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), ".."))
CHAR_DIR = os.path.join(ROOT, "assets/characters/mixamo/characters")
ANIM_DIR = os.path.join(ROOT, "assets/characters/mixamo/animations")
OUT_DIR = os.path.join(ROOT, "assets/web/characters")
TEX_MAX = 1024
FPS = 30
HIPS = "mixamorig:Hips"
# clips that should not loop in the game (play once then hand back)
ONE_SHOT = re.compile(r"(start|stop|picking|pick_up|getting_up|lying_down|sit_to|stand_to|dying|death|hit|punch|throw|hand)")

os.makedirs(OUT_DIR, exist_ok=True)


def clip_name(filename):
    base = filename[:-4].lower()
    base = re.sub(r"\((\d+)\)", r"\1", base)
    return re.sub(r"[^a-z0-9]+", "_", base).strip("_")


def fcurves(action):
    try:
        return list(action.fcurves)
    except Exception:
        out = []
        for layer in action.layers:
            for strip in layer.strips:
                for bag in strip.channelbags:
                    out += list(bag.fcurves)
        return out


def make_in_place(action, frames):
    """Flatten hip X/Z (horizontal in Mixamo's Y-up armature space). Return metres/second travelled."""
    travel = 0.0
    for fc in fcurves(action):
        if fc.data_path == f'pose.bones["{HIPS}"].location' and fc.array_index in (0, 2):
            keys = fc.keyframe_points
            if not keys:
                continue
            first, last = keys[0].co[1], keys[-1].co[1]
            if fc.array_index == 2:
                travel = abs(last - first)
            for k in keys:
                k.co[1] = first
                k.handle_left[1] = first
                k.handle_right[1] = first
    seconds = max(frames - 1, 1) / FPS
    # armature is imported at 0.01 scale: curve units are centimetres
    return round(travel / 100.0 / seconds, 3)


PREFIX = re.compile(r"mixamorig\d+:")


def normalize_bones(action):
    for fc in fcurves(action):
        if PREFIX.search(fc.data_path):
            fc.data_path = PREFIX.sub("mixamorig:", fc.data_path)
    try:
        for g in action.groups:
            g.name = PREFIX.sub("mixamorig:", g.name)
    except Exception:
        pass


def objects_added(before):
    return [o for o in bpy.data.objects if o not in before]


bpy.ops.wm.read_factory_settings(use_empty=True)
bpy.context.scene.render.fps = FPS

# 1) load every animation once
clips = {}
seen_hash = set()
for f in sorted(os.listdir(ANIM_DIR)):
    if not f.lower().endswith(".fbx") or " copy" in f.lower():
        continue
    size = os.path.getsize(os.path.join(ANIM_DIR, f))
    before, acts_before = set(bpy.data.objects), set(bpy.data.actions)
    bpy.ops.import_scene.fbx(filepath=os.path.join(ANIM_DIR, f), automatic_bone_orientation=False)
    act = next((a for a in bpy.data.actions if a not in acts_before), None)
    for o in objects_added(before):
        bpy.data.objects.remove(o)
    if act is None:
        print("SKIP (no animation):", f)
        continue
    name = clip_name(f)
    frames = int(act.frame_range[1] - act.frame_range[0] + 1)
    sig = (frames, size)
    if sig in seen_hash:
        print("SKIP (duplicate):", f)
        bpy.data.actions.remove(act)
        continue
    seen_hash.add(sig)
    act.name = name
    act.use_fake_user = True
    normalize_bones(act)
    speed = make_in_place(act, frames)
    clips[name] = {
        "file": f,
        "frames": frames,
        "seconds": round(frames / FPS, 2),
        "loop": not ONE_SHOT.search(name),
        "root_speed_mps": speed,
    }
    print(f"clip {name}: {frames} frames, speed {speed} m/s")

# 2) each character: attach all clips, shrink textures, export
chars = sorted(f for f in os.listdir(CHAR_DIR) if f.lower().endswith(".fbx"))
for f in chars:
    cname = f[:-4]
    before, acts_before = set(bpy.data.objects), set(bpy.data.actions)
    bpy.ops.import_scene.fbx(filepath=os.path.join(CHAR_DIR, f), automatic_bone_orientation=False)
    new = objects_added(before)
    arm = next(o for o in new if o.type == "ARMATURE")
    # Mixamo sometimes names bones mixamorig9:, mixamorig11: ... — make them all mixamorig:
    # (renaming a bone also renames the matching vertex groups on the skinned meshes)
    for b in arm.data.bones:
        b.name = PREFIX.sub("mixamorig:", b.name)
    # matte, non-metallic materials (Mixamo's FBX materials import looking like plastic)
    for o in new:
        if o.type != "MESH":
            continue
        for slot in o.material_slots:
            m = slot.material
            if not (m and m.node_tree):
                continue
            for n in m.node_tree.nodes:
                if n.type == "BSDF_PRINCIPLED":
                    if not n.inputs["Metallic"].is_linked:
                        n.inputs["Metallic"].default_value = 0.0
                    if not n.inputs["Roughness"].is_linked:
                        n.inputs["Roughness"].default_value = 0.8
                    for key in ("Specular IOR Level", "Specular"):
                        if key in n.inputs and not n.inputs[key].is_linked:
                            n.inputs[key].default_value = 0.3
    own = [a for a in bpy.data.actions if a not in acts_before]
    for a in own:
        normalize_bones(a)
    for a in own:  # the clip the character was downloaded with
        a.name = "body_block"
        a.use_fake_user = True
        if "body_block" not in clips:
            fr = int(a.frame_range[1] - a.frame_range[0] + 1)
            clips["body_block"] = {"file": f, "frames": fr, "seconds": round(fr / FPS, 2), "loop": True, "root_speed_mps": 0.0}
    arm.animation_data_create()
    arm.animation_data.action = None
    # one NLA track per clip, so the exporter writes each as its own animation
    for name in sorted(clips):
        act = bpy.data.actions.get(name)
        if not act:
            continue
        tr = arm.animation_data.nla_tracks.new()
        tr.name = name
        strip = tr.strips.new(name, int(act.frame_range[0]), act)
        tr.mute = True
    # textures
    for img in bpy.data.images:
        if img.size[0] > TEX_MAX:
            img.scale(TEX_MAX, max(1, int(img.size[1] * TEX_MAX / img.size[0])))
    # export only this character
    for o in bpy.data.objects:
        o.select_set(o in new)
    out = os.path.join(OUT_DIR, f"{cname}.raw.glb")
    bpy.ops.export_scene.gltf(
        filepath=out, export_format="GLB", use_selection=True,
        export_animations=True, export_animation_mode="NLA_TRACKS",
        export_force_sampling=True, export_frame_step=1, export_yup=True,
        export_image_format="AUTO",
    )
    print("exported", out, round(os.path.getsize(out) / 1e6, 1), "MB")
    for o in new:
        bpy.data.objects.remove(o)
    for a in own:
        if a.name != "body_block" or a.users == 0:
            pass

with open(os.path.join(OUT_DIR, "animations.json"), "w") as fh:
    json.dump({"fps": FPS, "clips": clips}, fh, indent=2)
print("DONE", len(clips), "clips,", len(chars), "characters")
