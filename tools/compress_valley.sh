#!/bin/sh
# Shrink valley files for the browser: WebP textures + meshopt geometry.
set -e
cd "$(dirname "$0")/../assets/web/valley"
G="npx -y @gltf-transform/cli@4"
for f in props/*.glb; do
  case "$(basename "$f")" in
    quiver*|namaqualand*|dead_tree*|tree_small*) size=1024 ;;
    *) size=512 ;;
  esac
  $G optimize "$f" "$f.tmp.glb" --compress meshopt --texture-compress webp --texture-size $size --simplify false >/dev/null
  mv "$f.tmp.glb" "$f"
done
for t in terrain; do $G optimize $t.glb $t.tmp.glb --compress meshopt --simplify false >/dev/null && mv $t.tmp.glb $t.glb; done
du -sh props terrain.glb ground
