#!/usr/bin/env bash
# Build .deb cho zcode-usage-viewer từ binary release đã build sẵn.
#   ./scripts/build-deb.sh
# Kết quả: ./zcode-usage-viewer_0.1.0_amd64.deb
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
stage="$repo/packaging/linux/zcode-usage-viewer"
bin="$repo/.output/release/zuv-server"
# Tương thích build cũ (trước khi target-dir chuyển sang .output/).
[[ -f "$bin" ]] || bin="$repo/server/target/release/zuv-server"
out="$repo/zcode-usage-viewer_0.1.0_amd64.deb"

[[ -f "$bin" ]] || { echo "Chưa có binary release: $bin (chạy: cargo build --release --manifest-path server/Cargo.toml)"; exit 1; }

install -D -m 0755 "$bin" "$stage/usr/bin/zuv-server"
install -D -m 0755 "$stage/postinst" "$stage/DEBIAN/postinst"
install -D -m 0755 "$stage/prerm" "$stage/DEBIAN/prerm"

# Kiểm tra payload bắt buộc
for f in usr/bin/zuv-server \
         usr/share/applications/zcode-usage-viewer.desktop \
         usr/share/icons/hicolor/64x64/apps/zcode-usage-viewer.png; do
  [[ -f "$stage/$f" ]] || { echo "Thiếu file payload: $f"; exit 1; }
done

rm -f "$out"
dpkg-deb --build --root-owner-group "$stage" "$out"
echo "Đã build: $out"
dpkg-deb --contents "$out"
