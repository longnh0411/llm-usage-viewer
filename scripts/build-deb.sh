#!/usr/bin/env bash
# Build .deb cho llm-usage-view từ binary release đã build sẵn.
#   ./scripts/build-deb.sh
# Kết quả: ./dist/llm-usage-view_<version>_amd64.deb
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
src="$repo/packaging/linux/llm-usage-view"
bin="$repo/.output/release/zuv-server"
# Tương thích build cũ (trước khi target-dir chuyển sang .output/).
[[ -f "$bin" ]] || bin="$repo/server/target/release/zuv-server"

version="$(sed -n 's/^version[[:space:]]*=[[:space:]]*"\([^"]*\)".*/\1/p' "$repo/server/Cargo.toml" | head -n1)"
[[ -n "$version" ]] || { echo "Không đọc được version từ server/Cargo.toml"; exit 1; }

[[ -f "$bin" ]] || { echo "Chưa có binary release: $bin (chạy: cargo build --release --manifest-path server/Cargo.toml)"; exit 1; }

# Stage trong dist/ để không bẩn cây source; DEBIAN/ trong packaging là nguồn
# duy nhất của control/postinst/prerm.
dist="$repo/dist"
stage="$dist/.stage"
out="$dist/llm-usage-view_${version}_amd64.deb"
mkdir -p "$dist"
rm -rf "$stage"
mkdir -p "$stage"
cp -a "$src/." "$stage/"

install -D -m 0755 "$bin" "$stage/usr/bin/zuv-server"
sed -i "s/^Version:.*/Version: $version/" "$stage/DEBIAN/control"

# Kiểm tra payload bắt buộc
for f in DEBIAN/control DEBIAN/postinst DEBIAN/prerm \
         usr/bin/zuv-server \
         usr/share/applications/llm-usage-view.desktop \
         usr/share/icons/hicolor/64x64/apps/llm-usage-view.png; do
  [[ -f "$stage/$f" ]] || { echo "Thiếu file payload: $f"; exit 1; }
done

rm -f "$out"
dpkg-deb --build --root-owner-group "$stage" "$out"
rm -rf "$stage"
echo "Đã build: $out"
dpkg-deb --contents "$out"
