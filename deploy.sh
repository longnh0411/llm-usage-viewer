#!/usr/bin/env bash
# Build + chạy container. Tùy chọn --export: gom image vào folder bridge
# để Syncthing đồng bộ sang máy khác (docker load bên kia).
set -euo pipefail
cd "$(dirname "$0")"

echo "▶ Build & start container…"
docker compose up -d --build

if [[ "${1:-}" == "--export" ]]; then
  out_dir="${BRIDGE_DIR:-$HOME/zcode-usage-sync}/images"
  mkdir -p "$out_dir"
  tarball="llm-usage-viewer-$(date +%Y%m%d).tar.gz"
  echo "▶ Xuất image vào folder bridge (có thể mất vài phút, image ~300-400 MB)…"
  docker save llm-usage-viewer:latest | gzip > "$out_dir/$tarball"
  echo "✓ Đã export: $out_dir/$tarball"
  echo ""
  echo "Máy kia (khi Syncthing đã đồng bộ file):"
  echo "  docker load < \$HOME/zcode-usage-sync/images/$tarball"
  echo "  cd <repo llm-usage-viewer> && docker compose up -d"
fi

echo ""
echo "✓ LLM Usage Viewer: http://localhost:${PORT:-3111}"
docker compose ps
