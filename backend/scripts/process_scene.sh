set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SRC="$REPO_ROOT/assets/source/scene-b.png"
BUILD="$REPO_ROOT/assets/build"
DIST="$REPO_ROOT/assets/dist"

if ! command -v ffmpeg >/dev/null 2>&1 || ! command -v ffprobe >/dev/null 2>&1; then
  echo "需要 ffmpeg 和 ffprobe，但没找齐。" >&2
  exit 1
fi

if [[ ! -f "$SRC" ]]; then
  echo "找不到源图：$SRC" >&2
  echo "这是一张左侧带延申的长背景，右侧 50.844% 必须与原图逐像素一致。" >&2
  exit 1
fi

SIZE=$(ffprobe -v error -select_streams v:0 -show_entries stream=width,height -of csv=p=0 "$SRC")
WIDTH="${SIZE%%,*}"
HEIGHT="${SIZE##*,}"
echo "源图：${WIDTH}x${HEIGHT}"

SPLIT=$(awk -v w="$WIDTH" 'BEGIN{printf "%.3f", w*0.50844}')
echo "右侧 50.844% 分界：x=${SPLIT}px（该点往左是延申部分）"

mkdir -p "$BUILD" "$DIST"

sizes=(5120 3200)

for width in "${sizes[@]}"; do
  echo "── ${width}px ─────────────────────────────"
  ffmpeg -y -loglevel error -i "$SRC" \
    -vf "scale=${width}:-2:flags=lanczos" -frames:v 1 "$BUILD/scene-b-${width}.png"

  ffmpeg -y -loglevel error -i "$BUILD/scene-b-${width}.png" \
    -c:v libwebp -quality 82 -compression_level 6 -preset picture \
    "$DIST/scene-b-${width}.webp"

  printf "  %-26s %s\n" "$(basename "$DIST/scene-b-${width}.webp")" \
    "$(du -h "$DIST/scene-b-${width}.webp" | cut -f1)"
done

echo
echo "完成。产物在 assets/dist/"
