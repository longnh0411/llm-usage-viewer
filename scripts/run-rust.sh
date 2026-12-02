#!/usr/bin/env bash
# Chạy server Rust ở cổng 3112 với data copy riêng (chạy song song với app cũ 3111).
# Dùng cho so khớp golden fixture trước khi cutover.
set -euo pipefail
cd "$(dirname "$0")/.."

# data riêng cho bản Rust: copy từ data/ thật lần đầu (key/combo/jwt/cache giữ nguyên)
mkdir -p .run-data
for f in provider-keys.json jwt-secret router.sqlite usage-limits.json auth.json; do
  [[ -f "data/$f" && ! -f ".run-data/$f" ]] && cp "data/$f" ".run-data/$f"
done
# cache claude nặng 20MB — copy để không parse lại 380MB jsonl
if [[ -f data/claude-cache.sqlite && ! -f .run-data/claude-cache.sqlite ]]; then
  cp data/claude-cache.sqlite .run-data/claude-cache.sqlite
fi

cd server
cargo build
# MACHINE_LABEL khớp app cũ đang chạy (tray set "work"); override qua env nếu cần.
exec env MACHINE_LABEL="${MACHINE_LABEL:-work}" ZUV_DATA_DIR="$(dirname "$PWD")/.run-data" PORT=3112 ./target/debug/zuv-server
