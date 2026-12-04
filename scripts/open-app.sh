#!/usr/bin/env bash
# Mở LLM Usage Viewer: bật service nếu chưa chạy rồi mở trình duyệt.
set -uo pipefail

URL="http://127.0.0.1:${PORT:-3111}"
# Máy có proxy công ty: bỏ qua proxy cho localhost.
CURL=(curl --noproxy '*' -sf --max-time 1)

if ! "${CURL[@]}" "$URL" >/dev/null 2>&1; then
  systemctl --user start zcode-usage-viewer.service >/dev/null 2>&1 || true
fi

for _ in $(seq 1 60); do
  if "${CURL[@]}" "$URL" >/dev/null 2>&1; then
    break
  fi
  sleep 0.5
done

xdg-open "$URL" >/dev/null 2>&1 &
